// Package ui embeds the qwentize web interface (the replacement for the default
// llama.cpp / Qwen web chat UI) and serves it alongside a reverse proxy to the
// model endpoint. The whole web app ships inside the qwentize binary — no build
// step, no node, no runtime CDN — consistent with the rest of qwentize.
package ui

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var distFS embed.FS

// Dist returns the embedded web app rooted at the dist directory.
func Dist() fs.FS {
	sub, err := fs.Sub(distFS, "dist")
	if err != nil {
		panic("ui: embed dist: " + err.Error()) // build-time guarantee
	}
	return sub
}
