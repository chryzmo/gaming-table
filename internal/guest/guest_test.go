package guest

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/chryzmo/gaming-table/internal/auth"
	"github.com/chryzmo/gaming-table/internal/campaign"
	"github.com/chryzmo/gaming-table/internal/httpapi"
	"github.com/chryzmo/gaming-table/internal/storage"
	"github.com/chryzmo/gaming-table/internal/token"
)

const password = "correct horse battery"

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

type fixture struct {
	t         *testing.T
	store     *Store
	campaigns *campaign.Store
	mux       *http.ServeMux
	clk       *clock
	logs      *bytes.Buffer
	alice     auth.Account
	aliceC    *http.Cookie
	bobC      *http.Cookie
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	db, err := storage.Open(t.Context(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	clk := &clock{t: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)}
	var logs bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logs, nil))
	f := &fixture{t: t, store: NewStore(db), campaigns: campaign.NewStore(db), mux: http.NewServeMux(), clk: clk, logs: &logs}
	f.store.now = clk.now
	authStore := auth.NewStore(db)
	authH := auth.NewHandler(authStore, logger, true)
	authH.Register(f.mux)
	NewHandler(f.store, logger, authH.RequireDM, true).Register(f.mux)
	for _, u := range []string{"alice", "bob"} {
		a, err := authStore.CreateAccount(t.Context(), u, password)
		if err != nil {
			t.Fatal(err)
		}
		rec := f.req("POST", "/api/auth/login", fmt.Sprintf(`{"username":%q,"password":%q}`, u, password), "")
		c := rec.Result().Cookies()[0]
		if u == "alice" {
			f.alice, f.aliceC = a, c
		} else {
			f.bobC = c
		}
	}
	return f
}

// browser is a guest's cookie jar, keyed by cookie name.
type browser map[string]*http.Cookie

func (b browser) apply(rec *httptest.ResponseRecorder) {
	for _, c := range rec.Result().Cookies() {
		if c.MaxAge < 0 {
			delete(b, c.Name)
		} else {
			b[c.Name] = c
		}
	}
}

// req sends a request from addr (default 192.0.2.1) with the given cookies.
func (f *fixture) req(method, path, body, addr string, cookies ...*http.Cookie) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	if body != "" {
		r.Header.Set("Content-Type", "application/json")
	}
	if addr == "" {
		addr = "192.0.2.1"
	}
	r.RemoteAddr = addr + ":1234"
	for _, c := range cookies {
		if c != nil {
			r.AddCookie(c)
		}
	}
	rec := httptest.NewRecorder()
	f.mux.ServeHTTP(rec, r)
	return rec
}

func (f *fixture) guestReq(b browser, method, path, body string) *httptest.ResponseRecorder {
	var cs []*http.Cookie
	for _, c := range b {
		cs = append(cs, c)
	}
	rec := f.req(method, path, body, "", cs...)
	b.apply(rec)
	return rec
}

func (f *fixture) newCampaign(name string) campaign.Campaign {
	f.t.Helper()
	c, err := f.campaigns.Create(f.t.Context(), f.alice.ID, name)
	if err != nil {
		f.t.Fatal(err)
	}
	return c
}

func (f *fixture) invite(campaignID string) string {
	f.t.Helper()
	rec := f.req("POST", "/api/campaigns/"+campaignID+"/invitation", "", "", f.aliceC)
	if rec.Code != 201 {
		f.t.Fatalf("create invitation: %d %s", rec.Code, rec.Body)
	}
	return decode[CreateInvitationResponse](f.t, rec).Secret
}

func joinBody(secret, name string) string {
	b, _ := json.Marshal(JoinRequest{Secret: secret, DisplayName: name})
	return string(b)
}

