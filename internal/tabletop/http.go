package tabletop

import (
	"errors"
	"log/slog"
	"net/http"

	"github.com/chryzmo/gaming-table/internal/auth"
	"github.com/chryzmo/gaming-table/internal/campaign"
	"github.com/chryzmo/gaming-table/internal/httpapi"
)

// Handler serves the scene API. Every route requires the DM who owns the
// campaign; anyone else gets 404.
type Handler struct {
	store     *Store
	logger    *slog.Logger
	requireDM func(http.Handler) http.Handler
	onDeleted []func(campaignID, sceneID string)
	onChanged []func(campaignID, sceneID string)
}

// NewHandler returns the scene API. requireDM must reject requests without a
// valid DM session and place the account in the context (auth.RequireDM).
func NewHandler(store *Store, logger *slog.Logger, requireDM func(http.Handler) http.Handler) *Handler {
	return &Handler{store: store, logger: logger, requireDM: requireDM}
}

// OnDeleted registers fn to run after a scene is deleted, e.g. to stop
// sharing it. Call before serving.
func (h *Handler) OnDeleted(fn func(campaignID, sceneID string)) {
	h.onDeleted = append(h.onDeleted, fn)
}

// OnChanged registers fn to run after a scene or its tokens change (rename,
// visibility; token added, edited or removed), e.g. to update a shared scene. Call before
// serving.
func (h *Handler) OnChanged(fn func(campaignID, sceneID string)) {
	h.onChanged = append(h.onChanged, fn)
}

// Register adds the routes to mux.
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
	route("GET /api/campaigns/{id}/scenes", h.list)
	route("POST /api/campaigns/{id}/scenes", h.create)
	route("PATCH /api/campaigns/{id}/scenes/{sceneId}", h.rename)
	route("DELETE /api/campaigns/{id}/scenes/{sceneId}", h.delete)
	route("PUT /api/campaigns/{id}/scenes/{sceneId}/visibility", h.setVisibility)
	route("DELETE /api/campaigns/{id}/scenes/{sceneId}/visibility", h.revealAll)
	route("GET /api/campaigns/{id}/scenes/{sceneId}/tokens", h.listTokens)
	route("POST /api/campaigns/{id}/scenes/{sceneId}/tokens", h.createToken)
	route("PATCH /api/campaigns/{id}/scenes/{sceneId}/tokens/{tokenId}", h.updateToken)
	route("DELETE /api/campaigns/{id}/scenes/{sceneId}/tokens/{tokenId}", h.deleteToken)
}

// TokenListResponse is the body of GET .../tokens.
type TokenListResponse struct {
	Tokens []Token `json:"tokens"`
}

// CreateTokenRequest is the body of POST .../tokens.
type CreateTokenRequest struct {
	Label   string  `json:"label"`
	Color   string  `json:"color"`
	AssetID string  `json:"assetId"`
	Art     string  `json:"art"`
	X       float64 `json:"x"`
	Y       float64 `json:"y"`
	Size    float64 `json:"size"`
	Hidden  bool    `json:"hidden"`
}

// UpdateTokenRequest is the body of PATCH .../tokens/{tokenId}; omitted
// fields are unchanged.
type UpdateTokenRequest struct {
	Label  *string  `json:"label"`
	Color  *string  `json:"color"`
	X      *float64 `json:"x"`
	Y      *float64 `json:"y"`
	Size   *float64 `json:"size"`
	Hidden *bool    `json:"hidden"`
}

func (h *Handler) changed(campaignID, sceneID string) {
	for _, fn := range h.onChanged {
		fn(campaignID, sceneID)
	}
}

