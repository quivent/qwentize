```
 ██████╗ ██╗    ██╗███████╗███╗   ██╗████████╗██╗███████╗███████╗
██╔═══██╗██║    ██║██╔════╝████╗  ██║╚══██╔══╝██║╚══███╔╝██╔════╝
██║   ██║██║ █╗ ██║█████╗  ██╔██╗ ██║   ██║   ██║  ███╔╝ █████╗
██║▄▄ ██║██║███╗██║██╔══╝  ██║╚██╗██║   ██║   ██║ ███╔╝  ██╔══╝
╚██████╔╝╚███╔███╔╝███████╗██║ ╚████║   ██║   ██║███████╗███████╗
 ╚══▀▀═╝  ╚══╝╚══╝ ╚══════╝╚═╝  ╚═══╝   ╚═╝   ╚═╝╚══════╝╚══════╝
   »»———→   Qwen MTP ops · fire ahead, verify behind
```

# qwentize

One dependency-free Go binary that runs the whole **Qwen MTP (Multi-Token
Prediction) speculative-decoding** pipeline — and runs each step on the machine
where it belongs. It tunes, trains draft heads, patches and optimizes
llama.cpp, converts and transfers models and their attributes, and pushes/pulls
from HuggingFace.

## Why it exists

MTP speculative decoding only works on a GGUF that carries the **NextN/MTP
head** (block 64, `nextn_predict_layers > 0`). A stock `convert_hf_to_gguf.py`
silently strips those tensors, so a normally-converted model is *head-less* and
the draft graph aborts at load. Telling the two apart by hand is slow and
error-prone — `qwentize inspect` makes it one line, and every other command is
built so the three roles below never get confused.

## Architecture — three roles, one driver

The work spans three very different machines. qwentize keeps the roles straight
and the artifacts flowing between them.

```
   TRAIN  (80 GB-class: H100 / GH200 / M-series 128 GB)
   ─────────────────────────────────────────────────────
     build_training_data.py   ── cached hidden states ─┐
     train_per_position_heads.py ── head.safetensors ──┤
                                                        │  qwentize transfer (rsync)
                                                        ▼
   CONVERT + SERVE  (this CUDA box, 24 GB)
   ─────────────────────────────────────────────────────
     convert  (HF fp16 + mtp.* ─► head-bearing GGUF)
     quantize ─► inspect (confirm: MTP head: YES)
     patch    (git am MTP series ─► build llama-mtp-speculative)
     serve / tune
                         ▲
                         │  qwentize pull / push / download
                   HuggingFace
```

- **Train** the head where the frozen 27B base fits in memory — not this 24 GB
  box. `qwentize train` assembles the two-phase pipeline and runs it over ssh.
- **Convert + serve** here: `convert` bakes the head into a GGUF, `patch` builds
  the MTP binary, `serve`/`tune` run it on CUDA.
- **HuggingFace** is the model exchange; **transfer** moves big artifacts box to
  box without round-tripping the hub.

## Install

Idiomatic `go install` → `$(go env GOPATH)/bin` (`~/go/bin`), no sudo:

```bash
# straight from the repo (private → set GOPRIVATE once)
GOPRIVATE=github.com/quivent/* go install github.com/quivent/qwentize@latest

# or from a checkout
git clone git@github.com:quivent/qwentize.git
cd qwentize && go install .
```

Put `~/go/bin` on PATH: `export PATH="$PATH:$(go env GOPATH)/bin"`. No
third-party deps. Then `qwentize install` bootstraps `hf` + the converter venv.

## Commands

Grouped by the design you asked for: *tuning, training heads, patching,
transferring, push/pull, llama.cpp optimization.*

### Inspect & diagnose
| Command | What it does |
|---|---|
| `inspect [--tensors] <gguf>` | arch, layers, ctx, **MTP head: YES/NO** (pure-Go GGUF parser) |
| `stats <gguf>` | params, bits/param, quant-type mix, params by section (FFN/attn/SSM/…) |
| `doctor` | GPU, RAM, disk, toolchain, llama.cpp builds, fork/patch state |
| `requirements [task]` | per-task readiness checklist (serve/convert/patch/tune/train) |
| `status` | local models tagged head vs head-less, plus builds |
| `version` | banner + version + build state |

