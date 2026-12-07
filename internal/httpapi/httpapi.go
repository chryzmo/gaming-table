// Package httpapi holds JSON request/response helpers shared by API handlers.
// Every API error uses the envelope {"error":{"code","message"}}.
package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// MaxBodyBytes bounds JSON request bodies.
const MaxBodyBytes = 16 << 10

// ErrorResponse is the JSON error envelope.
type ErrorResponse struct {
	Error ErrorBody `json:"error"`
}

// ErrorBody carries a stable machine-readable code and a human message.
// Messages must never include internal details.
type ErrorBody struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// WriteJSON writes v as a JSON response with the given status.
func WriteJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// WriteError writes the standard error envelope.
func WriteError(w http.ResponseWriter, status int, code, message string) {
	WriteJSON(w, status, ErrorResponse{Error: ErrorBody{Code: code, Message: message}})
}

// NotFound reports a missing resource. It is also used when a resource exists
// but belongs to someone else, so responses never confirm that an ID exists.
func NotFound(w http.ResponseWriter) {
	WriteError(w, http.StatusNotFound, "not_found", "not found")
}

// Unauthorized reports a missing or invalid credential.
func Unauthorized(w http.ResponseWriter) {
	WriteError(w, http.StatusUnauthorized, "unauthorized", "sign in required")
}

// TooManyRequests reports throttling with a Retry-After header.
func TooManyRequests(w http.ResponseWriter, retryAfter time.Duration, message string) {
	w.Header().Set("Retry-After", strconv.Itoa(int(math.Ceil(retryAfter.Seconds()))))
	WriteError(w, http.StatusTooManyRequests, "rate_limited", message)
}

// Internal reports an unexpected server error without detail.
func Internal(w http.ResponseWriter) {
	WriteError(w, http.StatusInternalServerError, "internal", "internal server error")
}

// DecodeJSON reads a single JSON object from the request body into dst,
// rejecting non-JSON content types, unknown fields, trailing data and bodies
// over MaxBodyBytes. On failure it writes a 400/413/415 response and returns
// false.
func DecodeJSON(w http.ResponseWriter, r *http.Request, dst any) bool {
	ct := r.Header.Get("Content-Type")
	if mt, _, _ := strings.Cut(ct, ";"); !strings.EqualFold(strings.TrimSpace(mt), "application/json") {
		WriteError(w, http.StatusUnsupportedMediaType, "unsupported_media_type", "expected application/json")
		return false
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, MaxBodyBytes))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			WriteError(w, http.StatusRequestEntityTooLarge, "too_large", fmt.Sprintf("request body exceeds %d bytes", MaxBodyBytes))
			return false
		}
		WriteError(w, http.StatusBadRequest, "invalid_json", "malformed JSON request body")
		return false
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		WriteError(w, http.StatusBadRequest, "invalid_json", "unexpected data after JSON object")
		return false
	}
	return true
}
