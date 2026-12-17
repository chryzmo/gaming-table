package asset

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"strings"
	"time"

	"github.com/chryzmo/gaming-table/internal/auth"
	"github.com/chryzmo/gaming-table/internal/httpapi"
	"github.com/chryzmo/gaming-table/internal/ratelimit"
)

// Upload throttling.
const (
	maxUploadsPerDM   = 120
	uploadWindow      = time.Hour
	maxParallelUpload = 4
	maxFieldBytes     = 1 << 10
)

// Handler serves the asset library API. Every route requires a signed-in DM.
type Handler struct {
	store     *Store
	logger    *slog.Logger
	requireDM func(http.Handler) http.Handler
	uploads   *ratelimit.Counter
	slots     chan struct{}
	onDeleted func(dmID, assetID string)
}

// OnDeleted registers fn to run after an image is deleted, e.g. to stop
// presenting it. Call before serving.
func (h *Handler) OnDeleted(fn func(dmID, assetID string)) { h.onDeleted = fn }

// NewHandler returns the asset API. requireDM must reject requests without a
// valid DM session and place the account in the context (auth.RequireDM).
func NewHandler(store *Store, logger *slog.Logger, requireDM func(http.Handler) http.Handler) *Handler {
	return &Handler{
		store: store, logger: logger, requireDM: requireDM,
		uploads: ratelimit.New(maxUploadsPerDM, uploadWindow, store.now),
		slots:   make(chan struct{}, maxParallelUpload),
	}
}

// Register adds the asset routes to mux.
func (h *Handler) Register(mux *http.ServeMux) {
	route := func(pattern string, fn func(http.ResponseWriter, *http.Request, auth.Account)) {
		mux.Handle(pattern, h.requireDM(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			dm, ok := auth.DMFromContext(r.Context())
			if !ok {
				httpapi.Unauthorized(w)
				return
			}
			fn(w, r, dm)
		})))
	}
	route("GET /api/assets", h.list)
	route("POST /api/assets", h.upload)
	route("GET /api/assets/{id}", h.get)
	route("PATCH /api/assets/{id}", h.update)
	route("DELETE /api/assets/{id}", h.delete)
	route("GET /api/assets/{id}/file", h.file)
	route("POST /api/folders", h.createFolder)
	route("PATCH /api/folders/{id}", h.renameFolder)
	route("DELETE /api/folders/{id}", h.deleteFolder)
}

// ListResponse is the body of GET /api/assets.
type ListResponse struct {
	Assets  []Asset  `json:"assets"`
	Folders []Folder `json:"folders"`
	Usage   Usage    `json:"usage"`
	// MaxUploadBytes is the largest file accepted.
	MaxUploadBytes int64 `json:"maxUploadBytes"`
	// MaxDimension is the largest width or height accepted, in pixels.
	MaxDimension int `json:"maxDimension"`
}

// InUseResponse is the body of a 409 asset_in_use reply to DELETE: the usual
// error, and the scenes that still show the image.
type InUseResponse struct {
	httpapi.ErrorResponse
	Uses []Use `json:"uses"`
}

// UpdateRequest is the body of PATCH /api/assets/{id}.
type UpdateRequest struct {
	Kind string `json:"kind"`
	Name string `json:"name"`
	// FolderID moves the image into a folder, or out of any folder when
	// null. Leaving it out keeps the image where it is.
	FolderID OptionalID `json:"folderId"`
}

// OptionalID is a JSON value that may be missing, null or an ID.
type OptionalID struct {
	Set bool
	ID  *string
}

// UnmarshalJSON records that the field was present.
func (o *OptionalID) UnmarshalJSON(b []byte) error {
	o.Set = true
	return json.Unmarshal(b, &o.ID)
}

