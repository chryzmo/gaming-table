// Command gaming-table is the single server binary: it runs the HTTP server
// and hosts operator CLI commands (installation administration arrives in M1).
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/chryzmo/gaming-table/internal/asset"
	"github.com/chryzmo/gaming-table/internal/auth"
	"github.com/chryzmo/gaming-table/internal/campaign"
	"github.com/chryzmo/gaming-table/internal/config"
	"github.com/chryzmo/gaming-table/internal/guest"
	"github.com/chryzmo/gaming-table/internal/media"
	"github.com/chryzmo/gaming-table/internal/server"
	"github.com/chryzmo/gaming-table/internal/session"
	"github.com/chryzmo/gaming-table/internal/storage"
	"github.com/chryzmo/gaming-table/internal/tabletop"
)

// version is set at build time with -ldflags "-X main.version=...".
var version = "dev"

const usage = `Usage: gaming-table <command>

Commands:
  serve        Run the HTTP server
  dm           Manage DM accounts (run "gaming-table dm help")
  healthcheck  Exit 0 if the local server reports healthy (for container health checks)
  version      Print the version

Configuration is read from environment variables; see .env.example.
`

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	code := run(ctx, os.Args[1:], os.Getenv, cliIO{stdin: os.Stdin, stdout: os.Stdout, stderr: os.Stderr})
	stop()
	os.Exit(code)
}

func run(ctx context.Context, args []string, getenv func(string) string, cio cliIO) int {
	stdout, stderr := cio.stdout, cio.stderr
	if len(args) == 0 {
		_, _ = fmt.Fprint(stderr, usage)
		return 2
	}
	switch args[0] {
	case "version", "--version":
		_, _ = fmt.Fprintln(stdout, version)
		return 0
	case "help", "-h", "--help":
		_, _ = fmt.Fprint(stdout, usage)
		return 0
	}

	cfg, err := config.Load(getenv)
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "invalid configuration: %v\n", err)
		return 2
	}
	switch args[0] {
	case "serve":
		logger := newLogger(cfg, stdout)
		if err := serve(ctx, cfg, logger, nil); err != nil {
			logger.Error("server stopped with error", "error", err)
			return 1
		}
		return 0
	case "dm":
		return runDM(ctx, cfg, args[1:], cio)
	case "healthcheck":
		if err := healthcheck(ctx, cfg.Addr); err != nil {
			_, _ = fmt.Fprintf(stderr, "unhealthy: %v\n", err)
			return 1
		}
		return 0
	default:
		_, _ = fmt.Fprintf(stderr, "unknown command %q\n\n%s", args[0], usage)
		return 2
	}
}

func newLogger(cfg config.Config, w io.Writer) *slog.Logger {
	opts := &slog.HandlerOptions{Level: cfg.LogLevel}
	if cfg.LogFormat == "text" {
		return slog.New(slog.NewTextHandler(w, opts))
	}
	return slog.New(slog.NewJSONHandler(w, opts))
}

