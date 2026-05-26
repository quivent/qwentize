package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/quivent/qwentize/internal/gguf"
	"github.com/quivent/qwentize/internal/term"
)

// cmdStats prints a quantitative breakdown of a GGUF: parameter count, on-disk
// size, the quantization-type mix, and params grouped by architectural section.
func cmdStats(cfg Config, args []string) error {
	fs := flag.NewFlagSet("stats", flag.ExitOnError)
	_ = fs.Parse(args)
	if fs.NArg() < 1 {
		return fmt.Errorf("usage: qwentize stats <model.gguf>")
	}
	path := fs.Arg(0)
	g, err := gguf.Open(path)
	if err != nil {
		return err
	}
	var size int64
	if fi, err := os.Stat(path); err == nil {
		size = fi.Size()
	}
	params := g.Params()

	term.Section(filepath.Base(path))
	term.KV("params", fmt.Sprintf("%s %s", term.Bold(billions(params)), term.Dim(fmt.Sprintf("(%d)", params))))
	term.KV("file size", humanBytes(size))
	if params > 0 && size > 0 {
		term.KV("bits/param", fmt.Sprintf("%.2f", float64(size*8)/float64(params)))
	}

	term.Section("quantization mix")
	mix := g.TypeMix()
	type row struct {
		name string
		st   gguf.TypeStat
	}
	rows := make([]row, 0, len(mix))
	for n, s := range mix {
		rows = append(rows, row{n, s})
	}
	sort.Slice(rows, func(i, j int) bool { return rows[i].st.Params > rows[j].st.Params })
	qt := term.NewTable("type", "tensors", "params", "share").Right(1, 2, 3)
	for _, r := range rows {
		pct := 100 * float64(r.st.Params) / float64(params)
		qt.Row(term.Cyan.S(r.name), fmt.Sprintf("%d", r.st.Count), billions(r.st.Params),
			fmt.Sprintf("%s %5.1f%%", pctBar(pct), pct))
	}
	fmt.Println(qt.Render())

	term.Section("params by section")
	sec := map[string]uint64{}
	for _, t := range g.Tensors {
		sec[classify(t.Name)] += t.Elems()
	}
	type srow struct {
		name string
		p    uint64
	}
	srows := make([]srow, 0, len(sec))
	for n, p := range sec {
		srows = append(srows, srow{n, p})
	}
	sort.Slice(srows, func(i, j int) bool { return srows[i].p > srows[j].p })
	st := term.NewTable("section", "params", "share").Right(1, 2)
	for _, r := range srows {
		pct := 100 * float64(r.p) / float64(params)
		// the MTP head is the prize — paint its row jade.
		name := r.name
		if r.name == "MTP head" {
			name = term.Jade.S(r.name)
		}
		st.Row(name, billions(r.p), fmt.Sprintf("%s %5.1f%%", pctBar(pct), pct))
	}
	fmt.Println(st.Render())
	return nil
}

// pctBar renders a tiny 5-cell gold meter for a 0..100 percentage.
func pctBar(pct float64) string {
	const cells = 5
	full := int(pct/100*cells + 0.5)
	if full > cells {
		full = cells
	}
	return term.GoldDeep.S(strings.Repeat("▆", full)) + term.InkFaint.S(strings.Repeat("▁", cells-full))
}

func classify(name string) string {
	switch {
	case strings.Contains(name, "nextn"), strings.Contains(name, "eh_proj"):
		return "MTP head"
	case strings.Contains(name, "token_embd"), strings.Contains(name, "embed"):
		return "Embedding"
	case name == "output.weight", strings.HasPrefix(name, "output_norm"):
		return "Output"
	case strings.Contains(name, ".ssm"):
		return "SSM/DeltaNet"
	case strings.Contains(name, ".attn"):
		return "Attention"
	case strings.Contains(name, ".ffn"):
		return "FFN"
	case strings.Contains(name, "norm"):
		return "Norms"
	default:
		return "Other"
	}
}

func billions(n uint64) string {
	switch {
	case n >= 1e9:
		return fmt.Sprintf("%.2f B", float64(n)/1e9)
	case n >= 1e6:
		return fmt.Sprintf("%.1f M", float64(n)/1e6)
	default:
		return fmt.Sprintf("%d", n)
	}
}
