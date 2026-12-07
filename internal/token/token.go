// Package token generates opaque identifiers and secret bearer tokens.
// Secrets are stored only as hashes; see Hash.
package token

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base32"
	"encoding/base64"
)

var idEncoding = base32.NewEncoding("abcdefghijklmnopqrstuvwxyz234567").WithPadding(base32.NoPadding)

// NewID returns a random, URL-safe, 128-bit opaque identifier (26 characters).
// IDs are not secrets: authorization never relies on an ID being unguessable.
func NewID() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b) // crypto/rand.Read never returns an error
	return idEncoding.EncodeToString(b)
}

// NewSecret returns a random 256-bit secret, base64url-encoded (43 characters).
func NewSecret() string {
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

// Hash returns the SHA-256 digest of a secret for storage and lookup. A fast
// hash is appropriate because secrets carry 256 bits of entropy; passwords use
// Argon2id instead.
func Hash(secret string) []byte {
	sum := sha256.Sum256([]byte(secret))
	return sum[:]
}
