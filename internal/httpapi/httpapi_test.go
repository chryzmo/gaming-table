package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type payload struct {
	Name string `json:"name"`
}

func decode(contentType, body string) (*httptest.ResponseRecorder, payload, bool) {
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	var p payload
	ok := DecodeJSON(rec, req, &p)
	return rec, p, ok
}

func TestDecodeJSON(t *testing.T) {
	if _, p, ok := decode("application/json; charset=utf-8", `{"name":"a"}`); !ok || p.Name != "a" {
		t.Fatalf("valid body rejected: %+v", p)
	}
	cases := []struct {
		name, ct, body, code string
		status               int
	}{
		{"form content type", "application/x-www-form-urlencoded", `{"name":"a"}`, "unsupported_media_type", 415},
		{"missing content type", "", `{"name":"a"}`, "unsupported_media_type", 415},
		{"unknown field", "application/json", `{"name":"a","admin":true}`, "invalid_json", 400},
		{"malformed", "application/json", `{"name":`, "invalid_json", 400},
		{"trailing data", "application/json", `{"name":"a"}{"name":"b"}`, "invalid_json", 400},
		{"too large", "application/json", `{"name":"` + strings.Repeat("x", MaxBodyBytes) + `"}`, "too_large", 413},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			rec, _, ok := decode(c.ct, c.body)
			var e ErrorResponse
			_ = json.Unmarshal(rec.Body.Bytes(), &e)
			if ok || rec.Code != c.status || e.Error.Code != c.code {
				t.Fatalf("got ok=%v %d %q", ok, rec.Code, rec.Body.String())
			}
		})
	}
}
