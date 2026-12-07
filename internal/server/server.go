// Package server assembles the HTTP handler: REST API, and the compiled
// frontend. Application WebSockets will be mounted here in later milestones.
package server

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/netip"
	"os"
	"time"

	"github.com/chryzmo/gaming-table/internal/httpapi"
)

// Pinger reports whether a dependency (the database) is reachable.
type Pinger interface {
	PingContext(ctx context.Context) error
}

// API is a group of routes registered on the shared mux.
type API interface {
	Register(mux *http.ServeMux)
}

// Options configures the handler.
type Options struct {
	Logger *slog.Logger
	DB     Pinger
	// WebDir is the compiled frontend directory; empty disables static serving.
	WebDir string
	// APIs are registered in order. Their patterns must be more specific than
	// the /api/ catch-all.
	APIs []API
	// MediaURL is the LiveKit WebSocket URL browsers connect to, allowed by
	// the Content-Security-Policy. Empty when media is disabled.
	MediaURL string
	// TrustedProxies are reverse proxies whose X-Forwarded-For is believed.
	TrustedProxies []netip.Prefix
}

// New returns the root HTTP handler.
func New(opts Options) (http.Handler, error) {
	if opts.Logger == nil || opts.DB == nil {
		return nil, errors.New("server: Logger and DB are required")
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", healthHandler(opts.DB, opts.Logger))
	for _, api := range opts.APIs {
		api.Register(mux)
	}
	mux.HandleFunc("/api/", func(w http.ResponseWriter, _ *http.Request) {
		httpapi.WriteError(w, http.StatusNotFound, "not_found", "no such API endpoint")
	})

	if opts.WebDir != "" {
		static, err := newStaticHandler(opts.WebDir)
		if err != nil {
			return nil, err
		}
		mux.Handle("/", static)
	} else {
		mux.HandleFunc("/", func(w http.ResponseWriter, _ *http.Request) {
			http.Error(w, "frontend not configured: set GT_WEB_DIR or use the Vite dev server", http.StatusNotFound)
		})
	}

	// Reject cross-site state-changing browser requests (CSRF). Safe methods
	// (GET, HEAD, OPTIONS) are always allowed and must never change state.
	csrf := http.NewCrossOriginProtection()
	csrf.SetDenyHandler(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		httpapi.WriteError(w, http.StatusForbidden, "cross_origin", "cross-origin request rejected")
	}))

	return recoverPanics(opts.Logger, realClient(opts.TrustedProxies, accessLog(opts.Logger, securityHeaders(contentSecurityPolicy(opts.MediaURL), csrf.Handler(mux))))), nil
}

// HealthResponse is the body of GET /api/health.
type HealthResponse struct {
	Status string `json:"status"`
}

func healthHandler(db Pinger, logger *slog.Logger) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if err := db.PingContext(ctx); err != nil {
			logger.ErrorContext(ctx, "health check: database unavailable", "error", err)
			httpapi.WriteJSON(w, http.StatusServiceUnavailable, HealthResponse{Status: "unavailable"})
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, HealthResponse{Status: "ok"})
	}
}

// checkWebDir fails fast when the configured frontend directory is unusable.
func checkWebDir(dir string) error {
	info, err := os.Stat(dir)
	if err != nil {
		return fmt.Errorf("GT_WEB_DIR: %w", err)
	}
	if !info.IsDir() {
		return fmt.Errorf("GT_WEB_DIR: %s is not a directory", dir)
	}
	return nil
}
