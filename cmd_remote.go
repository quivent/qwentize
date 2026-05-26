package main

import (
	"flag"
	"fmt"
	"strings"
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
	section(fmt.Sprintf("transfer %s → %s", src, dst))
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
	base := fs.String("base", "Qwen/Qwen3.5-27B", "fp16 base (must carry mtp.* for warm-start)")
	heads := fs.Int("heads", 1, "number of MTP heads to train")
	tokens := fs.Int64("tokens", 200_000_000, "training tokens (full recipe = 1e9)")
	remoteRepo := fs.String("repo", "~/qwen-ops", "qwen-ops checkout path on the remote")
	go_ := fs.Bool("go", false, "actually run over ssh (default: print the plan)")
	_ = fs.Parse(args)

	section("MTP head training plan")
	info(fmt.Sprintf("base model : %s", *base))
	info(fmt.Sprintf("heads      : %d", *heads))
	info(fmt.Sprintf("tokens     : %d", *tokens))
	if strings.Contains(*base, "3.6") {
		warnMark("3.6 ships no mtp.* head → no warm-start, and it's a VLM:")
		info(dim("  port build_training_data.py's hidden-state tap to model.language_model.layers first."))
	}

	dataCmd := fmt.Sprintf("cd %s && python3 training/build_training_data.py --hf-model %s --num-tokens %d --num-heads %d --output ~/data/mtp-train/",
		*remoteRepo, *base, *tokens, *heads)
	trainCmd := fmt.Sprintf("cd %s && python3 training/train_per_position_heads.py --main-model %s --data ~/data/mtp-train/ --num-heads %d --output ~/checkpoints/mtp/",
		*remoteRepo, *base, *heads)

	var steps []string
	if *phase == "data" || *phase == "all" {
		steps = append(steps, dataCmd)
	}
	if *phase == "heads" || *phase == "all" {
		steps = append(steps, trainCmd)
	}

	if *host == "" || !*go_ {
		section("remote commands (run on an 80GB-class GPU)")
		for _, s := range steps {
			fmt.Printf("  %s\n", s)
		}
		if !*go_ {
			info(dim("\nre-run with --host <alias> --go to execute over ssh."))
		} else {
			return fmt.Errorf("--go requires --host")
		}
		return nil
	}

	target, ok := cfg.Hosts[*host]
	if !ok {
		return fmt.Errorf("host alias %q not in config.hosts", *host)
	}
	for _, s := range steps {
		section("ssh " + target)
		if err := run(nil, "ssh", target, s); err != nil {
			return fmt.Errorf("remote step failed: %w", err)
		}
	}
	okMark("training finished — pull the checkpoint with `qwentize transfer " + *host + ":~/checkpoints/mtp/ <local>`")
	return nil
}
