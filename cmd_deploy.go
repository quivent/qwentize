package main

import (
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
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

	section(fmt.Sprintf("cross-compile %s/%s", *goos, *arch))
	build := exec.Command("go", "build", "-trimpath", "-o", out, ".")
	build.Dir = *src
	build.Env = append(os.Environ(), "GOOS="+*goos, "GOARCH="+*arch, "CGO_ENABLED=0")
	build.Stdout, build.Stderr = os.Stdout, os.Stderr
	fmt.Printf("%s$ GOOS=%s GOARCH=%s CGO_ENABLED=0 go build -o %s%s\n", cDim, *goos, *arch, out, cReset)
	if err := build.Run(); err != nil {
		return fmt.Errorf("cross-compile failed: %w", err)
	}
	if fi, err := os.Stat(out); err == nil {
		okMark(fmt.Sprintf("%s (%s)", out, humanBytes(fi.Size())))
	}

	target, ok := cfg.Hosts[*host]
	if *buildOnly || !ok {
		if !ok && !*buildOnly {
			warnMark("host alias " + *host + " not in config.hosts — built only.")
		}
		section("ship it yourself")
		info("scp " + out + " <user@host>:" + *remotePath)
		info("ssh <user@host> chmod +x " + *remotePath)
		return nil
	}

	section("ship → " + target + ":" + *remotePath)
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
	okMark("deployed — on the M4: qwentize doctor && qwentize config init")
	return nil
}
