package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/quivent/qwentize/internal/term"
)

// The `server` suite is the observability side of a running server: status,
// metrics, and a live load benchmark — the numbers a custom serving UI wants.
// Every command supports --json so the output drops straight into another
// program. (This is the *served* path; the top-level `metrics` command runs
// llama-bench on a GGUF file offline instead.)
func cmdServer(cfg Config, args []string) error {
	if len(args) == 0 {
		serverUsage()
		return nil
	}
	sub, rest := args[0], args[1:]
	switch sub {
	case "status":
		return srvStatus(cfg, rest)
	case "metrics":
		return srvMetrics(cfg, rest)
	case "bench", "benchmark", "load":
		return srvBench(cfg, rest)
	case "-h", "--help", "help":
		serverUsage()
		return nil
	default:
		return fmt.Errorf("unknown server subcommand %q — run `qwentize server help`", sub)
	}
}

// cmdBench is the top-level alias for `server bench` — load-test a server.
func cmdBench(cfg Config, args []string) error { return srvBench(cfg, args) }

func serverUsage() {
	fmt.Printf("%s %s — observe a running qwen/llama server\n\n", term.Hex(), term.Bold(term.Cyan.S("server")))
	fmt.Printf("usage: %s %s\n\n", term.Bold("qwentize server"), term.InkFaint.S("<subcommand> [args]"))
	rows := [][2]string{
		{"status", "health + model + ctx + slots (busy/idle) + kv-cache + request counts"},
		{"metrics", "scrape the server's Prometheus /metrics (--watch N to refresh)"},
		{"bench", "load-test it: TTFT, decode tok/s, aggregate throughput, latency p50/p95"},
	}
	for _, r := range rows {
		fmt.Printf("  %s %s %s\n", term.Bold(term.Pad(r[0], 9)), term.Cyan.S("│"), r[1])
	}
	fmt.Printf("\ncommon flags: %s  %s   %s\n",
		term.Cyan.S("-e <endpoint|url>"), term.Cyan.S("--json"),
		term.InkFaint.S("(`bench` is also top-level: `qwentize bench`)"))
	fmt.Printf("%s\n", term.InkFaint.S("needs `qwentize serve` with --metrics/--slots (on by default)."))
}

// --- status ---

type serverStatus struct {
	Endpoint       string  `json:"endpoint"`
	URL            string  `json:"url"`
	Up             bool    `json:"up"`
	Health         string  `json:"health,omitempty"`
	Model          string  `json:"model,omitempty"`
	NCtx           int     `json:"n_ctx,omitempty"`
	Slots          int     `json:"slots,omitempty"`
	SlotsBusy      int     `json:"slots_busy"`
	KVCacheUsage   float64 `json:"kv_cache_usage"`
	Processing     int     `json:"requests_processing"`
	Deferred       int     `json:"requests_deferred"`
	PredictedTokps float64 `json:"predicted_tokens_per_sec"`
}

