# Deployment & serving configs
> Sources: `/home/moest/qwen-ops/deploy/gh200/` (07-FRESH-INSTALL.md, 08-GH200-AGENT-INSTALL.md, deploy.sh, 01-SERVER-STATUS.md); `/home/moest/qwen-ops/deploy/rtx5090/` (vllm-serve.sh, vllm-watchdog.sh, 05-NIXOS-GUIDE.md, nixos-captain-configuration.nix); `/home/moest/qwen-ops/cmd/` (serve.go, mtp.go, status.go); `/home/moest/hive/scripts/` (bench-tok-s.py, vllm-tree-spec.sh).

This section is the *exact tuned configs and ops learnings* behind the throughput numbers already cited in README/02-vllm-spec (GH200 176.6/190 tok/s, 5090 GPTQ 151 tok/s). It covers the verbatim winning vLLM launch lines per box (GH200 96 GB vs RTX 5090 32 GB on NixOS), the llama.cpp serve defaults baked into the `qwen-ops` Go CLI, the install/driver/NixOS gotchas that gate those numbers, and how tok/s was actually measured. The vLLM-side *algorithm* work (MTP=5, recurrent rollback, INT8 embed) lives in `02-vllm-spec.md`; here are the deployment specifics.

## TL;DR — what we learned
- **The one winning vLLM line is stable across boxes**: `--speculative-config '{"method":"mtp","num_speculative_tokens":5}' --performance-mode interactivity --enable-prefix-caching --limit-mm-per-prompt '{"image":0,"video":0}' --dtype float16`. Only `--gpu-memory-utilization`, `--max-model-len`, and `--max-num-seqs` change per GPU.
- **Per-box tuned sizing**: GH200 (96 GB) = `gpu-mem 0.95 / max-model-len 8192 / max-num-seqs 8`; RTX 5090 (32 GB) = `gpu-mem 0.97-0.98 / max-model-len 1024-4096 / max-num-seqs 4 / max-num-batched-tokens 1024` (5090 deployed config in `01-SERVER-STATUS.md`).
- **Quant choice is a deployment decision with a measured trade**: GPTQ (Huihui abliterated W4A16) = best single-request **151 tok/s**; AWQ (cyankiwi textonly) = best batch **403 tok/s @ batch-4** but only 149 single (`vllm-serve.sh` preset notes). Pick by workload.
- **Two model traps that silently 3× your latency**: (1) on aarch64/GH200, `pip install vllm==0.19.0` resolves a **CPU-only torch** → must `--force-reinstall torch==2.10.0 --index-url .../cu128`; (2) the HF repo `Qwen3.5-27B-AWQ-4bit-retrained-mtp` ships an **abandoned draft head → ~0% MTP acceptance → ~3× slowdown**. Use `-textonly`.
- **NixOS is its own platform**: no `/usr/bin`, `/etc` read-only (services must live in `configuration.nix`), pip binaries (`ptxas`, `ninja`) need hand-built wrappers, hardcoded `/nix/store/...` paths in `LD_LIBRARY_PATH`/`CPATH`. The deployed 5090 box runs vLLM + watchdog + cloudflared as three systemd services.
- **First GH200 launch silently JITs ~32 GDN CUDA kernels for 3–5 min** (flashinfer, cached after); needs a real `ninja` *binary* on PATH or the engine dies in `profile_cudagraph_memory`.
- **The llama.cpp CLI targets Qwen3.6 (newer), the vLLM stack targets Qwen3.5** — the `qwen-ops` Go `serve` defaults bake GH200-tuned llama.cpp flags: `-ngl 99 -fa on -c 8192 -b 2048 -ub 2048 -t 34 --mlock --no-mmap -ctk q8_0 -ctv q4_0 --parallel 8 --cont-batching`, `--spec` adds `--spec-type draft-mtp --spec-draft-n-max 3`.
- **Bench methodology is single-stream, greedy, 5 fixed prompts, `completion_tokens/wall-time`** via `bench-tok-s.py` — reports per-request average AND aggregate; no warmup, temperature 0.

## Entries

