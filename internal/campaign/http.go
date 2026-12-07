package campaign

import (
	"errors"
	"log/slog"
	"net/http"

	"github.com/chryzmo/gaming-table/internal/auth"
	"github.com/chryzmo/gaming-table/internal/httpapi"
)

// Handler serves the campaign API. Every route requires a signed-in DM.
type Handler struct {
	store     *Store
	logger    *slog.Logger
	requireDM func(http.Handler) http.Handler
	onDeleted []func(campaignID string)
}

// NewHandler returns the campaign API. requireDM must reject requests without
// a valid DM session and place the account in the context (auth.RequireDM).
func NewHandler(store *Store, logger *slog.Logger, requireDM func(http.Handler) http.Handler) *Handler {
	return &Handler{store: store, logger: logger, requireDM: requireDM}
}

// OnDeleted registers fn to run after a campaign is deleted (for example, to
// disconnect its live session). Call before serving.
func (h *Handler) OnDeleted(fn func(campaignID string)) {
	h.onDeleted = append(h.onDeleted, fn)
}

// Register adds the campaign routes to mux.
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
	route("GET /api/campaigns", h.list)
	route("POST /api/campaigns", h.create)
	route("GET /api/campaigns/{id}", h.get)
	route("PATCH /api/campaigns/{id}", h.rename)
	route("DELETE /api/campaigns/{id}", h.delete)
}

// ListResponse is the body of GET /api/campaigns.
type ListResponse struct {
	Campaigns []Campaign `json:"campaigns"`
}

// NameRequest is the body of POST /api/campaigns and PATCH /api/campaigns/{id}.
type NameRequest struct {
	Name string `json:"name"`
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request, dm auth.Account) {
	cs, err := h.store.List(r.Context(), dm.ID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, ListResponse{Campaigns: cs})
}

func (h *Handler) get(w http.ResponseWriter, r *http.Request, dm auth.Account) {
	c, err := h.store.Get(r.Context(), dm.ID, r.PathValue("id"))
	if err != nil {
		h.fail(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, c)
}

func (h *Handler) create(w http.ResponseWriter, r *http.Request, dm auth.Account) {
	var req NameRequest
	if !httpapi.DecodeJSON(w, r, &req) {
		return
	}
	c, err := h.store.Create(r.Context(), dm.ID, req.Name)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	h.logger.InfoContext(r.Context(), "campaign created", "dm_id", dm.ID, "campaign_id", c.ID)
	httpapi.WriteJSON(w, http.StatusCreated, c)
}

func (h *Handler) rename(w http.ResponseWriter, r *http.Request, dm auth.Account) {
	var req NameRequest
	if !httpapi.DecodeJSON(w, r, &req) {
		return
	}
	c, err := h.store.Rename(r.Context(), dm.ID, r.PathValue("id"), req.Name)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, c)
}

func (h *Handler) delete(w http.ResponseWriter, r *http.Request, dm auth.Account) {
	id := r.PathValue("id")
	if err := h.store.Delete(r.Context(), dm.ID, id); err != nil {
		h.fail(w, r, err)
		return
	}
	h.logger.InfoContext(r.Context(), "campaign deleted", "dm_id", dm.ID, "campaign_id", id)
	for _, fn := range h.onDeleted {
		fn(id)
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) fail(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, ErrNotFound):
		httpapi.NotFound(w)
	case errors.Is(err, ErrInvalidName):
		httpapi.WriteError(w, http.StatusUnprocessableEntity, "invalid_name", err.Error())
	case errors.Is(err, ErrLimitReached):
		httpapi.WriteError(w, http.StatusConflict, "limit_reached", err.Error())
	default:
		h.logger.ErrorContext(r.Context(), "campaign request failed", "error", err)
		httpapi.Internal(w)
	}
}