### HuggingFace — push / pull
| Command | What it does |
|---|---|
| `pull [--dir D --include G] <alias\|org/repo>` | `hf download` a model |
| `push [--private] <local> <alias\|org/repo>` | `hf upload` a dir/file |
| `download [--dir D --dataset] <url\|org/dataset>` | resumable direct-URL or HF-dataset fetch |

### Patch & convert — llama.cpp + the MTP head
| Command | What it does |
|---|---|
| `patch [--base R --build-only --no-build]` | `git am` the MTP patch series onto the fork's base branch and build `llama-mtp-speculative` (CUDA); stops honestly on conflict with resolve instructions |
| `convert [--out F --quant Q] <hf-dir>` | HF checkout → head-bearing GGUF → quantize, then **re-inspects to confirm the head survived** |

### Serve & tune — optimize llama.cpp
| Command | What it does |
|---|---|
| `serve [--ngl --ctx --fa --kvq --np] <gguf>` | `llama-server` with the flags that matter on 24 GB: full offload, flash-attention, KV-cache quant, continuous batching |
| `tune [--kmax --thresh -n] <gguf>` | sweep `MTP_CHAIN_KMAX` × `MTP_CHAIN_THRESH` and report tok/s (refuses on a head-less model) |
| `metrics bench <gguf>` / `metrics show` | run `llama-bench`, record pp/tg tok/s to `~/.qwentize/metrics.jsonl`, show history |

### Train heads & transfer — cross-machine
| Command | What it does |
|---|---|
| `train [--host --phase --base --heads --tokens --go]` | assemble / run the two-phase head-training pipeline on a remote 80 GB-class GPU |
| `transfer <src> <dst>` | rsync a model between machines (`alias:path` resolved from config) |

### Pipeline & deploy
| Command | What it does |
|---|---|
| `pipeline [--base --host --from --to --go]` | show / run the end-to-end MTP flow with live per-stage status |
| `deploy [--host --os --arch --path --build-only]` | cross-compile qwentize and ship the static binary to another machine |

### Setup
| Command | What it does |
|---|---|
| `install [--venv --no-torch]` | bootstrap `hf` + a Python venv with the converter deps |
| `config [init]` | show / write `~/.qwentize.json` |

## The embedded pipeline

`qwentize pipeline` encodes the whole MTP-on-3.6 flow as ordered stages and
shows which are done (it inspects the artifacts), and where each runs:

```
  ✓ 1  pull base (Qwen/Qwen3.6-27B)           [HF → box]
  ○ 2  train MTP head — text-only, MPS        [M4 (mac)]
  ○ 3  transfer head → box                    [M4 → box]
  ○ 4  convert base+head → GGUF + quantize     [box]
  ○ 5  verify head                             [box]
  ○ 6  build llama-mtp-speculative             [box]
  ○ 7  tune MTP chain                          [box]
  ○ 8  serve                                   [box]
```

