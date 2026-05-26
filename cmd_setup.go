package main

import (
	"flag"
	"fmt"
	"path/filepath"

	"github.com/quivent/qwentize/internal/term"
)

// cmdInstall bootstraps this box for qwentize: the hf CLI, and a Python venv
// with the convert dependencies (system python here is 3.14, which has no
// torch/numpy wheels system-wide, so the converter needs its own env).
func cmdInstall(cfg Config, args []string) error {
	fs := flag.NewFlagSet("install", flag.ExitOnError)
	venv := fs.String("venv", filepath.Join(stateDir(), "venv"), "convert venv path")
	noTorch := fs.Bool("no-torch", false, "skip torch (heavy; not all models need it)")
	_ = fs.Parse(args)

	term.Step(1, 2, "HuggingFace CLI")
	if have("hf") {
		term.Ok("hf already installed")
	} else {
		if err := run(nil, "pip", "install", "--break-system-packages", "--quiet", "huggingface_hub"); err != nil {
			term.Warn("pip install huggingface_hub failed: " + err.Error())
		} else {
			term.Ok("installed huggingface_hub")
		}
	}

	term.Step(2, 2, "convert venv "+term.Cyan.S(*venv))
	if !exists(filepath.Join(*venv, "bin", "python")) {
		if err := run(nil, "python3", "-m", "venv", *venv); err != nil {
			return fmt.Errorf("venv create failed: %w", err)
		}
	}
	pip := filepath.Join(*venv, "bin", "pip")
	_ = run(nil, pip, "install", "-q", "-U", "pip")

	reqs := filepath.Join(cfg.LlamaCpp, "requirements", "requirements-convert_hf_to_gguf.txt")
	if exists(reqs) {
		term.Info(term.Dim("installing from " + reqs))
		if err := run(nil, pip, "install", "-q", "-r", reqs); err != nil {
			term.Warn("some convert requirements failed (py3.14 wheel gaps?): " + err.Error())
		} else {
			term.Ok("convert requirements installed")
		}
	} else {
		pkgs := []string{"numpy", "safetensors", "sentencepiece", "protobuf", "gguf"}
		if !*noTorch {
			pkgs = append(pkgs, "torch")
		}
		args := append([]string{"install", "-q"}, pkgs...)
		if err := run(nil, pip, args...); err != nil {
			term.Warn("some packages failed to install: " + err.Error())
		}
	}
	term.Ok(term.Jade.S("venv ready") + " — point config.convert_py / `convert --convert` at " + term.Cyan.S(filepath.Join(*venv, "bin", "python")))
	term.Info(term.Dim("tip: run the converter as: " + filepath.Join(*venv, "bin", "python") + " " + cfg.ConvertPy + " ..."))
	return nil
}

// cmdRequirements prints a per-task readiness checklist — what each operation
// needs and whether this box currently satisfies it — as one task|needs|ready
// table with jade ✓ / loss ✗ cells.
func cmdRequirements(cfg Config, args []string) error {
	task := "all"
	if len(args) > 0 {
		task = args[0]
	}
	type req struct {
		label string
		ok    bool
	}

	tbl := term.NewTable("task", "needs", "ready").Right(2)
	first := map[string]bool{} // only label the task on its first row
	add := func(name string, rs []req) {
		for _, r := range rs {
			cell := term.Jade.S("✓")
			if !r.ok {
				cell = term.Loss.S("✗")
			}
			tcell := ""
			if !first[name] {
				tcell = term.Gold.S(name)
				first[name] = true
			}
			tbl.Row(tcell, r.label, cell)
		}
	}

	if task == "all" || task == "serve" {
		add("serve", []req{
			{"llama-server built", exists(cfg.serverBin())},
			{"CUDA GPU present", have("nvidia-smi")},
		})
	}
	if task == "all" || task == "convert" {
		venvPy := filepath.Join(stateDir(), "venv", "bin", "python")
		lq := exists(cfg.buildBin("llama-quantize")) || exists(filepath.Join(cfg.LlamaCpp, "build", "bin", "llama-quantize"))
		add("convert", []req{
			{"convert_hf_to_gguf.py present", exists(cfg.ConvertPy)},
			{"convert venv (run `qwentize install`)", exists(venvPy)},
			{"llama-quantize built", lq},
		})
	}
	if task == "all" || task == "patch" || task == "build" {
		add("patch / build", []req{
			{"git", have("git")},
			{"cmake", have("cmake")},
			{"nvcc (CUDA toolkit)", have("nvcc")},
			{"fork checkout", exists(cfg.Fork)},
			{"patch series", exists(cfg.Patches)},
		})
	}
	if task == "all" || task == "tune" {
		add("tune", []req{
			{"llama-mtp-speculative built", exists(cfg.buildBin("llama-mtp-speculative"))},
			{"a head-bearing GGUF (see `qwentize status`)", true},
		})
	}
	var trainNote bool
	if task == "all" || task == "train" {
		mt, _, _ := meminfo()
		add("train (off-box)", []req{
			{"80 GB-class GPU — NOT this box", false},
			{fmt.Sprintf("this box RAM %s (training needs the 27B base resident)", humanBytes(mt)), mt >= 80<<30},
			{"a host alias in config.hosts", len(cfg.Hosts) > 0},
		})
		trainNote = true
	}

	term.Section("requirements — " + task)
	fmt.Println()
	fmt.Println(tbl.Render())
	if trainNote {
		term.Info(term.Dim("training runs on Lambda H100/GH200; this box converts + serves the result."))
	}
	return nil
}