// FolderRequest is the body of POST /api/folders and PATCH /api/folders/{id}.
type FolderRequest struct {
	Name string `json:"name"`
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request, dm auth.Account) {
	as, err := h.store.List(r.Context(), dm.ID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	u, err := h.store.Usage(r.Context(), dm.ID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	fs, err := h.store.Folders(r.Context(), dm.ID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, ListResponse{
		Assets: as, Folders: fs, Usage: u, MaxUploadBytes: h.store.limits.MaxUploadBytes, MaxDimension: MaxDimension,
	})
}

func (h *Handler) get(w http.ResponseWriter, r *http.Request, dm auth.Account) {
	a, err := h.store.Get(r.Context(), dm.ID, r.PathValue("id"))
	if err != nil {
		h.fail(w, r, err)
		return
	}
	h.writeWithUses(w, r, dm, a)
}

// writeWithUses answers with the asset and the scenes that show it.
func (h *Handler) writeWithUses(w http.ResponseWriter, r *http.Request, dm auth.Account, a Asset) {
	uses, err := h.store.Uses(r.Context(), dm.ID, a.ID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	a.Uses = uses
	httpapi.WriteJSON(w, http.StatusOK, a)
}

// upload accepts multipart/form-data with the fields "kind", optional
// "name" (defaults to the file name), optional "folderId" and "file".
func (h *Handler) upload(w http.ResponseWriter, r *http.Request, dm auth.Account) {
	if blocked, retry := h.uploads.Blocked(dm.ID); blocked {
		httpapi.TooManyRequests(w, retry, "too many uploads; try again later")
		return
	}
	mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if mt != "multipart/form-data" {
		httpapi.WriteError(w, http.StatusUnsupportedMediaType, "unsupported_media_type", "expected multipart/form-data")
		return
	}
	select {
	case h.slots <- struct{}{}:
		defer func() { <-h.slots }()
	case <-r.Context().Done():
		return
	}
	h.uploads.Add(dm.ID)

	r.Body = http.MaxBytesReader(w, r.Body, h.store.limits.MaxUploadBytes+64<<10)
	mr, err := r.MultipartReader()
	if err != nil {
		httpapi.WriteError(w, http.StatusBadRequest, "invalid_request", "malformed upload")
		return
	}
	var kind, name, folderID, filename string
	var data []byte
	for {
		part, err := mr.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			h.uploadReadError(w, err)
			return
		}
		switch part.FormName() {
		case "kind", "name", "folderId":
			v, err := io.ReadAll(io.LimitReader(part, maxFieldBytes+1))
			if err != nil || len(v) > maxFieldBytes {
				httpapi.WriteError(w, http.StatusBadRequest, "invalid_request", "malformed upload")
				return
			}
			switch part.FormName() {
			case "kind":
				kind = string(v)
			case "name":
				name = string(v)
			default:
				folderID = string(v)
			}
		case "file":
			if data != nil {
				httpapi.WriteError(w, http.StatusBadRequest, "invalid_request", "upload one file at a time")
				return
			}
			filename = part.FileName()
			data, err = io.ReadAll(io.LimitReader(part, h.store.limits.MaxUploadBytes+1))
			if err != nil {
				h.uploadReadError(w, err)
				return
			}
			if data == nil {
				data = []byte{}
			}
		}
		_ = part.Close()
	}
	if data == nil {
		httpapi.WriteError(w, http.StatusBadRequest, "invalid_request", "no file uploaded")
		return
	}
	if strings.TrimSpace(name) == "" {
		name = NameFromFilename(filename)
	}
	var folder *string
	if folderID != "" {
		folder = &folderID
	}
	a, err := h.store.Create(r.Context(), dm.ID, kind, name, folder, bytes.NewReader(data))
	if err != nil {
		h.fail(w, r, err)
		return
	}
	h.logger.InfoContext(r.Context(), "asset uploaded", "dm_id", dm.ID, "asset_id", a.ID, "kind", a.Kind, "bytes", a.Bytes)
	httpapi.WriteJSON(w, http.StatusCreated, a)
}

func (h *Handler) uploadReadError(w http.ResponseWriter, err error) {
	var tooBig *http.MaxBytesError
	if errors.As(err, &tooBig) {
		h.writeTooLarge(w)
		return
	}
	httpapi.WriteError(w, http.StatusBadRequest, "invalid_request", "malformed upload")
}

func (h *Handler) writeTooLarge(w http.ResponseWriter) {
	httpapi.WriteError(w, http.StatusRequestEntityTooLarge, "file_too_large",
		fmt.Sprintf("the file is larger than %d MB", h.store.limits.MaxUploadBytes>>20))
}

func (h *Handler) update(w http.ResponseWriter, r *http.Request, dm auth.Account) {
	var req UpdateRequest
	if !httpapi.DecodeJSON(w, r, &req) {
		return
	}
	a, err := h.store.Update(r.Context(), dm.ID, r.PathValue("id"), req.Kind, req.Name,
		FolderChange{Set: req.FolderID.Set, ID: req.FolderID.ID})
	if err != nil {
		h.fail(w, r, err)
		return
	}
	h.writeWithUses(w, r, dm, a)
}

func (h *Handler) delete(w http.ResponseWriter, r *http.Request, dm auth.Account) {
	id := r.PathValue("id")
	if err := h.store.Delete(r.Context(), dm.ID, id); err != nil {
		h.fail(w, r, err)
		return
	}
	h.logger.InfoContext(r.Context(), "asset deleted", "dm_id", dm.ID, "asset_id", id)
	if h.onDeleted != nil {
		h.onDeleted(dm.ID, id)
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) createFolder(w http.ResponseWriter, r *http.Request, dm auth.Account) {
	var req FolderRequest
	if !httpapi.DecodeJSON(w, r, &req) {
		return
	}
	f, err := h.store.CreateFolder(r.Context(), dm.ID, req.Name)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusCreated, f)
}

func (h *Handler) renameFolder(w http.ResponseWriter, r *http.Request, dm auth.Account) {
	var req FolderRequest
	if !httpapi.DecodeJSON(w, r, &req) {
		return
	}
	f, err := h.store.RenameFolder(r.Context(), dm.ID, r.PathValue("id"), req.Name)
	if errors.Is(err, ErrFolderNotFound) {
		httpapi.NotFound(w)
		return
	}
	if err != nil {
		h.fail(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, f)
}

func (h *Handler) deleteFolder(w http.ResponseWriter, r *http.Request, dm auth.Account) {
	err := h.store.DeleteFolder(r.Context(), dm.ID, r.PathValue("id"))
	if errors.Is(err, ErrFolderNotFound) {
		httpapi.NotFound(w)
		return
	}
	if err != nil {
		h.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// file serves the image bytes. Responses may be kept only by the browser and
// must be revalidated, so access that ends (for example a removed player,
// later) stops working at once; the ETag keeps revalidation cheap.
func (h *Handler) file(w http.ResponseWriter, r *http.Request, dm auth.Account) {
	a, f, err := h.store.Open(r.Context(), dm.ID, r.PathValue("id"))
	if err != nil {
		h.fail(w, r, err)
		return
	}
	defer func() { _ = f.Close() }()
	ServeFile(w, r, a, f)
}

// ServeFile writes an asset's bytes with safe headers. It supports
// conditional and range requests.
func ServeFile(w http.ResponseWriter, r *http.Request, a Asset, content io.ReadSeeker) {
	hd := w.Header()
	hd.Set("Content-Type", a.MIME)
	hd.Set("Cache-Control", "private, no-cache")
	hd.Set("ETag", a.ETag())
	hd.Set("Content-Disposition", "inline")
	// Opened directly, the image gets no scripts, styles or other access.
	hd.Set("Content-Security-Policy", "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox")
	http.ServeContent(w, r, "", a.UpdatedAt, content)
}

func (h *Handler) fail(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, ErrNotFound):
		httpapi.NotFound(w)
	case errors.Is(err, ErrInvalidName):
		httpapi.WriteError(w, http.StatusUnprocessableEntity, "invalid_name", err.Error())
	case errors.Is(err, ErrInvalidKind):
		httpapi.WriteError(w, http.StatusUnprocessableEntity, "invalid_kind", err.Error())
	case errors.Is(err, ErrUnsupportedFormat):
		httpapi.WriteError(w, http.StatusUnsupportedMediaType, "unsupported_image", err.Error())
	case errors.Is(err, ErrInvalidImage):
		httpapi.WriteError(w, http.StatusUnprocessableEntity, "invalid_image", err.Error())
	case errors.Is(err, ErrDimensions):
		httpapi.WriteError(w, http.StatusUnprocessableEntity, "image_too_large",
			fmt.Sprintf("images can be at most %d×%d pixels", MaxDimension, MaxDimension))
	case errors.Is(err, ErrTooManyBytes):
		h.writeTooLarge(w)
	case errors.Is(err, ErrInUse):
		uses := []Use{}
		if e, ok := errors.AsType[*InUseError](err); ok && e.Uses != nil {
			uses = e.Uses
		}
		httpapi.WriteJSON(w, http.StatusConflict, InUseResponse{
			ErrorResponse: httpapi.ErrorResponse{Error: httpapi.ErrorBody{Code: "asset_in_use", Message: inUseMessage(uses)}},
			Uses:          uses,
		})
	case errors.Is(err, ErrFolderNotFound):
		// A folder named in a request body that is missing or not the DM's.
		httpapi.WriteError(w, http.StatusUnprocessableEntity, "invalid_folder", err.Error())
	case errors.Is(err, ErrInvalidFolderName):
		httpapi.WriteError(w, http.StatusUnprocessableEntity, "invalid_name", err.Error())
	case errors.Is(err, ErrFolderNameTaken):
		httpapi.WriteError(w, http.StatusConflict, "folder_name_taken", err.Error())
	case errors.Is(err, ErrFolderLimitReached):
		httpapi.WriteError(w, http.StatusConflict, "limit_reached", err.Error())
	case errors.Is(err, ErrQuota):
		httpapi.WriteError(w, http.StatusConflict, "quota_exceeded", err.Error())
	case errors.Is(err, ErrLimitReached):
		httpapi.WriteError(w, http.StatusConflict, "limit_reached", err.Error())
	default:
		h.logger.ErrorContext(r.Context(), "asset request failed", "error", err)
		httpapi.Internal(w)
	}
}

// inUseMessage names the scenes that show an image, e.g. "“Crypt” in Tomb of
// Horrors uses this image; remove it first".
func inUseMessage(uses []Use) string {
	if len(uses) == 0 {
		return ErrInUse.Error()
	}
	first := fmt.Sprintf("“%s” in %s", uses[0].SceneName, uses[0].CampaignName)
	switch len(uses) {
	case 1:
		return first + " uses this image; remove it from the scene first"
	case 2:
		return fmt.Sprintf("%s and 1 other scene use this image; remove it from them first", first)
	default:
		return fmt.Sprintf("%s and %d other scenes use this image; remove it from them first", first, len(uses)-1)
	}
}
