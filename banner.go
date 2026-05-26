package main

import (
	"fmt"
	"strings"

	"github.com/quivent/qwentize/internal/term"
)

// version is the qwentize build version.
const version = "0.1.0"

// wordmark is "qwentize" in the figlet "ANSI Shadow" font (verified via
// pyfiglet). Block faces get the molten-gold gradient, the shadow glyphs go
// dim, for a 3-D lit look. 65 cols wide.
const wordmark = `
 ██████╗ ██╗    ██╗███████╗███╗   ██╗████████╗██╗███████╗███████╗
██╔═══██╗██║    ██║██╔════╝████╗  ██║╚══██╔══╝██║╚══███╔╝██╔════╝
██║   ██║██║ █╗ ██║█████╗  ██╔██╗ ██║   ██║   ██║  ███╔╝ █████╗
██║▄▄ ██║██║███╗██║██╔══╝  ██║╚██╗██║   ██║   ██║ ███╔╝  ██╔══╝
╚██████╔╝╚███╔███╔╝███████╗██║ ╚████║   ██║   ██║███████╗███████╗
 ╚══▀▀═╝  ╚══╝╚══╝ ╚══════╝╚═╝  ╚═══╝   ╚═╝   ╚═╝╚══════╝╚══════╝`

// wordmarkStops is the molten-gold descent applied per wordmark row: the crest
// rows lean bright, the base rows lean deep, so the block faces look lit on top
// and recessed below. Each row's face glyphs are swept left→right through these
// two stops via term.Gradient.
func wordmarkStops(row, rows int) []term.Color {
	t := 0.0
	if rows > 1 {
		t = float64(row) / float64(rows-1)
	}
	// crest: bright→gold ; base: gold→deep
	if t < 0.5 {
		return []term.Color{term.GoldBright, term.Gold}
	}
	return []term.Color{term.Gold, term.GoldDeep}
}

// colorizeWordmark paints the solid block glyphs with a gold gradient (lit
// crest → deep base, swept across each row) and the shadow/outline glyphs dim,
// so the wordmark reads as a lit face over a recessed shadow.
func colorizeWordmark() string {
	face := map[rune]bool{'█': true, '▄': true, '▀': true, '▌': true, '▐': true}
	lines := strings.Split(wordmark, "\n")
	rows := 0
	for _, line := range lines {
		if strings.TrimSpace(line) != "" {
			rows++
		}
	}
	var out strings.Builder
	row := 0
	for _, line := range lines {
		stops := wordmarkStops(row, rows)
		var faceRun strings.Builder
		flush := func() {
			if faceRun.Len() > 0 {
				out.WriteString(term.Gradient(faceRun.String(), stops...))
				faceRun.Reset()
			}
		}
		for _, r := range line {
			if face[r] {
				faceRun.WriteRune(r)
				continue
			}
			flush()
			out.WriteString(term.Dim(string(r)))
		}
		flush()
		out.WriteByte('\n')
		if strings.TrimSpace(line) != "" {
			row++
		}
	}
	return out.String()
}

// banner renders the startup banner: the gradient wordmark plus a gold
// quiver-arrow motif (speculative decoding = fire draft tokens ahead, verify
// behind), bracketed by tasteful honeycomb hexes.
func banner() string {
	motif := "  " + term.Hex() + "  " +
		term.Gold.S("»»———→") + "   " +
		term.Dim("Qwen MTP ops · ") +
		term.Gold.S("fire ahead") +
		term.Dim(", ") +
		term.Cyan.S("verify behind") +
		"  " + term.Hex()
	return colorizeWordmark() + "\n" + motif + "\n"
}

func cmdVersion(cfg Config, args []string) error {
	fmt.Println(banner())
	kv("version", version)
	kv("fork", cfg.Fork)
	if exists(cfg.buildBin("llama-mtp-speculative")) {
		kv("mtp binary", term.Jade.S("built"))
	} else {
		kv("mtp binary", term.Dim("not built (run `qwentize patch`)"))
	}
	return nil
}
