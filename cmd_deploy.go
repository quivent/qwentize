package main

import (
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/quivent/qwentize/internal/term"
)

// cmdDeploy cross-compiles qwentize for another machine and ships the single
// static binary there. No cgo, so the M4 (darwin/arm64) build is one step.
func cmdDeploy(cfg Config, args []string) error {
	fs := flag.NewFlagSet("deploy", flag.ExitOnError)
	src := fs.String("src", ".", "qwentize source checkout to build from")
	host := fs.String("host", "mac", "config.hosts alias to ship to")
	goos := fs.String("os", "", "target GOOS (auto-detected from the host when empty)")
	arch := fs.String("arch", "", "target GOARCH (auto-detected from the host when empty)")
	remotePath := fs.String("path", "~/.local/bin/qwentize", "destination path on the host")
	buildOnly := fs.Bool("build-only", false, "just cross-compile; do not ship")
	_ = fs.Parse(args)

	if !exists(filepath.Join(*src, "go.mod")) {
		return fmt.Errorf("no go.mod in %s — run from the qwentize checkout or pass --src", *src)
	}

	target, ok := cfg.Hosts[*host]

	// Resolve the build target. Explicit flags always win; otherwise probe the
	// host's uname so the binary matches the machine it's headed to. Falls back
	// to darwin/arm64 (the M4) only when there's nothing to probe.
	tos, tarch := *goos, *arch
	if (tos == "" || tarch == "") && ok {
		if dos, darch, pok := probeTarget(target); pok {
			if tos == "" {
				tos = dos
			}
			if tarch == "" {
				tarch = darch
			}
			term.Info(term.Dim("detected " + target + " → " + tos + "/" + tarch))
		} else {
			term.Warn("could not probe " + target + " (uname) — pass --os/--arch if the fallback is wrong")
		}
	}
	if tos == "" {
		tos = "darwin"
	}
	if tarch == "" {
		tarch = "arm64"
	}

	out := fmt.Sprintf("/tmp/qwentize-%s-%s", tos, tarch)

	term.Step(1, 2, "cross-compile "+term.Cyan.S(tos+"/"+tarch))
	build := exec.Command("go", "build", "-trimpath", "-o", out, ".")
	build.Dir = *src
	build.Env = append(os.Environ(), "GOOS="+tos, "GOARCH="+tarch, "CGO_ENABLED=0")
	build.Stdout, build.Stderr = os.Stdout, os.Stderr
	fmt.Printf("%s$ GOOS=%s GOARCH=%s CGO_ENABLED=0 go build -o %s%s\n", term.SeqDim(), tos, tarch, out, term.Reset)
	if err := build.Run(); err != nil {
		return fmt.Errorf("cross-compile failed: %w", err)
	}
	if fi, err := os.Stat(out); err == nil {
		term.Ok(fmt.Sprintf("%s (%s)", out, humanBytes(fi.Size())))
	}

	if *buildOnly || !ok {
		if !ok && !*buildOnly {
			term.Warn("host alias " + term.Cyan.S(*host) + " not in config.hosts — built only.")
		}
		term.Section("ship it yourself")
		term.Info(term.Dim("scp " + out + " <user@host>:" + *remotePath))
		term.Info(term.Dim("ssh <user@host> chmod +x " + *remotePath))
		return nil
	}

	term.Step(2, 2, "ship → "+term.Cyan.S(target+":"+*remotePath))
	dir := *remotePath
	if i := strings.LastIndex(dir, "/"); i > 0 {
		dir = dir[:i]
	}
	if err := run(nil, "ssh", target, "mkdir -p "+dir); err != nil {
		return err
	}
	if err := run(nil, "scp", out, target+":"+*remotePath); err != nil {
		return fmt.Errorf("scp failed: %w", err)
	}
	if err := run(nil, "ssh", target, "chmod +x "+*remotePath); err != nil {
		return err
	}
	term.Ok(term.Jade.S("deployed") + " — on " + *host + ": qwentize doctor && qwentize config init")
	return nil
}

// probeTarget asks the host what it is (`uname -s -m`) and maps the result to
// Go's GOOS/GOARCH. Returns ok=false if the host is unreachable or reports a
// platform we don't recognize, so the caller can fall back and warn.
func probeTarget(sshTarget string) (goos, goarch string, ok bool) {
	out, err := capture("ssh", sshTarget, "uname", "-s", "-m")
	if err != nil {
		return "", "", false
	}
	f := strings.Fields(out)
	if len(f) != 2 {
		return "", "", false
	}
	goos = map[string]string{"Linux": "linux", "Darwin": "darwin"}[f[0]]
	goarch = map[string]string{
		"x86_64": "amd64", "amd64": "amd64",
		"aarch64": "arm64", "arm64": "arm64",
	}[f[1]]
	return goos, goarch, goos != "" && goarch != ""
}
