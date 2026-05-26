package main

import (
	"flag"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"strings"

	"github.com/quivent/qwentize/internal/term"
)

// talkOpen opens a server's built-in web chat UI (the page llama-server serves
// at /) in the local browser. It resolves the endpoint the same way the rest of
// `talk` does, so `qwentize web -e mac` opens whichever box you mean. On WSL it
// hands the URL to the Windows browser; on macOS/Windows/Linux it uses the
// platform opener.
func talkOpen(cfg Config, args []string) error {
	fs := flag.NewFlagSet("web", flag.ExitOnError)
	ep := fs.String("e", "", "endpoint name or http(s) URL (default: config default_endpoint)")
	path := fs.String("path", "/", "path on the server to open (the web UI lives at /)")
	printOnly := fs.Bool("print", false, "just print the URL, don't open a browser")
	key := fs.String("key", os.Getenv("QWENTIZE_API_KEY"), "bearer API key for the health probe")
	_ = fs.Parse(args)

	name, base, err := cfg.endpoint(*ep)
	if err != nil {
		return err
	}
	p := *path
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	url := base + p

	if *printOnly {
		// machine-readable: plain URL, zero ANSI, no styling.
		fmt.Println(url)
		return nil
	}

	term.Section("web — " + name)
	term.KV("url", term.Cyan.S(url))

	var h struct {
		Status string `json:"status"`
	}
	if err := getJSON(base, "/health", *key, &h); err != nil {
		term.Warn("server looks unreachable (" + err.Error() + ") — opening anyway; it may still be starting")
	} else {
		st := h.Status
		if st == "" {
			st = "ok"
		}
		term.KV("status", term.Jade.S("● up")+term.InkFaint.S(" ("+st+")"))
	}

	// gold ⬢ "opening …" line before handing off to the platform opener.
	term.Info("opening " + term.Cyan.S(url) + term.InkFaint.S(" …"))
	opener, err := openBrowser(url)
	if err != nil {
		term.Fail("couldn't open a browser automatically: " + err.Error())
		term.Info(term.InkFaint.S("open this URL yourself: ") + term.Cyan.S(url))
		return nil
	}
	term.Ok("opened in browser via " + term.Bold(opener))
	return nil
}

// openBrowser launches the platform's default browser at url and returns the
// opener it used. Under WSL it bridges to the Windows browser; everywhere else
// it falls back through the usual per-OS launchers. It does not wait for the
// browser to exit.
func openBrowser(url string) (string, error) {
	var cands [][]string
	switch {
	case isWSL():
		cands = [][]string{
			{"wslview", url},      // wslu, if installed
			{"explorer.exe", url}, // Windows default browser
			{"powershell.exe", "-NoProfile", "-Command", "Start-Process", url},
			{"cmd.exe", "/c", "start", "", url},
			{"xdg-open", url}, // a real Linux browser inside WSL, last resort
		}
	case runtime.GOOS == "darwin":
		cands = [][]string{{"open", url}}
	case runtime.GOOS == "windows":
		cands = [][]string{
			{"rundll32", "url.dll,FileProtocolHandler", url},
			{"cmd", "/c", "start", "", url},
		}
	default: // linux, *bsd
		cands = [][]string{
			{"xdg-open", url},
			{"sensible-browser", url},
			{"x-www-browser", url},
			{"www-browser", url},
		}
	}

	tried := make([]string, 0, len(cands))
	for _, c := range cands {
		if !have(c[0]) {
			continue
		}
		tried = append(tried, c[0])
		cmd := exec.Command(c[0], c[1:]...)
		if err := cmd.Start(); err == nil {
			_ = cmd.Process.Release()
			return c[0], nil
		}
	}
	if len(tried) == 0 {
		return "", fmt.Errorf("no browser opener found on PATH")
	}
	return "", fmt.Errorf("all openers failed (%s)", strings.Join(tried, ", "))
}

// isWSL reports whether we're running inside Windows Subsystem for Linux, where
// the browser lives on the Windows side.
func isWSL() bool {
	if runtime.GOOS != "linux" {
		return false
	}
	if os.Getenv("WSL_DISTRO_NAME") != "" || os.Getenv("WSL_INTEROP") != "" {
		return true
	}
	if b, err := os.ReadFile("/proc/version"); err == nil {
		v := strings.ToLower(string(b))
		return strings.Contains(v, "microsoft") || strings.Contains(v, "wsl")
	}
	return false
}
