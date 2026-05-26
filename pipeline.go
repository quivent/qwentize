package main

import (
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/quivent/qwentize/internal/gguf"
	"github.com/quivent/qwentize/internal/term"
)

// A pstep is one stage of the embedded MTP pipeline. Local stages run by
// re-invoking qwentize (self); the M4 stage runs over ssh (or natively, once
// qwentize is deployed there — see `qwentize deploy`).
type pstep struct {
	label  string
	where  string
	verify bool     // a "verify behind" stage (cyan) vs a "fire ahead" stage (gold)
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
			label: "verify head", where: "box", verify: true,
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
		pipelineShow(cfg, p, name, steps)
		return nil
	}

	for i, s := range steps {
		n := i + 1
		if n < *from || n > *to {
			continue
		}
		term.Step(n, len(steps), s.label+"  "+term.Dim("["+s.where+"]"))
		if s.done != nil && s.done(cfg, p) {
			term.Ok("already done — skipping")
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
			term.Warn("host alias " + term.Cyan.S(*host) + " not configured — run this on the M4:")
			term.Info(term.Dim(s.remote))
			return fmt.Errorf("stage %d runs on %q; add it to config.hosts or run it there", n, *host)
		}
		if err := run(nil, "ssh", target, s.remote); err != nil {
			return fmt.Errorf("stage %d (remote) failed: %w", n, err)
		}
	}
	term.Ok(term.Jade.S("pipeline complete"))
	return nil
}

// pipelineShow renders the MTP pipeline as the hero: a staged quiver flow,
// gold "fire ahead" stages and cyan "verify behind" stages chained by the
// speculative arrow »»———→. Done stages glow jade ⬢; pending ones dim ⬡.
func pipelineShow(cfg Config, p ppar, name string, steps []pstep) {
	term.Section("MTP pipeline — " + name)
	fmt.Println()
	fmt.Printf("    %s   %s\n", quiver(), term.Dim("fire ahead, verify behind"))
	fmt.Println("    " + term.Dim("train the head on the M4, convert + serve on this box"))
	fmt.Println()

	for i, s := range steps {
		done := s.done != nil && s.done(cfg, p)
		// glyph: jade-filled hex when done, dim hollow hex when pending.
		glyph := term.Dim("⬡")
		if done {
			glyph = term.Jade.S("⬢")
		}
		// semantic hue: cyan for the "verify behind" tap, gold otherwise.
		hue := term.Gold
		if s.verify {
			hue = term.Cyan
		}
		label := hue.S(s.label)
		if !done {
			label = term.Dim(label) // pending stages recede
		}
		num := term.Gold.Seq() + fmt.Sprintf("%d", i+1) + pReset()
		where := term.Dim("» " + s.where)
		fmt.Printf("    %s  %s  %s  %s\n", glyph, num, pPad(label, 40), where)
		// the quiver thread between stages.
		if i < len(steps)-1 {
			fmt.Printf("    %s\n", pThread(done))
		}
	}
	fmt.Println()
	term.Info(term.Dim("run:  ") + term.Bold("qwentize pipeline --go") + term.Dim("            (all stages)"))
	term.Info(term.Dim("      ") + term.Bold("qwentize pipeline --from 4 --go") + term.Dim("   (resume from convert)"))
}

// quiver returns the full speculative arrow: gold draws ahead, cyan verifies.
func quiver() string {
	return term.Gold.S("»»———") + term.Cyan.S("→")
}

// pThread is the vertical connector between stages — jade once the upstream
// stage is done (the chain has reached here), dim while still pending.
func pThread(done bool) string {
	if done {
		return term.Jade.S("│")
	}
	return term.Dim("╎")
}

// pPad right-pads s to n visible columns (ANSI-aware) for column alignment.
func pPad(s string, n int) string {
	w := pVisWidth(s)
	if w >= n {
		return s
	}
	return s + strings.Repeat(" ", n-w)
}

// pVisWidth counts visible runes, ignoring ANSI escapes.
func pVisWidth(s string) int {
	n, esc := 0, false
	for _, r := range s {
		switch {
		case r == '\033':
			esc = true
		case esc && r == 'm':
			esc = false
		case esc:
			// inside escape sequence
		default:
			n++
		}
	}
	return n
}

// pReset returns Reset only when styling is on.
func pReset() string {
	if term.Enabled() {
		return term.Reset
	}
	return ""
}
