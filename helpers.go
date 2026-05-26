package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/quivent/qwentize/internal/term"
)

// stateDir is qwentize's local state (~/.qwentize): venv, metrics, etc.
func stateDir() string {
	home, _ := os.UserHomeDir()
	d := filepath.Join(home, ".qwentize")
	_ = os.MkdirAll(d, 0o755)
	return d
}

// ANSI helpers (no deps) — sourced from internal/term so the whole app
// re-themes through the Aurum palette. Raw SGR-open / reset strings (empty
// when styling is disabled) for the lots of peer code that concats them in
// fmt.Printf("%s…%s", cYel, cReset). Set in init() after term detection.
var (
	cReset string
	cBold  string
	cDim   string
	cRed   string
	cGreen string
	cYel   string
	cCyan  string
)

func init() {
	cReset = term.Reset
	cBold = term.SeqBold()
	cDim = term.SeqDim()
	cRed = term.Loss.Seq()
	cGreen = term.Jade.Seq()
	cYel = term.Gold.Seq()
	cCyan = term.Cyan.Seq()
}

// text primitives forward to internal/term.
func section(s string)                 { term.Section(s) }
func okMark(s string)                  { term.Ok(s) }
func failMark(s string)                { term.Fail(s) }
func warnMark(s string)                { term.Warn(s) }
func info(s string)                    { term.Info(s) }
func dim(s string) string              { return term.Dim(s) }
func step(n, total int, action string) { term.Step(n, total, action) }
func kv(label, value string)           { term.KV(label, value) }

// pad left-justifies s to width w in plain text, so callers can style after
// padding — ANSI escapes have zero display width and would break alignment.
func pad(s string, w int) string { return fmt.Sprintf("%-*s", w, s) }

func die(format string, a ...any) {
	fmt.Fprintf(os.Stderr, "%serror:%s "+format+"\n", append([]any{cRed, cReset}, a...)...)
	os.Exit(1)
}

// run streams a command's output to our stdout/stderr and waits.
func run(env []string, name string, args ...string) error {
	c := exec.Command(name, args...)
	c.Stdout = os.Stdout
	c.Stderr = os.Stderr
	c.Stdin = os.Stdin
	if len(env) > 0 {
		c.Env = append(os.Environ(), env...)
	}
	fmt.Printf("%s$ %s %s%s\n", cDim, name, strings.Join(args, " "), cReset)
	return c.Run()
}

// capture runs a command and returns trimmed stdout (stderr discarded).
func capture(name string, args ...string) (string, error) {
	c := exec.Command(name, args...)
	out, err := c.Output()
	return strings.TrimSpace(string(out)), err
}

// captureEnv runs a command with extra env and returns combined stdout+stderr.
func captureEnv(env []string, name string, args ...string) (string, error) {
	c := exec.Command(name, args...)
	c.Env = append(os.Environ(), env...)
	out, err := c.CombinedOutput()
	return string(out), err
}

// have reports whether a binary is on PATH.
func have(bin string) bool {
	_, err := exec.LookPath(bin)
	return err == nil
}

// exists reports whether a path exists.
func exists(p string) bool {
	_, err := os.Stat(p)
	return err == nil
}

// humanBytes formats a byte count.
func humanBytes(n int64) string {
	const u = 1024
	if n < u {
		return fmt.Sprintf("%d B", n)
	}
	div, exp := int64(u), 0
	for x := n / u; x >= u; x /= u {
		div *= u
		exp++
	}
	return fmt.Sprintf("%.1f %ciB", float64(n)/float64(div), "KMGTPE"[exp])
}
