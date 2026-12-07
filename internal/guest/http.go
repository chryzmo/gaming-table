package guest

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"regexp"
	"time"

	"github.com/chryzmo/gaming-table/internal/auth"
	"github.com/chryzmo/gaming-table/internal/httpapi"
	"github.com/chryzmo/gaming-table/internal/ratelimit"
)

// Throttling for the public join endpoints, per client address.
const (
	joinWindow                 = 15 * time.Minute
	maxInvalidSecretsPerClient = 30
	identityWindow             = time.Hour
	maxNewGuestsPerClient      = 20
)

// CookieLifetime is the guest cookie lifetime (the browser maximum). It is
// renewed whenever the guest page is opened.
const CookieLifetime = 400 * 24 * time.Hour

var (
	secretPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)
	idPattern     = regexp.MustCompile(`^[a-z2-7]{26}$`)
)

// Handler serves invitation and guest APIs.
type Handler struct {
	store          *Store
	logger         *slog.Logger
	requireDM      func(http.Handler) http.Handler
	cookiePrefix   string
	cookieSecure   bool
	invalidSecrets *ratelimit.Counter
	newGuests      *ratelimit.Counter
	onRemoved      []func(campaignID, guestID string)
}

// NewHandler returns the invitation and guest API. requireDM is
// auth.Handler.RequireDM. secureCookies must match GT_COOKIE_SECURE.
func NewHandler(store *Store, logger *slog.Logger, requireDM func(http.Handler) http.Handler, secureCookies bool) *Handler {
	prefix := "gt_g_"
	if secureCookies {
		prefix = "__Host-gt_g_"
	}
	return &Handler{
		store:          store,
		logger:         logger,
		requireDM:      requireDM,
		cookiePrefix:   prefix,
		cookieSecure:   secureCookies,
		invalidSecrets: ratelimit.New(maxInvalidSecretsPerClient, joinWindow, store.now),
		newGuests:      ratelimit.New(maxNewGuestsPerClient, identityWindow, store.now),
	}
}

// OnRemoved registers fn to run after the DM removes a guest (for example, to
// disconnect the guest's live connections). Call before serving.
func (h *Handler) OnRemoved(fn func(campaignID, guestID string)) {
	h.onRemoved = append(h.onRemoved, fn)
}

// CurrentGuest returns the request browser's guest identity in campaignID, or
// ErrNoGuest. It writes no response.
func (h *Handler) CurrentGuest(r *http.Request, campaignID string) (Guest, error) {
	if !idPattern.MatchString(campaignID) {
		return Guest{}, ErrNoGuest
	}
	credential := h.credentialFor(r)(campaignID)
	if credential == "" {
		return Guest{}, ErrNoGuest
	}
	_, g, err := h.store.GuestSession(r.Context(), campaignID, credential)
	return g, err
}

// GuestExists reports whether guestID is (still) a guest of campaignID.
func (h *Handler) GuestExists(ctx context.Context, campaignID, guestID string) (bool, error) {
	return h.store.Exists(ctx, campaignID, guestID)
}

// Register adds the routes to mux.
func (h *Handler) Register(mux *http.ServeMux) {
	dm := func(pattern string, fn func(http.ResponseWriter, *http.Request, auth.Account)) {
		mux.Handle(pattern, h.requireDM(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			a, ok := auth.DMFromContext(r.Context())
			if !ok {
				httpapi.Unauthorized(w)
				return
			}
			fn(w, r, a)
		})))
	}
	dm("GET /api/campaigns/{id}/invitation", h.getInvitation)
	dm("POST /api/campaigns/{id}/invitation", h.createInvitation)
	dm("DELETE /api/campaigns/{id}/invitation", h.revokeInvitation)
	dm("GET /api/campaigns/{id}/guests", h.listGuests)
	dm("DELETE /api/campaigns/{id}/guests/{guestID}", h.removeGuest)

	mux.HandleFunc("POST /api/join/lookup", h.lookup)
	mux.HandleFunc("POST /api/join", h.join)
	mux.HandleFunc("GET /api/play/{campaignID}/session", h.session)
}

// --- DM ---

