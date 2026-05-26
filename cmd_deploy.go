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
	goos := fs.String("os", "darwin", "target GOOS")
	arch := fs.String("arch", "arm64", "target GOARCH")
	remotePath := fs.String("path", "~/.local/bin/qwentize", "destination path on the host")
	buildOnly := fs.Bool("build-only", false, "just cross-compile; do not ship")
	_ = fs.Parse(args)

	if !exists(filepath.Join(*src, "go.mod")) {
		return fmt.Errorf("no go.mod in %s — run from the qwentize checkout or pass --src", *src)
	}
	out := fmt.Sprintf("/tmp/qwentize-%s-%s", *goos, *arch)

	term.Step(1, 2, "cross-compile "+term.Cyan.S(*goos+"/"+*arch))
	build := exec.Command("go", "build", "-trimpath", "-o", out, ".")
	build.Dir = *src
	build.Env = append(os.Environ(), "GOOS="+*goos, "GOARCH="+*arch, "CGO_ENABLED=0")
	build.Stdout, build.Stderr = os.Stdout, os.Stderr
	fmt.Printf("%s$ GOOS=%s GOARCH=%s CGO_ENABLED=0 go build -o %s%s\n", term.SeqDim(), *goos, *arch, out, term.Reset)
	if err := build.Run(); err != nil {
		return fmt.Errorf("cross-compile failed: %w", err)
	}
	if fi, err := os.Stat(out); err == nil {
		term.Ok(fmt.Sprintf("%s (%s)", out, humanBytes(fi.Size())))
	}

	target, ok := cfg.Hosts[*host]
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
	term.Ok(term.Jade.S("deployed") + " — on the M4: qwentize doctor && qwentize config init")
	return nil
}
