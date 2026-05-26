package main

import (
	"bufio"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"time"
)

type metricRecord struct {
	Time  string  `json:"time"`
	Model string  `json:"model"`
	NGL   int     `json:"ngl"`
	PPTps float64 `json:"pp_tps"` // prompt (prefill) tokens/sec
	TGTps float64 `json:"tg_tps"` // generation tokens/sec
	Note  string  `json:"note,omitempty"`
}

func metricsFile() string { return filepath.Join(stateDir(), "metrics.jsonl") }

func cmdMetrics(cfg Config, args []string) error {
	if len(args) == 0 {
		return fmt.Errorf("usage: qwentize metrics <bench|show> ...")
	}
	switch args[0] {
	case "bench":
		return metricsBench(cfg, args[1:])
	case "show":
		return metricsShow(cfg, args[1:])
	default:
		return fmt.Errorf("unknown metrics subcommand %q (want bench|show)", args[0])
	}
}

// metricsBench runs llama-bench (-o json) on a model and records pp/tg tok/s.
func metricsBench(cfg Config, args []string) error {
	fs := flag.NewFlagSet("metrics bench", flag.ExitOnError)
	ngl := fs.Int("ngl", 99, "GPU layers")
	pp := fs.Int("pp", 512, "prompt tokens to time (prefill)")
	tg := fs.Int("tg", 128, "generation tokens to time")
	note := fs.String("note", "", "label for this run")
	_ = fs.Parse(args)
	if fs.NArg() < 1 {
		return fmt.Errorf("usage: qwentize metrics bench [--ngl --pp --tg --note] <model.gguf>")
	}
	model := fs.Arg(0)

	bench := filepath.Join(cfg.LlamaCpp, "build", "bin", "llama-bench")
	if !exists(bench) {
		bench = cfg.buildBin("llama-bench")
	}
	if !exists(bench) {
		return fmt.Errorf("llama-bench not found — build it in %s (cmake --build build --target llama-bench)", cfg.LlamaCpp)
	}

	section("benchmark " + filepath.Base(model))
	out, err := capture(bench, "-m", model, "-ngl", strconv.Itoa(*ngl),
		"-p", strconv.Itoa(*pp), "-n", strconv.Itoa(*tg), "-o", "json")
	if err != nil {
		return fmt.Errorf("llama-bench failed: %w", err)
	}
	var rows []map[string]any
	if err := json.Unmarshal([]byte(out), &rows); err != nil {
		return fmt.Errorf("parse llama-bench json: %w", err)
	}
	rec := metricRecord{Time: time.Now().Format(time.RFC3339), Model: filepath.Base(model), NGL: *ngl, Note: *note}
	for _, r := range rows {
		ts, _ := r["avg_ts"].(float64)
		ngen, _ := r["n_gen"].(float64)
		nprompt, _ := r["n_prompt"].(float64)
		if ngen > 0 {
			rec.TGTps = ts
		} else if nprompt > 0 {
			rec.PPTps = ts
		}
	}
	fmt.Printf("  prefill   %.1f tok/s\n", rec.PPTps)
	fmt.Printf("  generate  %.2f tok/s\n", rec.TGTps)

	f, err := os.OpenFile(metricsFile(), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	defer f.Close()
	b, _ := json.Marshal(rec)
	fmt.Fprintln(f, string(b))
	okMark("recorded → " + metricsFile())
	return nil
}

func metricsShow(cfg Config, args []string) error {
	f, err := os.Open(metricsFile())
	if err != nil {
		info(dim("no metrics yet — run `qwentize metrics bench <model.gguf>`"))
		return nil
	}
	defer f.Close()
	section("recorded runs")
	fmt.Printf("  %-20s %-32s %-5s %-9s %-9s %s\n", "time", "model", "ngl", "prefill", "gen", "note")
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 1<<20), 1<<20)
	for sc.Scan() {
		var r metricRecord
		if json.Unmarshal(sc.Bytes(), &r) != nil {
			continue
		}
		t := r.Time
		if len(t) > 19 {
			t = t[:19]
		}
		fmt.Printf("  %-20s %-32s %-5d %-9.1f %-9.2f %s\n", t, trunc(r.Model, 32), r.NGL, r.PPTps, r.TGTps, r.Note)
	}
	return nil
}

func trunc(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n-1] + "…"
}