// serve runs until ctx is cancelled, then shuts down gracefully. If ready is
// non-nil it receives the bound listener address once the server accepts
// connections.
func serve(ctx context.Context, cfg config.Config, logger *slog.Logger, ready chan<- net.Addr) error {
	db, err := storage.Open(ctx, cfg.DataDir)
	if err != nil {
		return fmt.Errorf("storage: %w", err)
	}
	defer func() { _ = db.Close() }()

	authStore := auth.NewStore(db)
	if err := authStore.DeleteExpiredSessions(ctx); err != nil {
		return fmt.Errorf("delete expired sessions: %w", err)
	}
	authAPI := auth.NewHandler(authStore, logger, cfg.CookieSecure)
	campaignStore := campaign.NewStore(db)
	campaignAPI := campaign.NewHandler(campaignStore, logger, authAPI.RequireDM)
	assetStore, err := asset.NewStore(db, filepath.Join(cfg.DataDir, "assets"), asset.Limits{
		MaxUploadBytes: int64(cfg.MaxUploadMB) << 20,
		QuotaBytes:     int64(cfg.StorageQuotaMB) << 20,
	})
	if err != nil {
		return fmt.Errorf("assets: %w", err)
	}
	assetAPI := asset.NewHandler(assetStore, logger, authAPI.RequireDM)
	guestAPI := guest.NewHandler(guest.NewStore(db), logger, authAPI.RequireDM, cfg.CookieSecure)
	hub := session.NewHub(logger)
	liveAPI := session.NewHandler(hub, logger, authAPI, campaignStore, guestAPI)
	sceneStore := tabletop.NewStore(db)
	sceneAPI := tabletop.NewHandler(sceneStore, logger, authAPI.RequireDM)
	liveAPI.UseScenes(sceneStore)
	hub.UseAssets(assetStore)
	assetAPI.OnDeleted(hub.AssetDeleted)
	sceneAPI.OnDeleted(hub.SceneDeleted)
	sceneAPI.OnChanged(hub.SceneUpdated)
	var lk *media.Client
	mediaURL := ""
	if cfg.LiveKit.Enabled() {
		lk = media.New(cfg.LiveKit.URL, cfg.LiveKit.APIURL, cfg.LiveKit.APIKey, cfg.LiveKit.APISecret)
		hub.UseMedia(lk)
		mediaURL = cfg.LiveKit.URL
		go hub.CleanupStaleMediaRooms(ctx)
	}
	campaignAPI.OnDeleted(hub.CampaignDeleted)
	guestAPI.OnRemoved(hub.GuestRemoved)
	handler, err := server.New(server.Options{
		Logger: logger,
		DB:     db,
		WebDir: cfg.WebDir,
		APIs: []server.API{
			authAPI,
			campaignAPI,
			assetAPI,
			sceneAPI,
			session.NewFileHandler(liveAPI, assetStore),
			guestAPI,
			liveAPI,
			session.NewMediaHandler(liveAPI, lk),
		},
		MediaURL:       mediaURL,
		TrustedProxies: cfg.TrustedProxies,
	})
	if err != nil {
		return err
	}
	srv := &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    64 << 10,
		ErrorLog:          slog.NewLogLogger(logger.Handler(), slog.LevelWarn),
		BaseContext:       func(net.Listener) context.Context { return ctx },
	}
	ln, err := (&net.ListenConfig{}).Listen(ctx, "tcp", cfg.Addr)
	if err != nil {
		return fmt.Errorf("listen: %w", err)
	}
	logger.Info("server listening", "addr", ln.Addr().String(), "version", version,
		"data_dir", cfg.DataDir, "web_dir", cfg.WebDir, "cookie_secure", cfg.CookieSecure, "livekit", cfg.LiveKit)
	if !cfg.LiveKit.Enabled() {
		logger.Warn("LiveKit is not configured (GT_LIVEKIT_URL): voice and video are disabled")
	}
	if !cfg.CookieSecure {
		logger.Warn("GT_COOKIE_SECURE=false: cookies are sent over plain HTTP; use only for local development")
	}
	if ready != nil {
		ready <- ln.Addr()
	}

	errCh := make(chan error, 1)
	go func() { errCh <- srv.Serve(ln) }()

	select {
	case err := <-errCh:
		return fmt.Errorf("serve: %w", err)
	case <-ctx.Done():
	}
	logger.Info("shutting down")
	shutdownCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
	defer cancel()
	// Live connections are hijacked, so srv.Shutdown does not wait for them:
	// close them (clients reconnect after the restart) before the database.
	shutdownErr := srv.Shutdown(shutdownCtx)
	hub.Shutdown(shutdownCtx)
	if shutdownErr != nil {
		return fmt.Errorf("shutdown: %w", shutdownErr)
	}
	if err := <-errCh; err != nil && !errors.Is(err, http.ErrServerClosed) {
		return fmt.Errorf("serve: %w", err)
	}
	return nil
}

// healthURL maps the listen address to a loopback URL for the health check.
func healthURL(addr string) (string, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return "", fmt.Errorf("GT_ADDR %q: %w", addr, err)
	}
	if ip := net.ParseIP(host); host == "" || (ip != nil && ip.IsUnspecified()) {
		host = "127.0.0.1"
	}
	return "http://" + net.JoinHostPort(host, port) + "/api/health", nil
}

func healthcheck(ctx context.Context, addr string) error {
	url, err := healthURL(addr)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("%s returned %s", url, resp.Status)
	}
	return nil
}
