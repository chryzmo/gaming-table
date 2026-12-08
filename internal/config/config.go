// Package config loads server configuration from environment variables.
package config

import (
	"errors"
	"fmt"
	"log/slog"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
)

// Config holds process configuration. Never log it whole: LiveKit.APISecret
// is a secret (LiveKit implements slog.LogValuer with redaction).
type Config struct {
	// Addr is the TCP listen address for the HTTP server, e.g. ":8080".
	Addr string
	// DataDir holds the SQLite database and uploaded images (assets/).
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
	// TrustedProxies are the reverse proxies whose X-Forwarded-For header
	// names the real client (for throttling). Empty: trust no header.
	TrustedProxies []netip.Prefix
	// LiveKit configures voice and video. The zero value disables media.
	LiveKit LiveKit
	// MaxUploadMB bounds one uploaded image, in megabytes.
	MaxUploadMB int
	// StorageQuotaMB bounds each DM's image library, in megabytes.
	StorageQuotaMB int
}

// LiveKit is the media server configuration.
type LiveKit struct {
	// URL is the WebSocket URL browsers use, e.g. wss://livekit.example.com.
	URL string
	// APIURL is the base URL the server uses for LiveKit's API, e.g.
	// http://livekit:7880. Defaults to URL with ws(s) replaced by http(s).
	APIURL    string
	APIKey    string
	APISecret string
}

// Enabled reports whether media is configured.
func (l LiveKit) Enabled() bool { return l.URL != "" }

// LogValue redacts the secret.
func (l LiveKit) LogValue() slog.Value {
	if !l.Enabled() {
		return slog.StringValue("disabled")
	}
	return slog.GroupValue(slog.String("url", l.URL), slog.String("api_url", l.APIURL), slog.String("api_key", l.APIKey))
}

// MinLiveKitSecretBytes is LiveKit's own minimum API secret length.
const MinLiveKitSecretBytes = 32

// Defaults applied when a variable is unset or empty.
const (
	DefaultAddr      = ":8080"
	DefaultDataDir   = "data"
	DefaultLogFormat = "json"
	// DefaultMaxUploadMB fits large battle maps.
	DefaultMaxUploadMB = 20
	// DefaultStorageQuotaMB is per DM.
	DefaultStorageQuotaMB = 1024
	// Upper bounds keep a typo from disabling the limits.
	maxUploadMBLimit    = 200
	storageQuotaMBLimit = 1 << 20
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
	proxies, err := parseTrustedProxies(getenv("GT_TRUSTED_PROXIES"))
	if err != nil {
		errs = append(errs, err)
	}
	cfg.TrustedProxies = proxies
	lk, err := loadLiveKit(getenv)
	if err != nil {
		errs = append(errs, err)
	}
	cfg.LiveKit = lk
	cfg.MaxUploadMB, err = intInRange(getenv, "GT_MAX_UPLOAD_MB", DefaultMaxUploadMB, 1, maxUploadMBLimit)
	if err != nil {
		errs = append(errs, err)
	}
	cfg.StorageQuotaMB, err = intInRange(getenv, "GT_STORAGE_QUOTA_MB", DefaultStorageQuotaMB, 1, storageQuotaMBLimit)
	if err != nil {
		errs = append(errs, err)
	}
	return cfg, errors.Join(errs...)
}

// intInRange reads a whole number between lo and hi, or def when unset.
func intInRange(getenv func(string) string, key string, def, lo, hi int) (int, error) {
	v := strings.TrimSpace(getenv(key))
	if v == "" {
		return def, nil
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < lo || n > hi {
		return def, fmt.Errorf("%s: must be a whole number from %d to %d, got %q", key, lo, hi, v)
	}
	return n, nil
}

// parseTrustedProxies reads a comma-separated list of IP addresses and CIDR
// prefixes.
func parseTrustedProxies(v string) ([]netip.Prefix, error) {
	var out []netip.Prefix
	for _, item := range strings.Split(v, ",") {
		item = strings.TrimSpace(item)
		if item == "" {
			continue
		}
		if strings.Contains(item, "/") {
			p, err := netip.ParsePrefix(item)
			if err != nil {
				return nil, fmt.Errorf("GT_TRUSTED_PROXIES: %q is not an IP address or CIDR prefix", item)
			}
			out = append(out, p.Masked())
			continue
		}
		a, err := netip.ParseAddr(item)
		if err != nil {
			return nil, fmt.Errorf("GT_TRUSTED_PROXIES: %q is not an IP address or CIDR prefix", item)
		}
		a = a.Unmap()
		out = append(out, netip.PrefixFrom(a, a.BitLen()))
	}
	return out, nil
}

func loadLiveKit(getenv func(string) string) (LiveKit, error) {
	lk := LiveKit{
		URL:       strings.TrimSpace(getenv("GT_LIVEKIT_URL")),
		APIURL:    strings.TrimSpace(getenv("GT_LIVEKIT_API_URL")),
		APIKey:    strings.TrimSpace(getenv("GT_LIVEKIT_API_KEY")),
		APISecret: strings.TrimSpace(getenv("GT_LIVEKIT_API_SECRET")),
	}
	if lk == (LiveKit{}) {
		return lk, nil
	}
	var errs []error
	u, err := url.Parse(lk.URL)
	if err != nil || (u.Scheme != "ws" && u.Scheme != "wss") || u.Host == "" || (u.Path != "" && u.Path != "/") || u.RawQuery != "" {
		errs = append(errs, fmt.Errorf("GT_LIVEKIT_URL: must be a ws:// or wss:// URL without a path, got %q", lk.URL))
	}
	lk.URL = strings.TrimSuffix(lk.URL, "/")
	if lk.APIURL == "" && len(errs) == 0 {
		lk.APIURL = "http" + strings.TrimPrefix(lk.URL, "ws")
	}
	if a, err := url.Parse(lk.APIURL); err != nil || (a.Scheme != "http" && a.Scheme != "https") || a.Host == "" {
		errs = append(errs, fmt.Errorf("GT_LIVEKIT_API_URL: must be an http:// or https:// URL, got %q", lk.APIURL))
	}
	lk.APIURL = strings.TrimSuffix(lk.APIURL, "/")
	if lk.APIKey == "" {
		errs = append(errs, errors.New("GT_LIVEKIT_API_KEY: required when GT_LIVEKIT_URL is set"))
	}
	if len(lk.APISecret) < MinLiveKitSecretBytes {
		errs = append(errs, fmt.Errorf("GT_LIVEKIT_API_SECRET: required when GT_LIVEKIT_URL is set; at least %d characters", MinLiveKitSecretBytes))
	}
	if len(errs) > 0 {
		return LiveKit{}, errors.Join(errs...)
	}
	return lk, nil
}

func valueOr(v, fallback string) string {
	if v = strings.TrimSpace(v); v != "" {
		return v
	}
	return fallback
}
