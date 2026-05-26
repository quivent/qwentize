package ui

import (
	"io/fs"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
)

// apiPrefixes are the paths forwarded to the model server. Everything else is
// served from the embedded web app. These cover the OpenAI-compatible surface
// plus llama.cpp's native endpoints that the UI's live panels use.
var apiPrefixes = []string{
	"/v1/", "/completion", "/completions", "/props", "/health",
	"/slots", "/metrics", "/models", "/tokenize", "/detokenize", "/embedding",
}

func isAPI(p string) bool {
	for _, pre := range apiPrefixes {
		if p == strings.TrimRight(pre, "/") || strings.HasPrefix(p, pre) {
			return true
		}
	}
	return false
}

// Handler builds the HTTP handler: a reverse proxy to target for API paths, and
// the embedded web app for everything else. apiKey, if set, is injected as a
// bearer token on proxied requests (for servers started with --api-key).
func Handler(target *url.URL, apiKey string) http.Handler {
	rp := httputil.NewSingleHostReverseProxy(target)
	rp.FlushInterval = -1 // flush immediately — required for SSE token streaming
	baseDirector := rp.Director
	rp.Director = func(r *http.Request) {
		baseDirector(r)
		r.Host = target.Host
		if apiKey != "" {
			r.Header.Set("Authorization", "Bearer "+apiKey)
		}
	}
	rp.ErrorHandler = func(w http.ResponseWriter, r *http.Request, err error) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadGateway)
		_, _ = w.Write([]byte(`{"error":{"message":"qwentize ui: cannot reach model server at ` + target.String() + ` — is it up? run: qwentize serve <model.gguf>"}}`))
	}

	static := staticHandler(Dist())

	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if isAPI(r.URL.Path) {
			rp.ServeHTTP(w, r)
			return
		}
		static.ServeHTTP(w, r)
	})
	return mux
}

// staticHandler serves the embedded app, with index.html as the SPA fallback
// for unknown non-asset paths and sensible cache headers for hashed-ish assets.
func staticHandler(f fs.FS) http.Handler {
	fileServer := http.FileServerFS(f)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		clean := strings.TrimPrefix(r.URL.Path, "/")
		if clean == "" {
			clean = "index.html"
		}
		if _, err := fs.Stat(f, clean); err != nil {
			// Unknown path with no extension -> SPA shell; else 404 via file server.
			if !strings.Contains(clean[strings.LastIndex(clean, "/")+1:], ".") {
				r2 := r.Clone(r.Context())
				r2.URL.Path = "/"
				http.ServeFileFS(w, r2, f, "index.html")
				return
			}
		}
		if strings.HasPrefix(clean, "assets/") || strings.HasPrefix(clean, "css/") || strings.HasPrefix(clean, "js/") {
			w.Header().Set("Cache-Control", "no-cache") // dev-friendly; bytes are tiny
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		fileServer.ServeHTTP(w, r)
	})
}
