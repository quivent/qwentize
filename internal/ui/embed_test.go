package ui

import (
	"io/fs"
	"testing"
)

// etReadAll opens name from the embedded web app (Dist()) and returns its
// bytes, failing the test if the file is missing or unreadable.
func etReadAll(t *testing.T, f fs.FS, name string) []byte {
	t.Helper()
	b, err := fs.ReadFile(f, name)
	if err != nil {
		t.Fatalf("embedded %q: %v", name, err)
	}
	return b
}

// TestEmbedFiles asserts the web app's load-bearing files are baked into the
// binary via go:embed and are non-empty — the contract behind a single,
// dependency-free, fully-offline `qwentize ui`.
func TestEmbedFiles(t *testing.T) {
	dist := Dist()

	files := []string{
		"index.html",
		"css/main.css",
		"css/tokens.css",
		"js/main.js",
		"js/registry.js",
		"assets/icons.svg",
	}

	for _, name := range files {
		t.Run(name, func(t *testing.T) {
			b := etReadAll(t, dist, name)
			if len(b) == 0 {
				t.Errorf("embedded %q is empty; want non-empty bytes", name)
			}
		})
	}
}
