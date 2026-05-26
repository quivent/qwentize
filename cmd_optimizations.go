package main

import (
	"embed"
	"flag"
	"fmt"
	"sort"
	"strconv"
	"strings"

	"github.com/quivent/qwentize/internal/term"
)

// The optimizations library ships inside the binary, like the web UI — so the
// distilled "what we already learned" reference travels with qwentize to any
// box, no repo checkout needed.
//
//go:embed docs/optimizations/*.md
var optFS embed.FS

const optDir = "docs/optimizations"

type optSection struct {
	file  string // embedded path
	name  string // base filename
	key   string // short slug (e.g. "03-mlx" / "index")
	num   int    // display/sort order; index = 0
	title string // first "# " heading
}

// cmdOptimizations renders the embedded Qwen MTP optimizations library straight
// from the binary: the index by default, a section by number/name, or `all`.
func cmdOptimizations(cfg Config, args []string) error {
	fs := flag.NewFlagSet("optimizations", flag.ExitOnError)
	list := fs.Bool("l", false, "list sections only, don't render")
	raw := fs.Bool("raw", false, "print raw markdown (no styling; for piping)")
	fs.BoolVar(list, "list", false, "list sections only, don't render")
	fs.Usage = func() {
		fmt.Println("usage: qwentize optimizations [section] [--list] [--raw]")
		fmt.Println("  section: a number (1), a name (mlx, vllm, quant…), or `all`. default: the index.")
	}
	_ = fs.Parse(args)

	secs, err := optSections()
	if err != nil {
		return err
	}
	if *list {
		printOptIndex(secs)
		return nil
	}
	switch target := fs.Arg(0); target {
	case "":
		printOptIndex(secs)
		fmt.Println()
		return printOptFile(secs, "index", *raw)
	case "all":
		for i, s := range secs {
			if i > 0 {
				fmt.Println()
			}
			if err := printOptFile(secs, s.key, *raw); err != nil {
				return err
			}
		}
		return nil
	default:
		return printOptFile(secs, target, *raw)
	}
}

func optSections() ([]optSection, error) {
	entries, err := optFS.ReadDir(optDir)
	if err != nil {
		return nil, err
	}
	var secs []optSection
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".md") {
			continue
		}
		s := optSection{file: optDir + "/" + e.Name(), name: e.Name(), num: -1}
		s.title = optTitle(s.file)
		if e.Name() == "README.md" {
			s.key, s.num = "index", 0
			if s.title == "" {
				s.title = "Index"
			}
		} else {
			s.key = strings.TrimSuffix(e.Name(), ".md")
			_, _ = fmt.Sscanf(e.Name(), "%d", &s.num)
		}
		secs = append(secs, s)
	}
	sort.Slice(secs, func(i, j int) bool { return secs[i].num < secs[j].num })
	return secs, nil
}

func optTitle(path string) string {
	data, err := optFS.ReadFile(path)
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(data), "\n") {
		if strings.HasPrefix(line, "# ") {
			return strings.TrimSpace(strings.TrimPrefix(line, "# "))
		}
	}
	return ""
}

// resolveOpt matches a target against the index alias, a section number, or a
// substring of the filename/key/title.
func resolveOpt(secs []optSection, target string) (optSection, bool) {
	t := strings.ToLower(strings.TrimSpace(target))
	switch t {
	case "", "index", "readme":
		t = "0"
	}
	if n, err := strconv.Atoi(t); err == nil {
		for _, s := range secs {
			if s.num == n {
				return s, true
			}
		}
	}
	for _, s := range secs {
		if strings.Contains(strings.ToLower(s.name), t) ||
			strings.Contains(strings.ToLower(s.key), t) ||
			strings.Contains(strings.ToLower(s.title), t) {
			return s, true
		}
	}
	return optSection{}, false
}