### GH200 vLLM serve config (canonical winning line)
- **Status:** measured / deployed
- **What:** The exact vLLM 0.19.0 launch on Lambda GH200 (ARM64 Grace + H200, 96 GB HBM3e) that produces the README's ~190 tok/s single-stream.
- **Mechanism:** Verbatim from `deploy.sh cmd_launch` / `07-FRESH-INSTALL.md` Step 6:
  ```
  python3 -m vllm.entrypoints.openai.api_server \
    --model /opt/models/Qwen3.5-27B-AWQ-textonly \
    --served-model-name qwen3.5-27b --host 0.0.0.0 --port 8001 \
    --dtype float16 --max-model-len 4096 --max-num-seqs 4 \
    --max-num-batched-tokens 1024 --gpu-memory-utilization 0.95 \
    --speculative-config '{"method": "mtp", "num_speculative_tokens": 5}' \
    --performance-mode interactivity --enable-prefix-caching \
    --limit-mm-per-prompt '{"image": 0, "video": 0}'
  ```
  `08-GH200-AGENT-INSTALL.md` Step 7 uses the same line but bumps `--max-model-len 8192 --max-num-seqs 8 --gpu-memory-utilization 0.95` to use the headroom. INT8 embedding patch (Step 5) is **skipped on GH200** — it's only for low-VRAM cards. Recurrent-rollback patch IS applied on the agent-install path.
