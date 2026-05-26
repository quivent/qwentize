package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/quivent/qwentize/internal/gguf"
	"github.com/quivent/qwentize/internal/term"
)

func cmdInspect(cfg Config, args []string) error {
	fs := flag.NewFlagSet("inspect", flag.ExitOnError)
	listTensors := fs.Bool("tensors", false, "list MTP/nextn tensors if present")
	_ = fs.Parse(args)
	if fs.NArg() < 1 {
		return fmt.Errorf("usage: qwentize inspect [--tensors] <model.gguf>")
	}
	path := fs.Arg(0)
	g, err := gguf.Open(path)
	if err != nil {
		return err
	}
	arch := g.Arch()
	term.Section(filepath.Base(path))
	term.KV("arch", fmt.Sprintf("%s %s", arch, term.Dim(fmt.Sprintf("(GGUF v%d)", g.Version))))
	term.KV("name", g.Str("general.name"))
	term.KV("layers", fmt.Sprintf("%d", g.Layers()))
	if n := g.Uint(arch + ".context_length"); n > 0 {
		term.KV("context_len", fmt.Sprintf("%d", n))
	}
	if n := g.Uint(arch + ".embedding_length"); n > 0 {
		term.KV("n_embd", fmt.Sprintf("%d", n))
	}
	term.KV("tensors", fmt.Sprintf("%d", g.TensorCount))
	if src := g.Str("general.base_model.0.repo_url"); src != "" {
		term.KV("base_model", term.Cyan.S(src))
	}

	has, why := g.MTPHead()
	fmt.Println()
	if has {
		term.Ok(fmt.Sprintf("has NextN/MTP head  %s", term.Dim("("+why+")")))
		term.Info(term.Dim("→ usable by llama-mtp-speculative"))
	} else {
		term.Warn(fmt.Sprintf("head-less  %s", term.Dim("("+why+")")))
		term.Info(term.Dim("→ the MTP draft graph will abort. Convert from fp16 weights"))
		term.Info(term.Dim("  that contain mtp.* tensors (e.g. Qwen/Qwen3.5-27B)."))
	}

	if *listTensors {
		var mtp []string
		for _, t := range g.Tensors {
			if strings.Contains(t.Name, "nextn") || strings.Contains(t.Name, "eh_proj") || strings.Contains(t.Name, "mtp") {
				mtp = append(mtp, t.Name)
			}
		}
		term.Section("MTP / nextn tensors")
		if len(mtp) == 0 {
			term.Info(term.Dim("(no nextn/mtp/eh_proj tensors)"))
		} else {
			sort.Strings(mtp)
			for _, t := range mtp {
				term.Info(term.Jade.S(t))
			}
		}
	}
	return nil
}

func cmdDoctor(cfg Config, args []string) error {
	var fails, warns int

	term.Section("GPU")
	if have("nvidia-smi") {
		out, _ := capture("nvidia-smi", "--query-gpu=name,memory.total,memory.used,driver_version", "--format=csv,noheader")
		if out != "" {
			term.Ok(out)
		} else {
			term.Warn("nvidia-smi present but no GPU reported")
			warns++
		}
	} else {
		term.Fail("nvidia-smi not found (no CUDA GPU?)")
		fails++
	}

	term.Section("Memory & disk")
	if mt, ma, ok := meminfo(); ok {
		term.KV("RAM", fmt.Sprintf("%s total, %s available", humanBytes(mt), humanBytes(ma)))
		if mt < 64<<30 {
			term.Warn("under 64 GiB — fine for serve/convert, not for 27B head training")
			warns++
		}
	}
	if free, ok := diskFree(cfg.Models); ok {
		term.KV("disk free", fmt.Sprintf("%s %s", humanBytes(free), term.Dim("("+cfg.Models+")")))
	}

	term.Section("Toolchain")
	fails += checkBin("go")
	fails += checkBin("python3")
	fails += checkBin("hf")
	fails += checkBin("cmake")
	fails += checkBin("nvcc")
	fails += checkBin("git")
	fails += checkBin("rsync")

	term.Section("llama.cpp builds")
	fails += checkFile("llama-server (upstream)", cfg.serverBin())
	fails += checkFile("llama-mtp-speculative (fork)", cfg.buildBin("llama-mtp-speculative"))

	term.Section("MTP fork & patches")
	if exists(cfg.Fork) {
		br, _ := capture("git", "-C", cfg.Fork, "rev-parse", "--abbrev-ref", "HEAD")
		term.Ok(fmt.Sprintf("fork %s %s", term.Cyan.S(cfg.Fork), term.Dim("(branch "+br+")")))
	} else {
		term.Fail("fork not found: " + cfg.Fork)
		fails++
	}
	if exists(cfg.Patches) {
		n := 0
		ents, _ := os.ReadDir(cfg.Patches)
		for _, e := range ents {
			if strings.HasSuffix(e.Name(), ".patch") {
				n++
			}
		}
		term.Ok(fmt.Sprintf("%d patches in %s", n, term.Cyan.S(cfg.Patches)))
	} else {
		term.Fail("patches dir not found: " + cfg.Patches)
		fails++
	}

	term.Section("HuggingFace")
	if cfg.token() != "" {
		term.Ok("token available (config or $HF_TOKEN)")
	} else {
		term.Warn("no HF token (only needed for gated/private repos)")
		warns++
	}

	term.Section("verdict")
	switch {
	case fails > 0:
		term.Fail(fmt.Sprintf("%d check(s) failed, %d warning(s) — not ready", fails, warns))
	case warns > 0:
		term.Warn(fmt.Sprintf("ready with %d warning(s)", warns))
	default:
		term.Ok("all checks passed — box is ready")
	}
	return nil
}

