package main

import (
	"flag"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"time"

	"github.com/quivent/qwentize/internal/ui"
)

// cmdUI serves the embedded qwentize web interface — the replacement for the
// default llama.cpp / Qwen web chat UI — and reverse-proxies the model endpoint
// so the browser never needs CORS or a key. Point it at any configured endpoint
// with -e (defaults to the config default, same as `talk`).
func cmdUI(cfg Config, args []string) error {
	fs := flag.NewFlagSet("ui", flag.ExitOnError)
	port := fs.Int("port", 8088, "listen port for the UI")
	host := fs.String("host", "127.0.0.1", "listen host")
	ep := fs.String("e", "", "model endpoint name or URL to proxy (default: config default_endpoint)")
	key := fs.String("key", os.Getenv("QWENTIZE_API_KEY"), "bearer key injected on proxied calls (default $QWENTIZE_API_KEY)")
	open := fs.Bool("open", true, "open the UI in your browser")
	_ = fs.Parse(args)

	name, base, err := cfg.endpoint(*ep)
	if err != nil {
		return err
	}
	target, err := url.Parse(base)
	if err != nil {
		return fmt.Errorf("bad endpoint URL %q: %w", base, err)
	}

	addr := fmt.Sprintf("%s:%d", *host, *port)
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return fmt.Errorf("cannot listen on %s: %w (try --port)", addr, err)
	}

	uiURL := fmt.Sprintf("http://%s/", addr)
	section("ui — qwentize web interface")
	kv("serving", uiURL)
	kv("proxying", name+" "+dim(base))
	kv("stats", uiURL+"stats"+dim("  (parallel, context window, tok/s)"))
	kv("bench", uiURL+"bench"+dim("  (?n=128 — measure decode tok/s)"))
	info(dim("the chat UI replaces the default llama.cpp web UI; Ctrl-C to stop"))

	// /stats + /bench are served locally (computed from the upstream); everything
	// else falls through to the proxy + embedded app. Registered as exact
	// patterns so they win over the proxy's "/" catch-all.
	mux := http.NewServeMux()
	mux.Handle("/stats", ui.StatsHandler(target, *key))
	mux.Handle("/bench", ui.BenchHandler(target, *key))
	mux.Handle("/", ui.Handler(target, *key))

	srv := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
	}

	if *open {
		go func() {
			time.Sleep(350 * time.Millisecond)
			if opener, err := openBrowser(uiURL); err == nil {
				okMark("opened in browser via " + opener)
			} else {
				info(dim("open this URL yourself: " + uiURL))
			}
		}()
	}
	if err := srv.Serve(ln); err != nil && err != http.ErrServerClosed {
		return err
	}
	return nil
}
