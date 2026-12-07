package campaign

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/chryzmo/gaming-table/internal/auth"
	"github.com/chryzmo/gaming-table/internal/httpapi"
	"github.com/chryzmo/gaming-table/internal/storage"
)

const password = "correct horse battery"

type fixture struct {
	store      *Store
	auth       *auth.Store
	mux        *http.ServeMux
	alice, bob auth.Account
	aliceC     *http.Cookie
	bobC       *http.Cookie
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	db, err := storage.Open(t.Context(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	f := &fixture{store: NewStore(db), auth: auth.NewStore(db), mux: http.NewServeMux()}
	logger := slog.New(slog.DiscardHandler)
	authH := auth.NewHandler(f.auth, logger, true)
	authH.Register(f.mux)
	NewHandler(f.store, logger, authH.RequireDM).Register(f.mux)
	f.alice, f.aliceC = f.signIn(t, "alice")
	f.bob, f.bobC = f.signIn(t, "bob")
	return f
}

func (f *fixture) signIn(t *testing.T, username string) (auth.Account, *http.Cookie) {
	t.Helper()
	a, err := f.auth.CreateAccount(t.Context(), username, password)
	if err != nil {
		t.Fatal(err)
	}
	rec := f.do("POST", "/api/auth/login", `{"username":"`+username+`","password":"`+password+`"}`, nil)
	if rec.Code != 200 {
		t.Fatalf("login %s: %d", username, rec.Code)
	}
	return a, rec.Result().Cookies()[0]
}

func (f *fixture) do(method, path, body string, c *http.Cookie) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	if c != nil {
		req.AddCookie(c)
	}
	rec := httptest.NewRecorder()
	f.mux.ServeHTTP(rec, req)
	return rec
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

// --- store ---

func TestNormalizeName(t *testing.T) {
	for in, want := range map[string]string{"  Curse of the Mists ": "Curse of the Mists", "Ünïcödé 🐉": "Ünïcödé 🐉", strings.Repeat("é", MaxNameChars): strings.Repeat("é", MaxNameChars)} {
		if got, err := NormalizeName(in); err != nil || got != want {
			t.Errorf("NormalizeName(%q) = %q, %v", in, got, err)
		}
	}
	for _, bad := range []string{"", "   ", strings.Repeat("a", MaxNameChars+1), "tab\there", "new\nline", "nul\x00", "\xff"} {
		if _, err := NormalizeName(bad); !errors.Is(err, ErrInvalidName) {
			t.Errorf("NormalizeName(%q) accepted", bad)
		}
	}
}

func TestStoreCRUD(t *testing.T) {
	f := newFixture(t)
	ctx := t.Context()
	b, err := f.store.Create(ctx, f.alice.ID, "beta")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.Create(ctx, f.alice.ID, "Alpha"); err != nil {
		t.Fatal(err)
	}
	list, _ := f.store.List(ctx, f.alice.ID)
	if len(list) != 2 || list[0].Name != "Alpha" || list[1].Name != "beta" {
		t.Fatalf("list order: %+v", list)
	}
	r, err := f.store.Rename(ctx, f.alice.ID, b.ID, "  Gamma ")
	if err != nil || r.Name != "Gamma" || r.ID != b.ID || r.CreatedAt != b.CreatedAt {
		t.Fatalf("rename: %+v %v", r, err)
	}
	if err := f.store.Delete(ctx, f.alice.ID, b.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.Get(ctx, f.alice.ID, b.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("get after delete: %v", err)
	}
	if err := f.store.Delete(ctx, f.alice.ID, b.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("double delete: %v", err)
	}
}

func TestStoreIsolation(t *testing.T) {
	f := newFixture(t)
	ctx := t.Context()
	c, _ := f.store.Create(ctx, f.alice.ID, "Alice's campaign")
	if list, _ := f.store.List(ctx, f.bob.ID); len(list) != 0 {
		t.Fatalf("bob sees alice's campaigns: %+v", list)
	}
	if _, err := f.store.Get(ctx, f.bob.ID, c.ID); !errors.Is(err, ErrNotFound) {
		t.Errorf("get: %v", err)
	}
	if _, err := f.store.Rename(ctx, f.bob.ID, c.ID, "pwned"); !errors.Is(err, ErrNotFound) {
		t.Errorf("rename: %v", err)
	}
	if err := f.store.Delete(ctx, f.bob.ID, c.ID); !errors.Is(err, ErrNotFound) {
		t.Errorf("delete: %v", err)
	}
	if got, _ := f.store.Get(ctx, f.alice.ID, c.ID); got.Name != "Alice's campaign" {
		t.Fatalf("alice's campaign changed: %+v", got)
	}
}

func TestStoreLimitHoldsUnderConcurrency(t *testing.T) {
	f := newFixture(t)
	ctx := t.Context()
	for i := range MaxCampaignsPerDM - 5 {
		if _, err := f.store.Create(ctx, f.alice.ID, "c"+string(rune('a'+i%26))); err != nil {
			t.Fatal(err)
		}
	}
	var wg sync.WaitGroup
	for range 20 {
		wg.Go(func() { _, _ = f.store.Create(ctx, f.alice.ID, "race") })
	}
	wg.Wait()
	list, _ := f.store.List(ctx, f.alice.ID)
	if len(list) != MaxCampaignsPerDM {
		t.Fatalf("campaigns = %d, want exactly %d", len(list), MaxCampaignsPerDM)
	}
	if _, err := f.store.Create(ctx, f.alice.ID, "one more"); !errors.Is(err, ErrLimitReached) {
		t.Fatalf("over limit: %v", err)
	}
	if _, err := f.store.Create(ctx, f.bob.ID, "bob is unaffected"); err != nil {
		t.Fatalf("limit is per DM: %v", err)
	}
}

// --- HTTP ---

func TestHTTPRequiresSignIn(t *testing.T) {
	f := newFixture(t)
	for _, rt := range [][2]string{{"GET", "/api/campaigns"}, {"POST", "/api/campaigns"}, {"GET", "/api/campaigns/x"}, {"PATCH", "/api/campaigns/x"}, {"DELETE", "/api/campaigns/x"}} {
		if rec := f.do(rt[0], rt[1], `{"name":"x"}`, nil); rec.Code != 401 {
			t.Errorf("%s %s: %d", rt[0], rt[1], rec.Code)
		}
	}
}

func TestHTTPLifecycle(t *testing.T) {
	f := newFixture(t)
	if rec := f.do("GET", "/api/campaigns", "", f.aliceC); rec.Code != 200 || strings.TrimSpace(rec.Body.String()) != `{"campaigns":[]}` {
		t.Fatalf("empty list: %d %s", rec.Code, rec.Body)
	}
	rec := f.do("POST", "/api/campaigns", `{"name":" The Lost Mine "}`, f.aliceC)
	if rec.Code != 201 {
		t.Fatalf("create: %d %s", rec.Code, rec.Body)
	}
	c := decode[Campaign](t, rec)
	if c.Name != "The Lost Mine" || c.ID == "" || c.CreatedAt.IsZero() {
		t.Fatalf("created: %+v", c)
	}
	if got := decode[Campaign](t, f.do("GET", "/api/campaigns/"+c.ID, "", f.aliceC)); got.Name != "The Lost Mine" {
		t.Fatalf("get: %+v", got)
	}
	if got := decode[Campaign](t, f.do("PATCH", "/api/campaigns/"+c.ID, `{"name":"The Found Mine"}`, f.aliceC)); got.Name != "The Found Mine" {
		t.Fatalf("rename: %+v", got)
	}
	if list := decode[ListResponse](t, f.do("GET", "/api/campaigns", "", f.aliceC)); len(list.Campaigns) != 1 || list.Campaigns[0].Name != "The Found Mine" {
		t.Fatalf("list: %+v", list)
	}
	if rec := f.do("DELETE", "/api/campaigns/"+c.ID, "", f.aliceC); rec.Code != 204 {
		t.Fatalf("delete: %d", rec.Code)
	}
	if rec := f.do("GET", "/api/campaigns/"+c.ID, "", f.aliceC); rec.Code != 404 || errCode(rec) != "not_found" {
		t.Fatalf("get deleted: %d", rec.Code)
	}
}

func TestHTTPValidation(t *testing.T) {
	f := newFixture(t)
	c := decode[Campaign](t, f.do("POST", "/api/campaigns", `{"name":"ok"}`, f.aliceC))
	for name, tc := range map[string]struct {
		method, path, body, code string
		status                   int
	}{
		"empty name":     {"POST", "/api/campaigns", `{"name":"  "}`, "invalid_name", 422},
		"long name":      {"POST", "/api/campaigns", `{"name":"` + strings.Repeat("x", MaxNameChars+1) + `"}`, "invalid_name", 422},
		"control char":   {"PATCH", "/api/campaigns/" + c.ID, `{"name":"a\u0007b"}`, "invalid_name", 422},
		"unknown field":  {"POST", "/api/campaigns", `{"name":"x","dmId":"someone"}`, "invalid_json", 400},
		"missing body":   {"PATCH", "/api/campaigns/" + c.ID, `null`, "invalid_name", 422},
		"wrong type":     {"POST", "/api/campaigns", `{"name":5}`, "invalid_json", 400},
		"unknown id":     {"PATCH", "/api/campaigns/doesnotexist", `{"name":"x"}`, "not_found", 404},
		"delete unknown": {"DELETE", "/api/campaigns/doesnotexist", "", "not_found", 404},
		"sql-ish id":     {"GET", "/api/campaigns/'%20OR%201=1--", "", "not_found", 404},
	} {
		t.Run(name, func(t *testing.T) {
			rec := f.do(tc.method, tc.path, tc.body, f.aliceC)
			if rec.Code != tc.status || errCode(rec) != tc.code {
				t.Fatalf("got %d %s", rec.Code, rec.Body)
			}
		})
	}
}

// TestHTTPCrossDMIsolation: another DM can neither see nor change a campaign,
// and every attempt looks exactly like a request for a nonexistent ID.
func TestHTTPCrossDMIsolation(t *testing.T) {
	f := newFixture(t)
	c := decode[Campaign](t, f.do("POST", "/api/campaigns", `{"name":"Alice's secret campaign"}`, f.aliceC))

	if list := decode[ListResponse](t, f.do("GET", "/api/campaigns", "", f.bobC)); len(list.Campaigns) != 0 {
		t.Fatalf("bob lists alice's campaign: %+v", list)
	}
	missing := f.do("GET", "/api/campaigns/doesnotexist", "", f.bobC)
	for _, rt := range [][3]string{
		{"GET", "/api/campaigns/" + c.ID, ""},
		{"PATCH", "/api/campaigns/" + c.ID, `{"name":"pwned"}`},
		{"DELETE", "/api/campaigns/" + c.ID, ""},
	} {
		rec := f.do(rt[0], rt[1], rt[2], f.bobC)
		if rec.Code != 404 || rec.Body.String() != missing.Body.String() {
			t.Errorf("%s as bob: %d %s", rt[0], rec.Code, rec.Body)
		}
		if strings.Contains(rec.Body.String(), "secret") {
			t.Errorf("%s as bob leaked the campaign name", rt[0])
		}
	}
	if got := decode[Campaign](t, f.do("GET", "/api/campaigns/"+c.ID, "", f.aliceC)); got.Name != "Alice's secret campaign" {
		t.Fatalf("alice's campaign was modified: %+v", got)
	}
}

func TestHTTPLimitReached(t *testing.T) {
	f := newFixture(t)
	for range MaxCampaignsPerDM {
		if _, err := f.store.Create(t.Context(), f.alice.ID, "c"); err != nil {
			t.Fatal(err)
		}
	}
	if rec := f.do("POST", "/api/campaigns", `{"name":"one too many"}`, f.aliceC); rec.Code != 409 || errCode(rec) != "limit_reached" {
		t.Fatalf("got %d %s", rec.Code, rec.Body)
	}
}