func lookupBody(secret string) string {
	b, _ := json.Marshal(LookupRequest{Secret: secret})
	return string(b)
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

func (f *fixture) playSession(b browser, campaignID string) SessionResponse {
	f.t.Helper()
	rec := f.guestReq(b, "GET", "/api/play/"+campaignID+"/session", "")
	if rec.Code != 200 {
		f.t.Fatalf("session: %d %s", rec.Code, rec.Body)
	}
	return decode[SessionResponse](f.t, rec)
}

// --- tests ---

func TestDisplayNameRules(t *testing.T) {
	for in, want := range map[string]string{" Grog ": "Grog", "Ærindil 🧝": "Ærindil 🧝"} {
		if got, err := NormalizeDisplayName(in); err != nil || got != want {
			t.Errorf("%q: %q %v", in, got, err)
		}
	}
	for _, bad := range []string{"", "  ", strings.Repeat("x", MaxDisplayNameChars+1), "a\nb", "\u0000"} {
		if _, err := NormalizeDisplayName(bad); !errors.Is(err, ErrInvalidName) {
			t.Errorf("%q accepted", bad)
		}
	}
}

func TestInvitationAndJoinLifecycle(t *testing.T) {
	f := newFixture(t)
	c := f.newCampaign("Curse of the Mists")

	if inv := decode[Invitation](t, f.req("GET", "/api/campaigns/"+c.ID+"/invitation", "", "", f.aliceC)); inv.Active {
		t.Fatal("new campaign should have no invitation")
	}
	secret := f.invite(c.ID)
	if !secretPattern.MatchString(secret) {
		t.Fatalf("secret format: %q", secret)
	}
	if inv := decode[Invitation](t, f.req("GET", "/api/campaigns/"+c.ID+"/invitation", "", "", f.aliceC)); !inv.Active || inv.CreatedAt == nil {
		t.Fatalf("invitation: %+v", inv)
	}

	guest := browser{}
	lk := decode[LookupResponse](t, f.guestReq(guest, "POST", "/api/join/lookup", lookupBody(secret)))
	if lk.Campaign.Name != "Curse of the Mists" || !lk.InvitationActive || lk.Guest != nil {
		t.Fatalf("lookup: %+v", lk)
	}
	rec := f.guestReq(guest, "POST", "/api/join", joinBody(secret, " Grog "))
	if rec.Code != 201 {
		t.Fatalf("join: %d %s", rec.Code, rec.Body)
	}
	cookie := guest["__Host-gt_g_"+c.ID]
	if cookie == nil || !cookie.HttpOnly || !cookie.Secure || cookie.SameSite != http.SameSiteStrictMode || cookie.Path != "/" || cookie.MaxAge != int(CookieLifetime.Seconds()) {
		t.Fatalf("guest cookie: %+v", cookie)
	}
	joined := decode[SessionResponse](t, rec)
	if joined.Guest.DisplayName != "Grog" || joined.Campaign.ID != c.ID {
		t.Fatalf("joined: %+v", joined)
	}

	s := f.playSession(guest, c.ID)
	if s.Guest == nil || s.Guest.ID != joined.Guest.ID || s.Campaign.Name != "Curse of the Mists" {
		t.Fatalf("session: %+v", s)
	}

	// Returning: recognized, same identity, name can change, no new cookie.
	lk = decode[LookupResponse](t, f.guestReq(guest, "POST", "/api/join/lookup", lookupBody(secret)))
	if lk.Guest == nil || lk.Guest.ID != joined.Guest.ID {
		t.Fatalf("returning lookup: %+v", lk)
	}
	rec = f.guestReq(guest, "POST", "/api/join", joinBody(secret, "Grog the Mighty"))
	if rec.Code != 200 || decode[SessionResponse](t, rec).Guest.ID != joined.Guest.ID {
		t.Fatalf("rejoin: %d %s", rec.Code, rec.Body)
	}
	gs := decode[GuestsResponse](t, f.req("GET", "/api/campaigns/"+c.ID+"/guests", "", "", f.aliceC))
	if len(gs.Guests) != 1 || gs.Guests[0].DisplayName != "Grog the Mighty" {
		t.Fatalf("guests: %+v", gs)
	}
	if strings.Contains(f.logs.String(), secret) || strings.Contains(f.logs.String(), cookie.Value) {
		t.Fatal("secret or credential logged")
	}
}

func TestRevocationBlocksNewJoinsButKeepsExistingGuests(t *testing.T) {
	f := newFixture(t)
	c := f.newCampaign("Campaign")
	secret := f.invite(c.ID)
	member := browser{}
	f.guestReq(member, "POST", "/api/join", joinBody(secret, "Member"))

	if rec := f.req("DELETE", "/api/campaigns/"+c.ID+"/invitation", "", "", f.aliceC); rec.Code != 204 {
		t.Fatalf("revoke: %d", rec.Code)
	}
	if inv := decode[Invitation](t, f.req("GET", "/api/campaigns/"+c.ID+"/invitation", "", "", f.aliceC)); inv.Active {
		t.Fatal("still active after revoke")
	}

	// A newcomer gets exactly the response for a link that never existed.
	unknown := f.guestReq(browser{}, "POST", "/api/join/lookup", lookupBody(token.NewSecret()))
	for _, path := range []string{"/api/join/lookup", "/api/join"} {
		body := lookupBody(secret)
		if path == "/api/join" {
			body = joinBody(secret, "Newcomer")
		}
		rec := f.guestReq(browser{}, "POST", path, body)
		if rec.Code != 404 || rec.Body.String() != unknown.Body.String() {
			t.Fatalf("%s with revoked link: %d %s", path, rec.Code, rec.Body)
		}
		if strings.Contains(rec.Body.String(), "Campaign") {
			t.Fatal("revoked link revealed the campaign name")
		}
	}

	// The existing guest keeps access (D20), including through the old link.
	if s := f.playSession(member, c.ID); s.Guest == nil {
		t.Fatal("existing guest lost access after revoke")
	}
	lk := decode[LookupResponse](t, f.guestReq(member, "POST", "/api/join/lookup", lookupBody(secret)))
	if lk.InvitationActive || lk.Guest == nil {
		t.Fatalf("member lookup of revoked link: %+v", lk)
	}
	if rec := f.guestReq(member, "POST", "/api/join", joinBody(secret, "Renamed")); rec.Code != 200 {
		t.Fatalf("member rejoin via revoked link: %d %s", rec.Code, rec.Body)
	}
}

func TestNewInvitationReplacesOld(t *testing.T) {
	f := newFixture(t)
	c := f.newCampaign("Campaign")
	path := "/api/campaigns/" + c.ID + "/invitation"
	oldLink := decode[CreateInvitationResponse](t, f.req("POST", path, "", "", f.aliceC))
	freshLink := decode[CreateInvitationResponse](t, f.req("POST", path, "", "", f.aliceC))
	old, fresh := oldLink.Secret, freshLink.Secret
	if old == fresh {
		t.Fatal("secrets must differ")
	}
	status := f.req("GET", path, "", "", f.aliceC)
	if strings.Contains(status.Body.String(), fresh) || strings.Contains(status.Body.String(), old) {
		t.Fatal("invitation status disclosed a secret")
	}
	id := decode[Invitation](t, status).ID
	oldID, freshID := oldLink.Invitation.ID, freshLink.Invitation.ID
	if id == nil || oldID == nil || freshID == nil || *id != *freshID || *id == *oldID {
		t.Fatal("invitation status must identify only the replacement link")
	}
	if rec := f.guestReq(browser{}, "POST", "/api/join", joinBody(old, "Late")); rec.Code != 404 {
		t.Fatalf("old link still admits newcomers: %d", rec.Code)
	}
	if rec := f.guestReq(browser{}, "POST", "/api/join", joinBody(fresh, "On time")); rec.Code != 201 {
		t.Fatalf("new link: %d %s", rec.Code, rec.Body)
	}
}

func TestRemovedGuestLosesAccess(t *testing.T) {
	f := newFixture(t)
	c := f.newCampaign("Campaign")
	secret := f.invite(c.ID)
	g := browser{}
	joined := decode[SessionResponse](t, f.guestReq(g, "POST", "/api/join", joinBody(secret, "Troublemaker")))
	stolen := g["__Host-gt_g_"+c.ID] // keep a copy as if exfiltrated

	if rec := f.req("DELETE", "/api/campaigns/"+c.ID+"/guests/"+joined.Guest.ID, "", "", f.aliceC); rec.Code != 204 {
		t.Fatalf("remove: %d", rec.Code)
	}
	if s := f.playSession(g, c.ID); s.Guest != nil || s.Campaign != nil {
		t.Fatalf("removed guest still has a session: %+v", s)
	}
	if _, ok := g["__Host-gt_g_"+c.ID]; ok {
		t.Fatal("invalid cookie was not cleared")
	}
	if s := f.playSession(browser{stolen.Name: stolen}, c.ID); s.Guest != nil {
		t.Fatal("removed credential still works")
	}
	if rec := f.req("DELETE", "/api/campaigns/"+c.ID+"/guests/"+joined.Guest.ID, "", "", f.aliceC); rec.Code != 404 {
		t.Fatalf("double remove: %d", rec.Code)
	}
	// While the link is active, a removed guest may rejoin as a new identity.
	if rec := f.guestReq(browser{}, "POST", "/api/join", joinBody(secret, "Troublemaker")); rec.Code != 201 {
		t.Fatalf("rejoin as new identity: %d", rec.Code)
	}
}

func TestGuestCredentialIsCampaignScoped(t *testing.T) {
	f := newFixture(t)
	a := f.newCampaign("Campaign A")
	b := f.newCampaign("Campaign B")
	g := browser{}
	f.guestReq(g, "POST", "/api/join", joinBody(f.invite(a.ID), "Wanderer"))
	credA := g["__Host-gt_g_"+a.ID]

	// Presenting campaign A's credential under campaign B's cookie name.
	forged := &http.Cookie{Name: "__Host-gt_g_" + b.ID, Value: credA.Value}
	if s := f.playSession(browser{forged.Name: forged}, b.ID); s.Guest != nil || s.Campaign != nil {
		t.Fatalf("credential for A accepted for B: %+v", s)
	}
	if s := f.playSession(browser{credA.Name: credA}, b.ID); s.Guest != nil {
		t.Fatal("A's cookie grants access to B")
	}
	// Garbage campaign IDs never resolve.
	for _, id := range []string{"x", "../" + a.ID, strings.ToUpper(a.ID)} {
		if rec := f.guestReq(g, "GET", "/api/play/"+id+"/session", ""); rec.Code == 200 && strings.Contains(rec.Body.String(), "Wanderer") {
			t.Fatalf("id %q resolved", id)
		}
	}
}

func TestOtherDMCannotManageInvitationsOrGuests(t *testing.T) {
	f := newFixture(t)
	c := f.newCampaign("Alice's campaign")
	secret := f.invite(c.ID)
	joined := decode[SessionResponse](t, f.guestReq(browser{}, "POST", "/api/join", joinBody(secret, "Player")))

	notFound := f.req("GET", "/api/campaigns/doesnotexist/invitation", "", "", f.bobC)
	for _, rt := range [][2]string{
		{"GET", "/api/campaigns/" + c.ID + "/invitation"},
		{"POST", "/api/campaigns/" + c.ID + "/invitation"},
		{"DELETE", "/api/campaigns/" + c.ID + "/invitation"},
		{"GET", "/api/campaigns/" + c.ID + "/guests"},
		{"DELETE", "/api/campaigns/" + c.ID + "/guests/" + joined.Guest.ID},
	} {
		rec := f.req(rt[0], rt[1], "", "", f.bobC)
		if rec.Code != 404 || rec.Body.String() != notFound.Body.String() {
			t.Errorf("bob %s %s: %d %s", rt[0], rt[1], rec.Code, rec.Body)
		}
		if rec := f.req(rt[0], rt[1], "", ""); rec.Code != 401 {
			t.Errorf("anonymous %s %s: %d", rt[0], rt[1], rec.Code)
		}
	}
	// Nothing changed for Alice.
	if inv := decode[Invitation](t, f.req("GET", "/api/campaigns/"+c.ID+"/invitation", "", "", f.aliceC)); !inv.Active {
		t.Fatal("bob revoked alice's invitation")
	}
	if rec := f.guestReq(browser{}, "POST", "/api/join", joinBody(secret, "Another")); rec.Code != 201 {
		t.Fatalf("bob replaced alice's invitation: %d", rec.Code)
	}
	if gs := decode[GuestsResponse](t, f.req("GET", "/api/campaigns/"+c.ID+"/guests", "", "", f.aliceC)); len(gs.Guests) != 2 {
		t.Fatalf("guests: %+v", gs)
	}
}

func TestJoinValidation(t *testing.T) {
	f := newFixture(t)
	c := f.newCampaign("Campaign")
	secret := f.invite(c.ID)
	for name, tc := range map[string]struct {
		body, code string
		status     int
	}{
		"empty name":     {joinBody(secret, "  "), "invalid_name", 422},
		"long name":      {joinBody(secret, strings.Repeat("x", 33)), "invalid_name", 422},
		"malformed link": {joinBody("not-a-secret", "Grog"), "invalid_invitation", 404},
		"unknown link":   {joinBody(token.NewSecret(), "Grog"), "invalid_invitation", 404},
		"extra field":    {`{"secret":"` + secret + `","displayName":"x","campaignId":"y"}`, "invalid_json", 400},
	} {
		t.Run(name, func(t *testing.T) {
			rec := f.req("POST", "/api/join", tc.body, "198.51.100."+fmt.Sprint(len(name)))
			if rec.Code != tc.status || errCode(rec) != tc.code {
				t.Fatalf("got %d %s", rec.Code, rec.Body)
			}
		})
	}
}

func TestInvalidSecretThrottling(t *testing.T) {
	f := newFixture(t)
	for range maxInvalidSecretsPerClient {
		if rec := f.req("POST", "/api/join/lookup", lookupBody(token.NewSecret()), "203.0.113.9"); rec.Code != 404 {
			t.Fatalf("got %d", rec.Code)
		}
	}
	c := f.newCampaign("Campaign")
	secret := f.invite(c.ID)
	// Blocked even with a valid secret, but only for that client.
	if rec := f.req("POST", "/api/join/lookup", lookupBody(secret), "203.0.113.9"); rec.Code != 429 || rec.Header().Get("Retry-After") == "" {
		t.Fatalf("expected 429, got %d", rec.Code)
	}
	if rec := f.req("POST", "/api/join/lookup", lookupBody(secret), "203.0.113.10"); rec.Code != 200 {
		t.Fatalf("other client blocked: %d", rec.Code)
	}
	f.clk.advance(joinWindow)
	if rec := f.req("POST", "/api/join/lookup", lookupBody(secret), "203.0.113.9"); rec.Code != 200 {
		t.Fatalf("after window: %d", rec.Code)
	}
}

func TestNewGuestThrottlingAndCampaignLimit(t *testing.T) {
	f := newFixture(t)
	c := f.newCampaign("Campaign")
	secret := f.invite(c.ID)
	for i := range maxNewGuestsPerClient {
		if rec := f.req("POST", "/api/join", joinBody(secret, fmt.Sprint("P", i)), "203.0.113.20"); rec.Code != 201 {
			t.Fatalf("join %d: %d", i, rec.Code)
		}
	}
	if rec := f.req("POST", "/api/join", joinBody(secret, "One more"), "203.0.113.20"); rec.Code != 429 {
		t.Fatalf("expected 429, got %d", rec.Code)
	}
	// Fill the campaign from other addresses.
	for i := maxNewGuestsPerClient; i < MaxGuestsPerCampaign; i++ {
		addr := fmt.Sprintf("203.0.113.%d", 100+i)
		if rec := f.req("POST", "/api/join", joinBody(secret, fmt.Sprint("P", i)), addr); rec.Code != 201 {
			t.Fatalf("join %d: %d", i, rec.Code)
		}
	}
	if rec := f.req("POST", "/api/join", joinBody(secret, "Overflow"), "198.51.100.200"); rec.Code != 409 || errCode(rec) != "campaign_full" {
		t.Fatalf("expected campaign_full, got %d %s", rec.Code, rec.Body)
	}
}

func TestSecretsStoredOnlyAsHashes(t *testing.T) {
	f := newFixture(t)
	c := f.newCampaign("Campaign")
	secret := f.invite(c.ID)
	g := browser{}
	f.guestReq(g, "POST", "/api/join", joinBody(secret, "Grog"))
	cred := g["__Host-gt_g_"+c.ID].Value
	var n int
	for _, v := range []string{secret, cred} {
		_ = f.store.db.QueryRow(`SELECT (SELECT count(*) FROM invitations WHERE secret_hash = ?) + (SELECT count(*) FROM guests WHERE credential_hash = ?)`, []byte(v), []byte(v)).Scan(&n)
		if n != 0 {
			t.Fatal("raw secret stored")
		}
	}
}

func TestDeletingCampaignRemovesInvitationsAndGuests(t *testing.T) {
	f := newFixture(t)
	c := f.newCampaign("Doomed")
	secret := f.invite(c.ID)
	g := browser{}
	f.guestReq(g, "POST", "/api/join", joinBody(secret, "Grog"))
	if err := f.campaigns.Delete(t.Context(), f.alice.ID, c.ID); err != nil {
		t.Fatal(err)
	}
	var n int
	_ = f.store.db.QueryRow(`SELECT (SELECT count(*) FROM invitations) + (SELECT count(*) FROM guests)`).Scan(&n)
	if n != 0 {
		t.Fatalf("%d rows remain after campaign deletion", n)
	}
	if s := f.playSession(g, c.ID); s.Guest != nil {
		t.Fatal("guest of deleted campaign still has a session")
	}
	if rec := f.guestReq(browser{}, "POST", "/api/join/lookup", lookupBody(secret)); rec.Code != 404 {
		t.Fatalf("link of deleted campaign: %d", rec.Code)
	}
}

func TestLastSeenIsThrottled(t *testing.T) {
	f := newFixture(t)
	c := f.newCampaign("Campaign")
	g := browser{}
	joined := decode[SessionResponse](t, f.guestReq(g, "POST", "/api/join", joinBody(f.invite(c.ID), "Grog")))
	f.clk.advance(10 * time.Minute)
	if s := f.playSession(g, c.ID); !s.Guest.LastSeenAt.Equal(joined.Guest.LastSeenAt) {
		t.Fatal("last seen updated within resolution")
	}
	f.clk.advance(lastSeenResolution)
	if s := f.playSession(g, c.ID); !s.Guest.LastSeenAt.After(joined.Guest.LastSeenAt) {
		t.Fatal("last seen not updated after resolution")
	}
}
