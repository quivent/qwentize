package main

import (
	"flag"
	"fmt"
	"path/filepath"
	"strings"

	"github.com/quivent/qwentize/internal/term"
)

// resolveRepo maps a config alias to a repo id, or returns the arg unchanged.
func (c Config) resolveRepo(s string) string {
	if r, ok := c.Repos[s]; ok {
		return r
	}
	return s
}

func cmdPull(cfg Config, args []string) error {
	fs := flag.NewFlagSet("pull", flag.ExitOnError)
	dir := fs.String("dir", "", "local dir (default: <models>/<repo-basename>)")
	include := fs.String("include", "", "glob to limit files (e.g. '*.safetensors')")
	_ = fs.Parse(args)
	if fs.NArg() < 1 {
		return fmt.Errorf("usage: qwentize pull [--dir D] [--include G] <alias|org/repo>")
	}
	repo := cfg.resolveRepo(fs.Arg(0))
	out := *dir
	if out == "" {
		out = filepath.Join(cfg.Models, strings.ReplaceAll(filepath.Base(repo), ":", "_"))
	}
	if !have("hf") {
		return fmt.Errorf("hf CLI not found — `pip install --break-system-packages huggingface_hub`")
	}
	cmd := []string{"download", repo, "--local-dir", out}
	if *include != "" {
		cmd = append(cmd, "--include", *include)
	}
	var env []string
	if t := cfg.token(); t != "" {
		env = append(env, "HF_TOKEN="+t)
	}
	term.Section("pull")
	term.KV("repo", term.Cyan.S(repo))
	term.KV("dest", out)
	if *include != "" {
		term.KV("include", *include)
	}
	term.Step(1, 1, "downloading from HuggingFace")
	if err := run(env, "hf", cmd...); err != nil {
		return err
	}
	term.Ok("pulled " + term.Cyan.S(repo))
	return nil
}

// cmdDownload fetches a HuggingFace dataset (--dataset) or a direct URL
// (resumable via wget -c) — for corpora, direct GGUF links, etc. Use `pull`
// for HF model repos.
func cmdDownload(cfg Config, args []string) error {
	fs := flag.NewFlagSet("download", flag.ExitOnError)
	dir := fs.String("dir", cfg.Models, "destination dir")
	dataset := fs.Bool("dataset", false, "treat the arg as a HuggingFace dataset repo")
	_ = fs.Parse(args)
	if fs.NArg() < 1 {
		return fmt.Errorf("usage: qwentize download [--dir D] [--dataset] <url | org/dataset>")
	}
	target := fs.Arg(0)

	if *dataset {
		if !have("hf") {
			return fmt.Errorf("hf CLI not found")
		}
		out := filepath.Join(*dir, filepath.Base(target))
		var env []string
		if t := cfg.token(); t != "" {
			env = append(env, "HF_TOKEN="+t)
		}
		term.Section("download dataset")
		term.KV("dataset", term.Cyan.S(target))
		term.KV("dest", out)
		term.Step(1, 1, "downloading dataset")
		if err := run(env, "hf", "download", target, "--repo-type", "dataset", "--local-dir", out); err != nil {
			return err
		}
		term.Ok("downloaded " + term.Cyan.S(target))
		return nil
	}

	if !strings.Contains(target, "://") {
		return fmt.Errorf("not a URL; use --dataset for HF datasets or `pull` for models")
	}
	if !have("wget") {
		return fmt.Errorf("wget not found")
	}
	term.Section("download")
	term.KV("url", term.Cyan.S(target))
	term.KV("dest", *dir)
	term.Step(1, 1, "fetching (resumable)")
	if err := run(nil, "wget", "-c", "--content-disposition", "-P", *dir, target); err != nil {
		return err
	}
	term.Ok("downloaded " + term.Cyan.S(target))
	return nil
}

func cmdPush(cfg Config, args []string) error {
	fs := flag.NewFlagSet("push", flag.ExitOnError)
	private := fs.Bool("private", false, "create the repo private if it does not exist")
	typ := fs.String("type", "model", "repo type: model|dataset")
	_ = fs.Parse(args)
	if fs.NArg() < 2 {
		return fmt.Errorf("usage: qwentize push [--private] [--type model] <local-path> <alias|org/repo>")
	}
	local := fs.Arg(0)
	repo := cfg.resolveRepo(fs.Arg(1))
	if !exists(local) {
		return fmt.Errorf("local path not found: %s", local)
	}
	if !have("hf") {
		return fmt.Errorf("hf CLI not found")
	}
	cmd := []string{"upload", repo, local, ".", "--repo-type", *typ}
	if *private {
		cmd = append(cmd, "--private")
	}
	term.Section("push")
	term.KV("local", local)
	term.KV("repo", term.Cyan.S(repo))
	term.KV("type", *typ)
	var env []string
	if t := cfg.token(); t != "" {
		env = append(env, "HF_TOKEN="+t)
	} else {
		term.Warn("no HF token set — push will fail unless you are logged in")
	}
	term.Step(1, 1, "uploading to HuggingFace")
	if err := run(env, "hf", cmd...); err != nil {
		return err
	}
	term.Ok("pushed → " + term.Cyan.S(repo))
	return nil
}
