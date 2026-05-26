package main

import (
	"flag"
	"fmt"
	"path/filepath"
)

// cmdInstall bootstraps this box for qwentize: the hf CLI, and a Python venv
// with the convert dependencies (system python here is 3.14, which has no
// torch/numpy wheels system-wide, so the converter needs its own env).
func cmdInstall(cfg Config, args []string) error {
	fs := flag.NewFlagSet("install", flag.ExitOnError)
	venv := fs.String("venv", filepath.Join(stateDir(), "venv"), "convert venv path")
	noTorch := fs.Bool("no-torch", false, "skip torch (heavy; not all models need it)")
	_ = fs.Parse(args)

	section("HuggingFace CLI")
	if have("hf") {
		okMark("hf already installed")
	} else {
		if err := run(nil, "pip", "install", "--break-system-packages", "--quiet", "huggingface_hub"); err != nil {
			warnMark("pip install huggingface_hub failed: " + err.Error())
		} else {
			okMark("installed huggingface_hub")
		}
	}

	section("convert venv: " + *venv)
	if !exists(filepath.Join(*venv, "bin", "python")) {
		if err := run(nil, "python3", "-m", "venv", *venv); err != nil {
			return fmt.Errorf("venv create failed: %w", err)
		}
	}
	pip := filepath.Join(*venv, "bin", "pip")
	_ = run(nil, pip, "install", "-q", "-U", "pip")

	reqs := filepath.Join(cfg.LlamaCpp, "requirements", "requirements-convert_hf_to_gguf.txt")
	if exists(reqs) {
		info("installing from " + reqs)
		if err := run(nil, pip, "install", "-q", "-r", reqs); err != nil {
			warnMark("some convert requirements failed (py3.14 wheel gaps?): " + err.Error())
		} else {
			okMark("convert requirements installed")
		}
	} else {
		pkgs := []string{"numpy", "safetensors", "sentencepiece", "protobuf", "gguf"}
		if !*noTorch {
			pkgs = append(pkgs, "torch")
		}
		args := append([]string{"install", "-q"}, pkgs...)
		if err := run(nil, pip, args...); err != nil {
			warnMark("some packages failed to install: " + err.Error())
		}
	}
	okMark("venv ready — point config.convert_py / `convert --convert` at " + filepath.Join(*venv, "bin", "python") + " usage")
	info(dim("tip: run the converter as: " + filepath.Join(*venv, "bin", "python") + " " + cfg.ConvertPy + " ..."))
	return nil
}

// cmdRequirements prints a per-task readiness checklist — what each operation
// needs and whether this box currently satisfies it.
func cmdRequirements(cfg Config, args []string) error {
	task := "all"
	if len(args) > 0 {
		task = args[0]
	}
	type req struct {
		label string
		ok    bool
	}
	show := func(name string, rs []req) {
		section(name)
		for _, r := range rs {
			if r.ok {
				okMark(r.label)
			} else {
				failMark(r.label)
			}
		}
	}

	if task == "all" || task == "serve" {
		show("serve", []req{
			{"llama-server built", exists(cfg.serverBin())},
			{"CUDA GPU present", have("nvidia-smi")},
		})
	}
	if task == "all" || task == "convert" {
		venvPy := filepath.Join(stateDir(), "venv", "bin", "python")
		lq := exists(cfg.buildBin("llama-quantize")) || exists(filepath.Join(cfg.LlamaCpp, "build", "bin", "llama-quantize"))
		show("convert", []req{
			{"convert_hf_to_gguf.py present", exists(cfg.ConvertPy)},
			{"convert venv (run `qwentize install`)", exists(venvPy)},
			{"llama-quantize built", lq},
		})
	}
	if task == "all" || task == "patch" || task == "build" {
		show("patch / build", []req{
			{"git", have("git")},
			{"cmake", have("cmake")},
			{"nvcc (CUDA toolkit)", have("nvcc")},
			{"fork checkout", exists(cfg.Fork)},
			{"patch series", exists(cfg.Patches)},
		})
	}
	if task == "all" || task == "tune" {
		show("tune", []req{
			{"llama-mtp-speculative built", exists(cfg.buildBin("llama-mtp-speculative"))},
			{"a head-bearing GGUF (see `qwentize status`)", true},
		})
	}
	if task == "all" || task == "train" {
		mt, _, _ := meminfo()
		show("train (off-box)", []req{
			{"80 GB-class GPU — NOT this box", false},
			{fmt.Sprintf("this box RAM %s (training needs the 27B base resident)", humanBytes(mt)), mt >= 80<<30},
			{"a host alias in config.hosts", len(cfg.Hosts) > 0},
		})
		info(dim("training runs on Lambda H100/GH200; this box converts + serves the result."))
	}
	return nil
}