- **Result/Evidence:** Known-good GH200 (Apr 2026, `07-FRESH-INSTALL.md`): **~192 tok/s single** (185–202 range), TTFT p90 ~80 ms, **MTP acceptance 55.5%**, per-position 85/68/54/40/31%. Expected table: GH200 ~190 single / ~500 batch-4 / ~200K-token KV. (README's 176.6 / 1800+ @ 32-concurrent is the modal-mtp measurement of the same config class.)
- **Source:** qwen-ops/deploy/gh200/deploy.sh, 07-FRESH-INSTALL.md, 08-GH200-AGENT-INSTALL.md.
- **Takeaway:** The config is boring and portable; the only GH200-specific knobs are larger ctx/seqs and *not* applying the INT8 embed patch. `float16` (not bf16) is the deployed dtype.

### RTX 5090 / NixOS serve config + quant presets
- **Status:** measured / deployed (live server "captain")
- **What:** The deployed 5090 (32 GB, NixOS) vLLM service and its two-quant preset switcher (`vllm-serve.sh gptq|awq`).
- **Mechanism:** Deployed `configuration.nix` `systemd.services.vllm` ExecStart adds two flags the GH200 line omits: `--compilation-config '{"compile_ranges_endpoints": [512]}'` and `--max-num-batched-tokens 1024`, at `--gpu-memory-utilization 0.98 --max-model-len 4096 --max-num-seqs 4 --dtype float16`, same MTP=5 + interactivity + prefix-cache + mm-limit-0. Presets in `vllm-serve.sh`:
  - `gptq` → `/opt/models/Huihui-Qwen3.5-27B-abliterated-W4A16`, `--quantization gptq_marlin`
  - `awq` → `/opt/models/Qwen3.5-27B-AWQ-textonly`, quant auto-detected (compressed-tensors → Marlin kernel)
  Script defaults if no preset: AWQ, `MAX_MODEL_LEN=1024`, `MAX_NUM_SEQS=4`, `GPU_MEM=0.97`, `MTP_TOKENS=5`, `PERF_MODE=interactivity`. `--no-mtp` sets `num_speculative_tokens=0`; `--eager` adds `--enforce-eager`.
- **Result/Evidence:** `vllm-serve.sh` header + `01-SERVER-STATUS.md`: GPTQ = **151 tok/s single / 347 batch-4**; AWQ = **149 single / 403 batch-4**. Live deployed (AWQ, ctx 4096): ~140 tok/s @ 256 tok, ~143 @ 512 tok, ~450 batch-4, MTP accept ~50–53%, KV = 26,112 tokens. Expected table (`07-FRESH-INSTALL.md`): 5090 ~140 single / ~450 batch / ~33K KV.
- **Source:** qwen-ops/deploy/rtx5090/nixos-captain-configuration.nix, vllm-serve.sh, 01-SERVER-STATUS.md.
- **Takeaway:** On the 32 GB card you must shrink ctx (1024–4096) and push `gpu-memory-utilization` to 0.97–0.98 to fit MTP+rollback. GPTQ vs AWQ is a live A/B: GPTQ for latency, AWQ for batch throughput.

### NixOS deployment learnings (5090 "captain")
- **Status:** implemented / environment learnings (high-value negatives)
- **What:** What had to be hand-fixed to run vLLM 0.19.0 on NixOS instead of Ubuntu/Lambda Stack.
- **Mechanism / gotchas (from `05-NIXOS-GUIDE.md`):**
  1. `/etc` is read-only → systemd services CANNOT be created directly; they must live in `configuration.nix` + `nixos-rebuild switch`.
  2. `/usr/bin`, `/usr/local/bin`, `/bin/bash` don't exist → scripts use `#!/run/current-system/sw/bin/bash` or `/usr/bin/env bash`.
  3. Dynamic linking is broken for pip-installed binaries → `ptxas`, `ptxas-blackwell`, and `ninja` were wrapped (`wrapper -> .real`) under `/opt/vllm-env/.../triton/backends/nvidia/bin/` and `/opt/vllm-env/bin/ninja`.
  4. Python is 3.13 (NixOS) but some packages want 3.10–3.12.
  5. Env vars are hardcoded `/nix/store/<hash>-...` paths: `LD_LIBRARY_PATH` must include `gcc-14.3.0-lib`, `/run/opengl-driver/lib`, and `cuda-merged-12.8/lib`; plus `CC`, `CPATH` (python3.13 include + cuda include), and `PATH` with the venv + cuda bin first. NVIDIA driver via `hardware.nvidia.open = true`, `nvidiaPackages.stable`.
  - vLLM reinstall discipline: `pip install vllm==0.19.0 --force-reinstall --no-deps`, then re-apply patches (INT8 embed + eagle) from `/opt/vllm-qwen-patches/` — the `.patch` files are reference diffs, not always cleanly appliable due to the Python version skew.
- **Result/Evidence:** Config only — the gotchas are qualitative ops learnings, not benchmarked. INT8 embed saves 1.27 GB (cited in 02-vllm-spec).
- **Source:** qwen-ops/deploy/rtx5090/05-NIXOS-GUIDE.md, nixos-captain-configuration.nix.
- **Takeaway:** NixOS makes the *exact* `/nix/store` hash paths load-bearing; a vLLM venv on NixOS is brittle and survives reinstalls only via re-patching from the wheel, not from backups.

### vLLM serving environment gotchas (install-time, both boxes)
- **Status:** environment learnings (negatives, gate the throughput)
- **What:** The install/launch failures that produce a 3× miss or a hard crash, ranked by likelihood (`07-FRESH-INSTALL.md` gotchas table).
- **Mechanism:**
  1. **CPU-only torch on aarch64 (GH200):** `pip install vllm==0.19.0` resolves `torch-2.10.0+cpu`; `torch.cuda.is_available()==False`. Fix: `pip install --force-reinstall torch==2.10.0 --index-url https://download.pytorch.org/whl/cu128` (deploy.sh `cmd_env` does this automatically with a CUDA check).
  2. **flashinfer JIT needs the `ninja` binary** (not just the pip package) → without it the engine exits during `profile_cudagraph_memory` with `FileNotFoundError: 'ninja'`. Fix: `apt-get install -y ninja-build` or put the venv bin on PATH.
  3. **First launch silently JIT-compiles ~32 GDN prefill kernel variants (3–5 min)**, sitting at `torch.compile took X s`; cached under `~/.cache/flashinfer/0.6.6/90a/cached_ops/gdn_prefill_sm90/`. Skip with `--gdn-prefill-backend triton` (slower prefill, no compile).
  4. **Stale `model.safetensors.index.json`** on `-textonly` repos points to 4 shards that were never uploaded → `RuntimeError: Cannot find any model weights`. Fix: rewrite the index to point all keys at the single `model.safetensors` (deploy.sh `cmd_prep` automates).
  5. **Wrong model = ~0% acceptance** (see next entry).
  6. Vision-strip copy-loop must exclude the freshly-written `model.safetensors.index.json` or it gets clobbered.
  7. **Do NOT apply the INT8 embedding patch on GH200/A6000/H100** — it's only worth it on ≤24–32 GB cards.
- **Result/Evidence:** Qualitative; gotcha #1 and #5 "account for most 3× misses" (07-FRESH-INSTALL.md). FP8 KV cache and flashinfer attention backend are separately blocked (see 02-vllm-spec Modal entry).
- **Source:** qwen-ops/deploy/gh200/07-FRESH-INSTALL.md, deploy.sh.
- **Takeaway:** Most "vLLM is slow" reports here trace to CPU torch or the wrong HF repo, not config tuning. Validate with `/metrics` acceptance ≥40% before trusting any tok/s.

### Model-repo selection (the abandoned-MTP trap)
- **Status:** measured negative-result (deployment-critical)
- **What:** Which HF model artifact to serve, and the one that silently kills MTP.
- **Mechanism:** Canonical = `j-a-a-a-y/Qwen3.5-27B-AWQ-4bit-textonly` (W4A16 compressed-tensors, vision stripped, **stock working MTP head**). The trap = `j-a-a-a-y/Qwen3.5-27B-AWQ-4bit-retrained-mtp` — its retrained draft head was abandoned and ships with broken weight mapping; vLLM loads it with `Parameter layers.0.mlp.down_proj.weight not found in params_dict, skip loading`, then runs the draft head with zero-init params. Spec decode pays the full 5× draft cost for nothing. `deploy.sh` header explicitly bans it.
- **Result/Evidence:** Wrong model → **~0% MTP acceptance → tok/s ~1/3 expected** (07-FRESH-INSTALL.md gotcha #5; deploy.sh). Detect via `/metrics`: `vllm:spec_decode_num_accepted_tokens_total / vllm:spec_decode_num_draft_tokens_total` < ~30% means wrong model. Alt good bases: `Huihui-Qwen3.5-27B-abliterated-{AWQ,GPTQ,CT}-W4A16`. `cyankiwi/Qwen3.5-27B-AWQ-4bit` is the original community AWQ but still carries the vision encoder.
- **Source:** qwen-ops/deploy/gh200/07-FRESH-INSTALL.md, deploy.sh; 02-vllm-spec.md (GPTQ>AWQ for the head).
- **Takeaway:** "Retrained MTP head" sounds better and is worse — a broken/zeroed draft head doesn't error out, it just makes spec decode strictly negative. The acceptance-rate metric is the only reliable canary.

### deploy.sh — one-shot GH200 pipeline + acceptance smoke test
- **Status:** implemented (deployed tooling)
- **What:** Idempotent driver (`env|pull|prep|launch|smoke|all`) wrapping every gotcha above, with a built-in MTP acceptance check.
- **Mechanism:** `env` builds the venv, installs vllm==0.19.0, force-reinstalls CUDA torch if `cuda.is_available()` fails, installs `huggingface_hub hf_transfer ninja-build`. `pull` snapshot_downloads `$HF_REPO` (default `-textonly`) with `HF_HUB_ENABLE_HF_TRANSFER=1`. `prep` rewrites the stale safetensors index + injects `enable_thinking=false` into `chat_template.jinja`. `launch` exports `PYTORCH_ALLOC_CONF=expandable_segments:True` + venv-on-PATH and execs the canonical MTP=5 line. `smoke` checks `/v1/models`, runs a chat completion, then scrapes `/metrics` for accepted/draft ratio and warns if < 30%.
- **Result/Evidence:** Config/tooling — its expected target is the 192 tok/s / 55.5% known-good. The smoke acceptance gate is the deployment's correctness check.
- **Source:** qwen-ops/deploy/gh200/deploy.sh.
- **Takeaway:** The acceptance-rate smoke test baked into the deploy script is the durable pattern — it catches gotcha #5 (and any future head regression) before you trust a throughput number.

### llama.cpp serve defaults (qwen-ops Go CLI — Qwen3.6 target)
- **Status:** implemented (config only — no measured data in these files)
- **What:** The `qwen-ops serve` command bakes "proven GH200 optimal flags" for llama-server, defaulting to **Qwen3.6-27B** (newer than the 3.5 the vLLM stack serves).
- **Mechanism:** `serve.go` builds: `-ngl 99 -fa on -c 8192 -b 2048 -ub 2048 -t 34 --mlock --no-mmap -ctk q8_0 -ctv q4_0 --parallel 8 --cont-batching --host 0.0.0.0 --port 8080`. Default model `~/models/Qwen3.6-27B-Q4_K_M.gguf`. With `--spec` it appends `--spec-type draft-mtp --spec-draft-n-max 3` (note: **K=3**, the llama.cpp draft-n, vs vLLM's K=5). KV cache is asymmetric quantized: **K=q8_0, V=q4_0**. The deployed NixOS llama-server unit (now disabled in favor of vLLM) used `-ngl 99 -c 32768 --reasoning-budget 0 --jinja --parallel 4`. `mtp.go` bench path runs llama-bench/llama-cli with `-ngl 99 -fa on/1 -t 34 --mlock --no-mmap`.
- **Result/Evidence:** Config only — no measured tok/s lives in the Go files. (llama.cpp MTP measured numbers are in `01-llamacpp-mtp.md`; this is the deployment harness, not the bench.)
- **Source:** qwen-ops/cmd/serve.go, mtp.go, status.go; nixos-captain-configuration.nix (`systemd.services.llama-server`).
- **Takeaway:** The CLI is the canonical "how we launch llama.cpp" record: 34 threads, mlock+no-mmap, q8_0/q4_0 KV split, parallel-8 continuous batching, and `--spec-type draft-mtp --spec-draft-n-max 3`. Default model name is Qwen**3.6**, signalling a backend split (llama.cpp=3.6, vLLM=3.5).

### Bench methodology — bench-tok-s.py
- **Status:** implemented (the measurement harness)
- **What:** The script that produces the single-stream tok/s numbers quoted across the docs.
- **Mechanism:** Fixed set of **5 prompts** (binary-search Python, TCP/UDP 200-word, Rust TOML parser, thermodynamics laws, disk-monitor bash) — a code/prose mix, matching the "content-dominated acceptance" finding. Per call: POST to `/v1/chat/completions`, `temperature=0.0` (greedy), `stream=false`, `max_tokens=512` default; tok/s = `usage.completion_tokens / wall-clock elapsed` (curl subprocess timed). Default 3 trials × 5 prompts = 15 measurements. Reports **per-request average** AND **aggregate** (total_tok/total_time). No explicit warmup pass. Endpoint from `QWEN_ENDPOINT` (default `http://127.0.0.1:8742`), model hardcoded `qwen3.5-27b`.
- **Result/Evidence:** This is the harness, not a result. It's the methodology behind "single-request throughput should be ~150–190 tok/s on GH200" in the validation checklist.
- **Source:** hive/scripts/bench-tok-s.py; referenced by 07-FRESH-INSTALL.md validation checklist.
- **Takeaway:** All quoted single-stream tok/s = greedy, 512-token completions, wall-clock incl. network, no warmup → first-prompt numbers are pessimistic (CUDA-graph/compile warmup not excluded). Aggregate vs per-request split is the only batch signal it gives.

### vllm-watchdog.sh — health-based auto-restart
- **Status:** implemented (deployed, 5090)
- **What:** Sidecar that restarts vLLM when `/health` stops responding.
- **Mechanism:** Polls `http://localhost:$PORT/health` every 30 s; after 6 consecutive failures (3 min) issues `systemctl restart vllm`, force-killing GPU compute PIDs via `nvidia-smi --query-compute-apps=pid | xargs kill -9` first. 180 s restart cooldown, 120 s startup grace. Runs as `systemd.services.vllm-watchdog` (`Restart=always`).
- **Result/Evidence:** Config only — operational reliability, no perf number.
- **Source:** qwen-ops/deploy/rtx5090/vllm-watchdog.sh, nixos-captain-configuration.nix.
- **Takeaway:** The 3-min/6-fail threshold is tuned to be longer than the ~30 s warm model reload but the force-kill of GPU PIDs before restart is what makes recovery actually work (vLLM leaves orphaned CUDA contexts on crash).

### Tree-spec launch (vllm-tree-spec.sh)
- **Status:** designed / blocked (config for a known-broken path)
- **What:** A launch script for branching tree speculation on Qwen3.5 GPTQ — the config behind the "tree spec is broken on MTP" negative already in 02-vllm-spec.
- **Mechanism:** `--speculative-model "[mtp]" --speculative-token-tree '[(0,),(1,),(2,),(0,0),(0,1),(1,0),(1,1),(2,0),(2,1)]' --attention-backend TREE_ATTN --enforce-eager --quantization gptq` on `Huihui-Qwen3.5-27B-abliterated-GPTQ-4bit`, ctx 8192, gpu-mem 0.90. Tree = 3 roots × 2 children = 9 nodes, breadth-first; requires the `eagle.py propose_tree` tuple-unpack fix and forces `TREE_ATTN` globally (flash_attn impl rejects the TreeAttentionMetadata).
- **Result/Evidence:** Config only — this is the launch line for the variant that 02-vllm-spec records as broken (vLLM 0.19 `propose_tree()` assumes Eagle, `positions` bug). Never produced a working tok/s number.
- **Source:** hive/scripts/vllm-tree-spec.sh; cross-ref 02-vllm-spec.md (sibling/tree entries).
- **Takeaway:** Documents the exact tree shape and the two hard requirements (eagle patch + global TREE_ATTN + enforce-eager) — useful if upstream ever fixes tree attention for MTP. Until then it's a config for a dead path.
