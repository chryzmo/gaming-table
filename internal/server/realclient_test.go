package server

import (
	"net/http"
	"net/http/httptest"
	"net/netip"
	"testing"
)

func TestRealClient(t *testing.T) {
	trusted := []netip.Prefix{
		netip.MustParsePrefix("10.89.0.10/32"),
		netip.MustParsePrefix("fd00::/8"),
	}
	seen := ""
	h := realClient(trusted, http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		seen = r.RemoteAddr
	}))
	for _, tc := range []struct {
		name, peer string
		xff        []string
		want       string
	}{
		{"untrusted peer: header ignored", "203.0.113.7:5555", []string{"198.51.100.1"}, "203.0.113.7:5555"},
		{"trusted proxy: client from header", "10.89.0.10:4000", []string{"198.51.100.1"}, "198.51.100.1:0"},
		{"client-supplied entries on the left are ignored", "10.89.0.10:4000", []string{"1.2.3.4, 198.51.100.1"}, "198.51.100.1:0"},
		{"several header lines", "10.89.0.10:4000", []string{"1.2.3.4", "198.51.100.1"}, "198.51.100.1:0"},
		{"chained trusted proxies are skipped", "[fd00::1]:4000", []string{"198.51.100.1, 10.89.0.10"}, "198.51.100.1:0"},
		{"IPv6 client", "10.89.0.10:4000", []string{"2001:db8::5"}, "[2001:db8::5]:0"},
		{"IPv4-mapped client", "10.89.0.10:4000", []string{"::ffff:198.51.100.1"}, "198.51.100.1:0"},
		{"no header: the proxy", "10.89.0.10:4000", nil, "10.89.0.10:4000"},
		{"garbage nearest the proxy: the proxy", "10.89.0.10:4000", []string{"198.51.100.1, unknown"}, "10.89.0.10:4000"},
		{"only trusted entries: the proxy", "10.89.0.10:4000", []string{"10.89.0.10"}, "10.89.0.10:4000"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest("GET", "/", nil)
			r.RemoteAddr = tc.peer
			for _, v := range tc.xff {
				r.Header.Add("X-Forwarded-For", v)
			}
			h.ServeHTTP(httptest.NewRecorder(), r)
			if seen != tc.want {
				t.Errorf("RemoteAddr = %q, want %q", seen, tc.want)
			}
		})
	}
}

func TestRealClientDisabledWithoutTrustedProxies(t *testing.T) {
	seen := ""
	h := realClient(nil, http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		seen = r.RemoteAddr
	}))
	r := httptest.NewRequest("GET", "/", nil)
	r.RemoteAddr = "10.89.0.10:4000"
	r.Header.Set("X-Forwarded-For", "198.51.100.1")
	h.ServeHTTP(httptest.NewRecorder(), r)
	if seen != "10.89.0.10:4000" {
		t.Errorf("RemoteAddr = %q, want the peer", seen)
	}
}
