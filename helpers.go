package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

// stateDir is qwentize's local state (~/.qwentize): venv, metrics, etc.
func stateDir() string {
	home, _ := os.UserHomeDir()
	d := filepath.Join(home, ".qwentize")
	_ = os.MkdirAll(d, 0o755)
	return d
}

// ANSI helpers (no deps).
const (
	cReset = "\033[0m"
	cBold  = "\033[1m"
	cDim   = "\033[2m"
	cRed   = "\033[31m"
	cGreen = "\033[32m"
	cYel   = "\033[33m"
	cCyan  = "\033[36m"
)

func section(s string) {
	fmt.Printf("\n%s────────────────────────────────────────────────────────%s\n", cDim, cReset)
	fmt.Printf("%s»%s %s%s%s\n", cYel, cReset, cBold+cCyan, s, cReset)
}
func okMark(s string)     { fmt.Printf("  %s✓%s %s\n", cGreen, cReset, s) }
func failMark(s string)   { fmt.Printf("  %s✗%s %s\n", cRed, cReset, s) }
func warnMark(s string)   { fmt.Printf("  %s!%s %s\n", cYel, cReset, s) }
func info(s string)       { fmt.Printf("  %s\n", s) }
func dim(s string) string { return cDim + s + cReset }

// step prints a "[n/total] → action…" progress line.
func step(n, total int, action string) {
	fmt.Printf("%s[%s%d%s/%d]%s %s→%s %s…\n", cYel, cBold, n, cReset+cYel, total, cReset, cCyan, cReset, action)
}

// kv prints an aligned "label │ value" row.
func kv(label, value string) {
	fmt.Printf("  %s%-13s%s %s│%s %s\n", cDim, label, cReset, cCyan, cReset, value)
}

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
