# qwentize

The Qwen MTP / speculative-decoding ops driver. One dependency-free Go binary
to run the whole pipeline across machines: pull/push models from HuggingFace,
inspect GGUFs for the NextN/MTP head, patch + build llama.cpp, convert HF
weights into head-bearing GGUFs, train heads (remote), transfer models between
boxes, tune the speculative chain, and serve.

## Why

The MTP speculative-decoding stack only works on a GGUF that carries the
**NextN/MTP head** (block 64, `nextn_predict_layers > 0`). A stock
`convert_hf_to_gguf.py` strips those tensors, so a normally-converted model is
*head-less* and the draft graph aborts. Telling those apart by hand cost real
time — `qwentize inspect` makes it a one-liner, and the rest of the commands
keep the three roles straight: **train off-box (H100/GH200/Mac) → convert &
serve here (CUDA)**.

## Build

```bash
go build -o qwentize .
# optional: install to ~/go/bin
go install .
```

No third-party dependencies.

## Commands

| Command | What it does |
|---|---|
| `inspect [--tensors] <gguf>` | arch, layers, ctx, and **MTP head: YES/NO** (the important one) |
| `stats <gguf>` | params, bits/param, quantization mix, params by section (FFN/attn/SSM/…) |
| `doctor` | GPU, RAM, disk, toolchain, llama.cpp builds, fork/patch state |
| `requirements [task]` | per-task readiness checklist (serve/convert/patch/tune/train) |
| `install [--venv --no-torch]` | bootstrap: `hf` CLI + a Python venv with the converter deps |
| `status` | local models (head vs head-less), builds |
| `metrics bench <gguf>` / `metrics show` | run `llama-bench`, record pp/tg tok/s to `~/.qwentize/metrics.jsonl`, show history |
| `pull [--dir D --include G] <alias\|org/repo>` | `hf download` a model |
| `push [--private] <local> <alias\|org/repo>` | `hf upload` a dir/file |
| `download [--dir D --dataset] <url\|org/dataset>` | resumable fetch of a direct URL or an HF dataset |
| `patch [--base R --build-only --no-build]` | `git am` the MTP series onto the fork and build `llama-mtp-speculative` (CUDA) |
| `convert [--out F --quant Q] <hf-dir>` | HF checkout → head-bearing GGUF → quantize, then verifies the head survived |
| `serve [--ngl --ctx --fa --kvq --np] <gguf>` | `llama-server` with the flags that matter on 24 GB |
| `tune [--kmax --thresh -n] <gguf>` | sweep `MTP_CHAIN_KMAX`×`MTP_CHAIN_THRESH`, report tok/s |
| `train [--host --phase --base --heads --tokens --go]` | assemble/run the 2-phase head-training pipeline on a remote 80 GB-class GPU |
| `transfer <src> <dst>` | rsync a model between machines (`alias:path` resolved from config) |
| `config [init]` | show / write `~/.qwentize.json` |
| `version` | banner + version + build state |

## Look

`qwentize` (no args), `--help`, and `version` print a two-tone **QWENTIZE**
wordmark (ANSI-Shadow figlet; cyan block faces, dim shadows) with a gold
quiver-arrow motif — *fire ahead, verify behind*, the speculative-decoding
metaphor. Commands use a consistent palette: cyan structure, gold accents,
green/yellow/red status glyphs (`✓ ✗ !`), dim labels.

## Config (`~/.qwentize.json`)

```json
{
  "models":      "/home/you/models",
  "fork":        "/home/you/llama.cpp-quivent",
  "patches":     "/home/you/qwen-mtp-llamacpp/patches",
  "base_branch": "origin/socratic-kv-signals",
  "hosts":  { "gh200": "ubuntu@1.2.3.4", "mac": "you@mac.local" },
  "repos":  { "base35": "Qwen/Qwen3.5-27B", "base36": "Qwen/Qwen3.6-27B" }
}
```

`hf_token` is read from config or `$HF_TOKEN` at call time (never written by
qwentize). Rotate any token you have pasted into a chat or terminal history.

## Typical flow (MTP on this box)

```bash
qwentize doctor                              # is the box ready?
qwentize pull base35 --dir ~/models/q35-hf   # fp16 with the mtp.* head
qwentize convert ~/models/q35-hf --quant Q4_K_M   # → head-bearing GGUF
qwentize inspect ~/models/q35-hf-Q4_K_M.gguf      # confirm: MTP head: YES
qwentize patch                               # build llama-mtp-speculative
qwentize tune ~/models/q35-hf-Q4_K_M.gguf    # find the KMAX/THRESH sweet spot
qwentize serve ~/models/Qwen3.6-27B-Q4_K_M.gguf --fa   # plain baseline
```

> Note: stock **Qwen3.6-27B has no MTP head** (and is a VLM). The MTP head is a
> 3.5 artifact. `qwentize inspect` will tell you before you waste a convert.
