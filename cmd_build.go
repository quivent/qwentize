package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/joshkornreich/qwentize/internal/gguf"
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
	_ = fs.Parse(args)

	if !exists(cfg.Fork) {
		return fmt.Errorf("fork not found at %s — clone quivent/llama.cpp there first", cfg.Fork)
	}

	if !*buildOnly {
		patches, err := patchList(cfg.Patches)
		if err != nil {
			return err
		}
		section(fmt.Sprintf("apply %d patches onto %s", len(patches), *base))
		_ = run(nil, "git", "-C", cfg.Fork, "am", "--abort") // best-effort clean state
		if err := run(nil, "git", "-C", cfg.Fork, "checkout", "-B", *branch, *base); err != nil {
			return fmt.Errorf("checkout base failed (fetch origin first?): %w", err)
		}
		amArgs := append([]string{"-C", cfg.Fork, "am", "--3way"}, patches...)
		if err := run(nil, "git", amArgs...); err != nil {
			cur, _ := capture("git", "-C", cfg.Fork, "am", "--show-current-patch=subject")
			failMark("git am stopped at: " + cur)
			info(dim("resolve the conflict, then: git -C " + cfg.Fork + " am --continue"))
			info(dim("or skip a WIP patch:    git -C " + cfg.Fork + " am --skip"))
			return fmt.Errorf("patch series did not apply cleanly")
		}
		okMark("all patches applied")
	}

	if *noBuild {
		return nil
	}
	section("build llama-mtp-speculative (CUDA)")
	buildDir := filepath.Join(cfg.Fork, "build")
	if err := run(nil, "cmake", "-S", cfg.Fork, "-B", buildDir, "-DGGML_CUDA=ON", "-DCMAKE_BUILD_TYPE=Release"); err != nil {
		return fmt.Errorf("cmake configure failed: %w", err)
	}
	buildArgs := []string{"--build", buildDir, "--target", "llama-mtp-speculative", "--config", "Release"}
	if *jobs > 0 {
		buildArgs = append(buildArgs, "-j", fmt.Sprint(*jobs))
	} else {
		buildArgs = append(buildArgs, "-j")
	}
	if err := run(nil, "cmake", buildArgs...); err != nil {
		return fmt.Errorf("build failed: %w", err)
	}
	okMark("built " + cfg.buildBin("llama-mtp-speculative"))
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

	section("convert " + hf + " → " + f16)
	info(dim("text LLM only; for a VLM base the vision tower is a separate mmproj (skipped)"))
	if err := run(nil, "python3", *py, hf, "--outfile", f16, "--outtype", "f16"); err != nil {
		return fmt.Errorf("conversion failed: %w", err)
	}

	final := f16
	if *quant != "" {
		q := strings.TrimSuffix(f16, "-f16.gguf") + "-" + *quant + ".gguf"
		section("quantize → " + *quant)
		lq := cfg.buildBin("llama-quantize")
		if !exists(lq) {
			lq = filepath.Join(cfg.LlamaCpp, "build", "bin", "llama-quantize")
		}
		if err := run(nil, lq, f16, q, *quant); err != nil {
			return fmt.Errorf("quantize failed: %w", err)
		}
		final = q
	}

	if g, err := gguf.Open(final); err == nil {
		has, why := g.MTPHead()
		fmt.Println()
		if has {
			okMark(fmt.Sprintf("%s has the MTP head (%s) — ready for llama-mtp-speculative", filepath.Base(final), why))
		} else {
			warnMark(fmt.Sprintf("%s is HEAD-LESS (%s)", filepath.Base(final), why))
			info(dim("the source weights had no mtp.* tensors, or the converter stripped them."))
			info(dim("use the patched qwen-mtp-tensors converter on fp16 weights that carry mtp.*"))
		}
	}
	return nil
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
