package auth

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/chryzmo/gaming-table/internal/httpapi"
	"github.com/chryzmo/gaming-table/internal/storage"
)

const goodPassword = "correct horse battery"

type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *clock) advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.t = c.t.Add(d)
}

func newStore(t *testing.T) (*Store, *clock) {
	t.Helper()
	db, err := storage.Open(t.Context(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	s := NewStore(db)
	c := &clock{t: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)}
	s.now = c.now
	return s, c
}

func mustCreate(t *testing.T, s *Store, username string) Account {
	t.Helper()
	a, err := s.CreateAccount(t.Context(), username, goodPassword)
	if err != nil {
		t.Fatalf("CreateAccount(%q): %v", username, err)
	}
	return a
}

// --- passwords ---

func TestPasswordHashRoundTrip(t *testing.T) {
	h := newHasher()
	enc, err := h.hash(t.Context(), goodPassword)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(enc, "$argon2id$v=19$m=19456,t=2,p=1$") {
		t.Fatalf("unexpected encoding %q", enc)
	}
	if strings.Contains(enc, goodPassword) {
		t.Fatal("hash contains the password")
	}
	if ok, outdated, err := h.verify(t.Context(), goodPassword, enc); !ok || outdated || err != nil {
		t.Fatalf("verify correct: %v %v %v", ok, outdated, err)
	}
	if ok, _, err := h.verify(t.Context(), goodPassword+"x", enc); ok || err != nil {
		t.Fatalf("verify wrong: %v %v", ok, err)
	}
	enc2, _ := h.hash(t.Context(), goodPassword)
	if enc == enc2 {
		t.Fatal("salts must differ")
	}
}

func TestVerifyRejectsMalformedHashes(t *testing.T) {
	h := newHasher()
	for _, enc := range []string{
		"",
		"plaintext",
		"$argon2i$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$a2V5a2V5a2V5a2V5a2V5",
		"$argon2id$v=18$m=19456,t=2,p=1$c2FsdHNhbHQ$a2V5a2V5a2V5a2V5a2V5",
		"$argon2id$v=19$m=99999999,t=2,p=1$c2FsdHNhbHQ$a2V5a2V5a2V5a2V5a2V5", // memory bomb
		"$argon2id$v=19$m=19456,t=999,p=1$c2FsdHNhbHQ$a2V5a2V5a2V5a2V5a2V5",
		"$argon2id$v=19$m=19456,t=2,p=1$!!!$a2V5a2V5a2V5a2V5a2V5",
	} {
		if _, _, err := h.verify(t.Context(), "x", enc); !errors.Is(err, errMalformedHash) {
			t.Errorf("%q: err = %v", enc, err)
		}
	}
}

func TestOutdatedHashIsUpgradedOnSignIn(t *testing.T) {
	s, _ := newStore(t)
	a := mustCreate(t, s, "alice")
	// Simulate a hash created with older, weaker parameters.
	weak := weakHash(goodPassword)
	if _, err := s.db.Exec(`UPDATE dm_accounts SET password_hash = ? WHERE id = ?`, weak, a.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Authenticate(t.Context(), "alice", goodPassword); err != nil {
		t.Fatalf("sign-in with weak hash: %v", err)
	}
	var stored string
	_ = s.db.QueryRow(`SELECT password_hash FROM dm_accounts WHERE id = ?`, a.ID).Scan(&stored)
	if stored == weak || !strings.Contains(stored, "m=19456,t=2,p=1") {
		t.Fatalf("hash not upgraded: %s", stored)
	}
	if _, err := s.Authenticate(t.Context(), "alice", goodPassword); err != nil {
		t.Fatalf("sign-in after upgrade: %v", err)
	}
}

// --- accounts ---

func TestUsernameRules(t *testing.T) {
	for in, want := range map[string]string{"Alice": "alice", "  bob_1 ": "bob_1", "dm.one-2": "dm.one-2"} {
		if got, err := NormalizeUsername(in); err != nil || got != want {
			t.Errorf("NormalizeUsername(%q) = %q, %v", in, got, err)
		}
	}
	for _, bad := range []string{"", "ab", "-alice", "al ice", "alice!", strings.Repeat("a", 33), "ålice"} {
		if _, err := NormalizeUsername(bad); err == nil {
			t.Errorf("NormalizeUsername(%q) accepted", bad)
		}
	}
}

func TestCreateAccountValidation(t *testing.T) {
	s, _ := newStore(t)
	mustCreate(t, s, "alice")
	if _, err := s.CreateAccount(t.Context(), "ALICE", goodPassword); !errors.Is(err, ErrUsernameTaken) {
		t.Errorf("duplicate (case-insensitive): %v", err)
	}
	if _, err := s.CreateAccount(t.Context(), "bob", "short"); !errors.Is(err, ErrInvalidPassword) {
		t.Errorf("short password: %v", err)
	}
	if _, err := s.CreateAccount(t.Context(), "bob", strings.Repeat("x", MaxPasswordBytes+1)); !errors.Is(err, ErrInvalidPassword) {
		t.Errorf("long password: %v", err)
	}
	if _, err := s.CreateAccount(t.Context(), "b", goodPassword); !errors.Is(err, ErrInvalidUsername) {
		t.Errorf("bad username: %v", err)
	}
	var stored string
	_ = s.db.QueryRow(`SELECT password_hash FROM dm_accounts WHERE username = 'alice'`).Scan(&stored)
	if strings.Contains(stored, goodPassword) || !strings.HasPrefix(stored, "$argon2id$") {
		t.Fatalf("password not hashed: %q", stored)
	}
}

func TestAuthenticate(t *testing.T) {
	s, _ := newStore(t)
	mustCreate(t, s, "alice")
	if a, err := s.Authenticate(t.Context(), " Alice ", goodPassword); err != nil || a.Username != "alice" {
		t.Fatalf("valid credentials: %+v %v", a, err)
	}
	for name, c := range map[string][2]string{
		"wrong password": {"alice", "wrong password!!"},
		"unknown user":   {"nobody", goodPassword},
		"invalid name":   {"!!", goodPassword},
		"huge password":  {"alice", strings.Repeat("x", MaxPasswordBytes+1)},
	} {
		if _, err := s.Authenticate(t.Context(), c[0], c[1]); !errors.Is(err, ErrInvalidCredentials) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestDisableRevokesSessionsAndBlocksSignIn(t *testing.T) {
	s, _ := newStore(t)
	a := mustCreate(t, s, "alice")
	secret, _, err := s.CreateSession(t.Context(), a.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SetDisabled(t.Context(), "alice", true); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SessionAccount(t.Context(), secret); !errors.Is(err, ErrNoSession) {
		t.Errorf("session survived disable: %v", err)
	}
	if _, err := s.Authenticate(t.Context(), "alice", goodPassword); !errors.Is(err, ErrInvalidCredentials) {
		t.Errorf("disabled account signed in: %v", err)
	}
	if err := s.SetDisabled(t.Context(), "alice", false); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Authenticate(t.Context(), "alice", goodPassword); err != nil {
		t.Errorf("re-enabled account: %v", err)
	}
	if err := s.SetDisabled(t.Context(), "nobody", true); !errors.Is(err, ErrAccountNotFound) {
		t.Errorf("unknown account: %v", err)
	}
}

func TestResetPasswordRevokesSessions(t *testing.T) {
	s, _ := newStore(t)
	a := mustCreate(t, s, "alice")
	secret, _, _ := s.CreateSession(t.Context(), a.ID)
	const newPassword = "a whole new passphrase"
	if err := s.ResetPassword(t.Context(), "alice", newPassword); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SessionAccount(t.Context(), secret); !errors.Is(err, ErrNoSession) {
		t.Error("session survived password reset")
	}
	if _, err := s.Authenticate(t.Context(), "alice", goodPassword); !errors.Is(err, ErrInvalidCredentials) {
		t.Error("old password still works")
	}
	if _, err := s.Authenticate(t.Context(), "alice", newPassword); err != nil {
		t.Errorf("new password: %v", err)
	}
	if err := s.ResetPassword(t.Context(), "nobody", newPassword); !errors.Is(err, ErrAccountNotFound) {
		t.Errorf("unknown account: %v", err)
	}
}

func TestSessionsAreIsolatedAndExpire(t *testing.T) {
	s, c := newStore(t)
	alice := mustCreate(t, s, "alice")
	bob := mustCreate(t, s, "bob")
	sa, _, _ := s.CreateSession(t.Context(), alice.ID)
	sb, _, _ := s.CreateSession(t.Context(), bob.ID)
	if a, _ := s.SessionAccount(t.Context(), sa); a.ID != alice.ID {
		t.Fatal("alice session resolves to wrong account")
	}
	if a, _ := s.SessionAccount(t.Context(), sb); a.ID != bob.ID {
		t.Fatal("bob session resolves to wrong account")
	}
	if _, err := s.SessionAccount(t.Context(), "guessed"); !errors.Is(err, ErrNoSession) {
		t.Error("unknown secret accepted")
	}
	var n int
	_ = s.db.QueryRow(`SELECT count(*) FROM dm_sessions WHERE token_hash = ?`, []byte(sa)).Scan(&n)
	if n != 0 {
		t.Error("raw secret stored in database")
	}
	c.advance(SessionLifetime + time.Second)
	if _, err := s.SessionAccount(t.Context(), sa); !errors.Is(err, ErrNoSession) {
		t.Error("expired session accepted")
	}
	if err := s.DeleteExpiredSessions(t.Context()); err != nil {
		t.Fatal(err)
	}
	_ = s.db.QueryRow(`SELECT count(*) FROM dm_sessions`).Scan(&n)
	if n != 0 {
		t.Errorf("%d expired sessions remain", n)
	}
}

// --- HTTP ---

type testAPI struct {
	h    http.Handler
	s    *Store
	clk  *clock
	logs *bytes.Buffer
}

func newAPI(t *testing.T, secure bool) *testAPI {
	t.Helper()
	s, c := newStore(t)
	var logs bytes.Buffer
	h := NewHandler(s, slog.New(slog.NewJSONHandler(&logs, nil)), secure)
	mux := http.NewServeMux()
	h.Register(mux)
	return &testAPI{h: mux, s: s, clk: c, logs: &logs}
}

func (a *testAPI) do(method, path, body string, cookies ...*http.Cookie) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	req.RemoteAddr = "192.0.2.1:1234"
	for _, c := range cookies {
		req.AddCookie(c)
	}
	rec := httptest.NewRecorder()
	a.h.ServeHTTP(rec, req)
	return rec
}

func loginBody(u, p string) string {
	b, _ := json.Marshal(LoginRequest{Username: u, Password: p})
	return string(b)
}

func errCode(rec *httptest.ResponseRecorder) string {
	var e httpapi.ErrorResponse
	_ = json.Unmarshal(rec.Body.Bytes(), &e)
	return e.Error.Code
}

func sessionCookie(t *testing.T, rec *httptest.ResponseRecorder) *http.Cookie {
	t.Helper()
	cs := rec.Result().Cookies()
	if len(cs) != 1 {
		t.Fatalf("expected one cookie, got %d", len(cs))
	}
	return cs[0]
}

func TestLoginMeLogout(t *testing.T) {
	api := newAPI(t, true)
	mustCreate(t, api.s, "alice")

	if rec := api.do("GET", "/api/auth/session", ""); rec.Code != 200 || strings.TrimSpace(rec.Body.String()) != `{"dm":null}` {
		t.Fatalf("session without cookie: %d %s", rec.Code, rec.Body)
	}
	rec := api.do("POST", "/api/auth/login", loginBody("alice", goodPassword))
	if rec.Code != 200 {
		t.Fatalf("login: %d %s", rec.Code, rec.Body)
	}
	if strings.Contains(rec.Body.String(), "argon2") || strings.Contains(rec.Body.String(), goodPassword) {
		t.Fatal("login response leaks credential material")
	}
	c := sessionCookie(t, rec)
	if c.Name != "__Host-gt_dm" || !c.HttpOnly || !c.Secure || c.SameSite != http.SameSiteStrictMode || c.Path != "/" || c.Domain != "" {
		t.Fatalf("insecure cookie: %+v", c)
	}
	if rec := api.do("GET", "/api/auth/session", "", c); rec.Code != 200 || !strings.Contains(rec.Body.String(), `"username":"alice"`) {
		t.Fatalf("session: %d %s", rec.Code, rec.Body)
	}
	if rec := api.do("POST", "/api/auth/logout", "", c); rec.Code != 204 || sessionCookie(t, rec).MaxAge >= 0 {
		t.Fatalf("logout: %d", rec.Code)
	}
	if rec := api.do("GET", "/api/auth/session", "", c); strings.TrimSpace(rec.Body.String()) != `{"dm":null}` {
		t.Fatalf("session usable after logout: %s", rec.Body)
	}
	if strings.Contains(api.logs.String(), goodPassword) || strings.Contains(api.logs.String(), c.Value) {
		t.Fatal("credentials leaked into logs")
	}
}

func TestInsecureCookieModeForLocalHTTP(t *testing.T) {
	api := newAPI(t, false)
	mustCreate(t, api.s, "alice")
	c := sessionCookie(t, api.do("POST", "/api/auth/login", loginBody("alice", goodPassword)))
	if c.Name != "gt_dm" || c.Secure || !c.HttpOnly {
		t.Fatalf("cookie: %+v", c)
	}
}

func TestLoginFailuresAreUniform(t *testing.T) {
	api := newAPI(t, true)
	mustCreate(t, api.s, "alice")
	wrong := api.do("POST", "/api/auth/login", loginBody("alice", "wrong password!!"))
	unknown := api.do("POST", "/api/auth/login", loginBody("nobody", goodPassword))
	if wrong.Code != 401 || unknown.Code != 401 || wrong.Body.String() != unknown.Body.String() {
		t.Fatalf("responses differ: %d %s / %d %s", wrong.Code, wrong.Body, unknown.Code, unknown.Body)
	}
	if len(wrong.Result().Cookies()) != 0 {
		t.Fatal("failed login set a cookie")
	}
	if strings.Contains(api.logs.String(), "wrong password!!") {
		t.Fatal("password logged")
	}
}

func TestLoginRejectsMalformedRequests(t *testing.T) {
	api := newAPI(t, true)
	if rec := api.do("POST", "/api/auth/login", `{"username":"a","password":"b","admin":true}`); rec.Code != 400 {
		t.Errorf("unknown field: %d", rec.Code)
	}
	req := httptest.NewRequest("POST", "/api/auth/login", strings.NewReader("username=a&password=b"))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	rec := httptest.NewRecorder()
	api.h.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnsupportedMediaType {
		t.Errorf("form post: %d", rec.Code)
	}
}

func TestLoginRateLimitPerUsername(t *testing.T) {
	api := newAPI(t, true)
	mustCreate(t, api.s, "alice")
	for i := range maxFailuresPerUser {
		if rec := api.do("POST", "/api/auth/login", loginBody("alice", "wrong password!!")); rec.Code != 401 {
			t.Fatalf("attempt %d: %d", i, rec.Code)
		}
	}
	// Even the correct password is refused while blocked.
	rec := api.do("POST", "/api/auth/login", loginBody("ALICE", goodPassword))
	if rec.Code != 429 || errCode(rec) != "rate_limited" || rec.Header().Get("Retry-After") == "" {
		t.Fatalf("expected 429, got %d %s", rec.Code, rec.Body)
	}
	api.clk.advance(loginWindow)
	if rec := api.do("POST", "/api/auth/login", loginBody("alice", goodPassword)); rec.Code != 200 {
		t.Fatalf("after window: %d", rec.Code)
	}
}

func TestLoginRateLimitPerClient(t *testing.T) {
	api := newAPI(t, true)
	mustCreate(t, api.s, "alice")
	for i := range maxFailuresPerClient {
		// Spread across usernames so only the per-client limit applies.
		u := "user" + string(rune('a'+i%26)) + string(rune('a'+i/26))
		if rec := api.do("POST", "/api/auth/login", loginBody(u, goodPassword)); rec.Code != 401 {
			t.Fatalf("attempt %d: %d", i, rec.Code)
		}
	}
	if rec := api.do("POST", "/api/auth/login", loginBody("alice", goodPassword)); rec.Code != 429 {
		t.Fatalf("expected 429, got %d", rec.Code)
	}
}

func TestRequireDMRechecksAccountState(t *testing.T) {
	api := newAPI(t, true)
	mustCreate(t, api.s, "alice")
	c := sessionCookie(t, api.do("POST", "/api/auth/login", loginBody("alice", goodPassword)))
	if err := api.s.SetDisabled(context.Background(), "alice", true); err != nil {
		t.Fatal(err)
	}
	if rec := api.do("GET", "/api/auth/session", "", c); strings.TrimSpace(rec.Body.String()) != `{"dm":null}` {
		t.Fatalf("disabled DM still signed in: %s", rec.Body)
	}
	// Protected handlers return 401 for the same request.
	mux := http.NewServeMux()
	mux.Handle("GET /protected", NewHandler(api.s, slog.New(slog.DiscardHandler), true).RequireDM(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		t.Error("handler ran for a disabled DM")
	})))
	if rec := (&testAPI{h: mux}).do("GET", "/protected", "", c); rec.Code != 401 || errCode(rec) != "unauthorized" {
		t.Fatalf("protected route: %d %s", rec.Code, rec.Body)
	}
}

func TestRequireDMPassesAccount(t *testing.T) {
	api := newAPI(t, true)
	alice := mustCreate(t, api.s, "alice")
	c := sessionCookie(t, api.do("POST", "/api/auth/login", loginBody("alice", goodPassword)))
	var got Account
	mux := http.NewServeMux()
	mux.Handle("GET /protected", NewHandler(api.s, slog.New(slog.DiscardHandler), true).RequireDM(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got, _ = DMFromContext(r.Context())
	})))
	if rec := (&testAPI{h: mux}).do("GET", "/protected", "", c); rec.Code != 200 || got.ID != alice.ID {
		t.Fatalf("got %d, account %+v", rec.Code, got)
	}
	if rec := (&testAPI{h: mux}).do("GET", "/protected", ""); rec.Code != 401 {
		t.Fatalf("no cookie: %d", rec.Code)
	}
}

func TestFailureLimiterBoundsMemory(t *testing.T) {
	c := &clock{t: time.Unix(0, 0)}
	l := newFailureLimiter(3, time.Minute, c.now)
	for i := range maxTrackedKeys {
		l.fail(string(rune(i)))
	}
	c.advance(time.Minute)
	l.fail("new")
	if len(l.keys) != 1 {
		t.Fatalf("expired keys not swept: %d", len(l.keys))
	}
}
