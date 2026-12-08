package config

import (
	"log/slog"
	"net/netip"
	"reflect"
	"strings"
	"testing"
)

func env(m map[string]string) func(string) string {
	return func(k string) string { return m[k] }
}

func TestLoadDefaults(t *testing.T) {
	cfg, err := Load(env(nil))
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.Addr != DefaultAddr || cfg.DataDir != DefaultDataDir || cfg.WebDir != "" {
		t.Errorf("unexpected defaults: %+v", cfg)
	}
	if cfg.LogLevel != slog.LevelInfo || cfg.LogFormat != "json" || !cfg.CookieSecure {
		t.Errorf("unexpected log defaults: %+v", cfg)
	}
	if cfg.MaxUploadMB != DefaultMaxUploadMB || cfg.StorageQuotaMB != DefaultStorageQuotaMB {
		t.Errorf("unexpected upload defaults: %+v", cfg)
	}
}

func TestLoadRejectsBadUploadLimits(t *testing.T) {
	for _, kv := range [][2]string{
		{"GT_MAX_UPLOAD_MB", "0"}, {"GT_MAX_UPLOAD_MB", "201"}, {"GT_MAX_UPLOAD_MB", "20MB"},
		{"GT_STORAGE_QUOTA_MB", "-1"}, {"GT_STORAGE_QUOTA_MB", "lots"},
	} {
		_, err := Load(env(map[string]string{kv[0]: kv[1]}))
		if err == nil || !strings.Contains(err.Error(), kv[0]) {
			t.Errorf("%s=%s: %v", kv[0], kv[1], err)
		}
	}
}

func TestLoadOverrides(t *testing.T) {
	cfg, err := Load(env(map[string]string{
		"GT_ADDR":             "127.0.0.1:9000",
		"GT_DATA_DIR":         "/data",
		"GT_WEB_DIR":          "/app/web",
		"GT_LOG_LEVEL":        "debug",
		"GT_LOG_FORMAT":       "TEXT",
		"GT_COOKIE_SECURE":    "false",
		"GT_MAX_UPLOAD_MB":    "50",
		"GT_STORAGE_QUOTA_MB": "4096",
	}))
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	want := Config{Addr: "127.0.0.1:9000", DataDir: "/data", WebDir: "/app/web", LogLevel: slog.LevelDebug, LogFormat: "text",
		MaxUploadMB: 50, StorageQuotaMB: 4096}
	if !reflect.DeepEqual(cfg, want) {
		t.Errorf("got %+v, want %+v", cfg, want)
	}
}

func TestLoadTrustedProxies(t *testing.T) {
	cfg, err := Load(env(map[string]string{"GT_TRUSTED_PROXIES": " 10.89.0.10, 172.16.5.9/12,,::ffff:192.0.2.1, fd00::/8 "}))
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	want := []netip.Prefix{
		netip.MustParsePrefix("10.89.0.10/32"),
		netip.MustParsePrefix("172.16.0.0/12"),
		netip.MustParsePrefix("192.0.2.1/32"),
		netip.MustParsePrefix("fd00::/8"),
	}
	if !reflect.DeepEqual(cfg.TrustedProxies, want) {
		t.Errorf("got %v, want %v", cfg.TrustedProxies, want)
	}
	for _, bad := range []string{"caddy", "10.0.0.0/33", "10.0.0.1:80"} {
		if _, err := Load(env(map[string]string{"GT_TRUSTED_PROXIES": bad})); err == nil || !strings.Contains(err.Error(), "GT_TRUSTED_PROXIES") {
			t.Errorf("%q: expected GT_TRUSTED_PROXIES error, got %v", bad, err)
		}
	}
}

func TestLoadRejectsInvalidValues(t *testing.T) {
	for name, vars := range map[string]map[string]string{
		"level":  {"GT_LOG_LEVEL": "loud"},
		"format": {"GT_LOG_FORMAT": "xml"},
		"cookie": {"GT_COOKIE_SECURE": "maybe"},
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := Load(env(vars)); err == nil {
				t.Fatal("expected error")
			}
		})
	}
}

func TestLoadLiveKit(t *testing.T) {
	secret := strings.Repeat("not-a-real-secret-", 2)
	cfg, err := Load(env(map[string]string{
		"GT_LIVEKIT_URL":        "wss://livekit.example.com/",
		"GT_LIVEKIT_API_KEY":    "key",
		"GT_LIVEKIT_API_SECRET": secret,
	}))
	if err != nil {
		t.Fatal(err)
	}
	want := LiveKit{URL: "wss://livekit.example.com", APIURL: "https://livekit.example.com", APIKey: "key", APISecret: secret}
	if cfg.LiveKit != want || !cfg.LiveKit.Enabled() {
		t.Fatalf("got %+v", cfg.LiveKit)
	}
	cfg, err = Load(env(map[string]string{
		"GT_LIVEKIT_URL": "ws://localhost:7880", "GT_LIVEKIT_API_URL": "http://livekit:7880",
		"GT_LIVEKIT_API_KEY": "key", "GT_LIVEKIT_API_SECRET": secret,
	}))
	if err != nil || cfg.LiveKit.APIURL != "http://livekit:7880" {
		t.Fatalf("api url override: %+v %v", cfg.LiveKit, err)
	}
	if v := cfg.LiveKit.LogValue().String(); strings.Contains(v, secret) {
		t.Fatalf("secret in log value: %s", v)
	}
	if cfg, _ := Load(env(nil)); cfg.LiveKit.Enabled() {
		t.Fatal("media enabled without configuration")
	}
}

func TestLoadLiveKitRejectsPartialOrInvalid(t *testing.T) {
	secret := strings.Repeat("not-a-real-secret-", 2)
	for name, vars := range map[string]map[string]string{
		"url only":     {"GT_LIVEKIT_URL": "wss://lk.example.com"},
		"secret only":  {"GT_LIVEKIT_API_SECRET": secret},
		"short secret": {"GT_LIVEKIT_URL": "wss://lk.example.com", "GT_LIVEKIT_API_KEY": "k", "GT_LIVEKIT_API_SECRET": "short"},
		"https url":    {"GT_LIVEKIT_URL": "https://lk.example.com", "GT_LIVEKIT_API_KEY": "k", "GT_LIVEKIT_API_SECRET": secret},
		"with path":    {"GT_LIVEKIT_URL": "wss://lk.example.com/rtc", "GT_LIVEKIT_API_KEY": "k", "GT_LIVEKIT_API_SECRET": secret},
		"bad api url":  {"GT_LIVEKIT_URL": "wss://lk.example.com", "GT_LIVEKIT_API_URL": "ftp://x", "GT_LIVEKIT_API_KEY": "k", "GT_LIVEKIT_API_SECRET": secret},
	} {
		t.Run(name, func(t *testing.T) {
			_, err := Load(env(vars))
			if err == nil {
				t.Fatal("expected error")
			}
			if strings.Contains(err.Error(), secret) {
				t.Fatal("error message contains the secret")
			}
		})
	}
}
