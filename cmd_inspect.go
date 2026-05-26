package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"syscall"

	"github.com/joshkornreich/qwentize/internal/gguf"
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
	section(filepath.Base(path))
	fmt.Printf("  arch          %s (GGUF v%d)\n", arch, g.Version)
	fmt.Printf("  name          %s\n", g.Str("general.name"))
	fmt.Printf("  layers        %d\n", g.Layers())
	if n := g.Uint(arch + ".context_length"); n > 0 {
		fmt.Printf("  context_len   %d\n", n)
	}
	if n := g.Uint(arch + ".embedding_length"); n > 0 {
		fmt.Printf("  n_embd        %d\n", n)
	}
	fmt.Printf("  tensors       %d\n", g.TensorCount)
	if src := g.Str("general.base_model.0.repo_url"); src != "" {
		fmt.Printf("  base_model    %s\n", src)
	}

	has, why := g.MTPHead()
	fmt.Println()
	if has {
		fmt.Printf("  %sMTP head: YES%s  (%s)\n", cGreen+cBold, cReset, why)
		fmt.Printf("  %s→ usable by llama-mtp-speculative%s\n", cDim, cReset)
	} else {
		fmt.Printf("  %sMTP head: NO%s   (%s)\n", cRed+cBold, cReset, why)
		fmt.Printf("  %s→ head-less base: the MTP draft graph will abort. Convert from\n", cDim)
		fmt.Printf("     fp16 weights that contain mtp.* tensors (e.g. Qwen/Qwen3.5-27B).%s\n", cReset)
	}

	if *listTensors {
		var mtp []string
		for _, t := range g.Tensors {
			if strings.Contains(t.Name, "nextn") || strings.Contains(t.Name, "eh_proj") || strings.Contains(t.Name, "mtp") {
				mtp = append(mtp, t.Name)
			}
		}
		fmt.Println()
		if len(mtp) == 0 {
			info(dim("(no nextn/mtp/eh_proj tensors)"))
		} else {
			sort.Strings(mtp)
			for _, t := range mtp {
				info(t)
			}
		}
	}
	return nil
}

func cmdDoctor(cfg Config, args []string) error {
	section("GPU")
	if have("nvidia-smi") {
		out, _ := capture("nvidia-smi", "--query-gpu=name,memory.total,memory.used,driver_version", "--format=csv,noheader")
		if out != "" {
			okMark(out)
		} else {
			warnMark("nvidia-smi present but no GPU reported")
		}
	} else {
		failMark("nvidia-smi not found (no CUDA GPU?)")
	}

	section("Memory & disk")
	if mt, ma, ok := meminfo(); ok {
		fmt.Printf("  RAM           %s total, %s available\n", humanBytes(mt), humanBytes(ma))
		if mt < 64<<30 {
			warnMark("under 64 GiB — fine for serve/convert, not for 27B head training")
		}
	}
	if free, ok := diskFree(cfg.Models); ok {
		fmt.Printf("  disk (%s) %s free\n", cfg.Models, humanBytes(free))
	}

	section("Toolchain")
	checkBin("go")
	checkBin("python3")
	checkBin("hf")
	checkBin("cmake")
	checkBin("nvcc")
	checkBin("git")
	checkBin("rsync")

	section("llama.cpp builds")
	checkFile("llama-server (upstream)", cfg.serverBin())
	checkFile("llama-mtp-speculative (fork)", cfg.buildBin("llama-mtp-speculative"))

	section("MTP fork & patches")
	if exists(cfg.Fork) {
		br, _ := capture("git", "-C", cfg.Fork, "rev-parse", "--abbrev-ref", "HEAD")
		okMark(fmt.Sprintf("fork %s (branch %s)", cfg.Fork, br))
	} else {
		failMark("fork not found: " + cfg.Fork)
	}
	if exists(cfg.Patches) {
		n := 0
		ents, _ := os.ReadDir(cfg.Patches)
		for _, e := range ents {
			if strings.HasSuffix(e.Name(), ".patch") {
				n++
			}
		}
		okMark(fmt.Sprintf("%d patches in %s", n, cfg.Patches))
	} else {
		failMark("patches dir not found: " + cfg.Patches)
	}

	section("HuggingFace")
	if cfg.token() != "" {
		okMark("token available (config or $HF_TOKEN)")
	} else {
		warnMark("no HF token (only needed for gated/private repos)")
	}
	return nil
}

func cmdStatus(cfg Config, args []string) error {
	section("Models in " + cfg.Models)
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
			failMark(fmt.Sprintf("%s — unreadable (%v)", e.Name(), err))
			continue
		}
		has, _ := g.MTPHead()
		tag := cRed + "head-less" + cReset
		if has {
			tag = cGreen + "MTP head" + cReset
		}
		fmt.Printf("  %-40s %7s  %d layers  [%s]\n", e.Name(), humanBytes(fi.Size()), g.Layers(), tag)
	}
	if !found {
		info(dim("(no .gguf files)"))
	}

	section("Builds")
	checkFile("llama-server", cfg.serverBin())
	checkFile("llama-mtp-speculative", cfg.buildBin("llama-mtp-speculative"))
	return nil
}

func cmdConfig(cfg Config, args []string) error {
	if len(args) > 0 && args[0] == "init" {
		if err := cfg.save(); err != nil {
			return err
		}
		okMark("wrote " + configPath())
		return nil
	}
	b, _ := os.ReadFile(configPath())
	if len(b) == 0 {
		info(dim("(no " + configPath() + " yet — showing defaults; run `qwentize config init` to write)"))
		cfg.HFToken = ""
		fmt.Printf("models:      %s\nfork:        %s\npatches:     %s\nbase_branch: %s\n", cfg.Models, cfg.Fork, cfg.Patches, cfg.BaseBranch)
		return nil
	}
	fmt.Print(string(b))
	return nil
}

// --- small platform helpers ---

func checkBin(name string) {
	if have(name) {
		v, _ := capture(name, "--version")
		if v == "" { // go uses `go version`, not `--version`
			v, _ = capture(name, "version")
		}
		v = strings.SplitN(v, "\n", 2)[0]
		okMark(fmt.Sprintf("%-9s %s", name, dim(v)))
	} else {
		failMark(name + " not found")
	}
}

func checkFile(label, path string) {
	if exists(path) {
		okMark(label)
	} else {
		failMark(label + " — missing (" + path + ")")
	}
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

func diskFree(path string) (int64, bool) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(path, &st); err != nil {
		return 0, false
	}
	return int64(st.Bavail) * int64(st.Bsize), true
}
