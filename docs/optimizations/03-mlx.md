# MLX / Apple silicon
> Sources: `mlx-fused-qmv/{README.md,src/kernel.metal,src/fused_rms_norm_qmv.py,src/mlx_patch/fused_rms_norm_qmv.patch}`; `mlx-qwen-mtp/{README.md,src/mtp_head.py,src/generate.py,src/fused_kernels_t2.py,src/__init__.py}`; `qwen-ops/mlx/{generate.py,fused_kernels_t2.py,mtp_head.py}` (verified byte-identical consolidation of mlx-qwen-mtp); `mlx-fork/{docs/SPECULATIVE_DECODER_TRAINING.md,PERFORMANCE_OPTIMIZATIONS.md,FABRICATION_REPORT.md,mlx-lm/mlx_lm/BENCHMARKS.md}` + `git log` of the fork.

All MTP-on-MLX work targets **Qwen3.5-27B-4bit decoded on an M4 Max (128GB, 546 GB/s)** — a memory-bandwidth-bound regime where decode is dominated by reading the 13.7 GB of 4-bit weights once per token (~34 ms). Two independent levers were pursued: cut *time-per-weight-read* (fused Metal kernels eliminating dispatch barriers) and cut *tokens-per-weight-read* (MTP speculative decoding, 2 tokens per forward pass). The custom MTP/GDN/QMV kernel code lives in `mlx-qwen-mtp` + `mlx-fused-qmv`; the `mlx-fork` is mostly a *Socratic-tuning / KV-internals* fork of mlx-lm and contributes only a speculative-decoder LoRA-training path and the upstream quant benchmark ladder to this domain.

## TL;DR — what we learned
- Decode is **bandwidth-bound**: 34 ms/token = 13.7 GB weights / 546 GB/s on M4 Max. Every optimization is judged against that floor (mlx-qwen-mtp README).
- **MTP speculative decoding works on Qwen3.5-27B and is the biggest measured win: 29.5 → 42.7 tok/s (1.45x) on M4 Max**, at 79% draft acceptance (~1.8 tokens/step). mlx-qwen-mtp is "the first MTP inference implementation for Qwen3.5" — every other framework strips the MTP head on load.
- The 2x speculative ceiling is not reached because of fixed step overhead (MTP head ~3 ms + split-recurrence ~1 ms on top of 34 ms) and 21% rejection; measured 1.45x of a 2.0x max.
- **Hybrid-architecture rollback is the hard part.** Qwen3.5 = 48 recurrent DeltaNet layers + 16 attention layers. Reject handled per-type: DeltaNet recurrent state is *snapshotted and restored* (zero-copy via immutable MLX arrays); attention just *decrements the KV offset* by 1. This "split-recurrence rollback" is the core trick.
- **The fused RMS-norm+QMV insight is a profiling lesson**: an individual rms_norm is ~5 µs ("negligible"), but *in a pipeline between matmuls* each norm→matmul boundary is a ~33 µs L2 coherency barrier. ×256 pairs/forward = **8.6 ms (~25% of decode)** that standard per-op profiling never reveals.
- **metallib (offline-compiled) Metal kernels beat `mx.fast.metal_kernel` (runtime-compiled) by ~5x** for the same fused QMV: 2.0 ms vs 10.4 ms saved. Offline compiler does instruction scheduling / register allocation / occupancy tuning the runtime path skips. Negative-flavored result for the easy path.
- **Fuse projections and activations to kill dispatches**: 4 DeltaNet input projections → 1 matmul; conv1d+SiLU → 1 kernel; the whole GDN step (rms_norm+scale+gate+beta+state update) → 1 kernel. Yet measured end-to-end gain from fused kernels *alone* was tiny (29.5 → 30.0 tok/s, 1.02x) because decode is bandwidth-bound, not dispatch-bound — the fusion only pays off once stacked under MTP/T=2.
- **Draft-model LoRA training measurably raises acceptance** (3B+1B PoC: 69.69% → 71.25%, 150.1 → 153.5 tok/s) — and **always fuse the LoRA**: unfused LoRA is +147% overhead (slower than vanilla), fused is +11%.

