// Package config loads server configuration from environment variables.
package config

import (
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"strings"
)

// Config holds process configuration. It must never contain values that are
// unsafe to log; secrets added later need explicit redaction.
type Config struct {
	// Addr is the TCP listen address for the HTTP server, e.g. ":8080".
	Addr string
	// DataDir holds the SQLite database and, later, uploaded assets.
	DataDir string
	// WebDir is the directory containing the compiled frontend. When empty
	// the server serves only the API (the Vite dev server serves the UI).
	WebDir string
	// LogLevel is the minimum slog level.
	LogLevel slog.Level
	// LogFormat is "json" or "text".
	LogFormat string
	// CookieSecure marks cookies Secure (HTTPS only). It must be true in any
	// deployment served over HTTPS; disable only for plain-HTTP local use.
	CookieSecure bool
}

// Defaults applied when a variable is unset or empty.
const (
	DefaultAddr      = ":8080"
	DefaultDataDir   = "data"
	DefaultLogFormat = "json"
)

// Load reads configuration using getenv (normally os.Getenv).
func Load(getenv func(string) string) (Config, error) {
	cfg := Config{
		Addr:      valueOr(getenv("GT_ADDR"), DefaultAddr),
		DataDir:   valueOr(getenv("GT_DATA_DIR"), DefaultDataDir),
		WebDir:    getenv("GT_WEB_DIR"),
		LogFormat: strings.ToLower(valueOr(getenv("GT_LOG_FORMAT"), DefaultLogFormat)),
	}

	var errs []error
	secure, err := strconv.ParseBool(valueOr(getenv("GT_COOKIE_SECURE"), "true"))
	if err != nil {
		errs = append(errs, fmt.Errorf("GT_COOKIE_SECURE: must be true or false, got %q", getenv("GT_COOKIE_SECURE")))
	}
	cfg.CookieSecure = secure
	if err := cfg.LogLevel.UnmarshalText([]byte(valueOr(getenv("GT_LOG_LEVEL"), "info"))); err != nil {
		errs = append(errs, fmt.Errorf("GT_LOG_LEVEL: %w", err))
	}
	if cfg.LogFormat != "json" && cfg.LogFormat != "text" {
		errs = append(errs, fmt.Errorf("GT_LOG_FORMAT: must be \"json\" or \"text\", got %q", cfg.LogFormat))
	}
	return cfg, errors.Join(errs...)
}

func valueOr(v, fallback string) string {
	if v = strings.TrimSpace(v); v != "" {
		return v
	}
	return fallback
}
