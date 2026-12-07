package auth

import (
	"context"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"time"

	"github.com/chryzmo/gaming-table/internal/httpapi"
	"github.com/chryzmo/gaming-table/internal/ratelimit"
)

// Sign-in throttling: failures per username and per client address within
// loginWindow. Behind a reverse proxy every client shares the proxy address,
// so the per-address limit is deliberately higher.
const (
	loginWindow          = 15 * time.Minute
	maxFailuresPerUser   = 10
	maxFailuresPerClient = 30
)

// Handler serves the DM authentication API.
type Handler struct {
	store        *Store
	logger       *slog.Logger
	cookieName   string
	cookieSecure bool
	byUser       *ratelimit.Counter
	byClient     *ratelimit.Counter
}

// NewHandler returns the authentication API. When secureCookies is true the
// session cookie uses the Secure attribute and the __Host- prefix; it must be
// true whenever the site is served over HTTPS.
func NewHandler(store *Store, logger *slog.Logger, secureCookies bool) *Handler {
	name := "gt_dm"
	if secureCookies {
		name = "__Host-gt_dm"
	}
	return &Handler{
		store:        store,
		logger:       logger,
		cookieName:   name,
		cookieSecure: secureCookies,
		byUser:       ratelimit.New(maxFailuresPerUser, loginWindow, store.now),
		byClient:     ratelimit.New(maxFailuresPerClient, loginWindow, store.now),
	}
}

// Register adds the authentication routes to mux.
func (h *Handler) Register(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/auth/login", h.login)
	mux.HandleFunc("POST /api/auth/logout", h.logout)
	mux.HandleFunc("GET /api/auth/session", h.session)
}

// SessionResponse is the body of GET /api/auth/session. DM is null when the
// browser is not signed in; asking is not an error.
type SessionResponse struct {
	DM *Account `json:"dm"`
}

func (h *Handler) session(w http.ResponseWriter, r *http.Request) {
	a, err := h.CurrentDM(r)
	if errors.Is(err, ErrNoSession) {
		httpapi.WriteJSON(w, http.StatusOK, SessionResponse{})
		return
	}
	if err != nil {
		h.logger.ErrorContext(r.Context(), "load dm session", "error", err)
		httpapi.Internal(w)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, SessionResponse{DM: &a})
}

// CurrentDM returns the DM signed in on the request's browser, or
// ErrNoSession. Unlike RequireDM it writes no response.
func (h *Handler) CurrentDM(r *http.Request) (Account, error) {
	c, err := r.Cookie(h.cookieName)
	if err != nil {
		return Account{}, ErrNoSession
	}
	return h.store.SessionAccount(r.Context(), c.Value)
}

// LoginRequest is the body of POST /api/auth/login.
type LoginRequest struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

func (h *Handler) login(w http.ResponseWriter, r *http.Request) {
	var req LoginRequest
	if !httpapi.DecodeJSON(w, r, &req) {
		return
	}
	userKey := "u:" + req.Username
	if u, err := NormalizeUsername(req.Username); err == nil {
		userKey = "u:" + u
	}
	clientKey := "c:" + ClientAddr(r)
	for _, l := range []struct {
		lim *ratelimit.Counter
		key string
	}{{h.byUser, userKey}, {h.byClient, clientKey}} {
		if blocked, wait := l.lim.Blocked(l.key); blocked {
			httpapi.TooManyRequests(w, wait, "too many failed sign-in attempts; try again later")
			return
		}
	}

	account, err := h.store.Authenticate(r.Context(), req.Username, req.Password)
	if errors.Is(err, ErrInvalidCredentials) {
		h.byUser.Add(userKey)
		h.byClient.Add(clientKey)
		// The username is not logged: users sometimes type a password into it.
		h.logger.WarnContext(r.Context(), "dm sign-in failed", "client", ClientAddr(r))
		httpapi.WriteError(w, http.StatusUnauthorized, "invalid_credentials", "invalid username or password")
		return
	}
	if err != nil {
		h.logger.ErrorContext(r.Context(), "dm sign-in error", "error", err)
		httpapi.Internal(w)
		return
	}
	secret, expires, err := h.store.CreateSession(r.Context(), account.ID)
	if err != nil {
		h.logger.ErrorContext(r.Context(), "create dm session", "error", err)
		httpapi.Internal(w)
		return
	}
	h.byUser.Reset(userKey)
	http.SetCookie(w, h.cookie(secret, expires))
	h.logger.InfoContext(r.Context(), "dm signed in", "dm_id", account.ID)
	httpapi.WriteJSON(w, http.StatusOK, account)
}

func (h *Handler) logout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie(h.cookieName); err == nil {
		if err := h.store.DeleteSession(r.Context(), c.Value); err != nil {
			h.logger.ErrorContext(r.Context(), "delete dm session", "error", err)
			httpapi.Internal(w)
			return
		}
	}
	http.SetCookie(w, h.cookie("", time.Unix(0, 0)))
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) cookie(value string, expires time.Time) *http.Cookie {
	// Secure is configurable only so plain-HTTP local development works;
	// production (HTTPS) must keep GT_COOKIE_SECURE=true.
	c := &http.Cookie{ //nolint:gosec // G124: HttpOnly and SameSite=Strict are always set; see above
		Name:     h.cookieName,
		Value:    value,
		Path:     "/",
		Expires:  expires,
		HttpOnly: true,
		Secure:   h.cookieSecure,
		SameSite: http.SameSiteStrictMode,
	}
	if value == "" {
		c.MaxAge = -1
	}
	return c
}

type dmContextKey struct{}

// DMFromContext returns the signed-in DM placed in the context by RequireDM.
func DMFromContext(ctx context.Context) (Account, bool) {
	a, ok := ctx.Value(dmContextKey{}).(Account)
	return a, ok
}

// RequireDM rejects requests without a valid DM session with 401 and
// otherwise makes the account available through DMFromContext. The session is
// re-validated against the database on every request, so disabling an
// account or resetting its password takes effect immediately.
func (h *Handler) RequireDM(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		a, err := h.CurrentDM(r)
		if errors.Is(err, ErrNoSession) {
			httpapi.Unauthorized(w)
			return
		}
		if err != nil {
			h.logger.ErrorContext(r.Context(), "load dm session", "error", err)
			httpapi.Internal(w)
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), dmContextKey{}, a)))
	})
}

// ClientAddr is the client address used for throttling: the TCP peer, or the
// client named by a trusted reverse proxy (GT_TRUSTED_PROXIES; see
// server.realClient, which rewrites RemoteAddr).
func ClientAddr(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}
