// qwentize — the Qwen MTP / speculative-decoding ops driver.
//
// One binary to run the whole pipeline across machines: pull/push models from
// HuggingFace, inspect GGUFs for the NextN/MTP head, patch + build llama.cpp,
// convert HF weights into head-bearing GGUFs, train heads (remote), transfer
// models between boxes, tune the speculative chain, and serve.
package main

import (
	"fmt"
	"os"

	"github.com/quivent/qwentize/internal/term"
)

type command struct {
	name    string
	summary string
	run     func(cfg Config, args []string) error
}

var commands = []command{
	{"doctor", "check this box: GPU, RAM, disk, toolchain, llama.cpp builds", cmdDoctor},
	{"install", "bootstrap the box: hf CLI + a Python venv for the converter", cmdInstall},
	{"requirements", "per-task readiness checklist (serve/convert/patch/tune/train)", cmdRequirements},
	{"inspect", "read a GGUF header — arch, layers, and whether it has an MTP head", cmdInspect},
	{"stats", "quantitative GGUF breakdown — params, quant mix, params by section", cmdStats},
	{"metrics", "benchmark a model (bench) and show recorded tok/s history (show)", cmdMetrics},
	{"pull", "download a model from HuggingFace (alias or repo id)", cmdPull},
	{"push", "upload a local dir/file to a HuggingFace repo", cmdPush},
	{"download", "fetch a HuggingFace dataset or a direct URL (resumable)", cmdDownload},
	{"patch", "apply the MTP patch series onto the fork and build llama-mtp-speculative", cmdPatch},
	{"convert", "convert an HF checkout into a head-bearing GGUF, then quantize", cmdConvert},
	{"serve", "serve a GGUF (plain llama-server, or MTP speculative)", cmdServe},
	{"ui", "serve the qwentize web interface (replaces the default Qwen web UI)", cmdUI},
	{"talk", "talk to a running server: ask, chat, complete, endpoints", cmdTalk},
	{"ask", "one-shot prompt to a running server (alias for `talk ask`)", talkAsk},
	{"chat", "interactive chat with a running server (alias for `talk chat`)", talkChat},
	{"web", "open the server's built-in web chat UI in your browser (alias for `talk open`)", talkOpen},
	{"server", "observe a running server: status, metrics, bench (--json)", cmdServer},
	{"bench", "load-test a running server: TTFT, tok/s, latency (alias for `server bench`)", cmdBench},
	{"tune", "sweep MTP chain params against a prompt and report tok/s", cmdTune},
	{"train", "orchestrate MTP head training on a remote H100/GH200/Mac", cmdTrain},
	{"transfer", "rsync a model between machines (this box <-> mac/gh200)", cmdTransfer},
	{"pipeline", "show / run the end-to-end MTP pipeline (train on M4 → serve here)", cmdPipeline},
	{"deploy", "cross-compile qwentize and ship it to another machine (e.g. the M4)", cmdDeploy},
	{"status", "summary of local models (head/head-less), builds, downloads", cmdStatus},
	{"tree", "render the qwentize hive — models, builds, endpoints, pipeline", cmdTree},
	{"optimizations", "the Qwen MTP optimizations library — what we already learned", cmdOptimizations},
	{"opt", "show the optimizations library (alias for `optimizations`)", cmdOptimizations},
	{"config", "print or edit qwentize config (~/.qwentize.json)", cmdConfig},
	{"version", "print version + banner", cmdVersion},
}

// group bundles related commands under one header in the help screen. Order
// here is the display order; every command in `commands` lands in exactly one
// group (any not listed falls into the trailing catch-all).
type group struct {
	name  string
	names []string
}

var groups = []group{
	{"INSPECT", []string{"inspect", "stats", "metrics", "status", "tree", "optimizations", "opt"}},
	{"FETCH", []string{"pull", "push", "download"}},
	{"BUILD", []string{"patch", "convert"}},
	{"SERVE", []string{"serve", "tune", "server", "bench"}},
	{"TALK", []string{"talk", "ask", "chat", "web", "ui"}},
	{"SHIP", []string{"train", "transfer", "deploy", "pipeline"}},
	{"SYSTEM", []string{"doctor", "install", "requirements", "config", "version"}},
}

func usage() {
	fmt.Println(banner())
	fmt.Printf("usage: %s <command> [args]\n", term.Bold("qwentize"))

	byName := make(map[string]command, len(commands))
	for _, c := range commands {
		byName[c.name] = c
	}

	// place any command not named in a group into a trailing "MORE" bucket so
	// nothing silently disappears from help.
	seen := map[string]bool{}
	gs := append([]group(nil), groups...)
	for _, g := range gs {
		for _, n := range g.names {
			seen[n] = true
		}
	}
	var extra []string
	for _, c := range commands {
		if !seen[c.name] {
			extra = append(extra, c.name)
		}
	}
	if len(extra) > 0 {
		gs = append(gs, group{"MORE", extra})
	}

	// align command names across all groups for a tidy column.
	w := 0
	for _, c := range commands {
		if len(c.name) > w {
			w = len(c.name)
		}
	}

	for _, g := range gs {
		fmt.Printf("\n%s %s\n", term.Hex(), term.Gold.S(g.name))
		for _, n := range g.names {
			c, ok := byName[n]
			if !ok {
				continue
			}
			// pad the bare name (ANSI escapes have zero display width, so we
			// must align before styling), then bold it.
			pad := fmt.Sprintf("%-*s", w, c.name)
			fmt.Printf("  %s  %s\n", term.Bold(pad), term.InkFaint.S(c.summary))
		}
	}
	fmt.Printf("\n%s\n", term.InkFaint.S("run qwentize <command> -h for command help."))
}

func main() {
	// a top-level --no-color (anywhere on the line) disables styling globally;
	// term already auto-disables on a non-TTY or with NO_COLOR set.
	args := make([]string, 0, len(os.Args))
	for _, a := range os.Args {
		if a == "--no-color" {
			term.SetEnabled(false)
			continue
		}
		args = append(args, a)
	}
	os.Args = args

	if len(os.Args) < 2 || os.Args[1] == "-h" || os.Args[1] == "--help" || os.Args[1] == "help" {
		usage()
		return
	}
	name := os.Args[1]
	cfg := loadConfig()
	for _, c := range commands {
		if c.name == name {
			if err := c.run(cfg, os.Args[2:]); err != nil {
				die("%v", err)
			}
			return
		}
	}
	fmt.Fprintf(os.Stderr, "unknown command %q\n\n", name)
	usage()
	os.Exit(1)
}
