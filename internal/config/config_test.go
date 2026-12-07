package config

import (
	"log/slog"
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
}

func TestLoadOverrides(t *testing.T) {
	cfg, err := Load(env(map[string]string{
		"GT_ADDR":          "127.0.0.1:9000",
		"GT_DATA_DIR":      "/data",
		"GT_WEB_DIR":       "/app/web",
		"GT_LOG_LEVEL":     "debug",
		"GT_LOG_FORMAT":    "TEXT",
		"GT_COOKIE_SECURE": "false",
	}))
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	want := Config{Addr: "127.0.0.1:9000", DataDir: "/data", WebDir: "/app/web", LogLevel: slog.LevelDebug, LogFormat: "text"}
	if cfg != want {
		t.Errorf("got %+v, want %+v", cfg, want)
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
