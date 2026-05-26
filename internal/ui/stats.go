package ui

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"
)

// This file adds two small JSON endpoints on top of the model proxy, served by
// `qwentize ui` alongside the web app and the OpenAI-compatible passthrough:
//
//	GET /stats           context window, parallel slots, slot occupancy, model.
//	                     Cheap + pollable. Includes the last measured tok/s if a
//	                     /bench has run (or ?bench=1[&n=] to measure inline).
//	GET /bench[?n=&prompt=]  run a short generation upstream and report decode /
//	                     prompt tok/s + TTFT from llama.cpp's timings. Caches the
//	                     result so subsequent /stats can surface it.
//
// tok/s can't be read passively unless the server was started with --metrics
// (and even then it's coarse), so a fresh number means actually generating —
// hence the explicit /bench rather than baking generation into every /stats.

// benchPrompt is a fixed, neutral warm-up prompt so repeated benches compare.
const benchPrompt = "In one short paragraph, explain what speculative decoding is."

// benchTPS is the parsed result of a /bench run.
type benchTPS struct {
	DecodeTPS  float64   `json:"decode_tps"`
	PromptTPS  float64   `json:"prompt_tps"`
	Predicted  int       `json:"predicted_tokens"`
	PromptToks int       `json:"prompt_tokens"`
	TTFTms     float64   `json:"ttft_ms"`
	PredictMs  float64   `json:"predict_ms"`
	NPredict   int       `json:"n_predict"`
	MeasuredAt time.Time `json:"measured_at"`
}

var (
	benchMu   sync.Mutex
	lastBench *benchTPS // most recent measurement, surfaced by /stats
)

// statsClient is a non-streaming HTTP client reusing the proxy's stream-safe
// transport (bounded connect/header phase, no whole-response timeout).
var statsClient = &http.Client{Transport: proxyTransport()}

// StatsHandler serves GET /stats for the given upstream model server.
func StatsHandler(target *url.URL, apiKey string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
		defer cancel()

		var props propsResp
		if err := getJSON(ctx, target, apiKey, "/props", &props); err != nil {
			writeErr(w, http.StatusBadGateway, "cannot read /props from "+target.String()+": "+err.Error())
			return
		}
		slots := slotOccupancy(ctx, target, apiKey)

		out := map[string]any{
			"model":          props.modelName(),
			"model_path":     props.ModelPath,
			"context_window": props.NCtx(),                  // per-slot ctx (per request)
			"context_total":  props.NCtx() * props.slotsN(), // server-wide budget
			"parallel":       props.slotsN(),
			"slots":          slots,
			"build":          props.BuildInfo,
			"upstream":       target.String(),
			"at":             time.Now().UTC().Format(time.RFC3339),
		}

		// tok/s: measure inline if asked, else surface the last /bench result.
		if truthy(r.URL.Query().Get("bench")) {
			if b, err := runBench(ctx, target, apiKey, clampN(r.URL.Query().Get("n"), 32), benchPrompt); err == nil {
				out["tps"] = tpsView(b)
			} else {
				out["tps"] = nil
				out["tps_note"] = "inline bench failed: " + err.Error()
			}
		} else if b := cachedBench(); b != nil {
			out["tps"] = tpsView(b)
		} else {
			out["tps"] = nil
			out["tps_note"] = "no measurement yet — GET /bench (or /stats?bench=1) to measure tok/s"
		}
		writeJSON(w, http.StatusOK, out)
	}
}

// BenchHandler serves GET /bench: run a short generation and report tok/s.
func BenchHandler(target *url.URL, apiKey string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		// Generation can take a while on a big model; give it real headroom.
		ctx, cancel := context.WithTimeout(r.Context(), 120*time.Second)
		defer cancel()

		n := clampN(r.URL.Query().Get("n"), 64)
		prompt := benchPrompt
		if p := r.URL.Query().Get("prompt"); p != "" {
			prompt = p
		}
		b, err := runBench(ctx, target, apiKey, n, prompt)
		if err != nil {
			writeErr(w, http.StatusBadGateway, "bench failed: "+err.Error())
			return
		}
		writeJSON(w, http.StatusOK, b)
	}
}