func srvStatus(cfg Config, args []string) error {
	fs := flag.NewFlagSet("server status", flag.ExitOnError)
	ep := fs.String("e", "", "endpoint name or URL")
	key := fs.String("key", os.Getenv("QWENTIZE_API_KEY"), "bearer API key")
	asJSON := fs.Bool("json", false, "emit JSON")
	_ = fs.Parse(args)
	name, base, err := cfg.endpoint(*ep)
	if err != nil {
		return err
	}

	st := serverStatus{Endpoint: name, URL: base}
	var h struct {
		Status string `json:"status"`
	}
	if err := getJSON(base, "/health", *key, &h); err != nil {
		if *asJSON {
			return emitJSON(st)
		}
		term.Section("status — " + name)
		term.KV("endpoint", term.Cyan.S(base))
		term.Fail("unreachable: " + err.Error())
		return nil
	}
	st.Up = true
	st.Health = h.Status
	if st.Health == "" {
		st.Health = "ok"
	}

	var p struct {
		ModelPath  string `json:"model_path"`
		TotalSlots int    `json:"total_slots"`
		DGS        struct {
			NCtx int `json:"n_ctx"`
		} `json:"default_generation_settings"`
	}
	if getJSON(base, "/props", *key, &p) == nil {
		if p.ModelPath != "" {
			st.Model = filepath.Base(p.ModelPath)
		}
		st.NCtx = p.DGS.NCtx
		st.Slots = p.TotalSlots
	}

	// /slots gives per-slot state (needs `serve --slots`); count the busy ones.
	var slots []struct {
		State int `json:"state"`
	}
	if getJSON(base, "/slots", *key, &slots) == nil && len(slots) > 0 {
		st.Slots = len(slots)
		for _, s := range slots {
			if s.State != 0 {
				st.SlotsBusy++
			}
		}
	}

	if m, err := scrapeMetrics(base, *key); err == nil {
		st.KVCacheUsage = m["llamacpp:kv_cache_usage_ratio"]
		st.Processing = int(m["llamacpp:requests_processing"])
		st.Deferred = int(m["llamacpp:requests_deferred"])
		st.PredictedTokps = m["llamacpp:predicted_tokens_seconds"]
	}

	if *asJSON {
		return emitJSON(st)
	}
	term.Section("status — " + name)
	term.KV("endpoint", term.Cyan.S(base))
	term.KV("status", term.Jade.S("● "+st.Health))
	if st.Model != "" {
		term.KV("model", term.Cyan.S(st.Model))
	}
	if st.NCtx > 0 {
		term.KV("context", strconv.Itoa(st.NCtx))
	}

	// health/slots as a honeycomb tree: a node per slot, jade=busy, faint=idle.
	root := term.NewNode("server").With(term.Jade, st.Health)
	if st.Slots > 0 {
		slotsNode := root.Child("slots").With(term.Cyan,
			fmt.Sprintf("%d total · %d busy · %d idle", st.Slots, st.SlotsBusy, st.Slots-st.SlotsBusy))
		for i := 0; i < st.Slots; i++ {
			if i < st.SlotsBusy {
				slotsNode.Child(fmt.Sprintf("slot %d", i)).With(term.Jade, "busy")
			} else {
				slotsNode.Child(fmt.Sprintf("slot %d", i)).With(term.InkFaint, "idle")
			}
		}
	}
	kvc := term.Jade
	if st.KVCacheUsage >= 0.9 {
		kvc = term.Loss
	} else if st.KVCacheUsage >= 0.6 {
		kvc = term.Gold
	}
	root.Child("kv cache").With(kvc, fmt.Sprintf("%.1f%% used", st.KVCacheUsage*100))
	root.Child("requests").With(term.Ink, fmt.Sprintf("%d processing · %d deferred", st.Processing, st.Deferred))
	if st.PredictedTokps > 0 {
		root.Child("gen rate").With(term.Gold, fmt.Sprintf("%.1f tok/s (last)", st.PredictedTokps))
	}
	fmt.Print(root.Render())
	return nil
}

// --- metrics (Prometheus /metrics scrape) ---

func srvMetrics(cfg Config, args []string) error {
	fs := flag.NewFlagSet("server metrics", flag.ExitOnError)
	ep := fs.String("e", "", "endpoint name or URL")
	key := fs.String("key", os.Getenv("QWENTIZE_API_KEY"), "bearer API key")
	asJSON := fs.Bool("json", false, "emit the full metric map as JSON")
	watch := fs.Int("watch", 0, "refresh every N seconds (0 = once)")
	_ = fs.Parse(args)
	name, base, err := cfg.endpoint(*ep)
	if err != nil {
		return err
	}

	render := func() error {
		m, err := scrapeMetrics(base, *key)
		if err != nil {
			return fmt.Errorf("%v — start the server with `qwentize serve --metrics`", err)
		}
		if *asJSON {
			return emitJSON(m)
		}
		term.Section("metrics — " + name)
		term.KV("endpoint", term.Cyan.S(base))
		rows := []struct {
			label, key, unit string
			color            term.Color
		}{
			{"gen tok/s (now)", "llamacpp:predicted_tokens_seconds", "", term.Gold},
			{"prompt tok/s (now)", "llamacpp:prompt_tokens_seconds", "", term.Gold},
			{"kv cache usage", "llamacpp:kv_cache_usage_ratio", "%", term.Jade},
			{"kv cache tokens", "llamacpp:kv_cache_tokens", "", term.Ink},
			{"requests processing", "llamacpp:requests_processing", "", term.Ink},
			{"requests deferred", "llamacpp:requests_deferred", "", term.Ink},
			{"tokens generated", "llamacpp:tokens_predicted_total", "", term.Cyan},
			{"prompt tokens", "llamacpp:prompt_tokens_total", "", term.Cyan},
		}
		for _, r := range rows {
			v, ok := m[r.key]
			if !ok {
				continue
			}
			if r.unit == "%" {
				term.KV(r.label, r.color.S(fmt.Sprintf("%.1f%%", v*100)))
			} else {
				term.KV(r.label, r.color.S(trimFloat(v)))
			}
		}
		return nil
	}

	if *watch <= 0 {
		return render()
	}
	for {
		fmt.Print("\033[H\033[2J") // clear screen
		if err := render(); err != nil {
			return err
		}
		term.Info(term.InkFaint.S(fmt.Sprintf("watching %s every %ds — Ctrl-C to stop", name, *watch)))
		time.Sleep(time.Duration(*watch) * time.Second)
	}
}

