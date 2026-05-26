package main

import (
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"

	"github.com/joshkornreich/qwentize/internal/gguf"
)

// A pstep is one stage of the embedded MTP pipeline. Local stages run by
// re-invoking qwentize (self); the M4 stage runs over ssh (or natively, once
// qwentize is deployed there — see `qwentize deploy`).
type pstep struct {
	label  string
	where  string
	self   []string // qwentize subcommand argv (local stage)
	remote string   // shell command for the M4 stage
	done   func(cfg Config, p ppar) bool
}

type ppar struct {
	base, host, hfdir, gguf, headdir string
}

func ggufHasHead(path string) bool {
	g, err := gguf.Open(path)
	if err != nil {
		return false
	}
	has, _ := g.MTPHead()
	return has
}

func pipelineSteps(p ppar) []pstep {
	return []pstep{
		{
			label: "pull base (" + p.base + ")", where: "HF → box",
			self: []string{"pull", p.base, "--dir", p.hfdir},
			done: func(c Config, p ppar) bool { return exists(p.hfdir) },
		},
		{
			label: "train MTP head — text-only, MPS", where: "M4 (mac)",
			remote: "qwentize train --base " + p.base + " --heads 1 --text-only --device mps --go",
			done:   func(c Config, p ppar) bool { return exists(p.headdir) },
		},
		{
			label: "transfer head → box", where: "M4 → box",
			self: []string{"transfer", p.host + ":~/checkpoints/mtp/", p.headdir},
			done: func(c Config, p ppar) bool { return exists(p.headdir) },
		},
		{
			label: "convert base+head → GGUF + quantize", where: "box",
			self: []string{"convert", p.hfdir, "--quant", "Q4_K_M"},
			done: func(c Config, p ppar) bool { return ggufHasHead(p.gguf) },
		},
		{
			label: "verify head", where: "box",
			self: []string{"inspect", p.gguf},
			done: func(c Config, p ppar) bool { return ggufHasHead(p.gguf) },
		},
		{
			label: "build llama-mtp-speculative", where: "box",
			self: []string{"patch"},
			done: func(c Config, p ppar) bool { return exists(c.buildBin("llama-mtp-speculative")) },
		},
		{
			label: "tune MTP chain", where: "box",
			self: []string{"tune", p.gguf},
		},
		{
			label: "serve", where: "box",
			self: []string{"serve", p.gguf, "--fa"},
		},
	}
}

// cmdPipeline shows or runs the embedded end-to-end MTP pipeline.
func cmdPipeline(cfg Config, args []string) error {
	fs := flag.NewFlagSet("pipeline", flag.ExitOnError)
	base := fs.String("base", cfg.resolveRepo("base36"), "fp16 base model (HF repo)")
	host := fs.String("host", "mac", "config.hosts alias that trains the head")
	from := fs.Int("from", 1, "first stage to run")
	to := fs.Int("to", 99, "last stage to run")
	go_ := fs.Bool("go", false, "execute stages (default: show the plan)")
	_ = fs.Parse(args)

	name := filepath.Base(*base)
	p := ppar{
		base:    *base,
		host:    *host,
		hfdir:   filepath.Join(cfg.Models, name),
		gguf:    filepath.Join(cfg.Models, name+"-Q4_K_M.gguf"),
		headdir: filepath.Join(cfg.Models, "mtp-head"),
	}
	steps := pipelineSteps(p)

	if !*go_ {
		section("MTP pipeline — " + name)
		info(dim("train the head on the M4, convert + serve on this box"))
		fmt.Println()
		for i, s := range steps {
			mark := cDim + "○" + cReset
			if s.done != nil && s.done(cfg, p) {
				mark = cGreen + "✓" + cReset
			}
			fmt.Printf("  %s %s%d%s  %-38s %s[%s]%s\n", mark, cBold, i+1, cReset, s.label, cDim, s.where, cReset)
		}
		fmt.Println()
		info(dim("run:  qwentize pipeline --go            (all stages)"))
		info(dim("      qwentize pipeline --from 4 --go   (resume from convert)"))
		return nil
	}

	for i, s := range steps {
		n := i + 1
		if n < *from || n > *to {
			continue
		}
		section(fmt.Sprintf("stage %d/%d — %s  [%s]", n, len(steps), s.label, s.where))
		if s.done != nil && s.done(cfg, p) {
			okMark("already done — skipping")
			continue
		}
		if len(s.self) > 0 {
			c := exec.Command(os.Args[0], s.self...)
			c.Stdout, c.Stderr, c.Stdin = os.Stdout, os.Stderr, os.Stdin
			if err := c.Run(); err != nil {
				return fmt.Errorf("stage %d (%s) failed: %w", n, s.label, err)
			}
			continue
		}
		// remote (M4) stage
		target, ok := cfg.Hosts[*host]
		if !ok {
			warnMark("host alias " + *host + " not configured — run this on the M4:")
			info("  " + s.remote)
			return fmt.Errorf("stage %d runs on %q; add it to config.hosts or run it there", n, *host)
		}
		if err := run(nil, "ssh", target, s.remote); err != nil {
			return fmt.Errorf("stage %d (remote) failed: %w", n, err)
		}
	}
	okMark("pipeline complete")
	return nil
}