func (h *Handler) listTokens(w http.ResponseWriter, r *http.Request, dm auth.Account) {
	tokens, err := h.store.ListTokens(r.Context(), dm.ID, r.PathValue("id"), r.PathValue("sceneId"))
	if err != nil {
		h.fail(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, TokenListResponse{Tokens: tokens})
}

func (h *Handler) createToken(w http.ResponseWriter, r *http.Request, dm auth.Account) {
	var req CreateTokenRequest
	if !httpapi.DecodeJSON(w, r, &req) {
		return
	}
	campaignID, sceneID := r.PathValue("id"), r.PathValue("sceneId")
	t, err := h.store.CreateToken(r.Context(), dm.ID, campaignID, sceneID, NewToken(req))
	if err != nil {
		h.fail(w, r, err)
		return
	}
	h.changed(campaignID, sceneID)
	httpapi.WriteJSON(w, http.StatusCreated, t)
}

func (h *Handler) updateToken(w http.ResponseWriter, r *http.Request, dm auth.Account) {
	var req UpdateTokenRequest
	if !httpapi.DecodeJSON(w, r, &req) {
		return
	}
	campaignID, sceneID := r.PathValue("id"), r.PathValue("sceneId")
	t, err := h.store.UpdateToken(r.Context(), dm.ID, campaignID, sceneID, r.PathValue("tokenId"), TokenChange(req))
	if err != nil {
		h.fail(w, r, err)
		return
	}
	h.changed(campaignID, sceneID)
	httpapi.WriteJSON(w, http.StatusOK, t)
}

func (h *Handler) deleteToken(w http.ResponseWriter, r *http.Request, dm auth.Account) {
	campaignID, sceneID := r.PathValue("id"), r.PathValue("sceneId")
	if err := h.store.DeleteToken(r.Context(), dm.ID, campaignID, sceneID, r.PathValue("tokenId")); err != nil {
		h.fail(w, r, err)
		return
	}
	h.changed(campaignID, sceneID)
	w.WriteHeader(http.StatusNoContent)
}

// ListResponse is the body of GET /api/campaigns/{id}/scenes.
type ListResponse struct {
	Scenes []Scene `json:"scenes"`
}

// CreateRequest is the body of POST /api/campaigns/{id}/scenes.
type CreateRequest struct {
	AssetID string `json:"assetId"`
	Name    string `json:"name"`
}

// RenameRequest is the body of PATCH /api/campaigns/{id}/scenes/{sceneId}.
type RenameRequest struct {
	Name string `json:"name"`
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request, dm auth.Account) {
	scenes, err := h.store.List(r.Context(), dm.ID, r.PathValue("id"))
	if err != nil {
		h.fail(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, ListResponse{Scenes: scenes})
}

func (h *Handler) create(w http.ResponseWriter, r *http.Request, dm auth.Account) {
	var req CreateRequest
	if !httpapi.DecodeJSON(w, r, &req) {
		return
	}
	sc, err := h.store.Create(r.Context(), dm.ID, r.PathValue("id"), req.AssetID, req.Name)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	h.logger.InfoContext(r.Context(), "scene created", "dm_id", dm.ID, "campaign_id", r.PathValue("id"), "scene_id", sc.ID)
	httpapi.WriteJSON(w, http.StatusCreated, sc)
}

func (h *Handler) rename(w http.ResponseWriter, r *http.Request, dm auth.Account) {
	var req RenameRequest
	if !httpapi.DecodeJSON(w, r, &req) {
		return
	}
	campaignID := r.PathValue("id")
	sc, err := h.store.Rename(r.Context(), dm.ID, campaignID, r.PathValue("sceneId"), req.Name)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	for _, fn := range h.onChanged {
		fn(campaignID, sc.ID)
	}
	httpapi.WriteJSON(w, http.StatusOK, sc)
}

// setVisibility limits what players see of the scene's map to a rectangle
// (body: Rect).
func (h *Handler) setVisibility(w http.ResponseWriter, r *http.Request, dm auth.Account) {
	var req Rect
	if !httpapi.DecodeJSON(w, r, &req) {
		return
	}
	h.visibility(w, r, dm, &req)
}

// revealAll shows players the whole map.
func (h *Handler) revealAll(w http.ResponseWriter, r *http.Request, dm auth.Account) {
	h.visibility(w, r, dm, nil)
}

func (h *Handler) visibility(w http.ResponseWriter, r *http.Request, dm auth.Account, v *Rect) {
	campaignID := r.PathValue("id")
	sc, err := h.store.SetVisibility(r.Context(), dm.ID, campaignID, r.PathValue("sceneId"), v)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	h.changed(campaignID, sc.ID)
	httpapi.WriteJSON(w, http.StatusOK, sc)
}

func (h *Handler) delete(w http.ResponseWriter, r *http.Request, dm auth.Account) {
	campaignID, id := r.PathValue("id"), r.PathValue("sceneId")
	if err := h.store.Delete(r.Context(), dm.ID, campaignID, id); err != nil {
		h.fail(w, r, err)
		return
	}
	h.logger.InfoContext(r.Context(), "scene deleted", "dm_id", dm.ID, "campaign_id", campaignID, "scene_id", id)
	for _, fn := range h.onDeleted {
		fn(campaignID, id)
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) fail(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, ErrNotFound), errors.Is(err, campaign.ErrNotFound), errors.Is(err, ErrTokenNotFound):
		httpapi.NotFound(w)
	case errors.Is(err, ErrAssetNotFound):
		httpapi.WriteError(w, http.StatusUnprocessableEntity, "invalid_asset", err.Error())
	case errors.Is(err, campaign.ErrInvalidName):
		httpapi.WriteError(w, http.StatusUnprocessableEntity, "invalid_name", "scene name must be 1-80 characters without control characters")
	case errors.Is(err, ErrInvalidLabel):
		httpapi.WriteError(w, http.StatusUnprocessableEntity, "invalid_label", err.Error())
	case errors.Is(err, ErrInvalidColor):
		httpapi.WriteError(w, http.StatusUnprocessableEntity, "invalid_color", err.Error())
	case errors.Is(err, ErrInvalidArt), errors.Is(err, ErrArtAndImage):
		httpapi.WriteError(w, http.StatusUnprocessableEntity, "invalid_art", err.Error())
	case errors.Is(err, ErrInvalidVisibility):
		httpapi.WriteError(w, http.StatusUnprocessableEntity, "invalid_visibility", err.Error())
	case errors.Is(err, ErrInvalidPlacement):
		httpapi.WriteError(w, http.StatusUnprocessableEntity, "invalid_placement", err.Error())
	case errors.Is(err, ErrLimitReached), errors.Is(err, ErrTooManyTokens):
		httpapi.WriteError(w, http.StatusConflict, "limit_reached", err.Error())
	default:
		h.logger.ErrorContext(r.Context(), "scene request failed", "error", err)
		httpapi.Internal(w)
	}
}
