package ui

import (
	"io/fs"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
	"time"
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

// proxyTransport is a stream-safe RoundTripper for the model proxy. It bounds
// the connection-establishment phase (dial, TLS handshake, response *headers*)
// so a dead upstream surfaces the 502 quickly, but it deliberately sets NO
// whole-response timeout: a single chat completion can stream tokens for many
// minutes and must never be cut off mid-generation. ResponseHeaderTimeout is
// safe because the model server emits headers before the first SSE byte.
func proxyTransport() *http.Transport {
	return &http.Transport{
		Proxy: http.ProxyFromEnvironment,
		DialContext: (&net.Dialer{
			Timeout:   10 * time.Second,
			KeepAlive: 30 * time.Second,
		}).DialContext,
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          32,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		ExpectContinueTimeout: 1 * time.Second,
		ResponseHeaderTimeout: 60 * time.Second,
		// No (Read/Write)Timeout and no Client.Timeout anywhere: streaming bodies
		// stay open as long as the model keeps producing tokens.
	}
}

// Handler builds the HTTP handler: a reverse proxy to target for API paths, and
// the embedded web app for everything else. apiKey, if set, is injected as a
// bearer token on proxied requests (for servers started with --api-key).
func Handler(target *url.URL, apiKey string) http.Handler {
	rp := httputil.NewSingleHostReverseProxy(target)
	rp.Transport = proxyTransport()
	rp.FlushInterval = -1 // flush immediately — required for SSE token streaming
	baseDirector := rp.Director
	rp.Director = func(r *http.Request) {
		// Capture the original client-facing values before the base director
		// rewrites scheme/host/path. ReverseProxy's director preserves the
		// query string (RawQuery is joined onto the target) and leaves the
		// request body untouched.
		origHost := r.Host
		origProto := "http"
		if r.TLS != nil {
			origProto = "https"
		}

		baseDirector(r)
		r.Host = target.Host

		// Standard reverse-proxy forwarding hints. ReverseProxy already appends
		// X-Forwarded-For; add Proto/Host (only if not already set by an
		// upstream-of-us proxy) so the model server can reconstruct the original
		// request if it cares to. Never clobber an existing chain value.
		if r.Header.Get("X-Forwarded-Proto") == "" {
			r.Header.Set("X-Forwarded-Proto", origProto)
		}
		if r.Header.Get("X-Forwarded-Host") == "" && origHost != "" {
			r.Header.Set("X-Forwarded-Host", origHost)
		}

		if apiKey != "" {
			r.Header.Set("Authorization", "Bearer "+apiKey)
		}
	}
	rp.ErrorHandler = func(w http.ResponseWriter, r *http.Request, err error) {
		// Keep the existing, actionable 502 JSON shape the JS client expects.
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("X-Content-Type-Options", "nosniff")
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
		// nosniff on every static response, including the SPA fallback below.
		w.Header().Set("X-Content-Type-Options", "nosniff")

		clean := strings.TrimPrefix(r.URL.Path, "/")
		if clean == "" {
			clean = "index.html"
		}
		if _, err := fs.Stat(f, clean); err != nil {
			// Unknown path with no extension -> SPA shell; else 404 via file server.
			base := clean[strings.LastIndex(clean, "/")+1:]
			if !strings.Contains(base, ".") {
				r2 := r.Clone(r.Context())
				r2.URL.Path = "/"
				http.ServeFileFS(w, r2, f, "index.html")
				return
			}
		}
		if strings.HasPrefix(clean, "assets/") || strings.HasPrefix(clean, "css/") || strings.HasPrefix(clean, "js/") {
			w.Header().Set("Cache-Control", "no-cache") // dev-friendly; bytes are tiny
		}
		fileServer.ServeHTTP(w, r)
	})
}