func cmdStatus(cfg Config, args []string) error {
	term.Section("status")

	// Models → head / head-less leaves, with size + layers detail.
	models := term.NewNode(term.Bold("Models") + term.Dim(" "+cfg.Models))
	ents, err := os.ReadDir(cfg.Models)
	if err != nil {
		return err
	}
	found := false
	for _, e := range ents {
		if !strings.HasSuffix(e.Name(), ".gguf") {
			continue
		}
		found = true
		p := filepath.Join(cfg.Models, e.Name())
		fi, _ := e.Info()
		g, err := gguf.Open(p)
		if err != nil {
			models.Child(e.Name()).With(term.Loss, fmt.Sprintf("unreadable (%v)", err))
			continue
		}
		has, _ := g.MTPHead()
		c, detail := term.Loss, fmt.Sprintf("head-less · %s · %d layers", humanBytes(fi.Size()), g.Layers())
		if has {
			c, detail = term.Jade, fmt.Sprintf("MTP head · %s · %d layers", humanBytes(fi.Size()), g.Layers())
		}
		models.Child(e.Name()).With(c, detail)
	}
	if !found {
		models.Child(term.Dim("(no .gguf files)"))
	}

	// Builds → present/missing leaves.
	builds := term.NewNode(term.Bold("Builds"))
	buildLeaf(builds, "llama-server", cfg.serverBin())
	buildLeaf(builds, "llama-mtp-speculative", cfg.buildBin("llama-mtp-speculative"))

	root := term.NewNode(term.Hex() + " qwentize").Add(models).Add(builds)
	fmt.Println(root.Render())
	return nil
}

// buildLeaf adds a present(jade ✓)/missing(loss ✗) leaf for a build artifact.
func buildLeaf(parent *term.Node, label, path string) {
	if exists(path) {
		parent.Child(term.Jade.S("✓") + " " + label)
	} else {
		parent.Child(term.Loss.S("✗")+" "+label).With(term.InkFaint, "missing")
	}
}

func cmdConfig(cfg Config, args []string) error {
	if len(args) > 0 && args[0] == "init" {
		if err := cfg.save(); err != nil {
			return err
		}
		term.Ok("wrote " + term.Cyan.S(configPath()))
		return nil
	}
	b, _ := os.ReadFile(configPath())
	if len(b) == 0 {
		term.Section("config (defaults)")
		term.Info(term.Dim("no " + configPath() + " yet — run `qwentize config init` to write"))
		cfg.HFToken = ""
		term.KV("models", cfg.Models)
		term.KV("fork", cfg.Fork)
		term.KV("patches", cfg.Patches)
		term.KV("base_branch", cfg.BaseBranch)
		return nil
	}
	// raw config dump stays verbatim (machine-readable / round-trippable).
	fmt.Print(string(b))
	return nil
}

// --- small platform helpers ---

// checkBin probes a binary on PATH; returns 1 if missing (so doctor can tally).
func checkBin(name string) int {
	if have(name) {
		v, _ := capture(name, "--version")
		if v == "" { // go uses `go version`, not `--version`
			v, _ = capture(name, "version")
		}
		v = strings.SplitN(v, "\n", 2)[0]
		term.Ok(fmt.Sprintf("%-9s %s", name, term.Dim(v)))
		return 0
	}
	term.Fail(name + " not found")
	return 1
}

// checkFile probes a build artifact; returns 1 if missing (so doctor can tally).
func checkFile(label, path string) int {
	if exists(path) {
		term.Ok(label)
		return 0
	}
	term.Fail(label + " — missing (" + path + ")")
	return 1
}

func meminfo() (total, avail int64, ok bool) {
	b, err := os.ReadFile("/proc/meminfo")
	if err != nil {
		return 0, 0, false
	}
	for _, line := range strings.Split(string(b), "\n") {
		var key string
		var kb int64
		if _, err := fmt.Sscanf(line, "%s %d kB", &key, &kb); err != nil {
			continue
		}
		switch key {
		case "MemTotal:":
			total = kb << 10
		case "MemAvailable:":
			avail = kb << 10
		}
	}
	return total, avail, total > 0
}