## Entries

### MTP speculative decoding for Qwen3.5-27B (split-recurrence rollback)
- **Status:** measured
- **What:** First working MTP (Multi-Token Prediction / NextN) inference for Qwen3.5; draft token t+2 from a built-in single-layer head, verify with a T=2 forward, keep both on accept.
- **Mechanism:** MTP head = one gated-attention transformer layer (15 tensors, ~265 MB) taking the main model's last hidden + next token's embedding, concatenated as **[embed, hidden]** (matches GGUF `eh_proj` order — a reverse-engineering discovery), fc 10240→5120, then attention+MLP, shared lm_head. Generation loop drafts t+2, runs a T=2 verify forward `[token, draft]`, and pipelines the *next* MTP draft optimistically during the verify so the accept path adds ~0 latency. On reject, rolls back (see next entry). `mtp_head.py:31` (`MTPHead`), `generate.py:446` (`mtp_generate`).
- **Result/Evidence:** **42.7 tok/s vs 29.5 baseline (1.45x), M4 Max 128GB, Qwen3.5-27B-4bit; 79% acceptance, ~1.8 tokens/step** (mlx-qwen-mtp/README.md table + `generate.py:459` docstring). Time budget per accepted step: 34 ms weight reads + 3 ms MTP head + 1 ms split overhead = 38 ms for 1.8 tokens. Theoretical max at this depth = 58.8 tok/s (2.0x); the 0.55x gap is ~15% step overhead + ~12% rejection + ~5% eval/Python loop.
- **Source:** `mlx-qwen-mtp/src/mtp_head.py`, `src/generate.py` (lines 446–671); consolidated identical copy in `qwen-ops/mlx/`.
- **Takeaway:** On bandwidth-bound Apple silicon, speculative decoding is the highest-leverage lever (more tokens per weight-read). The MTP weights are *already in the HF checkpoint* — frameworks just discard them; recovering and wiring them was the entire unlock.

### Split-recurrence rollback (hybrid DeltaNet + attention)
- **Status:** measured (it is the mechanism behind the 42.7 tok/s figure)
- **What:** Correct speculative rollback for a hybrid recurrent+attention model without recomputing the accepted token.
- **Mechanism:** During the T=2 verify, each DeltaNet layer's recurrent state *after token 0* is snapshotted (`delta_stash`) alongside the post-token-0 KV offset for attention layers (`kv_offsets`). On accept, nothing to undo. On reject, `rollback()` restores DeltaNet conv+RNN states from the stash (zero-copy — MLX arrays are immutable so the snapshot is just a reference) and sets each attention cache offset back to "after token 0" (`c.offset = kv_offsets[ki] + 1`). The fused T=2 GDN kernel emits the intermediate (after-token-0) state in the *same* dispatch that produces both outputs (`fused_gdn_step_with_intermediate`).
- **Result/Evidence:** No isolated number, but it is what makes the 42.7 tok/s loop correct; "+1 ms split-recurrence overhead (48 extra GDN kernel dispatches)" budgeted in `generate.py:503` / README. No-redo on reject avoids a full re-run.
- **Source:** `mlx-qwen-mtp/src/generate.py:503` (`fwd_t2_rollback`, `rollback`), `src/fused_kernels_t2.py:143` (`fused_gdn_step_with_intermediate`).
- **Takeaway:** Recurrent (DeltaNet/Mamba-style) layers can't trim a KV offset — you must checkpoint and restore state. Immutable arrays make that snapshot free; capturing the mid-state inside the verify kernel avoids a second pass.

