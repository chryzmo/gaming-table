package asset

import (
	"bytes"
	"encoding/json"
	"fmt"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/chryzmo/gaming-table/internal/auth"
	"github.com/chryzmo/gaming-table/internal/httpapi"
	"github.com/chryzmo/gaming-table/internal/storage"
)

const password = "correct horse battery"

type fixture struct {
	store        *Store
	auth         *auth.Store
	mux          *http.ServeMux
	dir          string
	aliceC, bobC *http.Cookie
}

func newFixture(t *testing.T, limits Limits) *fixture {
	t.Helper()
	data := t.TempDir()
	db, err := storage.Open(t.Context(), data)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	dir := filepath.Join(data, "assets")
	store, err := NewStore(db, dir, limits)
	if err != nil {
		t.Fatal(err)
	}
	f := &fixture{store: store, auth: auth.NewStore(db), mux: http.NewServeMux(), dir: dir}
	logger := slog.New(slog.DiscardHandler)
	authH := auth.NewHandler(f.auth, logger, true)
	authH.Register(f.mux)
	NewHandler(store, logger, authH.RequireDM).Register(f.mux)
	f.aliceC = f.signIn(t, "alice")
	f.bobC = f.signIn(t, "bob")
	return f
}

var roomy = Limits{MaxUploadBytes: 1 << 20, QuotaBytes: 10 << 20}

func (f *fixture) signIn(t *testing.T, username string) *http.Cookie {
	t.Helper()
	if _, err := f.auth.CreateAccount(t.Context(), username, password); err != nil {
		t.Fatal(err)
	}
	rec := f.do(httptest.NewRequest("POST", "/api/auth/login",
		strings.NewReader(`{"username":"`+username+`","password":"`+password+`"}`)), nil, "application/json")
	if rec.Code != 200 {
		t.Fatalf("login %s: %d", username, rec.Code)
	}
	return rec.Result().Cookies()[0]
}

func (f *fixture) do(req *http.Request, c *http.Cookie, contentType string) *httptest.ResponseRecorder {
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	if c != nil {
		req.AddCookie(c)
	}
	rec := httptest.NewRecorder()
	f.mux.ServeHTTP(rec, req)
	return rec
}

func (f *fixture) get(path string, c *http.Cookie) *httptest.ResponseRecorder {
	return f.do(httptest.NewRequest("GET", path, nil), c, "")
}

func (f *fixture) json(method, path, body string, c *http.Cookie) *httptest.ResponseRecorder {
	return f.do(httptest.NewRequest(method, path, strings.NewReader(body)), c, "application/json")
}

// upload posts a multipart form; fields are written in order, "file" last.
func (f *fixture) upload(t *testing.T, c *http.Cookie, filename string, data []byte, fields map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	for k, v := range fields {
		_ = mw.WriteField(k, v)
	}
	if data != nil {
		fw, err := mw.CreateFormFile("file", filename)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = fw.Write(data)
	}
	_ = mw.Close()
	return f.do(httptest.NewRequest("POST", "/api/assets", &body), c, mw.FormDataContentType())
}

func decode[T any](t *testing.T, rec *httptest.ResponseRecorder) T {
	t.Helper()
	var v T
	if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil {
		t.Fatalf("decode %q: %v", rec.Body.String(), err)
	}
	return v
}

func errCode(rec *httptest.ResponseRecorder) string {
	var e httpapi.ErrorResponse
	_ = json.Unmarshal(rec.Body.Bytes(), &e)
	return e.Error.Code
}

