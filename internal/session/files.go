package session

import (
	"errors"
	"net/http"

	"github.com/chryzmo/gaming-table/internal/asset"
	"github.com/chryzmo/gaming-table/internal/httpapi"
)

// FileHandler serves images to the people in a campaign:
//
//	GET /api/campaigns/{id}/assets/{assetId}/file
//
// The DM who owns the campaign may fetch any image in their library. A guest
// may fetch only the presented image, the shared scene's map and the images
// of the tokens they can see, while the session is live (Hub.GuestAsset).
// Everything else is 404, whether or not it exists.
type FileHandler struct {
	h      *Handler
	assets *asset.Store
}

// NewFileHandler returns the campaign image endpoint.
func NewFileHandler(h *Handler, assets *asset.Store) *FileHandler {
	return &FileHandler{h: h, assets: assets}
}

// Register adds the route to mux.
func (f *FileHandler) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/campaigns/{id}/assets/{assetId}/file", f.serve)
}

func (f *FileHandler) serve(w http.ResponseWriter, r *http.Request) {
	campaignID, assetID := r.PathValue("id"), r.PathValue("assetId")
	id, err := f.h.identify(r, campaignID)
	if errors.Is(err, errNotAllowed) {
		httpapi.NotFound(w)
		return
	}
	if err != nil {
		f.h.logger.ErrorContext(r.Context(), "authorize image", "error", err)
		httpapi.Internal(w)
		return
	}
	owner := id.dmID
	if id.role == RoleGuest {
		dmID, ok := f.h.hub.GuestAsset(campaignID, assetID)
		if !ok {
			httpapi.NotFound(w)
			return
		}
		owner = dmID
	}
	a, file, err := f.assets.Open(r.Context(), owner, assetID)
	if errors.Is(err, asset.ErrNotFound) {
		httpapi.NotFound(w)
		return
	}
	if err != nil {
		f.h.logger.ErrorContext(r.Context(), "open image", "error", err)
		httpapi.Internal(w)
		return
	}
	defer func() { _ = file.Close() }()
	asset.ServeFile(w, r, a, file)
}
