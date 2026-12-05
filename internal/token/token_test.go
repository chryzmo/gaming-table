package token

import (
	"bytes"
	"regexp"
	"testing"
)

func TestNewIDFormatAndUniqueness(t *testing.T) {
	re := regexp.MustCompile(`^[a-z2-7]{26}$`)
	seen := map[string]bool{}
	for range 1000 {
		id := NewID()
		if !re.MatchString(id) {
			t.Fatalf("bad id %q", id)
		}
		if seen[id] {
			t.Fatalf("duplicate id %q", id)
		}
		seen[id] = true
	}
}

func TestNewSecretFormat(t *testing.T) {
	re := regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)
	a, b := NewSecret(), NewSecret()
	if !re.MatchString(a) || a == b {
		t.Fatalf("bad secrets %q %q", a, b)
	}
}

func TestHash(t *testing.T) {
	if !bytes.Equal(Hash("x"), Hash("x")) || bytes.Equal(Hash("x"), Hash("y")) || len(Hash("x")) != 32 {
		t.Fatal("Hash must be a deterministic 32-byte digest")
	}
}