// runBench fires one non-streaming completion and parses llama.cpp timings.
func runBench(ctx context.Context, target *url.URL, apiKey string, n int, prompt string) (*benchTPS, error) {
	body, _ := json.Marshal(map[string]any{
		"prompt":       prompt,
		"n_predict":    n,
		"temperature":  0,
		"stream":       false,
		"cache_prompt": false,
	})
	var resp completionResp
	if err := postJSON(ctx, target, apiKey, "/completion", body, &resp); err != nil {
		return nil, err
	}
	t := resp.Timings
	b := &benchTPS{
		DecodeTPS:  t.PredictedPerSecond,
		PromptTPS:  t.PromptPerSecond,
		Predicted:  t.PredictedN,
		PromptToks: t.PromptN,
		TTFTms:     t.PromptMs,
		PredictMs:  t.PredictedMs,
		NPredict:   n,
		MeasuredAt: time.Now().UTC(),
	}
	benchMu.Lock()
	lastBench = b
	benchMu.Unlock()
	return b, nil
}

func cachedBench() *benchTPS {
	benchMu.Lock()
	defer benchMu.Unlock()
	return lastBench
}

func tpsView(b *benchTPS) map[string]any {
	return map[string]any{
		"decode":      round1(b.DecodeTPS),
		"prompt":      round1(b.PromptTPS),
		"tokens":      b.Predicted,
		"ttft_ms":     round1(b.TTFTms),
		"measured_at": b.MeasuredAt.Format(time.RFC3339),
		"source":      "bench",
	}
}

// --- upstream payload shapes -------------------------------------------------

type propsResp struct {
	TotalSlots int    `json:"total_slots"`
	ModelPath  string `json:"model_path"`
	ModelAlias string `json:"model_alias"`
	BuildInfo  string `json:"build_info"`
	DefaultGen struct {
		NCtx int `json:"n_ctx"`
	} `json:"default_generation_settings"`
}

func (p propsResp) NCtx() int { return p.DefaultGen.NCtx }
func (p propsResp) slotsN() int {
	if p.TotalSlots > 0 {
		return p.TotalSlots
	}
	return 1
}
func (p propsResp) modelName() string {
	if p.ModelAlias != "" {
		return p.ModelAlias
	}
	if p.ModelPath != "" {
		return path.Base(p.ModelPath)
	}
	return ""
}

type completionResp struct {
	Timings struct {
		PromptN            int     `json:"prompt_n"`
		PromptMs           float64 `json:"prompt_ms"`
		PromptPerSecond    float64 `json:"prompt_per_second"`
		PredictedN         int     `json:"predicted_n"`
		PredictedMs        float64 `json:"predicted_ms"`
		PredictedPerSecond float64 `json:"predicted_per_second"`
	} `json:"timings"`
}

// slotOccupancy reports total/processing/idle from /slots, best-effort.
func slotOccupancy(ctx context.Context, target *url.URL, apiKey string) map[string]int {
	var slots []struct {
		IsProcessing bool `json:"is_processing"`
	}
	if err := getJSON(ctx, target, apiKey, "/slots", &slots); err != nil {
		return nil // /slots may be disabled; omit rather than guess
	}
	busy := 0
	for _, s := range slots {
		if s.IsProcessing {
			busy++
		}
	}
	return map[string]int{"total": len(slots), "processing": busy, "idle": len(slots) - busy}
}

// --- small helpers -----------------------------------------------------------

func getJSON(ctx context.Context, target *url.URL, apiKey, p string, out any) error {
	return doJSON(ctx, http.MethodGet, target, apiKey, p, nil, out)
}
func postJSON(ctx context.Context, target *url.URL, apiKey, p string, body []byte, out any) error {
	return doJSON(ctx, http.MethodPost, target, apiKey, p, body, out)
}

func doJSON(ctx context.Context, method string, target *url.URL, apiKey, p string, body []byte, out any) error {
	u := *target
	u.Path = strings.TrimRight(u.Path, "/") + p
	var rdr *bytes.Reader
	if body != nil {
		rdr = bytes.NewReader(body)
	} else {
		rdr = bytes.NewReader(nil)
	}
	req, err := http.NewRequestWithContext(ctx, method, u.String(), rdr)
	if err != nil {
		return err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+apiKey)
	}
	resp, err := statsClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	dec := json.NewDecoder(resp.Body)
	if resp.StatusCode >= 400 {
		return &httpStatusError{code: resp.StatusCode}
	}
	return dec.Decode(out)
}

type httpStatusError struct{ code int }

func (e *httpStatusError) Error() string { return "upstream returned " + strconv.Itoa(e.code) }

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]any{"error": map[string]string{"message": msg}})
}

func clampN(s string, def int) int {
	if s == "" {
		return def
	}
	n, err := strconv.Atoi(s)
	if err != nil || n < 1 {
		return def
	}
	if n > 512 {
		return 512
	}
	return n
}

func truthy(s string) bool {
	switch strings.ToLower(s) {
	case "1", "true", "yes", "on":
		return true
	}
	return false
}

func round1(f float64) float64 { return float64(int64(f*10+0.5)) / 10 }