`pipeline --go` runs it, skipping done stages and `ssh`-ing the M4 stage;
`--from N` resumes. 3.6 has no head, so stage 2 *trains* one (text-only, on the
M4's unified memory via MPS).

## Moving qwentize to another machine (the M4)

qwentize is a single static Go binary with no cgo, so it cross-compiles in one
step and copies over:

```bash
qwentize deploy --host mac            # cross-build darwin/arm64 + scp + chmod
# then, on the Mac:
qwentize config init                  # write Mac-local paths
qwentize doctor                       # MPS box check
```

Add the host first: `~/.qwentize.json` → `"hosts": { "mac": "you@your-mac" }`
(ssh reachable). With qwentize on both boxes, each runs its own pipeline
stages — the M4 trains, this box converts + serves, `transfer` moves the head.

## Config — `~/.qwentize.json`

```json
{
  "models":      "/home/you/models",
  "llamacpp":    "/home/you/llama.cpp",
  "fork":        "/home/you/llama.cpp-quivent",
  "patches":     "/home/you/qwen-mtp-llamacpp/patches",
  "convert_py":  "/home/you/llama.cpp/convert_hf_to_gguf.py",
  "base_branch": "origin/socratic-kv-signals",
  "hosts":  { "gh200": "ubuntu@1.2.3.4", "mac": "you@mac.local" },
  "repos":  { "base35": "Qwen/Qwen3.5-27B", "base36": "Qwen/Qwen3.6-27B" }
}
```

`hf_token` is read from config or `$HF_TOKEN` at call time and is **never
written by qwentize**. Rotate any token pasted into a chat or shell history.

## Canonical workflow — MTP on this box

```bash
qwentize doctor                                   # is the box ready?
qwentize pull base35 --dir ~/models/q35-hf        # fp16 that carries the mtp.* head
qwentize install                                  # converter venv (py3.14 has no torch wheels)
qwentize convert ~/models/q35-hf --quant Q4_K_M   # → head-bearing GGUF, auto-verified
qwentize inspect ~/models/q35-hf-Q4_K_M.gguf      # MTP head: YES
qwentize patch                                    # build llama-mtp-speculative (CUDA)
qwentize tune ~/models/q35-hf-Q4_K_M.gguf         # find the KMAX/THRESH sweet spot
qwentize serve ~/models/q35-hf-Q4_K_M.gguf --fa   # serve
```

Train a head first, on a remote GPU:

```bash
qwentize train --host gh200 --base Qwen/Qwen3.5-27B --heads 1 --go
qwentize transfer gh200:~/checkpoints/mtp/ ~/models/mtp-head/
```

## Design notes (the things that bite)

- **The head lives inside the GGUF.** There is no runtime side-load for
  llama.cpp; the NextN head must be block 64 in the file. `convert` checks it.
- **3.5 has the head; 3.6 does not.** Stock `Qwen/Qwen3.6-27B` ships no `mtp.*`
  tensors and is a vision-language model — the MTP head is a 3.5 artifact.
  `inspect` tells you before you waste a convert.
- **Single-head MTP can be slower than plain decode** on llama.cpp; the headline
  speedups are vs K=1 MTP, not vs plain. Always `tune` against a plain baseline.
- **Training is off-box.** A 27B base in bf16 (~54 GB) does not fit 24 GB VRAM /
  31 GB RAM. `requirements train` will say so.

## Design — look & colour

The banner (shown on no-args, `--help`, `version`) is an ANSI-Shadow figlet
**QWENTIZE** — cyan block faces over dim shadows for a 3-D read — with a gold
quiver-arrow motif: *fire ahead, verify behind*, the speculative-decoding
metaphor. Run `qwentize` in a real terminal to see it rendered (a Markdown
viewer shows the escapes, not the colour).

The palette is consistent across every command (defined in `helpers.go`):

| Role | Colour | ANSI | Used for |
|---|---|---|---|
| primary | cyan | `\033[36m` | wordmark faces, section titles, structure (`│`, arrows) |
| accent | gold | `\033[33m` | the `»` bullet, quiver arrows, step counters, warnings |
| success | green | `\033[32m` | `✓` ok marks |
| error | red | `\033[31m` | `✗` fail marks |
| dim | gray | `\033[2m` | shadows, rule lines, labels, hints |
| bold | — | `\033[1m` | wordmark + titles (combined with cyan) |

Primitives, all in `helpers.go` / `banner.go`:
- **banner** — `colorizeWordmark()` paints block glyphs (`█▄▀`) cyan, shadow glyphs (`╗╝═║`) dim.
- **section** — dim rule line + gold `»` + bold-cyan title.
- **status** — `okMark ✓` (green), `failMark ✗` (red), `warnMark !` (gold).
- **kv** — dim label + cyan `│` + value; **step** — `[n/total] →` progress.

```
   QWENTIZE        ← bold cyan faces, dim shadows
   »»———→          ← gold arrows
   fire ahead      ← gold     verify behind  ← cyan     (rest dim)
```

## License

MIT.
