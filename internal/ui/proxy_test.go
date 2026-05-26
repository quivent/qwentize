package ui

import (
	"bufio"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

// ptUpstream is a fake model server. It answers the proxied endpoints the UI
// talks to and echoes the Authorization header it received so the bearer-
// injection test can assert on it.
func ptUpstream() http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		// Echo the bearer the proxy forwarded so tests can assert injection.
		w.Header().Set("X-Echo-Authorization", r.Header.Get("Authorization"))
		_, _ = io.WriteString(w, `{"status":"ok"}`)
	})

	mux.HandleFunc("/v1/models", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"object":"list","data":[{"id":"qwen"}]}`)
	})

	// Dedicated echo path used by the bearer-injection test.
	mux.HandleFunc("/v1/echo-auth", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, r.Header.Get("Authorization"))
	})

	// SSE handler: emit several data chunks with flushes between them, then DONE.
	mux.HandleFunc("/v1/chat/completions", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		flusher, ok := w.(http.Flusher)
		if !ok {
			http.Error(w, "no flusher", http.StatusInternalServerError)
			return
		}
		chunks := []string{
			`data: {"choices":[{"delta":{"content":"Hello"}}]}`,
			`data: {"choices":[{"delta":{"content":" world"}}]}`,
			`data: {"choices":[{"delta":{"content":"!"}}]}`,
		}
		for _, c := range chunks {
			_, _ = io.WriteString(w, c+"\n\n")
			flusher.Flush()
		}
		_, _ = io.WriteString(w, "data: [DONE]\n\n")
		flusher.Flush()
	})

	return mux
}

// ptNewHandler spins up the fake upstream, parses its URL, and returns a
// Handler proxying to it with no api key. It registers cleanup for the upstream.
func ptNewHandler(t *testing.T) (http.Handler, *httptest.Server) {
	t.Helper()
	up := httptest.NewServer(ptUpstream())
	t.Cleanup(up.Close)
	u, err := url.Parse(up.URL)
	if err != nil {
		t.Fatalf("parse upstream url %q: %v", up.URL, err)
	}
	return Handler(u, ""), up
}

func ptDo(t *testing.T, h http.Handler, method, path string) *http.Response {
	t.Helper()
	req := httptest.NewRequest(method, path, nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec.Result()
}

func ptBody(t *testing.T, resp *http.Response) string {
	t.Helper()
	b, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read body: %v", err)
	}
	_ = resp.Body.Close()
	return string(b)
}

func TestStaticIndex(t *testing.T) {
	h, _ := ptNewHandler(t)
	resp := ptDo(t, h, http.MethodGet, "/")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET / status = %d, want 200", resp.StatusCode)
	}
	if ct := resp.Header.Get("Content-Type"); !strings.Contains(ct, "text/html") {
		t.Errorf("GET / Content-Type = %q, want text/html", ct)
	}
	if body := ptBody(t, resp); !strings.Contains(body, "qwentize") {
		t.Errorf("GET / body missing %q", "qwentize")
	}
}

func TestStaticCSS(t *testing.T) {
	h, _ := ptNewHandler(t)
	resp := ptDo(t, h, http.MethodGet, "/css/tokens.css")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /css/tokens.css status = %d, want 200", resp.StatusCode)
	}
	if ct := resp.Header.Get("Content-Type"); !strings.Contains(ct, "text/css") {
		t.Errorf("GET /css/tokens.css Content-Type = %q, want text/css", ct)
	}
	if x := resp.Header.Get("X-Content-Type-Options"); x != "nosniff" {
		t.Errorf("X-Content-Type-Options = %q, want nosniff", x)
	}
}

func TestProxyHealth(t *testing.T) {
	h, _ := ptNewHandler(t)
	resp := ptDo(t, h, http.MethodGet, "/health")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /health status = %d, want 200", resp.StatusCode)
	}
	body := ptBody(t, resp)
	if !strings.Contains(body, `"status"`) || !strings.Contains(body, "ok") {
		t.Errorf("GET /health body = %q, want it to contain \"status\" and ok", body)
	}
}

// TestSSEStreaming drives a real server + real client so the proxy's immediate
// flushing (FlushInterval = -1) is actually exercised over the wire.
func TestSSEStreaming(t *testing.T) {
	h, _ := ptNewHandler(t)
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)

	for _, method := range []string{http.MethodGet, http.MethodPost} {
		t.Run(method, func(t *testing.T) {
			req, err := http.NewRequestWithContext(context.Background(), method, srv.URL+"/v1/chat/completions", nil)
			if err != nil {
				t.Fatalf("new request: %v", err)
			}
			resp, err := srv.Client().Do(req)
			if err != nil {
				t.Fatalf("do request: %v", err)
			}
			defer func() { _ = resp.Body.Close() }()

			if resp.StatusCode != http.StatusOK {
				t.Fatalf("status = %d, want 200", resp.StatusCode)
			}
			if ct := resp.Header.Get("Content-Type"); !strings.Contains(ct, "text/event-stream") {
				t.Errorf("Content-Type = %q, want text/event-stream", ct)
			}

			// Read the streamed body line-by-line via a bufio scanner.
			var sb strings.Builder
			sc := bufio.NewScanner(resp.Body)
			for sc.Scan() {
				sb.WriteString(sc.Text())
				sb.WriteByte('\n')
			}
			if err := sc.Err(); err != nil {
				t.Fatalf("scan body: %v", err)
			}
			got := sb.String()
			for _, want := range []string{"Hello", "world", "[DONE]"} {
				if !strings.Contains(got, want) {
					t.Errorf("streamed body missing %q; got:\n%s", want, got)
				}
			}
		})
	}
}

func TestSPAFallback(t *testing.T) {
	h, _ := ptNewHandler(t)
	resp := ptDo(t, h, http.MethodGet, "/some/deep/route")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /some/deep/route status = %d, want 200", resp.StatusCode)
	}
	if ct := resp.Header.Get("Content-Type"); !strings.Contains(ct, "text/html") {
		t.Errorf("SPA fallback Content-Type = %q, want text/html", ct)
	}
}

func TestMissingAssetIs404(t *testing.T) {
	h, _ := ptNewHandler(t)
	resp := ptDo(t, h, http.MethodGet, "/js/does-not-exist.js")
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("GET /js/does-not-exist.js status = %d, want 404", resp.StatusCode)
	}
	_ = ptBody(t, resp)
}

func TestBearerInjection(t *testing.T) {
	up := httptest.NewServer(ptUpstream())
	t.Cleanup(up.Close)
	u, err := url.Parse(up.URL)
	if err != nil {
		t.Fatalf("parse upstream url: %v", err)
	}
	h := Handler(u, "sk-test-123")

	// /v1/echo-auth returns the Authorization header the upstream observed.
	resp := ptDo(t, h, http.MethodGet, "/v1/echo-auth")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
	if got := ptBody(t, resp); got != "Bearer sk-test-123" {
		t.Errorf("upstream observed Authorization = %q, want %q", got, "Bearer sk-test-123")
	}

	// Belt-and-suspenders: the echoed header on /health should match too.
	resp2 := ptDo(t, h, http.MethodGet, "/health")
	if got := resp2.Header.Get("X-Echo-Authorization"); got != "Bearer sk-test-123" {
		t.Errorf("/health echoed Authorization = %q, want %q", got, "Bearer sk-test-123")
	}
	_ = ptBody(t, resp2)
}

func TestUpstreamDown502(t *testing.T) {
	// Stand up a server, capture its URL, then close it: the target is now a
	// dead address, so any proxied request must surface the 502.
	up := httptest.NewServer(ptUpstream())
	u, err := url.Parse(up.URL)
	if err != nil {
		t.Fatalf("parse upstream url: %v", err)
	}
	up.Close() // upstream is now unreachable

	h := Handler(u, "")
	resp := ptDo(t, h, http.MethodGet, "/health")
	if resp.StatusCode != http.StatusBadGateway {
		t.Fatalf("status = %d, want 502", resp.StatusCode)
	}
	if ct := resp.Header.Get("Content-Type"); !strings.Contains(ct, "application/json") {
		t.Errorf("502 Content-Type = %q, want application/json", ct)
	}
	body := ptBody(t, resp)
	if !strings.Contains(body, "cannot reach model server") {
		t.Errorf("502 body = %q, want it to contain %q", body, "cannot reach model server")
	}
}

func TestIsAPI(t *testing.T) {
	cases := []struct {
		path string
		want bool
	}{
		{"/v1/", true},
		{"/v1/chat/completions", true},
		{"/completion", true},
		{"/metrics", true},
		{"/slots", true},
		{"/props", true},
		{"/health", true},
		{"/v1/models", true},
		{"/", false},
		{"/index.html", false},
		{"/js/x.js", false},
		{"/css/a.css", false},
		{"/assets/icons.svg", false},
	}
	for _, tc := range cases {
		if got := isAPI(tc.path); got != tc.want {
			t.Errorf("isAPI(%q) = %v, want %v", tc.path, got, tc.want)
		}
	}
}