func TestNameFromFilename(t *testing.T) {
	for in, want := range map[string]string{
		"The Old Mill.png":            "The Old Mill",
		`C:\maps\crypt.final.jpg`:     "crypt.final",
		"../../etc/passwd":            "passwd",
		"":                            "Untitled",
		".png":                        "Untitled",
		"tab\there.webp":              "tabhere",
		strings.Repeat("é", 100):      strings.Repeat("é", MaxNameChars),
		"  spaced  .png":              "spaced",
		"/":                           "Untitled",
		"bad\xff.png":                 "bad",
		"dragon 🐉 lair.webp":          "dragon 🐉 lair",
		"x." + strings.Repeat("y", 3): "x",
	} {
		if got := NameFromFilename(in); got != want {
			t.Errorf("NameFromFilename(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestUploadListAndServe(t *testing.T) {
	f := newFixture(t, roomy)
	rec := f.upload(t, f.aliceC, "The Old Mill.png", pngOf(t, 64, 48), map[string]string{"kind": "map"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("upload: %d %s", rec.Code, rec.Body)
	}
	a := decode[Asset](t, rec)
	if a.Name != "The Old Mill" || a.Kind != "map" || a.MIME != "image/png" || a.Width != 64 || a.Height != 48 || a.Bytes == 0 {
		t.Fatalf("asset: %+v", a)
	}

	list := decode[ListResponse](t, f.get("/api/assets", f.aliceC))
	if len(list.Assets) != 1 || list.Assets[0].ID != a.ID || list.Usage.Bytes != a.Bytes || list.Usage.Count != 1 ||
		list.Usage.QuotaBytes != roomy.QuotaBytes || list.MaxUploadBytes != roomy.MaxUploadBytes || list.MaxDimension != MaxDimension {
		t.Fatalf("list: %+v", list)
	}

	file := f.get("/api/assets/"+a.ID+"/file", f.aliceC)
	if file.Code != 200 {
		t.Fatalf("file: %d", file.Code)
	}
	h := file.Header()
	if h.Get("Content-Type") != "image/png" || h.Get("Cache-Control") != "private, no-cache" ||
		!strings.Contains(h.Get("Content-Security-Policy"), "sandbox") || h.Get("ETag") == "" {
		t.Fatalf("headers: %v", h)
	}
	if _, err := Process(file.Body.Bytes()); err != nil || int64(file.Body.Len()) != a.Bytes {
		t.Fatalf("served %d bytes, %v", file.Body.Len(), err)
	}
	// Revalidation is cheap.
	req := httptest.NewRequest("GET", "/api/assets/"+a.ID+"/file", nil)
	req.Header.Set("If-None-Match", h.Get("ETag"))
	if rec := f.do(req, f.aliceC, ""); rec.Code != http.StatusNotModified {
		t.Fatalf("revalidate: %d", rec.Code)
	}

	// A chosen name wins over the file name.
	rec = f.upload(t, f.aliceC, "x.png", pngOf(t, 4, 4), map[string]string{"kind": "token", "name": "  Wolf  "})
	if b := decode[Asset](t, rec); rec.Code != 201 || b.Name != "Wolf" || b.Kind != "token" {
		t.Fatalf("named upload: %d %+v", rec.Code, b)
	}
}

func TestAssetsArePrivateToTheirDM(t *testing.T) {
	f := newFixture(t, roomy)
	a := decode[Asset](t, f.upload(t, f.aliceC, "secret.png", pngOf(t, 8, 8), map[string]string{"kind": "map"}))
	base := "/api/assets/" + a.ID

	for _, c := range []*http.Cookie{nil, f.bobC} {
		want := http.StatusNotFound
		if c == nil {
			want = http.StatusUnauthorized
		}
		for _, rec := range []*httptest.ResponseRecorder{
			f.get(base, c),
			f.get(base+"/file", c),
			f.json("PATCH", base, `{"kind":"map","name":"mine now"}`, c),
			f.do(httptest.NewRequest("DELETE", base, nil), c, ""),
		} {
			if rec.Code != want {
				t.Errorf("cookie %v: got %d, want %d", c != nil, rec.Code, want)
			}
		}
	}
	if list := decode[ListResponse](t, f.get("/api/assets", f.bobC)); len(list.Assets) != 0 || list.Usage.Bytes != 0 {
		t.Fatalf("bob sees %+v", list)
	}
	if rec := f.upload(t, nil, "a.png", pngOf(t, 2, 2), map[string]string{"kind": "map"}); rec.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous upload: %d", rec.Code)
	}
	// Alice's asset is untouched.
	if got := decode[Asset](t, f.get(base, f.aliceC)); got.Name != "secret" {
		t.Fatalf("asset changed: %+v", got)
	}
	// Guessed and malformed IDs are simply not found.
	for _, id := range []string{"aaaaaaaaaaaaaaaaaaaaaaaaaa", "..%2f..%2fdatabase", "%2e%2e"} {
		if rec := f.get("/api/assets/"+id+"/file", f.aliceC); rec.Code != http.StatusNotFound {
			t.Errorf("%s: %d", id, rec.Code)
		}
	}
}

func TestUploadValidation(t *testing.T) {
	f := newFixture(t, Limits{MaxUploadBytes: 2000, QuotaBytes: 1 << 20})
	svg := []byte(`<svg xmlns="http://www.w3.org/2000/svg"/>`)
	noise := bytes.Repeat([]byte{0x89}, 3000)
	cases := []struct {
		name   string
		rec    *httptest.ResponseRecorder
		status int
		code   string
	}{
		{"svg", f.upload(t, f.aliceC, "a.png", svg, map[string]string{"kind": "map"}), 415, "unsupported_image"},
		{"bad kind", f.upload(t, f.aliceC, "a.png", pngOf(t, 2, 2), map[string]string{"kind": "monster"}), 422, "invalid_kind"},
		{"no kind", f.upload(t, f.aliceC, "a.png", pngOf(t, 2, 2), nil), 422, "invalid_kind"},
		{"bad name", f.upload(t, f.aliceC, "a.png", pngOf(t, 2, 2), map[string]string{"kind": "map", "name": "a\x00b"}), 422, "invalid_name"},
		{"no file", f.upload(t, f.aliceC, "", nil, map[string]string{"kind": "map"}), 400, "invalid_request"},
		{"too big", f.upload(t, f.aliceC, "a.png", noise, map[string]string{"kind": "map"}), 413, "file_too_large"},
		{"corrupt", f.upload(t, f.aliceC, "a.png", pngOf(t, 8, 8)[:50], map[string]string{"kind": "map"}), 422, "invalid_image"},
		{"json", f.json("POST", "/api/assets", `{"kind":"map"}`, f.aliceC), 415, "unsupported_media_type"},
	}
	for _, c := range cases {
		if c.rec.Code != c.status || errCode(c.rec) != c.code {
			t.Errorf("%s: %d %s, want %d %s", c.name, c.rec.Code, errCode(c.rec), c.status, c.code)
		}
	}
	if list := decode[ListResponse](t, f.get("/api/assets", f.aliceC)); len(list.Assets) != 0 {
		t.Fatalf("rejected uploads were stored: %+v", list.Assets)
	}
	if entries, _ := os.ReadDir(f.dir); len(entries) != 0 {
		t.Fatalf("files left behind: %v", entries)
	}
}

func TestQuotaUpdateAndDelete(t *testing.T) {
	first := pngOf(t, 40, 40)
	f := newFixture(t, Limits{MaxUploadBytes: 1 << 20, QuotaBytes: int64(len(first)) + 10})
	a := decode[Asset](t, f.upload(t, f.aliceC, "a.png", first, map[string]string{"kind": "map"}))
	if rec := f.upload(t, f.aliceC, "b.png", pngOf(t, 40, 40), map[string]string{"kind": "map"}); rec.Code != 409 || errCode(rec) != "quota_exceeded" {
		t.Fatalf("over quota: %d %s", rec.Code, errCode(rec))
	}
	// Quotas are per DM.
	if rec := f.upload(t, f.bobC, "b.png", pngOf(t, 40, 40), map[string]string{"kind": "map"}); rec.Code != 201 {
		t.Fatalf("bob: %d", rec.Code)
	}

	rec := f.json("PATCH", "/api/assets/"+a.ID, `{"kind":"image","name":"Portrait"}`, f.aliceC)
	if u := decode[Asset](t, rec); rec.Code != 200 || u.Kind != "image" || u.Name != "Portrait" {
		t.Fatalf("update: %d %+v", rec.Code, u)
	}
	if rec := f.json("PATCH", "/api/assets/"+a.ID, `{"kind":"image","name":""}`, f.aliceC); errCode(rec) != "invalid_name" {
		t.Fatalf("empty name: %s", errCode(rec))
	}

	if rec := f.do(httptest.NewRequest("DELETE", "/api/assets/"+a.ID, nil), f.aliceC, ""); rec.Code != 204 {
		t.Fatalf("delete: %d", rec.Code)
	}
	if _, err := os.Stat(filepath.Join(f.dir, a.ID)); !os.IsNotExist(err) {
		t.Fatalf("file not removed: %v", err)
	}
	if rec := f.get("/api/assets/"+a.ID+"/file", f.aliceC); rec.Code != 404 {
		t.Fatalf("after delete: %d", rec.Code)
	}
	// Space is freed.
	if rec := f.upload(t, f.aliceC, "b.png", pngOf(t, 40, 40), map[string]string{"kind": "map"}); rec.Code != 201 {
		t.Fatalf("after freeing space: %d", rec.Code)
	}
}

func TestUploadRateLimit(t *testing.T) {
	f := newFixture(t, roomy)
	svg := []byte("<svg/>")
	for range maxUploadsPerDM {
		f.upload(t, f.aliceC, "a.svg", svg, map[string]string{"kind": "map"})
	}
	rec := f.upload(t, f.aliceC, "a.png", pngOf(t, 2, 2), map[string]string{"kind": "map"})
	if rec.Code != http.StatusTooManyRequests || rec.Header().Get("Retry-After") == "" {
		t.Fatalf("got %d", rec.Code)
	}
	// Other DMs are unaffected.
	if rec := f.upload(t, f.bobC, "a.png", pngOf(t, 2, 2), map[string]string{"kind": "map"}); rec.Code != 201 {
		t.Fatalf("bob: %d", rec.Code)
	}
}

func TestNewStoreRemovesInterruptedUploads(t *testing.T) {
	data := t.TempDir()
	db, err := storage.Open(t.Context(), data)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	dir := filepath.Join(data, "assets")
	if err := os.MkdirAll(dir, 0o750); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"aaaaaaaaaaaaaaaaaaaaaaaaaa.tmp", "bbbbbbbbbbbbbbbbbbbbbbbbbb"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("x"), 0o640); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := NewStore(db, dir, roomy); err != nil {
		t.Fatal(err)
	}
	entries, _ := os.ReadDir(dir)
	if len(entries) != 1 || entries[0].Name() != "bbbbbbbbbbbbbbbbbbbbbbbbbb" {
		t.Fatalf("left %v (only temporary files may be removed)", entries)
	}
}

func (f *fixture) newFolder(t *testing.T, c *http.Cookie, name string) Folder {
	t.Helper()
	rec := f.json("POST", "/api/folders", `{"name":"`+name+`"}`, c)
	if rec.Code != http.StatusCreated {
		t.Fatalf("create folder %q: %d %s", name, rec.Code, rec.Body)
	}
	return decode[Folder](t, rec)
}

func TestFolderLifecycle(t *testing.T) {
	f := newFixture(t, roomy)
	crypts := f.newFolder(t, f.aliceC, "  Crypts ")
	if crypts.Name != "Crypts" || crypts.Count != 0 {
		t.Fatalf("created %+v", crypts)
	}
	f.newFolder(t, f.aliceC, "Atlas")

	// Uploading into a folder, and the listing's counts, order and folderId.
	a := decode[Asset](t, f.upload(t, f.aliceC, "a.png", pngOf(t, 8, 8), map[string]string{"kind": "map", "folderId": crypts.ID}))
	if a.FolderID == nil || *a.FolderID != crypts.ID {
		t.Fatalf("uploaded asset: %+v", a)
	}
	loose := decode[Asset](t, f.upload(t, f.aliceC, "b.png", pngOf(t, 8, 8), map[string]string{"kind": "map"}))
	if loose.FolderID != nil {
		t.Fatalf("loose asset has folder %v", *loose.FolderID)
	}
	list := decode[ListResponse](t, f.get("/api/assets", f.aliceC))
	if len(list.Folders) != 2 || list.Folders[0].Name != "Atlas" || list.Folders[1].Name != "Crypts" ||
		list.Folders[0].Count != 0 || list.Folders[1].Count != 1 {
		t.Fatalf("folders %+v", list.Folders)
	}

	// Updating without folderId keeps the folder; null clears it; an ID moves it.
	base := "/api/assets/" + a.ID
	if got := decode[Asset](t, f.json("PATCH", base, `{"kind":"map","name":"renamed"}`, f.aliceC)); got.FolderID == nil || *got.FolderID != crypts.ID {
		t.Fatalf("omitted folderId changed folder: %+v", got)
	}
	if got := decode[Asset](t, f.json("PATCH", base, `{"kind":"map","name":"renamed","folderId":null}`, f.aliceC)); got.FolderID != nil {
		t.Fatalf("null folderId kept folder: %+v", got)
	}
	if got := decode[Asset](t, f.json("PATCH", base, `{"kind":"map","name":"renamed","folderId":"`+crypts.ID+`"}`, f.aliceC)); got.FolderID == nil || *got.FolderID != crypts.ID {
		t.Fatalf("folderId did not move asset: %+v", got)
	}

	// Rename, including to a different case of itself; a clash is refused.
	if rec := f.json("PATCH", "/api/folders/"+crypts.ID, `{"name":"CRYPTS"}`, f.aliceC); rec.Code != 200 || decode[Folder](t, rec).Count != 1 {
		t.Fatalf("rename: %d %s", rec.Code, rec.Body)
	}
	if rec := f.json("PATCH", "/api/folders/"+crypts.ID, `{"name":"atlas"}`, f.aliceC); rec.Code != http.StatusConflict || errCode(rec) != "folder_name_taken" {
		t.Fatalf("clashing rename: %d %s", rec.Code, rec.Body)
	}
	if rec := f.json("POST", "/api/folders", `{"name":"ATLAS"}`, f.aliceC); rec.Code != http.StatusConflict || errCode(rec) != "folder_name_taken" {
		t.Fatalf("duplicate create: %d %s", rec.Code, rec.Body)
	}

	// Deleting a folder keeps its images.
	if rec := f.do(httptest.NewRequest("DELETE", "/api/folders/"+crypts.ID, nil), f.aliceC, ""); rec.Code != http.StatusNoContent {
		t.Fatalf("delete folder: %d", rec.Code)
	}
	if got := decode[Asset](t, f.get(base, f.aliceC)); got.FolderID != nil {
		t.Fatalf("asset still in deleted folder: %+v", got)
	}
	list = decode[ListResponse](t, f.get("/api/assets", f.aliceC))
	if len(list.Assets) != 2 || len(list.Folders) != 1 {
		t.Fatalf("after delete: %d assets, %d folders", len(list.Assets), len(list.Folders))
	}
	if rec := f.do(httptest.NewRequest("DELETE", "/api/folders/"+crypts.ID, nil), f.aliceC, ""); rec.Code != http.StatusNotFound {
		t.Fatalf("second delete: %d", rec.Code)
	}
}

func TestFolderValidation(t *testing.T) {
	f := newFixture(t, roomy)
	for _, name := range []string{"", "   ", strings.Repeat("x", MaxFolderNameChars+1), "tab\there"} {
		body, _ := json.Marshal(FolderRequest{Name: name})
		if rec := f.json("POST", "/api/folders", string(body), f.aliceC); rec.Code != http.StatusUnprocessableEntity || errCode(rec) != "invalid_name" {
			t.Errorf("%q: %d %s", name, rec.Code, rec.Body)
		}
	}
	if rec := f.json("POST", "/api/folders", `{"name":"ok","extra":1}`, f.aliceC); rec.Code != http.StatusBadRequest {
		t.Errorf("unknown field: %d", rec.Code)
	}
	// A folder name may be reused by another DM.
	f.newFolder(t, f.aliceC, "Same")
	f.newFolder(t, f.bobC, "same")
}

func TestFolderLimit(t *testing.T) {
	f := newFixture(t, roomy)
	for i := range MaxFoldersPerDM {
		f.newFolder(t, f.aliceC, fmt.Sprintf("Folder %d", i))
	}
	if rec := f.json("POST", "/api/folders", `{"name":"one too many"}`, f.aliceC); rec.Code != http.StatusConflict || errCode(rec) != "limit_reached" {
		t.Fatalf("over the limit: %d %s", rec.Code, rec.Body)
	}
	// Another DM is not affected.
	f.newFolder(t, f.bobC, "Mine")
}

func TestFoldersArePrivateToTheirDM(t *testing.T) {
	f := newFixture(t, roomy)
	secret := f.newFolder(t, f.aliceC, "Secret plans")
	a := decode[Asset](t, f.upload(t, f.aliceC, "a.png", pngOf(t, 8, 8), map[string]string{"kind": "map", "folderId": secret.ID}))
	mine := decode[Asset](t, f.upload(t, f.bobC, "b.png", pngOf(t, 8, 8), map[string]string{"kind": "map"}))
	folderURL := "/api/folders/" + secret.ID

	// Bob cannot see, rename or delete Alice's folder; anonymous callers cannot either.
	for _, c := range []*http.Cookie{nil, f.bobC} {
		want := http.StatusNotFound
		if c == nil {
			want = http.StatusUnauthorized
		}
		for _, rec := range []*httptest.ResponseRecorder{
			f.json("PATCH", folderURL, `{"name":"mine now"}`, c),
			f.do(httptest.NewRequest("DELETE", folderURL, nil), c, ""),
		} {
			if rec.Code != want {
				t.Errorf("cookie %v: got %d, want %d", c != nil, rec.Code, want)
			}
		}
	}
	if list := decode[ListResponse](t, f.get("/api/assets", f.bobC)); len(list.Folders) != 0 {
		t.Fatalf("bob sees folders %+v", list.Folders)
	}

	// Bob cannot put his images into Alice's folder, by upload or update,
	// and the answer is the same as for a folder that does not exist.
	for _, id := range []string{secret.ID, "aaaaaaaaaaaaaaaaaaaaaaaaaa"} {
		up := f.upload(t, f.bobC, "c.png", pngOf(t, 8, 8), map[string]string{"kind": "map", "folderId": id})
		mv := f.json("PATCH", "/api/assets/"+mine.ID, `{"kind":"map","name":"x","folderId":"`+id+`"}`, f.bobC)
		for _, rec := range []*httptest.ResponseRecorder{up, mv} {
			if rec.Code != http.StatusUnprocessableEntity || errCode(rec) != "invalid_folder" {
				t.Errorf("folder %s: %d %s", id, rec.Code, rec.Body)
			}
		}
	}
	// Nor can Bob move Alice's image.
	if rec := f.json("PATCH", "/api/assets/"+a.ID, `{"kind":"map","name":"x","folderId":null}`, f.bobC); rec.Code != http.StatusNotFound {
		t.Errorf("bob moves alice's asset: %d", rec.Code)
	}

	// Nothing of Alice's changed, and Bob gained no images.
	if got := decode[Asset](t, f.get("/api/assets/"+a.ID, f.aliceC)); got.FolderID == nil || *got.FolderID != secret.ID {
		t.Fatalf("alice's asset moved: %+v", got)
	}
	if list := decode[ListResponse](t, f.get("/api/assets", f.aliceC)); len(list.Folders) != 1 || list.Folders[0].Name != "Secret plans" || list.Folders[0].Count != 1 {
		t.Fatalf("alice's folders: %+v", list.Folders)
	}
	if list := decode[ListResponse](t, f.get("/api/assets", f.bobC)); len(list.Assets) != 1 {
		t.Fatalf("bob has %d images", len(list.Assets))
	}
}