### Fused RMS-norm + quantized matmul (QMV) — metallib MLX-fork integration
- **Status:** measured (kernel-level), projected (end-to-end)
- **What:** A single Metal kernel that reads x, computes RMS norm inline, and does the 4-bit quantized dot product — removing the dispatch barrier between every `rms_norm` and the `quantized_matmul` that follows it.
- **Mechanism:** Two passes in one dispatch: Pass 1 sums x² (x stays hot in L2, ~0.01 ms); Pass 2 loads `x * norm_weight * rms_inv` and runs Apple's standard `qdot` 4-bit path. Weight reads (the bandwidth-bound part) happen exactly once, identical to unfused. Integrated 6 layers deep into an MLX fork: `quantized.h` (`qmv_fast_rms_norm_impl` + `affine_qmv_fast_rms_norm` kernel), `quantized.metal` (template specialization), `quantized.cpp` (`QuantizedMatmulRMSNorm` primitive + `eval_gpu`), `ops.cpp`, python binding `mx.quantized_matmul_rms_norm`.
- **Result/Evidence:** On 256 norm+matmul pairs/forward (M4 Max, Qwen3.5-27B-4bit): separate = **34.4 ms**, runtime-compiled fused = **28.9 ms (−5.5 ms, 16%)**, **metallib-compiled fused = 24.0 ms (−10.4 ms, 30%)** (mlx-fused-qmv/README.md). End-to-end with MTP stacked: **projected ~75 tok/s (~2.54x)** — labeled "Projected", not measured. The barrier total it removes: 8.6 ms (~25% of decode).
- **Source:** `mlx-fused-qmv/README.md`, `src/kernel.metal`, `src/mlx_patch/fused_rms_norm_qmv.patch` (413-line diff into `mlx/backend/metal/kernels/quantized.{h,metal,cpp}`).
- **Takeaway:** The win is eliminating L2 coherency barriers, not arithmetic. It applies to *any* quantized transformer on MLX (`RMSNorm → QuantizedLinear` is universal: LLaMA/Mistral/Phi/Gemma/Qwen); savings scale with layer count.