func printOptFile(secs []optSection, target string, raw bool) error {
	s, ok := resolveOpt(secs, target)
	if !ok {
		return fmt.Errorf("no optimizations section %q — try `qwentize optimizations --list`", target)
	}
	data, err := optFS.ReadFile(s.file)
	if err != nil {
		return err
	}
	// Raw markdown when asked, or when output isn't a styled TTY (so pipes get
	// clean, greppable source).
	if raw || !term.Enabled() {
		fmt.Print(string(data))
		if !strings.HasSuffix(string(data), "\n") {
			fmt.Println()
		}
		return nil
	}
	fmt.Print(renderMarkdown(string(data)))
	return nil
}

func printOptIndex(secs []optSection) {
	term.Section("optimizations — what we learned (Qwen MTP)")
	for _, s := range secs {
		num := term.Gold.S(strconv.Itoa(s.num))
		fmt.Printf("  %s %s  %s   %s\n", term.Hex(), num, term.Bold(s.title), term.InkFaint.S(s.name))
	}
	fmt.Printf("\n%s\n", term.InkFaint.S("view:  qwentize optimizations <n|name>   ·   all   ·   --raw to pipe"))
}

// renderMarkdown is a small, dependency-free markdown→terminal styler tuned for
// these docs: headings, rules, quotes, bullets, fenced code, and inline
// `code`/**bold**. Tables and other lines pass through with inline styling.
func renderMarkdown(content string) string {
	var b strings.Builder
	inCode := false
	for _, line := range strings.Split(content, "\n") {
		switch {
		case strings.HasPrefix(line, "```"):
			inCode = !inCode
		case inCode:
			b.WriteString("    " + term.GoldDeep.S(line) + "\n")
		case strings.HasPrefix(line, "# "):
			b.WriteString("\n" + term.Bold(term.Gold.S(strings.TrimPrefix(line, "# "))) + "\n")
		case strings.HasPrefix(line, "## "):
			b.WriteString("\n" + term.Bold(term.Cyan.S(strings.TrimPrefix(line, "## "))) + "\n")
		case strings.HasPrefix(line, "### "):
			b.WriteString(term.Gold.S(strings.TrimPrefix(line, "### ")) + "\n")
		case line == "---":
			b.WriteString(term.Dim(strings.Repeat("─", 56)) + "\n")
		case line == ">" || strings.HasPrefix(line, "> "):
			b.WriteString(term.Dim("│ "+stripInline(strings.TrimPrefix(strings.TrimPrefix(line, ">"), " "))) + "\n")
		case strings.HasPrefix(strings.TrimLeft(line, " "), "- "):
			indent := line[:len(line)-len(strings.TrimLeft(line, " "))]
			text := strings.TrimPrefix(strings.TrimLeft(line, " "), "- ")
			b.WriteString(indent + term.Cyan.S("•") + " " + inlineStyle(text) + "\n")
		default:
			b.WriteString(inlineStyle(line) + "\n")
		}
	}
	return b.String()
}

// inlineStyle renders `code` and **bold** spans.
func inlineStyle(s string) string {
	s = wrapAlt(s, "`", func(x string) string { return term.GoldDeep.S(x) })
	s = wrapAlt(s, "**", term.Bold)
	return s
}

// stripInline removes inline markers without coloring (for already-dim text).
func stripInline(s string) string {
	return strings.NewReplacer("`", "", "**", "").Replace(s)
}

// wrapAlt splits on sep and styles every span between a matched pair (odd
// indices). An unmatched trailing sep is left as plain text.
func wrapAlt(s, sep string, style func(string) string) string {
	parts := strings.Split(s, sep)
	if len(parts) < 3 {
		return s
	}
	pairs := (len(parts) - 1) / 2 // number of closed pairs
	var b strings.Builder
	for i, p := range parts {
		switch {
		case i%2 == 1 && (i+1)/2 <= pairs:
			b.WriteString(style(p))
		case i%2 == 1:
			b.WriteString(sep + p) // unmatched opener: restore literal
		default:
			b.WriteString(p)
		}
	}
	return b.String()
}