// CreateInvitationResponse is returned once, when an invitation is created.
type CreateInvitationResponse struct {
	// Secret goes in the link fragment: /join#<secret>.
	Secret     string     `json:"secret"`
	Invitation Invitation `json:"invitation"`
}

// GuestsResponse is the body of GET /api/campaigns/{id}/guests.
type GuestsResponse struct {
	Guests []Guest `json:"guests"`
}

func (h *Handler) getInvitation(w http.ResponseWriter, r *http.Request, dm auth.Account) {
	inv, err := h.store.Invitation(r.Context(), dm.ID, r.PathValue("id"))
	if err != nil {
		h.fail(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, inv)
}

func (h *Handler) createInvitation(w http.ResponseWriter, r *http.Request, dm auth.Account) {
	campaignID := r.PathValue("id")
	secret, inv, err := h.store.CreateInvitation(r.Context(), dm.ID, campaignID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	h.logger.InfoContext(r.Context(), "invitation created", "dm_id", dm.ID, "campaign_id", campaignID)
	httpapi.WriteJSON(w, http.StatusCreated, CreateInvitationResponse{Secret: secret, Invitation: inv})
}

func (h *Handler) revokeInvitation(w http.ResponseWriter, r *http.Request, dm auth.Account) {
	campaignID := r.PathValue("id")
	if err := h.store.RevokeInvitation(r.Context(), dm.ID, campaignID); err != nil {
		h.fail(w, r, err)
		return
	}
	h.logger.InfoContext(r.Context(), "invitation revoked", "dm_id", dm.ID, "campaign_id", campaignID)
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) listGuests(w http.ResponseWriter, r *http.Request, dm auth.Account) {
	gs, err := h.store.Guests(r.Context(), dm.ID, r.PathValue("id"))
	if err != nil {
		h.fail(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, GuestsResponse{Guests: gs})
}

func (h *Handler) removeGuest(w http.ResponseWriter, r *http.Request, dm auth.Account) {
	campaignID, guestID := r.PathValue("id"), r.PathValue("guestID")
	if err := h.store.RemoveGuest(r.Context(), dm.ID, campaignID, guestID); err != nil {
		h.fail(w, r, err)
		return
	}
	h.logger.InfoContext(r.Context(), "guest removed", "dm_id", dm.ID, "campaign_id", campaignID, "guest_id", guestID)
	for _, fn := range h.onRemoved {
		fn(campaignID, guestID)
	}
	w.WriteHeader(http.StatusNoContent)
}

// --- guests ---

// LookupRequest is the body of POST /api/join/lookup. The secret travels in
// the body, never in a URL, so it cannot reach access logs.
type LookupRequest struct {
	Secret string `json:"secret"`
}

// LookupResponse describes the campaign an invitation leads to.
type LookupResponse struct {
	Campaign         CampaignRef `json:"campaign"`
	InvitationActive bool        `json:"invitationActive"`
	Guest            *Guest      `json:"guest"`
}

// JoinRequest is the body of POST /api/join.
type JoinRequest struct {
	Secret      string `json:"secret"`
	DisplayName string `json:"displayName"`
}

// SessionResponse is the body of POST /api/join and
// GET /api/play/{campaignID}/session. Both fields are null when the browser
// is not a guest of the campaign.
type SessionResponse struct {
	Campaign *CampaignRef `json:"campaign"`
	Guest    *Guest       `json:"guest"`
}

func (h *Handler) credentialFor(r *http.Request) CredentialFunc {
	return func(campaignID string) string {
		c, err := r.Cookie(h.cookiePrefix + campaignID)
		if err != nil {
			return ""
		}
		return c.Value
	}
}

// checkSecret applies throttling and format validation. It writes a response
// and returns false when the request must stop.
func (h *Handler) checkSecret(w http.ResponseWriter, r *http.Request, secret string) bool {
	client := auth.ClientAddr(r)
	if blocked, wait := h.invalidSecrets.Blocked(client); blocked {
		httpapi.TooManyRequests(w, wait, "too many invalid invitation attempts; try again later")
		return false
	}
	if !secretPattern.MatchString(secret) {
		h.invalid(w, r)
		return false
	}
	return true
}

func (h *Handler) invalid(w http.ResponseWriter, r *http.Request) {
	h.invalidSecrets.Add(auth.ClientAddr(r))
	httpapi.WriteError(w, http.StatusNotFound, "invalid_invitation", "this invitation link is invalid or has been revoked")
}

func (h *Handler) lookup(w http.ResponseWriter, r *http.Request) {
	var req LookupRequest
	if !httpapi.DecodeJSON(w, r, &req) || !h.checkSecret(w, r, req.Secret) {
		return
	}
	res, err := h.store.Lookup(r.Context(), req.Secret, h.credentialFor(r))
	if errors.Is(err, ErrInvalidInvitation) {
		h.invalid(w, r)
		return
	}
	if err != nil {
		h.fail(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, LookupResponse{Campaign: res.Campaign, InvitationActive: res.Active, Guest: res.Guest})
}

func (h *Handler) join(w http.ResponseWriter, r *http.Request) {
	var req JoinRequest
	if !httpapi.DecodeJSON(w, r, &req) || !h.checkSecret(w, r, req.Secret) {
		return
	}
	client := auth.ClientAddr(r)
	if blocked, wait := h.newGuests.Blocked(client); blocked {
		httpapi.TooManyRequests(w, wait, "too many new guests from this network; try again later")
		return
	}
	res, err := h.store.Join(r.Context(), req.Secret, req.DisplayName, h.credentialFor(r))
	if errors.Is(err, ErrInvalidInvitation) {
		h.invalid(w, r)
		return
	}
	if err != nil {
		h.fail(w, r, err)
		return
	}
	status := http.StatusOK
	if res.Credential != "" {
		h.newGuests.Add(client)
		http.SetCookie(w, h.cookie(res.Campaign.ID, res.Credential))
		status = http.StatusCreated
		h.logger.InfoContext(r.Context(), "guest joined", "campaign_id", res.Campaign.ID, "guest_id", res.Guest.ID)
	}
	httpapi.WriteJSON(w, status, SessionResponse{Campaign: &res.Campaign, Guest: &res.Guest})
}

func (h *Handler) session(w http.ResponseWriter, r *http.Request) {
	campaignID := r.PathValue("campaignID")
	credential := ""
	if idPattern.MatchString(campaignID) {
		credential = h.credentialFor(r)(campaignID)
	}
	if credential == "" {
		httpapi.WriteJSON(w, http.StatusOK, SessionResponse{})
		return
	}
	c, g, err := h.store.GuestSession(r.Context(), campaignID, credential)
	if errors.Is(err, ErrNoGuest) {
		// Removed or foreign credential: clear it.
		http.SetCookie(w, h.cookie(campaignID, ""))
		httpapi.WriteJSON(w, http.StatusOK, SessionResponse{})
		return
	}
	if err != nil {
		h.fail(w, r, err)
		return
	}
	http.SetCookie(w, h.cookie(campaignID, credential)) // renew expiry
	httpapi.WriteJSON(w, http.StatusOK, SessionResponse{Campaign: &c, Guest: &g})
}

func (h *Handler) cookie(campaignID, value string) *http.Cookie {
	// Secure is configurable only so plain-HTTP local development works;
	// production (HTTPS) must keep GT_COOKIE_SECURE=true.
	c := &http.Cookie{ //nolint:gosec // G124: HttpOnly and SameSite=Strict are always set; see above
		Name:     h.cookiePrefix + campaignID,
		Value:    value,
		Path:     "/",
		MaxAge:   int(CookieLifetime.Seconds()),
		HttpOnly: true,
		Secure:   h.cookieSecure,
		SameSite: http.SameSiteStrictMode,
	}
	if value == "" {
		c.MaxAge = -1
	}
	return c
}

func (h *Handler) fail(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, ErrNotFound):
		httpapi.NotFound(w)
	case errors.Is(err, ErrInvalidName):
		httpapi.WriteError(w, http.StatusUnprocessableEntity, "invalid_name", err.Error())
	case errors.Is(err, ErrCampaignFull):
		httpapi.WriteError(w, http.StatusConflict, "campaign_full", "this campaign has no room for more players; ask your game master")
	default:
		h.logger.ErrorContext(r.Context(), "guest request failed", "error", err)
		httpapi.Internal(w)
	}
}
