# qwentize — Optimizations Library

> What we already learned trying to make **Qwen3.5/3.6-27B MTP speculative decoding** fast,
> across llama.cpp, vLLM, MLX, quantization, and head training. Distilled from ~15 research
> repos in `~/` (qwen-ops + siblings) by 5 parallel agents, 2026-05-26.
>
> This is a *reference*, not a roadmap: every entry is tagged
> `measured | implemented | designed | idea | negative-result` and cites its source file.
> Negative results are first-class here — most of the value is knowing what **didn't** work and why.
>
> Built by 7 parallel agents over two passes (the second swept the repos the first didn't cover —
> see [Coverage](#coverage--what-was-and-wasnt-included) for what's in and what was checked-and-excluded).

## Sections
| # | Domain | File | Entries |
|---|--------|------|---------|
| 1 | llama.cpp & MTP core | [`01-llamacpp-mtp.md`](01-llamacpp-mtp.md) | 17 |
| 2 | vLLM speculative / MTP | [`02-vllm-spec.md`](02-vllm-spec.md) | 11 |
| 3 | MLX / Apple silicon | [`03-mlx.md`](03-mlx.md) | 10 |
| 4 | Quantization & conversion | [`04-quantization-conversion.md`](04-quantization-conversion.md) | 10 |
| 5 | Training, per-position heads, research & perf | [`05-training-research-perf.md`](05-training-research-perf.md) | 17 |
| 6 | Deployment & serving configs | [`06-deploy-serving.md`](06-deploy-serving.md) | 10 |
| 7 | Lambda & inference perf tooling | [`07-qwen-perf-cli.md`](07-qwen-perf-cli.md) | 10 |

---

## The laws (cross-cutting truths)

1. **Decode is memory-bandwidth-bound, full stop.** 13.7 GB of 4-bit weights move per token. Hard ceilings: M4 Max (546 GB/s) ≈ 39.8 tok/s; a 5090/GH200 only moves the wall. Compute/kernel tricks barely register against this — **speculative decoding is the only structural lever** that beats it.
2. **The MTP head is the win — but only where rollback is cheap.** MLX (immutable arrays → free state snapshot) and GPU vLLM get real speedups; llama.cpp pays per-pass host overhead (graph rebuild + snapshot/restore + KV bookkeeping) and ends up *slower than plain decode*.
3. **Qwen3.5 ships ONE head, trained for +1 only.** Accuracy decays +1≈80% / +2≈60% / +3≈40%, so **K=2 chaining is the optimum**. Deeper chains need *per-position trained heads* — which were never trained (see law 9).
4. **The hybrid architecture is the whole difficulty.** 48 DeltaNet (recurrent, irreversible state) + 16 attention layers. Rejection requires **split-recurrence rollback**: snapshot/restore DeltaNet state, just trim the attention KV offset. This is the trick MLX nailed and the cost llama.cpp/vLLM keep paying.
5. **Every default converter silently drops the MTP head.** AutoAWQ `save_quantized`, `mlx_lm.convert`, and stock `convert_hf_to_gguf.py` all discard `mtp.*` → head-less artifact → draft graph aborts with no warning. A head-bearing GGUF needs **5 coordinated fixes**. "Kept at full precision" ≠ "kept in the file" — you must re-inject.
6. **GPTQ > AWQ for MTP serving.** Hessian-optimal rounding preserves the draft head's confidence distribution; activation-aware AWQ scaling does not. Measured: **51% vs 31% acceptance, 151 vs 77 tok/s** (5090, vLLM 0.19, MTP=5).
7. **Acceptance is content-dominated.** Same config: ~236 tok/s on code, ~188 mixed, ~130 on prose. Per-step accept decays with chain depth — the empirical basis for every "adaptive chain length" idea.
8. **Speculation is the only thing that moved the needle.** Weeks of kernel fusion netted +1.7% (and several *regressions*); MTP self-speculation gave +45%, adaptive chaining another step on top. Optimize weight-reads, not FLOPs.
9. **No head was ever trained — $0 of GPU spent.** All per-position / cascade / sibling head work is design-only and gated by "Phase-0 kill switches." The three head-training attempts that *were* run all measured **0% acceptance** (off-distribution diversity heads, CE-only on wrong-pass hidden states, dropping the decoder layer).
10. **Never trust a tok/s number without a byte-coherence check.** A one-line cache-bookkeeping bug (`id_last = corr` double-writing the KV slot) corrupted output while *six agents reported phantom speedups on garbage text*. Re-run dismissed experiments after any measurement-affecting fix.
11. **One canonical serve config produced every GPU number.** `--dtype float16 --speculative-config '{"method":"mtp","num_speculative_tokens":5}' --enable-prefix-caching` + textonly model; only the sizing knobs change per card (GH200: mem 0.95 / len 8192 / seqs 8; 5090: mem 0.97 / len 1024–4096 / seqs 4). llama.cpp side: `-ngl 99 -fa on -ctk q8_0 -ctv q4_0 --parallel 8 --cont-batching --spec-type draft-mtp --spec-draft-n-max 3` (note **asymmetric KV quant** — q8 keys, q4 values — and **K=3** vs vLLM's K=5).
12. **Clock the active cores up, idle cores down — never the reverse.** The CPU draft/verify path is clock-sensitive: down-clocking the verify CCDs to 1200 MHz caused a **10× verify slowdown** ("the frequency trap"). Optimal draft length is `k = round(-1/ln(α))` clamped [1,12] (α≈0.85 for a 1B draft), cross-checked by sweep.

---

## Scoreboard — the measured numbers that matter

Single-stream decode, Qwen3.5-27B, 4-bit unless noted. **Bold = best real result per backend.**

| Backend / box | Config | tok/s | Accept | Notes |
|---|---|---|---|---|
| llama.cpp · M4 Max | plain decode | 17.90 | — | baseline |
| llama.cpp · M4 Max | MTP K=1 (post-bugfix) | 7.64 | — | 0.43× — correctness only |
| llama.cpp · M4 Max | **MTP chain K=2, thresh 0.85** | **13.98** | 78% | 1.99× over K=1, still 0.78× of plain |
| MLX · M4 Max | stock (no spec) | 29.5 | — | baseline |
| MLX · M4 Max | self-MTP spec | 42.7 | 79% | 1.45× |
| MLX · M4 Max | **adaptive MTP chain + batch verify** | **51.1** | — | **1.73× — best laptop single-stream** |
| vLLM · 5090 | AWQ W4A16 + MTP=5 (badly-converted head) | 77 | 31% | head not preserved → low accept |
| vLLM · 5090 | AWQ W4A16 + MTP=5 (textonly, good head) | 149 | 50–53% | ~400 tok/s @ batch-4 |
| vLLM · 5090 | **GPTQ W4A16 + MTP=5** | **151** | 51% | ~350 tok/s @ batch-4 |
| vLLM · GH200 | W4A16 + MTP=5 (textonly) | **~192** | 55.5% | 185–202 range; per-pos 85/68/54/40/31% |
| vLLM · GH200 | GPTQ W4A16 + MTP=5 | 176.6 | — | **1800+ tok/s @ 32 concurrent** |
| this box (live) | upstream llama-server + ngram-cache | ~37 | — | head-less GGUF; **no MTP** |

Theoretical ceilings: M4 Max single-head spec ≈ 58.8 tok/s (2.0×); decode floor ≈ 39.8 tok/s.

---

## What was NEVER reached / still open
- **150 tok/s single-stream on the 27B is physically impossible on a laptop** (needs ~2.4 TB/s). The `perf-150tps` repo is mostly *plans*; only two hard numbers exist (31 tok/s baseline; an unreproducible "200 tok/s on a 5090" erratum). 150 *aggregate* is reachable via batching, but was not executed end-to-end.
- **Per-position heads** (≈$165 H100 est.) — designed, kill-gated, untrained.
- **llama.cpp MTP never beat plain decode.** The two untried structural fixes: cache the MTP draft graph (rebuilt every call) and fuse the head into the main decode graph (~19.8 tok/s projected).
- **Fused RMSnorm+QMV** end-to-end ~75 tok/s is *projected*, not measured (the −30% kernel win is real in isolation).
- **vLLM adaptive MTP** "~55% draft forwards saved" is from a synthetic simulator — no end-to-end vLLM tok/s ever logged.

## Confirmed dead ends (don't re-try without new information)
- Stacked hidden-noise ensembling of the head — argmax is structurally saturated; accept count byte-identical at N=1/2/4/8, strictly slower.
- Early-exit / partial-layer verification — intermediate layers are ~noise (~10% agree through layer 48); the **last 16 layers do the decisive work**.
- Modal DeltaNet self-draft "100% match" — an FP32-on-CPU artifact; real GPU is ~15% (FP16) / ~50% (BF16). Never fixed, never wired into vLLM.
- Entropy-coded weights — weights carry ~3.72 real bits, not 1.1 → only ~1.08× compression.
- Branching/tree spec on the hybrid model — `seq_cp` can't fork recurrent state; vLLM 0.19 `propose_tree()` assumes Eagle and is broken for MTP. The 5090 tree-spec config (`TREE_ATTN --enforce-eager`, 3×2 tree) never produced a working number.
- The `…-retrained-mtp` HF repo — ships an **abandoned/zeroed draft head → ~0% acceptance**. Use the `…-textonly` build; detect a dead head via `/metrics` accept <30%.
- CPU CCD-partitioned spec decode — draft+verify pinned to separate AMD EPYC CCDs measured **90.5% accept but only 5.4 tok/s** (target 73). Blocker is **OpenMP**: it ignores ggml per-context thread affinity so the two models can't be core-pinned in one process (and `GGML_OPENMP=OFF` makes the draft ~240× slower). Ceiling with proven sub-numbers ≈ 44 tok/s.

## Genuine infra wins worth keeping
- **INT8 embeddings** — +18% KV-cache headroom, zero throughput cost (deployed).
- **O(1) GDN recurrent-rollback** — ~3.7 ms saved per rejection (tested; not yet integrated in vLLM).
- **metallib offline-compiled kernels beat `mx.fast.metal_kernel` ~5×** — prototype with the runtime API, ship the forked-build version.
- **Always fuse the draft LoRA** — unfused = +147% overhead, fused = +11%.

---

## Genuine infra wins worth keeping (cont.)
- **Asymmetric KV-cache quant** (`-ctk q8_0 -ctv q4_0`) — keys at q8, values at q4; standard in the proven llama.cpp serve config.
- **GPU-clock / CCD calibration CLI** — sweeps the draft CCD base→boost in 200 MHz steps, stops at >90 °C, reports the optimal MHz and a <5%-gain "knee."

## Lineage / provenance caveats
- **`qwen-ops` is a consolidation** ("built from 10 quivent repositories"); much of it is byte-identical to the standalone repos. Numbers are cited to wherever the measured data actually lives, not the copy.
- The **`llama.cpp-quivent` and `mlx-fork` checkouts contain no committed MTP code** — their custom commits are Socratic-tuner / KV-internals work. All MTP llama.cpp work lives in the **patch series**; the working MLX kernels live only in `mlx-qwen-mtp` and `mlx-fused-qmv`.
- **Deployment trap (aarch64/GH200):** `pip install vllm` pulls a **CPU-only torch** → must force `torch==2.10.0 --index-url …/cu128`. First GH200 launch silently JITs ~32 GDN kernels (3–5 min, cached). Do **not** apply the INT8-embed patch on GH200 (≤32 GB cards only).
- A few referenced files (`the-bug.md`, `fused_gdn.py/.metal`) are absent from the repo copies that were read; flagged inline in the sections.

## Coverage — what was and wasn't included
Two passes swept every repo in `~/`. **Included** (Qwen-MTP optimization content): `qwen-ops` (all subdirs: llamacpp, mlx, quantization, research, training, validation, vllm, cmd, deploy), `qwen-mtp-{llamacpp,optimizations,tensors,research}`, `llama.cpp-quivent` (delta), `vllm-qwen-{patches,speculative-decode}`, `modal-mtp`, `mlx-{fused-qmv,qwen-mtp,fork}` (delta), `autoawq-qwen35`, `qwen-inference-lab`, `perf-150tps`, `recurrent-rollback`, `lambda`, `inference`, and `hive/scripts/` (bench + serve scripts only).

**Checked and excluded** (verified not Qwen-MTP optimization): `universe/perf-research` (general systems-perf research — regex engines, ARM servers, AWS egress), `llama` (a Forth-based agent CLI), `vision-lab` (image-gen / Stable-Diffusion experiments), `comfort` (ComfyUI/WAN video studio), the rest of `hive` (agent-orchestration), `Anime`/`anime`/`go`/`models`/`training-data` (assets/data/tooling), and the ARM64 "Lithos" language (the `lambda` CLI's *native-CUDA* `lithos` engine **is** included; the assembly language of the same name is not).
