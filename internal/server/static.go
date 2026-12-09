package server

import (
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path"
	"strings"
)

// staticHandler serves the compiled single-page application. Requests for
// unknown extension-less paths receive index.html so client-side routes work;
// unknown files return 404. Files are read through os.Root, which confines
// access to the web directory even if a path or symlink tries to escape it.
type staticHandler struct {
	fsys fs.FS
}

func newStaticHandler(dir string) (*staticHandler, error) {
	if err := checkWebDir(dir); err != nil {
		return nil, err
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, fmt.Errorf("GT_WEB_DIR: %w", err)
	}
	h := &staticHandler{fsys: root.FS()}
	if _, err := fs.Stat(h.fsys, "index.html"); err != nil {
		_ = root.Close()
		return nil, fmt.Errorf("GT_WEB_DIR: %s has no index.html (run the frontend build): %w", dir, err)
	}
	return h, nil
}

func (h *staticHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, http.StatusText(http.StatusMethodNotAllowed), http.StatusMethodNotAllowed)
		return
	}
	name := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
	if name == "" || name == "index.html" {
		h.serveIndex(w, r)
		return
	}

	info, err := fs.Stat(h.fsys, name)
	switch {
	case err == nil && info.Mode().IsRegular():
		if strings.HasPrefix(name, "assets/") {
			// Vite emits content-hashed file names under assets/.
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		} else {
			w.Header().Set("Cache-Control", "no-cache")
		}
		http.ServeFileFS(w, r, h.fsys, name) //nolint:gosec // G703: fsys is an os.Root, which confines access to the web directory
	case (err == nil || errors.Is(err, fs.ErrNotExist)) && path.Ext(name) == "":
		// Client-side route (or a directory): hand over to the SPA.
		h.serveIndex(w, r)
	default:
		http.NotFound(w, r)
	}
}

func (h *staticHandler) serveIndex(w http.ResponseWriter, r *http.Request) {
	body, err := fs.ReadFile(h.fsys, "index.html")
	if err != nil {
		http.Error(w, "frontend unavailable", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = w.Write(body)
	}
}
