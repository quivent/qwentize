package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"

	"github.com/quivent/qwentize/internal/gguf"
	"github.com/quivent/qwentize/internal/term"
)

// cmdPatch applies the MTP patch series onto the fork's base branch and builds
// llama-mtp-speculative with CUDA. The patches are git-format-patch files; we
// apply with `git am --3way`. On conflict we stop and report which patch failed
// (matching the known patch-07 rollback conflict) rather than pretend success.
func cmdPatch(cfg Config, args []string) error {
	fs := flag.NewFlagSet("patch", flag.ExitOnError)
	base := fs.String("base", cfg.BaseBranch, "git ref the patches apply onto")
	branch := fs.String("branch", "mtp-build", "working branch to create")
	buildOnly := fs.Bool("build-only", false, "skip git am; just (re)build")
	noBuild := fs.Bool("no-build", false, "apply patches but do not build")
	jobs := fs.Int("j", 0, "parallel build jobs (0 = auto)")
	accel := fs.String("accel", "auto", "accelerator: auto|cuda|metal|cpu (auto detects this box)")
	_ = fs.Parse(args)

	if !exists(cfg.Fork) {
		return fmt.Errorf("fork not found at %s — clone quivent/llama.cpp there first", cfg.Fork)
	}

	// total stages for the numbered flow: apply (unless build-only) + configure + build.
	total := 3
	if *buildOnly {
		total = 2
	}
	if *noBuild {
		total = 1
	}
	n := 0

	if !*buildOnly {
		patches, err := patchList(cfg.Patches)
		if err != nil {
			return err
		}
		n++
		term.Step(n, total, fmt.Sprintf("apply %d patches onto %s", len(patches), term.Cyan.S(*base)))
		_ = run(nil, "git", "-C", cfg.Fork, "am", "--abort") // best-effort clean state
		if err := run(nil, "git", "-C", cfg.Fork, "checkout", "-B", *branch, *base); err != nil {
			return fmt.Errorf("checkout base failed (fetch origin first?): %w", err)
		}
		amArgs := append([]string{"-C", cfg.Fork, "am", "--3way"}, patches...)
		if err := run(nil, "git", amArgs...); err != nil {
			cur, _ := capture("git", "-C", cfg.Fork, "am", "--show-current-patch=subject")
			term.Fail("git am stopped at: " + cur)
			term.Info(term.Dim("resolve the conflict, then: git -C " + cfg.Fork + " am --continue"))
			term.Info(term.Dim("or skip a WIP patch:    git -C " + cfg.Fork + " am --skip"))
			return fmt.Errorf("patch series did not apply cleanly")
		}
		term.Ok("all patches applied")
	}

	if *noBuild {
		return nil
	}
	buildDir := filepath.Join(cfg.Fork, "build")
	n++
	accelFlags, label := accelConfig(*accel)
	term.Step(n, total, "configure cmake "+term.Badge(label, term.Jade))
	cmakeArgs := append([]string{"-S", cfg.Fork, "-B", buildDir, "-DCMAKE_BUILD_TYPE=Release"}, accelFlags...)
	if err := run(nil, "cmake", cmakeArgs...); err != nil {
		return fmt.Errorf("cmake configure failed: %w", err)
	}
	term.Ok("configured")

	n++
	term.Step(n, total, "build "+term.Gold.S("llama-mtp-speculative"))
	buildArgs := []string{"--build", buildDir, "--target", "llama-mtp-speculative", "--config", "Release"}
	if *jobs > 0 {
		buildArgs = append(buildArgs, "-j", fmt.Sprint(*jobs))
	} else {
		buildArgs = append(buildArgs, "-j")
	}
	if err := run(nil, "cmake", buildArgs...); err != nil {
		return fmt.Errorf("build failed: %w", err)
	}
	term.Ok(term.Jade.S("built ") + cfg.buildBin("llama-mtp-speculative"))
	return nil
}