// scrapeMetrics fetches /metrics and parses the Prometheus text format into a
// name→value map (labels stripped; llama-server metrics carry none).
func scrapeMetrics(base, key string) (map[string]float64, error) {
	txt, err := getText(base, "/metrics", key)
	if err != nil {
		return nil, err
	}
	m := map[string]float64{}
	for _, line := range strings.Split(txt, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		name := fields[0]
		if i := strings.IndexByte(name, '{'); i >= 0 {
			name = name[:i]
		}
		if v, err := strconv.ParseFloat(fields[len(fields)-1], 64); err == nil {
			m[name] = v
		}
	}
	return m, nil
}

// --- bench (live load test) ---

type benchResult struct {
	ttft   time.Duration
	total  time.Duration
	tokens int
	err    error
}

type benchSummary struct {
	Endpoint        string  `json:"endpoint"`
	URL             string  `json:"url"`
	Requests        int     `json:"requests"`
	Concurrency     int     `json:"concurrency"`
	Completed       int     `json:"completed"`
	Failures        int     `json:"failures"`
	WallSeconds     float64 `json:"wall_seconds"`
	RequestsPerSec  float64 `json:"requests_per_sec"`
	TotalTokens     int     `json:"total_tokens"`
	AggregateTokps  float64 `json:"aggregate_tok_per_sec"`   // sum across all streams ÷ wall
	DecodeTokpsMean float64 `json:"decode_tok_per_sec_mean"` // per stream, excludes prefill/TTFT
	TTFTmsMean      float64 `json:"ttft_ms_mean"`
	TTFTmsP50       float64 `json:"ttft_ms_p50"`
	TTFTmsP95       float64 `json:"ttft_ms_p95"`
	LatencyMsP50    float64 `json:"latency_ms_p50"`
	LatencyMsP95    float64 `json:"latency_ms_p95"`
}

