package main

import (
	"flag"
	"fmt"
	"strings"

	"github.com/quivent/qwentize/internal/term"
)

// resolveHost maps "alias:path" or "alias" to an ssh/rsync target using
// config.Hosts. A plain local path is returned unchanged.
func (c Config) resolveHost(s string) string {
	host, rest, found := strings.Cut(s, ":")
	if !found {
		return s // local path
	}
	if target, ok := c.Hosts[host]; ok {
		return target + ":" + rest
	}
	return s
}

// cmdTransfer rsyncs a model between machines. src/dst may be local paths or
// "alias:path" (alias resolved from config.Hosts).
func cmdTransfer(cfg Config, args []string) error {
	fs := flag.NewFlagSet("transfer", flag.ExitOnError)
	_ = fs.Parse(args)
	if fs.NArg() < 2 {
		return fmt.Errorf("usage: qwentize transfer <src> <dst>   (paths or alias:path; aliases from config.hosts)")
	}
	if !have("rsync") {
		return fmt.Errorf("rsync not found")
	}
	src := cfg.resolveHost(fs.Arg(0))
	dst := cfg.resolveHost(fs.Arg(1))
	term.Section("transfer")
	term.KV("from", term.Cyan.S(src))
	term.KV("to", term.Cyan.S(dst))
	fmt.Println()
	return run(nil, "rsync", "-aHP", "--inplace", src, dst)
}

// cmdTrain orchestrates MTP head training on a remote (H100/GH200/Mac). The
// 27B base can't fit this box, so training runs elsewhere; qwentize assembles
// the documented two-phase pipeline and (with --go) runs it over ssh, then
// can pull the checkpoint back for conversion here.
func cmdTrain(cfg Config, args []string) error {
	fs := flag.NewFlagSet("train", flag.ExitOnError)
	host := fs.String("host", "", "config.hosts alias to run on (e.g. gh200, mac)")
	phase := fs.String("phase", "all", "data | heads | all")
	base := fs.String("base", "Qwen/Qwen3.5-27B", "fp16 base (3.5 carries mtp.* for warm-start; 3.6 trains from scratch)")
	heads := fs.Int("heads", 1, "number of MTP heads to train")
	tokens := fs.Int64("tokens", 200_000_000, "training tokens (full recipe = 1e9)")
	device := fs.String("device", "auto", "cuda | mps | auto (mps = Apple Silicon / M4 unified memory)")
	textOnly := fs.Bool("text-only", false, "drop the vision tower (for VLM bases like 3.6)")
	remoteRepo := fs.String("repo", "~/qwen-ops", "qwen-ops checkout path on the remote")
	go_ := fs.Bool("go", false, "actually run over ssh (default: print the plan)")
	_ = fs.Parse(args)

	// auto device: the M4 (host "mac") trains via MPS on its unified memory.
	dev := *device
	if dev == "auto" {
		if *host == "mac" {
			dev = "mps"
		} else {
			dev = "cuda"
		}
	}
	hw, env := "80 GB-class GPU (H100/GH200)", ""
	if dev == "mps" {
		hw = "Apple Silicon / M4 unified memory (MPS)"
		env = "PYTORCH_ENABLE_MPS_FALLBACK=1 "
	}

	term.Section("MTP head training plan")
	term.KV("base", term.Cyan.S(*base))
	term.KV("heads", fmt.Sprintf("%d", *heads))
	term.KV("tokens", fmt.Sprintf("%d", *tokens))
	term.KV("device", term.Gold.S(dev)+"  "+term.Dim("("+hw+")"))
	if *textOnly || strings.Contains(*base, "3.6") {
		term.KV("vision", term.Gold.S("off")+" — text-only LLM tap")
	}
	if strings.Contains(*base, "3.6") {
		term.Warn("3.6 ships no mtp.* head → no warm-start; tap model.language_model.layers, train from scratch")
	}

	flags := fmt.Sprintf("--num-heads %d --device %s", *heads, dev)
	if *textOnly || strings.Contains(*base, "3.6") {
		flags += " --text-only"
	}
	dataCmd := fmt.Sprintf("cd %s && %spython3 training/build_training_data.py --hf-model %s --num-tokens %d %s --output ~/data/mtp-train/",
		*remoteRepo, env, *base, *tokens, flags)
	trainCmd := fmt.Sprintf("cd %s && %spython3 training/train_per_position_heads.py --main-model %s --data ~/data/mtp-train/ %s --output ~/checkpoints/mtp/",
		*remoteRepo, env, *base, flags)

	var steps []string
	if *phase == "data" || *phase == "all" {
		steps = append(steps, dataCmd)
	}
	if *phase == "heads" || *phase == "all" {
		steps = append(steps, trainCmd)
	}

	if *host == "" || !*go_ {
		term.Section("remote commands — target: " + term.Cyan.S(hw))
		for _, s := range steps {
			fmt.Printf("  %s\n", term.Dim(s))
		}
		if !*go_ {
			fmt.Println()
			term.Info(term.Dim("re-run with --host <alias> --go to execute over ssh (e.g. --host mac for the M4)."))
		} else {
			return fmt.Errorf("--go requires --host")
		}
		return nil
	}

	target, ok := cfg.Hosts[*host]
	if !ok {
		return fmt.Errorf("host alias %q not in config.hosts", *host)
	}
	for i, s := range steps {
		term.Step(i+1, len(steps), "ssh "+term.Cyan.S(target))
		if err := run(nil, "ssh", target, s); err != nil {
			return fmt.Errorf("remote step failed: %w", err)
		}
	}
	term.Ok(term.Jade.S("training finished") + " — pull the checkpoint with `qwentize transfer " + term.Cyan.S(*host+":~/checkpoints/mtp/") + " <local>`")
	return nil
}