// cmdConvert turns an HF checkout into a head-bearing GGUF, then quantizes.
// The MTP head only survives if cfg.ConvertPy is the *patched* converter
// (qwen-mtp-tensors); we inspect the result and tell you which you got.
func cmdConvert(cfg Config, args []string) error {
	fs := flag.NewFlagSet("convert", flag.ExitOnError)
	out := fs.String("out", "", "fp16 GGUF output path (default: <models>/<dir>-f16.gguf)")
	quant := fs.String("quant", "Q4_K_M", "quantization (empty to skip)")
	py := fs.String("convert", cfg.ConvertPy, "convert_hf_to_gguf.py to use")
	_ = fs.Parse(args)
	if fs.NArg() < 1 {
		return fmt.Errorf("usage: qwentize convert [--out F] [--quant Q4_K_M] <hf-dir>")
	}
	hf := fs.Arg(0)
	if !exists(hf) {
		return fmt.Errorf("HF checkout not found: %s", hf)
	}
	if !exists(*py) {
		return fmt.Errorf("converter not found: %s (set --convert or config.convert_py)", *py)
	}
	f16 := *out
	if f16 == "" {
		f16 = filepath.Join(cfg.Models, filepath.Base(strings.TrimRight(hf, "/"))+"-f16.gguf")
	}

	// stages: convert (+ quantize) then verify the head survived.
	total := 2
	if *quant != "" {
		total = 3
	}

	term.Step(1, total, "convert "+term.Cyan.S(filepath.Base(hf))+" → fp16 GGUF")
	term.Info(term.Dim("text LLM only; for a VLM base the vision tower is a separate mmproj (skipped)"))
	if err := run(nil, "python3", *py, hf, "--outfile", f16, "--outtype", "f16"); err != nil {
		return fmt.Errorf("conversion failed: %w", err)
	}
	term.Ok("wrote " + term.Cyan.S(f16))

	final := f16
	if *quant != "" {
		q := strings.TrimSuffix(f16, "-f16.gguf") + "-" + *quant + ".gguf"
		term.Step(2, total, "quantize → "+term.Gold.S(*quant))
		lq := cfg.buildBin("llama-quantize")
		if !exists(lq) {
			lq = filepath.Join(cfg.LlamaCpp, "build", "bin", "llama-quantize")
		}
		if err := run(nil, lq, f16, q, *quant); err != nil {
			return fmt.Errorf("quantize failed: %w", err)
		}
		term.Ok("wrote " + term.Cyan.S(q))
		final = q
	}

	term.Step(total, total, "verify MTP head")
	if g, err := gguf.Open(final); err == nil {
		has, why := g.MTPHead()
		if has {
			term.Ok(fmt.Sprintf("%s has the MTP head (%s) — ready for %s", filepath.Base(final), why, term.Gold.S("llama-mtp-speculative")))
		} else {
			term.Warn(fmt.Sprintf("%s is HEAD-LESS (%s)", filepath.Base(final), why))
			term.Info(term.Dim("the source weights had no mtp.* tensors, or the converter stripped them."))
			term.Info(term.Dim("use the patched qwen-mtp-tensors converter on fp16 weights that carry mtp.*"))
		}
	}
	return nil
}

// accelConfig returns the cmake accelerator flags and a display label for the
// requested mode. "auto" detects this box: Metal on macOS, CUDA when nvidia-smi
// is present (with the GPU's compute capability when detectable), else CPU.
// patch builds natively on the box it runs on, so detection is local.
func accelConfig(mode string) (flags []string, label string) {
	if mode == "" || mode == "auto" {
		switch {
		case runtime.GOOS == "darwin":
			mode = "metal"
		case have("nvidia-smi"):
			mode = "cuda"
		default:
			mode = "cpu"
		}
	}
	switch mode {
	case "metal":
		return []string{"-DGGML_METAL=ON"}, "Metal"
	case "cuda":
		f := []string{"-DGGML_CUDA=ON"}
		if cc := cudaArch(); cc != "" {
			f = append(f, "-DCMAKE_CUDA_ARCHITECTURES="+cc)
		}
		return f, "CUDA"
	default: // cpu / unknown
		return []string{"-DGGML_CUDA=OFF", "-DGGML_METAL=OFF"}, "CPU"
	}
}

// cudaArch reads the local GPU's compute capability via nvidia-smi (e.g. "12.0"
// → "120" for a 5090, "9.0" → "90" for a GH200) for -DCMAKE_CUDA_ARCHITECTURES.
// Returns "" if it can't be determined, letting llama.cpp pick its default.
func cudaArch() string {
	out, err := capture("nvidia-smi", "--query-gpu=compute_cap", "--format=csv,noheader")
	if err != nil {
		return ""
	}
	cc := strings.ReplaceAll(strings.TrimSpace(strings.SplitN(out, "\n", 2)[0]), ".", "")
	if cc == "" {
		return ""
	}
	for _, r := range cc {
		if r < '0' || r > '9' {
			return ""
		}
	}
	return cc
}

func patchList(dir string) ([]string, error) {
	ents, err := os.ReadDir(dir)
	if err != nil {
		return nil, fmt.Errorf("patches dir: %w", err)
	}
	var out []string
	for _, e := range ents {
		if strings.HasSuffix(e.Name(), ".patch") {
			out = append(out, filepath.Join(dir, e.Name()))
		}
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("no .patch files in %s", dir)
	}
	sort.Strings(out)
	return out, nil
}