func srvBench(cfg Config, args []string) error {
	fs := flag.NewFlagSet("server bench", flag.ExitOnError)
	ep := fs.String("e", "", "endpoint name or URL")
	key := fs.String("key", os.Getenv("QWENTIZE_API_KEY"), "bearer API key")
	model := fs.String("m", "", "model name (server default if empty)")
	n := fs.Int("n", 8, "total requests to send")
	conc := fs.Int("c", 1, "concurrent requests")
	maxTok := fs.Int("max", 128, "max tokens per request")
	prompt := fs.String("p", "Write a short paragraph about the sea.", "prompt")
	asJSON := fs.Bool("json", false, "emit JSON summary")
	_ = fs.Parse(args)
	name, base, err := cfg.endpoint(*ep)
	if err != nil {
		return err
	}
	if *conc < 1 {
		*conc = 1
	}
	if *n < 1 {
		*n = 1
	}
	if *conc > *n {
		*conc = *n
	}

	if !*asJSON {
		term.Section("bench — " + name)
		term.KV("endpoint", term.Cyan.S(base))
		term.KV("requests", fmt.Sprintf("%d  %s", *n, term.InkFaint.S(fmt.Sprintf("(concurrency %d)", *conc))))
		term.KV("max tokens", strconv.Itoa(*maxTok))
	}

	req := chatReq{
		Model:         *model,
		Messages:      []chatMsg{{"user", *prompt}},
		Temperature:   0.7,
		MaxTokens:     *maxTok,
		StreamOptions: &streamOpts{IncludeUsage: true},
	}

	results := make([]benchResult, *n)
	jobs := make(chan int)
	var wg sync.WaitGroup
	var done int64
	wallStart := time.Now()
	for w := 0; w < *conc; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range jobs {
				results[i] = benchOnce(base, *key, req)
				d := atomic.AddInt64(&done, 1)
				if !*asJSON {
					fmt.Printf("\r  %s %s", term.Hex(), term.InkFaint.S(fmt.Sprintf("running… %d/%d", d, *n)))
				}
			}
		}()
	}
	for i := 0; i < *n; i++ {
		jobs <- i
	}
	close(jobs)
	wg.Wait()
	wall := time.Since(wallStart)
	if !*asJSON {
		fmt.Print("\r\033[K") // clear the progress line
	}

	// aggregate the successful runs. decode rate excludes the prefill: the
	// first token lands at TTFT, the remaining (tokens-1) are produced in
	// (total-ttft), so decode = (tokens-1)/(total-ttft). Dividing by total
	// instead would fold prefill latency into the rate and understate it.
	var ttfts, totals, decTps []float64
	totalTokens, fails := 0, 0
	for _, r := range results {
		if r.err != nil {
			fails++
			continue
		}
		totalTokens += r.tokens
		ttfts = append(ttfts, float64(r.ttft.Microseconds())/1000)
		totals = append(totals, float64(r.total.Microseconds())/1000)
		if decode := r.total - r.ttft; decode > 0 && r.tokens > 1 {
			decTps = append(decTps, float64(r.tokens-1)/decode.Seconds())
		}
	}
	ok := *n - fails
	sum := benchSummary{
		Endpoint:        name,
		URL:             base,
		Requests:        *n,
		Concurrency:     *conc,
		Completed:       ok,
		Failures:        fails,
		WallSeconds:     wall.Seconds(),
		RequestsPerSec:  float64(ok) / wall.Seconds(),
		TotalTokens:     totalTokens,
		AggregateTokps:  float64(totalTokens) / wall.Seconds(),
		DecodeTokpsMean: mean(decTps),
		TTFTmsMean:      mean(ttfts),
		TTFTmsP50:       pct(ttfts, 50),
		TTFTmsP95:       pct(ttfts, 95),
		LatencyMsP50:    pct(totals, 50),
		LatencyMsP95:    pct(totals, 95),
	}

	if *asJSON {
		return emitJSON(sum)
	}
	fmt.Println()

	// throughput / TTFT / latency as a metric|value table; numbers right-aligned.
	// a small gold bar visualizes the two tok/s rows against the higher of them.
	maxTps := sum.AggregateTokps
	if sum.DecodeTokpsMean > maxTps {
		maxTps = sum.DecodeTokpsMean
	}
	okTag := term.Jade.S(strconv.Itoa(sum.Completed) + " ok")
	if sum.Failures > 0 {
		okTag += term.InkFaint.S(" · ") + term.Loss.S(strconv.Itoa(sum.Failures)+" failed")
	} else {
		okTag += term.InkFaint.S(" · 0 failed")
	}

	tbl := term.NewTable("metric", "value", "").Right(1)
	tbl.Row("completed", okTag, "")
	tbl.Row("wall time", fmt.Sprintf("%.2fs", sum.WallSeconds), "")
	tbl.Row("decode tok/s", term.Gold.S(fmt.Sprintf("%.1f", sum.DecodeTokpsMean)),
		bar(sum.DecodeTokpsMean, maxTps)+term.InkFaint.S(" per stream, excl. prefill"))
	tbl.Row("throughput", term.Gold.S(fmt.Sprintf("%.1f", sum.AggregateTokps)),
		bar(sum.AggregateTokps, maxTps)+term.InkFaint.S(fmt.Sprintf(" aggregate · %.1f req/s", sum.RequestsPerSec)))
	tbl.Row("TTFT (ms)", fmt.Sprintf("%.0f", sum.TTFTmsMean),
		term.InkFaint.S(fmt.Sprintf("mean · %.0f p50 · %.0f p95", sum.TTFTmsP50, sum.TTFTmsP95)))
	tbl.Row("latency (ms)", fmt.Sprintf("%.0f", sum.LatencyMsP50),
		term.InkFaint.S(fmt.Sprintf("p50 · %.0f p95", sum.LatencyMsP95)))
	fmt.Print(tbl.Render())

	if fails > 0 {
		term.Warn(fmt.Sprintf("%d request(s) failed — first error: %v", fails, firstErr(results)))
	}
	return nil
}

