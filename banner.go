package main

import (
	"fmt"
	"strings"
)

// version is the qwentize build version.
const version = "0.1.0"

// wordmark is "qwentize" in the figlet "ANSI Shadow" font (verified via
// pyfiglet). Block faces get the primary colour, the shadow glyphs go dim,
// for a 3-D look. 65 cols wide.
const wordmark = `
 ██████╗ ██╗    ██╗███████╗███╗   ██╗████████╗██╗███████╗███████╗
██╔═══██╗██║    ██║██╔════╝████╗  ██║╚══██╔══╝██║╚══███╔╝██╔════╝
██║   ██║██║ █╗ ██║█████╗  ██╔██╗ ██║   ██║   ██║  ███╔╝ █████╗
██║▄▄ ██║██║███╗██║██╔══╝  ██║╚██╗██║   ██║   ██║ ███╔╝  ██╔══╝
╚██████╔╝╚███╔███╔╝███████╗██║ ╚████║   ██║   ██║███████╗███████╗
 ╚══▀▀═╝  ╚══╝╚══╝ ╚══════╝╚═╝  ╚═══╝   ╚═╝   ╚═╝╚══════╝╚══════╝`

// colorizeWordmark paints the solid block glyphs cyan and the shadow/outline
// glyphs dim, so the wordmark reads as a lit face with a recessed shadow.
func colorizeWordmark() string {
	face := map[rune]bool{'█': true, '▄': true, '▀': true, '▌': true, '▐': true}
	var b strings.Builder
	cur := ""
	for _, r := range wordmark {
		if r == '\n' {
			b.WriteString(cReset)
			b.WriteByte('\n')
			cur = ""
			continue
		}
		want := cDim
		if face[r] {
			want = cBold + cCyan
		}
		if want != cur {
			b.WriteString(want)
			cur = want
		}
		b.WriteRune(r)
	}
	b.WriteString(cReset)
	return b.String()
}

// banner renders the startup banner: the wordmark plus a gold quiver-arrow
// motif (speculative decoding = fire draft tokens ahead, verify behind).
func banner() string {
	motif := "   " + cYel + "»»———→" + cReset + "   " +
		cDim + "Qwen MTP ops · " + cReset +
		cYel + "fire ahead" + cReset +
		cDim + ", " + cReset +
		cCyan + "verify behind" + cReset
	return colorizeWordmark() + "\n" + motif + "\n"
}

func cmdVersion(cfg Config, args []string) error {
	fmt.Println(banner())
	kv("version", version)
	kv("fork", cfg.Fork)
	if exists(cfg.buildBin("llama-mtp-speculative")) {
		kv("mtp binary", cGreen+"built"+cReset)
	} else {
		kv("mtp binary", cDim+"not built (run `qwentize patch`)"+cReset)
	}
	return nil
}
