package main

import (
	"flag"
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"github.com/quivent/qwentize/internal/gguf"
)

// cmdServe launches llama-server with the optimization flags that actually
// matter on a 24 GB CUDA box: full offload, flash-attention, optional KV-cache
// quantization for longer context, and continuous batching.
func cmdServe(cfg Config, args []string) error {
	fs := flag.NewFlagSet("serve", flag.ExitOnError)
	ngl := fs.Int("ngl", 99, "layers to offload to GPU")
	ctx := fs.Int("ctx", 8192, "context size")
	port := fs.Int("port", 8080, "listen port")
	host := fs.String("host", "127.0.0.1", "listen host")
	fa := fs.Bool("fa", true, "flash attention")
	kvq := fs.String("kvq", "", "KV cache quant (e.g. q8_0) — saves VRAM for bigger ctx")
	np := fs.Int("np", 1, "parallel slots (continuous batching)")
	metrics := fs.Bool("metrics", true, "expose Prometheus /metrics (for `qwentize talk metrics/status`)")
	slots := fs.Bool("slots", true, "expose /slots for per-slot status (for `qwentize talk status`)")
	_ = fs.Parse(args)
	if fs.NArg() < 1 {
		return fmt.Errorf("usage: qwentize serve [--ngl 99 --ctx 8192 --fa --kvq q8_0 --np N] <model.gguf>")
	}
	model := fs.Arg(0)
	if !exists(cfg.serverBin()) {
		return fmt.Errorf("llama-server not found at %s", cfg.serverBin())
	}
	cmd := []string{
		"-m", model,
		"-ngl", strconv.Itoa(*ngl),
		"-c", strconv.Itoa(*ctx),
		"--host", *host, "--port", strconv.Itoa(*port),
		"-np", strconv.Itoa(*np),
	}
	if *fa {
		cmd = append(cmd, "-fa", "on")
	}
	if *kvq != "" {
		cmd = append(cmd, "--cache-type-k", *kvq, "--cache-type-v", *kvq)
	}
	if *metrics {
		cmd = append(cmd, "--metrics")
	}
	if *slots {
		cmd = append(cmd, "--slots")
	}
	section(fmt.Sprintf("serve %s on %s:%d", model, *host, *port))
	return run(nil, cfg.serverBin(), cmd...)
}

// cmdTune sweeps the MTP chain params (KMAX × THRESH) against a prompt using
// llama-mtp-speculative and reports tok/s for each cell — the-recipe.md
// experiment, automated. Refuses on a head-less model.
func cmdTune(cfg Config, args []string) error {
	fs := flag.NewFlagSet("tune", flag.ExitOnError)
	prompt := fs.String("p", "Explain photosynthesis in one paragraph.", "prompt")
	n := fs.Int("n", 64, "tokens to generate")
	ngl := fs.Int("ngl", 99, "GPU layers")
	ctx := fs.Int("ctx", 2048, "context")
	kmaxList := fs.String("kmax", "1,2,3", "comma list of MTP_CHAIN_KMAX")
	threshList := fs.String("thresh", "0.8,0.85,0.9", "comma list of MTP_CHAIN_THRESH")
	_ = fs.Parse(args)
	if fs.NArg() < 1 {
		return fmt.Errorf("usage: qwentize tune [--kmax 1,2 --thresh 0.85] <model.gguf>")
	}
	model := fs.Arg(0)
	bin := cfg.buildBin("llama-mtp-speculative")
	if !exists(bin) {
		return fmt.Errorf("llama-mtp-speculative not built — run `qwentize patch` first")
	}
	if g, err := gguf.Open(model); err == nil {
		if has, why := g.MTPHead(); !has {
			return fmt.Errorf("model has no MTP head (%s) — tune needs a head-bearing GGUF", why)
		}
	}

	tokps := regexp.MustCompile(`([0-9]+\.[0-9]+)\s*(?:tokens per second|tok/s|t/s)`)
	section("MTP chain sweep: " + model)
	fmt.Printf("  %-7s %-8s %s\n", "KMAX", "THRESH", "tok/s")
	for _, k := range strings.Split(*kmaxList, ",") {
		for _, th := range strings.Split(*threshList, ",") {
			k, th = strings.TrimSpace(k), strings.TrimSpace(th)
			env := []string{"MTP_CHAIN_KMAX=" + k, "MTP_CHAIN_THRESH=" + th}
			out, _ := captureEnv(env, bin, "-m", model, "-p", *prompt,
				"-n", strconv.Itoa(*n), "-ngl", strconv.Itoa(*ngl), "-c", strconv.Itoa(*ctx))
			rate := "?"
			if m := tokps.FindStringSubmatch(out); m != nil {
				rate = m[1]
			}
			fmt.Printf("  %-7s %-8s %s\n", k, th, rate)
		}
	}
	info(dim("note: per the-recipe.md the gain is vs K=1 MTP; compare against plain decode too."))
	return nil
}