### metallib (offline) vs runtime-compiled Metal kernels — the 5x gap
- **Status:** measured / negative-result for the easy path
- **What:** Same fused QMV kernel, two compilation routes: `mx.fast.metal_kernel` (compiled at runtime, no MLX build) vs metallib (compiled at MLX build time by Apple's offline compiler).
- **Mechanism:** The offline compiler applies full instruction scheduling, register-pressure minimization, occupancy tuning, dead-code elimination across template branches, and compile-time loop-unrolling on `group_size`/`bits`. The runtime compiler applies only basic optimizations under a time budget.
- **Result/Evidence:** Runtime fused saved **5.5 ms (16%)**; metallib fused saved **10.4 ms (30%)** — "5x more effective" (mlx-fused-qmv/README.md). The standalone runtime kernel's own docstring lower-bounds it at "~2 ms (6.6%)" on the 256-pair microbench (`mlx-qwen-mtp/src/fused_kernels_t2.py:384`: separate 30.9 ms → fused 28.9 ms).
- **Source:** `mlx-fused-qmv/README.md` ("Why 5x Better"), `mlx-fused-qmv/src/fused_rms_norm_qmv.py` (standalone runtime version), `mlx-qwen-mtp/src/fused_kernels_t2.py:370-467`.
- **Takeaway:** `mx.fast.metal_kernel` is great for prototyping a fusion idea, but to capture the real speedup you must take the cost of forking + building MLX so the offline compiler can optimize the kernel. Runtime compilation leaves ~80% of the gain on the table.

### Fused DeltaNet kernels: conv1d+SiLU, GDN step, 4→1 projection
- **Status:** measured (small standalone gain; the kernels are load-bearing for the T=2 MTP path)
- **What:** Custom Metal kernels collapsing the DeltaNet (GatedDeltaNet) layer's many small ops into a few dispatches.
- **Mechanism:** (1) `fused_conv1d_silu` — causal conv1d + SiLU + state-shift in one kernel (T=1 decode) and `_t2` variant for 2 tokens. (2) `fused_gdn_step` — softplus gate g, sigmoid beta, q/k RMS-norm+scale, and the delta-rule state update all in one kernel (replaces 6+ dispatches), with `A_exp = exp(A_log)` precomputed at patch time. (3) The 4 input projections (qkv/z/b/a) concatenated into one quantized matmul at patch time (`patch_model` sets `_fused_w/_fused_s/_fused_bi`). Decode path falls back to standard ops for prefill (S>1).
- **Result/Evidence:** Fused kernels alone: **29.5 → 30.0 tok/s (1.02x)** on M4 Max (mlx-qwen-mtp/README.md). Fusing the 4→2 dispatches in the T=2 verify saves "~48 kernel dispatches (~1 ms) across 48 DeltaNet layers" (`fused_kernels_t2.py:17`, `generate.py:515`).
- **Source:** `mlx-qwen-mtp/src/generate.py:36-414` (`_make_fused_conv1d_silu_kernel`, `_make_fused_gdn_step_kernel`, `fused_gdn_call_v2`, `patch_model`), `src/fused_kernels_t2.py`.
- **Takeaway:** Negative-leaning result: dispatch fusion barely moves a bandwidth-bound decode (+1.7%) on its own; its value is structural — it makes the T=2 speculative verify cheap and enables the mid-state snapshot. Optimize the dominant cost (weight reads) first; fuse dispatches only where they sit on the critical path that speculation creates.

### Quantized MTP head on unified memory
- **Status:** implemented (loads + runs); contributes to the measured 42.7 tok/s
- **What:** Run the MTP head itself as 4-bit quantized layers, weight-mapped from the HF checkpoint, sharing the main model's lm_head.
- **Mechanism:** `MTPHead` builds all projections as `nn.QuantizedLinear(group_size=64, bits=4)`. `load_mtp` maps flat names to HF keys (`mtp.layers.0.self_attn.q_proj.weight` → `q_proj.weight`) and, for each, also pulls the matching `.scales`/`.biases` so quantized tensors load correctly. Head reuses the base model's `lm_head` (no extra output matrix). RoPE uses partial rotary factor 0.25, theta 1e5.
- **Result/Evidence:** "MTP head loaded: ~265 MB, N tensors" (`mtp_head.py:206`); the 3 ms/step head-forward cost is part of the 38 ms budget. No isolated tok/s for the head alone.
- **Source:** `mlx-qwen-mtp/src/mtp_head.py:31-209`.
- **Takeaway:** A speculative draft head can be quantized to 4-bit and kept tiny relative to the 27B model; on unified memory the marginal weight-read for the head (~265 MB) is small against 13.7 GB, so the head's cost is dispatch/compute, not bandwidth.

### Speculative-decoder draft training via LoRA (mlx-lm fork)
- **Status:** measured (3B+1B proof-of-concept; not the 27B MTP target)
- **What:** Train a small draft model to mimic a larger target's argmax outputs to raise speculative acceptance, then fuse the LoRA for zero-overhead inference.
- **Mechanism:** Generate target outputs + sparse top-k logits → JSONL; LoRA-train the draft (rank 16, scale 20, lr 1e-5) with **cross-entropy to the target's tokens** (chosen over KL because speculation only cares about matching the argmax); fuse LoRA into `QuantizedLinear` for production. `train_speculative_decoder.py`.
- **Result/Evidence:** 3B target + 1B draft: acceptance **69.69% → 71.25% (+2.2%)**, **150.1 → 153.5 tok/s (+2.3%)** after just 50 examples / 200 iters (mlx-fork/docs/SPECULATIVE_DECODER_TRAINING.md). LoRA fusion is mandatory: vanilla 1B = 1012 tok/s, **+LoRA unfused = 418 (+147% overhead), +LoRA fused = 913 (+11%)**. 70B projection: "5–10% acceptance boost" (unmeasured).
- **Source:** `mlx-fork/docs/SPECULATIVE_DECODER_TRAINING.md`, `mlx-fork/mlx-lm/train_speculative_decoder.py`.
- **Takeaway:** Cheap LoRA distillation on the target's own outputs reliably lifts draft acceptance, and the MTP-head README projects the same idea (fine-tuning the head to push 79% → 85–90% acceptance, ~48–50 tok/s) — but the 27B-MTP-head training itself is *not yet measured*, only designed. Always fuse the adapter before benchmarking.

### KV-cache internals extraction overhead (Socratic-tuning fork)
- **Status:** measured (overhead), but adjacent to MTP — included for the Apple-silicon perf lesson
- **What:** Per-token extraction of layer/zone statistics from the KV cache during generation (for Socratic learning signals), and what it costs.
- **Mechanism:** Welford streaming stats (O(1)/token), new-token-only slicing (view, no copy), `@mx.compile` fused single-pass stat kernels, zone-sparse extraction, sampled stats. Twelve optimizations ranked P0–P2 in PERFORMANCE_OPTIMIZATIONS.md.
- **Result/Evidence:** Measured on **Llama-3.2-1B-Instruct-4bit (16 layers), M-series Mac**: dummy callback ~16% overhead, STATISTICS ~35%, ZONES ~40%. **Key finding: the ~16% `mx.eval()` sync overhead to touch internal state is unavoidable**; extraction work itself was cut from ~140% to ~24% (5.8x). Memory traffic dropped 10 GB/token → <100 KB/token by computing stats instead of materializing tensors. The many "100–1000x" tier numbers in the doc are *Expected/Impact*, not measured. The companion `FABRICATION_REPORT.md` honestly flags its per-mode overhead targets (<1–3%) as "Expected" pending real benchmarking.
- **Source:** `mlx-fork/PERFORMANCE_OPTIMIZATIONS.md` ("Actual Measured Performance"), `mlx-fork/FABRICATION_REPORT.md`.
- **Takeaway:** On MLX, *any* per-token access to internal state forces an `mx.eval()` sync costing ~16% — that's the floor for instrumentation/steering. Bandwidth-bound thinking again wins: emit small statistics on-GPU rather than reading back full tensors.

### Upstream MLX quantization-vs-throughput ladder (reference)
- **Status:** measured (upstream mlx-lm, not custom)
- **What:** mlx-lm's own benchmark table for the Qwen3 family across bit-widths.
- **Result/Evidence:** On **64GB M4 Max** (mlx 0.29.2-dev, mlx-lm 0.28.2, macOS 26.1): Qwen3-4B q4 = 134.5 tok/s gen / 3.35 GB (MMLU-Pro 60.7) vs bf16 = 52.5 tok/s / 9.0 GB (64.05); Qwen3-30B-A3B (MoE) q4 = 113.3 tok/s / 18.2 GB. Lower bits → higher tok/s, modest MMLU loss; q5-g32 and q4-g32 sit on the quality/speed knee.
- **Source:** `mlx-fork/mlx-lm/mlx_lm/BENCHMARKS.md` (upstream content carried in the fork).
- **Takeaway:** Reference numbers for "how fast does a smaller/lower-bit Qwen3 decode on M4 Max" — useful baseline context, but these are dense small models, not the 27B-MTP target. (Cross-ref the quantization section.)

### Lineage / housekeeping notes
- `qwen-ops/mlx/{generate.py, fused_kernels_t2.py, mtp_head.py}` are **byte-identical** to `mlx-qwen-mtp/src/` (verified via diff) — a consolidation copy, not a newer variant. No new numbers there.
- `mlx-qwen-mtp/src/generate.py:17` cites being "Ported from ~/mlx-fork/fused_gdn.py (the working 42.7 tok/s version)", but **`fused_gdn.py` and any `.metal` files are absent from the current `mlx-fork` checkout** — the working GDN/MTP kernels now live only in `mlx-qwen-mtp` / `mlx-fused-qmv`. The `mlx-fork` custom delta (10,203 insertions) is ~entirely Socratic-tuning, steering-vectors, adapter-loading, and KV-internals extraction; its only MTP-domain contributions are the speculative-decoder LoRA training path and the upstream benchmark ladder above.