// bar renders a short gold sparkbar for v relative to max (8 cells).
func bar(v, max float64) string {
	const cells = 8
	if max <= 0 {
		return ""
	}
	n := int(v/max*cells + 0.5)
	if n > cells {
		n = cells
	}
	if n < 0 {
		n = 0
	}
	return term.Gold.S(strings.Repeat("▰", n)) + term.InkFaint.S(strings.Repeat("▱", cells-n))
}

// benchOnce fires one streaming chat request and times it: TTFT (first token),
// total wall time, and token count (exact from the usage block when present,
// else the streamed-chunk count). A per-request timeout guards against hangs.
func benchOnce(base, key string, req chatReq) benchResult {
	req.Stream = true
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	start := time.Now()
	var ttft time.Duration
	chunks, usageTokens := 0, 0
	err := postStreamCtx(ctx, base, "/v1/chat/completions", key, req, func(payload []byte) bool {
		var c struct {
			Choices []struct {
				Delta struct {
					Content string `json:"content"`
				} `json:"delta"`
			} `json:"choices"`
			Usage *struct {
				CompletionTokens int `json:"completion_tokens"`
			} `json:"usage"`
		}
		if json.Unmarshal(payload, &c) != nil {
			return true
		}
		if c.Usage != nil && c.Usage.CompletionTokens > 0 {
			usageTokens = c.Usage.CompletionTokens
		}
		if len(c.Choices) > 0 && c.Choices[0].Delta.Content != "" {
			if ttft == 0 {
				ttft = time.Since(start)
			}
			chunks++
		}
		return true
	})
	tokens := chunks
	if usageTokens > 0 {
		tokens = usageTokens
	}
	return benchResult{ttft: ttft, total: time.Since(start), tokens: tokens, err: err}
}

// --- shared helpers ---

func emitJSON(v any) error {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	fmt.Println(string(b))
	return nil
}

// getText GETs a path and returns the raw body (for the Prometheus scrape).
func getText(base, path, key string) (string, error) {
	req, err := http.NewRequest("GET", base+path, nil)
	if err != nil {
		return "", err
	}
	if key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	cl := &http.Client{Timeout: 10 * time.Second}
	resp, err := cl.Do(req)
	if err != nil {
		return "", connErr(base, err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("%s: %s", base+path, httpErr(resp.StatusCode, data))
	}
	return string(data), nil
}

func trimFloat(v float64) string {
	if v == math.Trunc(v) {
		return strconv.FormatInt(int64(v), 10)
	}
	return strconv.FormatFloat(v, 'f', 2, 64)
}

func mean(xs []float64) float64 {
	if len(xs) == 0 {
		return 0
	}
	t := 0.0
	for _, x := range xs {
		t += x
	}
	return t / float64(len(xs))
}

// pct returns the p-th percentile (nearest-rank) of xs.
func pct(xs []float64, p float64) float64 {
	if len(xs) == 0 {
		return 0
	}
	s := append([]float64(nil), xs...)
	sort.Float64s(s)
	idx := int(math.Ceil(p/100*float64(len(s)))) - 1
	if idx < 0 {
		idx = 0
	}
	if idx >= len(s) {
		idx = len(s) - 1
	}
	return s[idx]
}

func firstErr(rs []benchResult) error {
	for _, r := range rs {
		if r.err != nil {
			return r.err
		}
	}
	return nil
}
