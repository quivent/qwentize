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
	"sort"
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
	{"config", "print or edit qwentize config (~/.qwentize.json)", cmdConfig},
	{"version", "print version + banner", cmdVersion},
}

func usage() {
	fmt.Println(banner())
	fmt.Printf("usage: %sqwentize%s <command> [args]\n\ncommands:\n", cBold, cReset)
	w := 0
	for _, c := range commands {
		if len(c.name) > w {
			w = len(c.name)
		}
	}
	cmds := append([]command(nil), commands...)
	sort.Slice(cmds, func(i, j int) bool { return cmds[i].name < cmds[j].name })
	for _, c := range cmds {
		fmt.Printf("  %s%-*s%s  %s\n", cBold, w, c.name, cReset, c.summary)
	}
	fmt.Printf("\nrun %sqwentize <command> -h%s for command help.\n", cDim, cReset)
}

func main() {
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
