// Package server assembles the HTTP handler: REST API, and the compiled
// frontend. Application WebSockets will be mounted here in later milestones.
package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"time"
)

// Pinger reports whether a dependency (the database) is reachable.
type Pinger interface {
	PingContext(ctx context.Context) error
}

// Options configures the handler.
type Options struct {
	Logger *slog.Logger
	DB     Pinger
	// WebDir is the compiled frontend directory; empty disables static serving.
	WebDir string
}

// New returns the root HTTP handler.
func New(opts Options) (http.Handler, error) {
	if opts.Logger == nil || opts.DB == nil {
		return nil, errors.New("server: Logger and DB are required")
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", healthHandler(opts.DB, opts.Logger))
	mux.HandleFunc("/api/", func(w http.ResponseWriter, _ *http.Request) {
		writeError(w, http.StatusNotFound, "not_found", "no such API endpoint")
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

	return recoverPanics(opts.Logger, accessLog(opts.Logger, securityHeaders(mux))), nil
}

// HealthResponse is the body of GET /api/health.
type HealthResponse struct {
	Status string `json:"status"`
}

func healthHandler(db Pinger, logger *slog.Logger) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		w.Header().Set("Cache-Control", "no-store")
		if err := db.PingContext(ctx); err != nil {
			logger.ErrorContext(ctx, "health check: database unavailable", "error", err)
			writeJSON(w, http.StatusServiceUnavailable, HealthResponse{Status: "unavailable"})
			return
		}
		writeJSON(w, http.StatusOK, HealthResponse{Status: "ok"})
	}
}

// ErrorResponse is the JSON error envelope used by every API endpoint.
type ErrorResponse struct {
	Error ErrorBody `json:"error"`
}

// ErrorBody carries a stable machine-readable code and a human message.
type ErrorBody struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, ErrorResponse{Error: ErrorBody{Code: code, Message: message}})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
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
