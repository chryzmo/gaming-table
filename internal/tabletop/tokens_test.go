package tabletop

import (
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
)

// artDir holds the bundled silhouettes that the frontend serves.
const artDir = "../../web/public/tokens"

func TestArtsMatchBundledFiles(t *testing.T) {
	entries, err := os.ReadDir(artDir)
	if err != nil {
		t.Fatal(err)
	}
	var files []string
	for _, e := range entries {
		if name, ok := strings.CutSuffix(e.Name(), ".svg"); ok {
			files = append(files, name)
		}
	}
	slices.Sort(files)
	if !slices.Equal(files, Arts) {
		t.Fatalf("Arts %v, but %s has %v (keep Arts sorted)", Arts, artDir, files)
	}
	for _, a := range Arts {
		if !regexp.MustCompile(`^[a-z]{1,32}$`).MatchString(a) {
			t.Errorf("art name %q must be 1-32 lower-case letters", a)
		}
	}
}

// The silhouettes are served from the application's origin, so they must
// stay inert: no scripts, event handlers, links or embedded documents.
func TestBundledArtIsInert(t *testing.T) {
	allowed := regexp.MustCompile(`^<(svg|/svg|path|circle|ellipse|rect|g|/g)[\s>/]`)
	active := regexp.MustCompile(`(?i)(<script|<foreignobject|<image|<use|\bhref\b|\bon[a-z]+\s*=|url\(|<!entity|<!doctype)`)
	for _, a := range Arts {
		b, err := os.ReadFile(filepath.Join(artDir, a+".svg"))
		if err != nil {
			t.Fatal(err)
		}
		s := string(b)
		if active.MatchString(s) {
			t.Errorf("%s.svg contains active or external content", a)
		}
		for _, tag := range regexp.MustCompile(`<[^>]*>`).FindAllString(s, -1) {
			if !allowed.MatchString(tag) {
				t.Errorf("%s.svg: unexpected element %.40s", a, tag)
			}
		}
		if len(b) > 4096 {
			t.Errorf("%s.svg is %d bytes; keep silhouettes simple", a, len(b))
		}
	}
}
