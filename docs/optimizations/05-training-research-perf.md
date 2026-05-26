# Training, per-position heads, research & perf

> Sources (files actually read):
> - `/home/moest/qwen-ops/training/{train_per_position_heads.py, build_training_data.py}`
> - `/home/moest/qwen-ops/research/designs/{per-position-heads.md, CASCADE-MTP-TRAINING.md, modal-mtp-design.md, integration-plan.md, MTP-TREE-CONFIG-PATH.md, EAGLE-PR-DESCRIPTIONS.md}`
> - `/home/moest/qwen-ops/research/findings/{the-recipe.md, TIMELINE.md, RESEARCH_FRONTIERS.md, HUIHUI_ABLITERATED.md, DISPATCH_BARRIER_PROFILING.md, BANDWIDTH_ANALYSIS.md, modal-mtp-precision-divergence.md}`
> - `/home/moest/qwen-ops/research/benchmarks/inference-lab-benchmarks.md`
> - `/home/moest/qwen-ops/validation/{validate_draft_accuracy.py, test_partial_skip.py}`
> - `/home/moest/qwen-inference-lab/README.md` (TIMELINE/HUIHUI/findings here duplicate qwen-ops/research)
> - `/home/moest/qwen-mtp-research/README.md` (scripts dir duplicates qwen-ops/training)
> - `/home/moest/recurrent-rollback/{README.md, docs/TECHNIQUE.md}`
> - `/home/moest/perf-150tps/00..20*.md` + `bench_ngram.py`, `deploy_ngram.sh`

This is the "what worked, what didn't, and why" record of the MTP / speculative-decoding push on Qwen3.5/3.6-27B. The **hard measured wins all live on Apple Silicon / MLX** (29.5 → 51.1 tok/s, 1.73×). The **llama.cpp port underperforms plain decode** (0.78× after a session-long bug fix). All **per-position / cascade head training is design-only** — no GPU was ever spent. The **150 tok/s target was never reached on the laptop and is proven physically impossible there on the 27B**; a single unverified "200 tok/s" claim exists with no reproducible config (perf-150tps doc 20 ERRATA).

Lineage note: the four research repos (`qwen-ops/research`, `qwen-inference-lab`, `qwen-mtp-research`, `recurrent-rollback`) heavily overlap — `qwen-inference-lab/docs/*` and several `qwen-ops/research/findings/*` are byte-identical, and `qwen-mtp-research/scripts/*` == `qwen-ops/training/*`. They are one body of work re-packaged, not independent results.

## TL;DR — what we learned
- **Measured best: 51.1 tok/s on M4 Max** (1.73× over 29.5 stock) via adaptive MTP confidence-chain + batch verify (MLX `parallel-mtp-voting/stacked_v2`). This is the real headline number. (`qwen-inference-lab/README.md`, `HUIHUI_ABLITERATED.md`)
- **Speculation (MTP / draft) is the only lever that mattered.** Weeks of kernel fusion netted +1.7%; MTP self-speculation netted +45% (42.7 tok/s). The GPU is bandwidth-bound at ~74–80% MBU — you can't tune past it, you can only get more tokens per weight-read. (`TIMELINE.md`, `BANDWIDTH_ANALYSIS.md`)
- **The single Qwen3.5 MTP head gives ~79% +1-accept** at ~3 ms/pass vs ~34 ms main forward; chaining it recurrently degrades fast (~80% → ~60% → ~40% at +1/+2/+3). K=2 is the sweet spot in llama.cpp; deeper doesn't pay back rollback cost. (`the-recipe.md`, `RESEARCH_FRONTIERS.md`)
- **llama.cpp MTP is a correctness milestone, not a speedup:** post-bugfix K=1 MTP = 7.64 tok/s = **0.43× of plain (17.90)**; the chained recipe reaches 13.98 tok/s = **1.99× over K=1 but still 0.78× of plain.** The gap is fixed per-pass host overhead (graph rebuild, snapshot/restore, KV bookkeeping), not algorithm. (`qwen-mtp-research/README.md`, `the-recipe.md`)
- **A one-line cache-bookkeeping bug invalidated an entire session of measurements** — six agents reported phantom speedups on corrupted text because they never validated coherence. Durable lesson: never trust tok/s without a byte-coherence check; re-run dismissed experiments after any measurement-affecting bug fix. (`qwen-mtp-research/README.md`)
- **Split-recurrence rollback = zero-cost DeltaNet state rollback** (save immutable array refs, split recurrence to T=1, batch the matmuls). Eliminated the ~7–8.7 ms redo penalty → 36.9 → 42.7 tok/s. Real, measured, generalizes to Mamba/RWKV/Griffin. (`recurrent-rollback/docs/TECHNIQUE.md`)
- **All head-training designs (per-position, cascade) are unbuilt.** Per-position heads ship a Phase-0 kill gate: if `head_fwd ≈ main_fwd` (likely, given K=1 runs at 0.43× plain) the whole approach is dead before training. Estimated cost ~$165 H100; never spent. (`per-position-heads.md`, `integration-plan.md`)
- **Cascade training's negative results are gold:** 3 separate "0% acceptance" failures — sibling/diversity heads, CE-only on cached (wrong-pass) hiddens, and fc+norm-only (no decoder layer). Hidden states MUST come from the exact serving checkpoint. (`CASCADE-MTP-TRAINING.md`)
- **150 tok/s single-stream on 27B/laptop is impossible** (needs ~2.4 TB/s vs ~900 GB/s silicon). Reachable only via 8B+spec (~150–180) or GH200/desktop. **150 aggregate** is reachable today via batching (~6–8 slots). None of this was actually executed — it's a plan. (`perf-150tps` docs 02/09/14)
- **Abliteration (Huihui uncensored) costs ~3%** (51.1 → 49.5 tok/s) — MTP head rides along intact, just slightly noisier confidence. (`HUIHUI_ABLITERATED.md`)
- **Modal MTP (skip-attention draft mode) is numerically broken on GPU:** FP32/CPU = 100% draft match, FP16/GPU = ~15%, BF16/GPU = ~50%. Same precision, different device → it's a CUDA kernel accumulation issue, not a design flaw. (`modal-mtp-precision-divergence.md`)

---

## Entries

### MLX adaptive MTP confidence-chain (the measured best result)
- **Status:** measured
- **What:** Recurrently chain the single Qwen3.5 MTP head + confidence gate + batch verify, on MLX/M4 Max. Plus a small ~0.8B companion draft in `stacked_v2`.
- **Mechanism:** Feed the MTP head's own output hidden back as the next step's `prev_hidden` (recurrent draft); stop chaining when top-1 prob drops below threshold; verify the chain in one batched main forward.
- **Result/Evidence:** **51.1 tok/s vanilla (1.73× over 29.5 stock)**, tokens/step 2.29, avg chain 1.27, 0 rollbacks; Huihui abliterated 49.5 tok/s. Earlier MLX `stacked_v2` cited at 51.1 spec vs 29.5 plain = 1.73×. (`qwen-inference-lab/README.md`, `HUIHUI_ABLITERATED.md`)
- **Source:** `qwen-inference-lab/README.md`, `qwen-ops/research/findings/HUIHUI_ABLITERATED.md`, `inference-lab-benchmarks.md`.
- **Takeaway:** Single trained head + smart runtime chaining + companion draft beats anything kernel-level. **There are NO per-position trained heads in MLX** — the 1.68–1.73× is pure runtime strategy at zero training cost.

### MTP head discovery + reverse-engineering (Qwen3.5 ships a stripped NextN head)
- **Status:** measured (correctness) / implemented
- **What:** Qwen3.5-27B was trained with an MTP/NextN head (block 64) that both MLX `convert` and HF `transformers` silently drop on load; it survives in llama.cpp GGUF as 4 simplified tensors and in the original HF safetensors as the full 15.
- **Mechanism:** Architecture reverse-engineered from weight shapes: norm both inputs → concat `[embed, hidden]` → `fc` (10240→5120) → one full transformer layer (gated attn + MLP) → final norm → shared `lm_head`. **Critical bug:** concat order must be `[embed, hidden]` not `[hidden, embed]` (garbage logits otherwise; found by matching argmax to llama.cpp).
- **Result/Evidence:** ~3 ms/MTP forward vs ~34 ms main; **79% acceptance**; ~200–265 MB extra weights; no draft model needed. 15-tensor list confirmed intact in Huihui fp16 repo. (`TIMELINE.md` Phase 5, `HUIHUI_ABLITERATED.md`)
- **Source:** `qwen-ops/research/findings/TIMELINE.md`, `HUIHUI_ABLITERATED.md`, `qwen-inference-lab/benchmarks/extract_mtp_huihui.py`.
- **Takeaway:** Self-speculation has the highest potential acceptance (model predicts itself, perfect vocab match, ~zero extra VRAM) — but only wins if the draft pass is genuinely cheap relative to main. On MLX it is (3 vs 34 ms); on llama.cpp it isn't (see below).

### Split-recurrence rollback (zero-cost DeltaNet state rollback)
- **Status:** measured
- **What:** Roll back DeltaNet recurrent state on speculation rejection at O(1) cost, on hybrid attention+recurrent models, without checkpoint/redo.
- **Mechanism:** DeltaNet state `S_{t+1}=g·S_t+β·k(v−kᵀS_t)` is non-invertible (rank-1 perturbation can be singular). Instead: batch in/out projections at T=N (matmuls are sequence-agnostic), split *only* the recurrence into T=1 steps, save a reference to each immutable intermediate state (MLX arrays are immutable → free). On reject at position i, restore state ref i + trim KV — no redo.
- **Result/Evidence:** Checkpoint+redo = 36.9 tok/s (redo costs 34 ms × 21% reject ≈ 7–8.7 ms/step, ~26% of budget). **Split-recurrence = 42.7 tok/s (1.45×).** Overhead measured at +0.85 ms/step vs −8.7 ms redo saved. Ceiling analysis: NOT 2× — it's O(1)/token; at N=8 with 100% accept, theoretical 213 tok/s, real limit is draft accuracy at depth. (`recurrent-rollback/docs/TECHNIQUE.md`, `README.md`)
- **Source:** `recurrent-rollback/docs/TECHNIQUE.md`, `recurrent-rollback/README.md`, `TIMELINE.md` Phase 6.
- **Takeaway:** The standard "trim the KV cache" rollback assumption fails on hybrid/recurrent models; split-recurrence is the clean fix and generalizes (Mamba conv+ssm state, RWKV, Griffin, Jamba). Below ~26.5% acceptance, plain T=2 checkpoint/redo is actually cheaper.

### llama.cpp chained MTP "recipe" (1.99× over K=1, still 0.78× of plain)
- **Status:** measured (negative vs plain decode)
- **What:** Port of the MLX chain recipe to llama.cpp: two env vars `MTP_CHAIN_KMAX=2 MTP_CHAIN_THRESH=0.85` on the bug-fixed K=1 path.
- **Mechanism:** When top-1 conf ≥ 0.85, run MTP head once → d1+hidden, chain once more on its own hidden → d2, verify `[id_last,d1,d2]` in one main pass, commit up to 3 tokens.
- **Result/Evidence:** 5-prompt mean K=1 vanilla **7.02 → 13.98 tok/s = 1.99×**, output coherent — but **plain decode is 17.90 tok/s, so chained MTP = 0.78× of plain.** K=2 best (15.0), K=3 worse (12.8) — 3rd step's ~50% accept doesn't amortize rollback. Per-pass cost breakdown: ~3400 ms verify + ~720 ms draft + ~80 ms snapshot for a 64-tok run → 15.2 tok/s (matches observed). (`the-recipe.md`)
- **Source:** `qwen-ops/research/findings/the-recipe.md`, `qwen-mtp-research/README.md`.
- **Takeaway:** On hybrid DeltaNet llama.cpp the draft pass costs ~as much as a main pass; the gap to plain is **fixed per-pass host overhead** (graph rebuilt every MTP call at `mtp_graph_compute`, snapshot/restore, KV bookkeeping), not the algorithm. Tractable fixes identified: cache the MTP graph (−200–300 ms → ~16.5 tok/s), fuse an MTP branch into the main decode graph (−720 ms → ~19.8 tok/s, crosses plain). Neither implemented.

### The cache-bookkeeping bug (the bug that ate the session)
- **Status:** measured (root-caused & fixed)
- **What:** A one-line host-side bug in `mtp-speculative.cpp` made every speculative-decode measurement meaningless for most of a session.
- **Mechanism:** After a batched rollback re-decode, `id_last = corr` re-wrote `corr` into the cache a second time at the next position, shifting all subsequent tokens by one slot → "1. 2. 3. … 1000000" digit-loops. Six agents missed it hunting forward-pass numerical bugs; the fix was to read the re-decoded batch's tail logits and use argmax as `id_last`.
- **Result/Evidence:** Pre-fix "speedups" of 1.16×/1.72×/2.5× were all on degraded text that diverged within ~10 tokens. Post-fix honest numbers: plain 17.90, K=1 MTP 7.64 (0.43×). (`qwen-mtp-research/README.md`)
- **Source:** `qwen-mtp-research/README.md` (and `docs/the-bug.md`, referenced but not in this repo copy).
- **Takeaway:** (1) Validate output text against ground truth on *every* measurement — tok/s without a coherence check is noise. (2) "Mutual drift convergence": when drafter and target share an upstream bug, accept rates can paradoxically *climb* on garbage. (3) After fixing a measurement-affecting bug, re-run every experiment previously dismissed as ineffective — the winning recipe had been sitting in the codebase the whole time.

### Per-position MTP heads (DeepSeek-V3 style) — DESIGN ONLY
- **Status:** designed (with explicit kill gate; no GPU spent)
- **What:** Replace the single MTP head with N=4 independent heads, each predicting a fixed offset (+1..+4) from a shared main-model hidden state; verify all in one T=5 pass.
- **Mechanism:** Each head = one dense transformer block (same shape as `mtp.layers.0`), warm-started from the existing head + N(0,0.02) noise; shared embed/norm/lm_head; trained with summed per-head cross-entropy, teacher-forced, frozen main model. `train_per_position_heads.py` and `build_training_data.py` are both stamped **"DESIGN ONLY. Not executed."**
- **Result/Evidence:** **No measured data.** Projected (per design): cost model at M=56ms, H=12ms, p=0.7 → 26.6 tok/s (1.49×); optimistic p=0.8 → 32.3 (1.80×). Expected accept p₁≈0.78…p₄≈0.48. Training est: ~50 H100-h, ~$165 (data 24h + train 23h), ~800M params, 800M tokens. **Hard prerequisite (Phase 0):** measure `build_mtp_head` wall time; if `head_fwd ≈ main_fwd` (likely — K=1 already runs at 0.43× plain) the entire approach is dead regardless of accept rate. Success criterion: head_fwd ≤ 0.25×main (~14 ms). (`per-position-heads.md`, `train_per_position_heads.py`, `integration-plan.md`)
- **Source:** `qwen-ops/training/{train_per_position_heads.py,build_training_data.py}`, `research/designs/{per-position-heads.md,integration-plan.md}`, `qwen-mtp-research/README.md`.
- **Takeaway:** The bottleneck on this hybrid model is per-pass *overhead*, not head FLOPs — so more heads only help if the head graph can bypass the main model layers entirely. The design correctly gates all training spend behind a free read-only measurement. It was never run; treat every number here as aspiration.

### Cascade / depth-specific MTP heads — DESIGN ONLY (rich negative results)
- **Status:** designed + negative-result lessons from prior failed attempts
- **What:** Train a separate head per chain depth, each fine-tuned on the hidden states produced by the exact predecessor chain it follows at inference, with a CE + λ·MSE(hidden) loss to fight drift.
- **Mechanism:** `L = CE(token,target) + λ_h·MSE(output_hidden, ideal_hidden)`; the MSE term is what stops error compounding across depths. Hidden states collected from the **exact serving (W4A16) checkpoint**, not a separate bf16 load. Weight-swap per chain step via `copy_()` (CUDA-graph compatible, ~0.2 ms/swap on GH200).
- **Result/Evidence:** **No successful training run.** Problem statement: stock single head degrades 87%→68%→54%→39%→28%→21%→16% over 7 chained depths. Three documented **0%-acceptance failures**: (1) sibling/diversity heads diverged from target distribution; (2) CE-only trained on cached hiddens from a *different* forward pass → train/serve mismatch; (3) corrective fc+norm-only (skipped decoder layer) → 0% accuracy. Projected if done right: ~70–80%/depth, accepted tokens 3.1→5.2, ~40% throughput. (`CASCADE-MTP-TRAINING.md`)
- **Source:** `qwen-ops/research/designs/CASCADE-MTP-TRAINING.md`.
- **Takeaway:** The non-negotiables (all learned the hard way at 0% accept): hidden states from the *serving* checkpoint, full decoder layer in each head, MSE-on-hidden loss, matching dtype (bf16), and test after *each* depth — not all 7 then debug.

### Modal MTP (skip-attention draft mode) — design + GPU numerical failure
- **Status:** designed / measured-negative (GPU divergence)
- **What:** Run the same hybrid model in two modes: draft = skip all 16 full-attention layers (DeltaNet+MLP only, O(1), no KV), verify = all 64 layers; snapshot/restore DeltaNet state around the draft burst.
- **Mechanism:** DeltaNet's 48 recurrent layers carry context, so short drafts stay coherent without attention; only sync primitive is a ~77 MB/request state snapshot. Phases 1–2 partly implemented in a vLLM fork (`_skip_attention` flag, `set_draft_mode()`).
- **Result/Evidence:** **Architecturally correct but numerically broken on GPU.** FP32/CPU = 100% draft match (5/5), FP16/CPU = 100% (12/12), **FP16/GPU = ~15%, BF16/GPU = ~50%** — same precision, different device → CUDA kernel accumulation difference in `causal_conv1d`/`chunk_gated_delta_rule`, not a design flaw. Speed (GH200 BF16): full model 125 tok/s → +MTP5 **193 tok/s (1.88×)**; draft saves ~25% compute short-ctx, ~60% at 32K. (`modal-mtp-precision-divergence.md`, `modal-mtp-design.md`)
- **Source:** `qwen-ops/research/findings/modal-mtp-precision-divergence.md`, `research/designs/modal-mtp-design.md`, `validation/{validate_draft_accuracy.py,test_partial_skip.py}`.
- **Takeaway:** Skipping attention as a "free draft" is appealing and works on the recurrent backbone in principle, but FP16/BF16 GPU kernels diverge too early to draft usefully unless the kernel accumulation is matched (or FP32 SSM state cache is used). The `test_partial_skip.py` harness sweeps how many of the 16 attn layers can be skipped vs match rate.

### Recurrent drift refresh / predictive hidden / ensemble variants (qwen-mtp-research)
- **Status:** implemented, pre-fix measurements only (now invalid) — mostly negative
- **What:** Six runtime variants tried in the bug-afflicted llama.cpp session: adaptive chain, predictive-hidden extrapolation, periodic drift-refresh, perturbed-head ensemble, branching speculative tree, ensemble fast-path, rollback batching.
- **Mechanism:** e.g. drift-refresh = periodic T=1 plain decode to bound DeltaNet recurrent drift; ensemble fast-path = skip the 2nd forward on top-1 hits and accept recurrent contamination.
- **Result/Evidence:** All "wins" (drift-refresh 7%→75% accept, predictive-hidden +75pt on short prefixes, etc.) were measured **pre-bugfix on degraded text** → invalid. Ensemble fast-path **proven broken post-fix** on the hybrid model. `MTP_SKIP_ROLLBACK` experiment: skipping rollback re-decode caused visible output drift ("planet to the Sun and the Sun") AND flat throughput (contamination raised reject rate) → rejected dead end. (`qwen-mtp-research/README.md`, `the-recipe.md`)
- **Source:** `qwen-mtp-research/README.md`, `the-recipe.md`.
- **Takeaway:** On an irreversible-state hybrid model you cannot cut corners on rollback — contamination silently raises the future reject rate and cancels any savings. Also: `MTP_VERIFY_FORCE_AR` (in-graph AR loop to dodge chunking-vs-AR fp16 divergence) didn't move throughput — the chunking divergence was a red herring; the cache bug was the real cost.

### Kernel-fusion / micro-optimization campaign (V2–V7) — mostly dead ends
- **Status:** measured (negative / marginal)
- **What:** Multi-week MLX effort to fuse DeltaNet projections, custom Metal kernels, `mx.compile` whole layer stacks, GPU-resident AR loop, qmv_fast tuning, larger quant groups.
- **Mechanism:** fuse QKV/MLP matmuls, `fused_conv1d_silu` + `fused_gdn_step` kernels, monolithic single-`mx.compile` forward, etc.
- **Result/Evidence (measured tok/s vs 29.5 stock):** V5 monolithic compile **30.0 (+1.7%, +16 GB RAM)**; V6 custom Metal kernels **28.9 (−1.5%, broke mx.compile fusion)**; qmv_fast r=8 **28.3 (−4.2%, register pressure)**; group_size=128 **30.3 (+2.8% but 2.3× quant error)**; GPU-resident loop **~0%** (mx.compile is a dispatch scheduler, not a kernel fuser); CPU draft **3716 ms/tok** (no Metal); CoreML/ANE draft abandoned (coremltools broken on py3.14, DeltaNet ops unsupported). (`TIMELINE.md`, `inference-lab-benchmarks.md`)
- **Source:** `qwen-ops/research/findings/TIMELINE.md`, `qwen-inference-lab/README.md`, `kernels/fused_gdn.py`.
- **Takeaway:** Don't manually fuse what `mx.compile` already fuses (it broke the fusion graph). The GPU is bandwidth-bound at ~74–80% MBU; Apple's qmv_fast is already near-optimal. **Profile real GPU dispatches, not traced graph op counts** (the "930 kernels" were graph ops, not dispatches). The only fusion that paid: rms_norm-into-matmul = **2.0 ms** (256 barrier eliminations) because those barriers are in the matmul critical path; fusing GDN T=1 calls showed 0 ms (hidden behind matmul work). (`DISPATCH_BARRIER_PROFILING.md`)

### Bandwidth roofline & dispatch-barrier profiling (the physics)
- **Status:** measured
- **What:** Established why kernel tuning can't help — decode is memory-bandwidth bound, and the residual overhead is dispatch barriers, not compute.
- **Mechanism:** decode tok/s ≈ effective_BW ÷ bytes_read_per_token. M4 Max: 13.7 GB weights ÷ 546 GB/s = 25.1 ms theoretical (39.8 tok/s @ 100% MBU). Measured 33.8 ms = 74% MBU. Gap breakdown: matmul chain 22.4 ms, +8.6 ms norm dispatch barriers, +5.1 ms GDN/activations/reshapes. The 8.6 ms is 256 norm+matmul pairs × ~33 µs L2-coherency stall each.
- **Result/Evidence:** Individual matmuls hit only 40–43% of peak (short kernels can't saturate); pipelined chain hits ~80%. The unaccounted ~1.42 ms = MLX runtime scheduling for a 64-layer/640-node graph (~2.2 µs/node) — not eliminable without changing MLX. (`BANDWIDTH_ANALYSIS.md`, `DISPATCH_BARRIER_PROFILING.md`, `RESEARCH_FRONTIERS.md`)
- **Source:** `qwen-ops/research/findings/{BANDWIDTH_ANALYSIS.md, DISPATCH_BARRIER_PROFILING.md, RESEARCH_FRONTIERS.md}`.
- **Takeaway:** The ceiling on a 27B-4bit / 546 GB/s box is ~40 tok/s for any single forward; the only way up is more tokens per weight-read (speculation) or fewer bytes/token (smaller model / better entropy). This physics generalizes directly to the laptop 5090 story below.

### Entropy-coded weights — promising frontier, then debunked
- **Status:** measured-negative (on standard 4-bit)
- **What:** rANS-compress 4-bit weights losslessly (claimed ~1.1–1.5 bits real entropy) + fused decode+GEMV kernel; projected 80–90 tok/s.
- **Mechanism:** decompress weights into registers during the dot product, never materialize the matrix.
- **Result/Evidence:** **DEBUNKED empirically (2026-04-05):** measured on 1.4B actual Qwen3.5-27B-4bit values → Shannon entropy **3.72 bits (NOT 1.1)**, compression **1.08× (NOT 3.3×)**, savings 7%. Standard affine 4-bit quant produces a near-uniform bell-curve distribution; the 1.1-bit figure (ECQ/EntroLLM) was on a different codebook-clustered format. rANS on standard 4-bit not worth a custom kernel. (`RESEARCH_FRONTIERS.md`)
- **Source:** `qwen-ops/research/findings/RESEARCH_FRONTIERS.md`.
- **Takeaway:** Validate the entropy claim on *your* actual quantized values before building a decode kernel — external "3.3× lossless" numbers were measured on an incompatible quantization format. Real entropy gains require replacing the whole quantizer (a different project).

### MTP head on ANE (Apple Neural Engine) — confirmed, niche win
- **Status:** measured
- **What:** Run the MTP head on the ANE (separate memory bus) so drafting steals zero GPU bandwidth.
- **Mechanism:** CoreML-convert the 424.7M-param head; ANE compute is trivial; weight load fits inside the 34 ms GPU forward window.
- **Result/Evidence:** CoreML conversion succeeded: 849.5 MB mlpackage, **2.24 ms median ANE latency**, exact output match with MLX, zero GPU bandwidth interference. Enables a voting scheme (two ANE MTP predictions ~4 ms free during GPU forward; skip the 38 ms verify when both agree, ~64% of the time). (`RESEARCH_FRONTIERS.md`)
- **Source:** `qwen-ops/research/findings/RESEARCH_FRONTIERS.md`.
- **Takeaway:** ANE offload makes the draft truly free of bandwidth contention — small alone but unblocks parallel n=2/n=3 MTP without the head becoming a bottleneck. (Note: the earlier CoreML *draft-model* attempt failed on py3.14 + DeltaNet ops; the *head* alone converts because it's pure attention+MLP.)

### perf-150tps: the 150 tok/s journey — TARGETS & PLANS, not results
- **Status:** designed / planned (mostly unexecuted) + one unverified measured claim
- **What:** 21-doc plan to take the flux.graphics llama.cpp backend (Qwen3.6-27B Q4_K_M) from a measured ~31 tok/s to 150 tok/s on an RTX 5090 Laptop (24 GB, WSL2).
- **Mechanism / what is actually measured vs aspirational:**
  - **MEASURED:** baseline **~31 tok/s** decode (256-tok run, `-ngl 99 -c 8192`), = ~496 GB/s effective = ~55% MBU of the laptop 5090's ~900 GB/s. (doc 01/02)
  - **MEASURED-NEGATIVE (physics):** 150 single-stream on 27B/laptop needs ~2.4 TB/s = 2.7× the silicon ceiling → **impossible**; tuning ceiling is ~37–40 tok/s. (doc 02)
  - **PLAN (unexecuted):** Phase 2 batching `--parallel 8 -cb` + q8_0 KV → projected ~150 *aggregate* at 6–8 slots (per-stream falls 31→~19). Phase 3 draft-model spec → ~70–90. Phase 4 8B+EAGLE → ~150–180 single-stream, or GH200 vLLM FP8+EAGLE → 200+. (docs 07/14/15/16/17/18/19)
  - **UNVERIFIED CLAIM:** doc 20 ERRATA says a **200 tok/s was measured on a 5090** and supersedes the ceiling claims — but lists 6 unknowns (which GPU, runtime, precision, spec method, accept rate, context) and **no reproducible config/log**. Treat as anecdote until reproduced.
  - The live Qwen3.6-27B is **head-less (VLM, no MTP head)**; the MTP head only exists in 3.5 and was not yet downloaded/converted on this box; the CUDA MTP binary did not build (patch-07 conflict). So MTP contributed **0 measured tok/s** in perf-150tps. (doc 04)
  - n-gram self-speculation: a `bench_ngram.py` + auto-reverting `deploy_ngram.sh` exist to A/B `--spec-type ngram-cache`, but no result is recorded in the docs.
- **Result/Evidence:** Only two hard numbers: **31 tok/s measured baseline** and the **unverified 200**. Everything between (40, 90, 150, 180) is a projection. **150 tok/s was never demonstrated on this hardware.** (`perf-150tps/00,01,02,04,14,15,16,20`)
- **Source:** `/home/moest/perf-150tps/*.md`, `bench_ngram.py`, `deploy_ngram.sh`.
- **Takeaway:** The honest framing the docs themselves adopt: *define the metric first.* 150 **aggregate** is reachable (batching, today, no new model/HW); 150 **single-stream** on the 27B laptop is physically impossible and requires an 8B tier or a GH200/desktop GPU. The "200 tok/s" needs a reproduction runbook before any plan is re-anchored to it.

### Stability: the OOM outage lesson (operational)
- **Status:** measured (incident)
- **What:** The live llama-server was OOM-killed (2026-05-25) because a 55 GB model download + CPU-torch build ran on the same box under host memory pressure.
- **Mechanism:** No resource isolation, no auto-restart. Kernel killed the service; it was never "downgraded," it died from starvation.
- **Result/Evidence:** Fix applied: llama-server as a systemd user service, `Restart=always RestartSec=3`, linger on (`~/.config/systemd/user/llama-server.service`). Standing rule: run all heavy convert/train/build jobs under `systemd-run --scope -p MemoryMax=8G -p MemorySwapMax=0 nice ionice`. (`perf-150tps/13`)
- **Source:** `/home/moest/perf-150tps/13-risk-register-and-stability.md`.
- **Takeaway:** Never run memory-heavy batch jobs unguarded on the box serving the live model; cap them in a cgroup so the *job* OOMs, not the server.

---

### Adjacent (vLLM domain — flagged for Agent B, captured here only for lineage)
- `research/designs/EAGLE-PR-DESCRIPTIONS.md` — 3 unreported vLLM v0.19.0 bug fixes for EAGLE/MTP tree attention on MRoPE models (Qwen3.5-MoE): `propose_tree` directly accesses `self.positions` (breaks `(3,N)` MRoPE shape), hardcoded tuple unpack, 1D position arithmetic. All have before/after repro+fix; relevant to *running* EAGLE/MTP speculation, not to training.
- `research/designs/MTP-TREE-CONFIG-PATH.md` — vLLM config-flow analysis: `speculative_token_tree` IS preserved through `method="mtp"` self-speculative path; the "Unsupported speculative method: 'mtp'" error only fires for standalone-draft + explicit mtp. Config-path correctness, not training.

### Stub / empty / duplicate flags
- `qwen-ops/training/*.py` and `qwen-mtp-research/scripts/*.py` are **byte-identical design-only stubs** (both print `[DESIGN-ONLY]` and exit; no training executed anywhere).
- `qwen-inference-lab/docs/{TIMELINE,BANDWIDTH_ANALYSIS,DISPATCH_BARRIER_PROFILING,HUIHUI_ABLITERATED,RESEARCH_FRONTIERS}.md` duplicate `qwen-ops/research/findings/`; `qwen-mtp-research/docs/{per-position-heads,the-recipe,tensor-layout,mlx-reference,integration-plan}.md` duplicate `qwen-ops/research/`. One body of work, re-packaged across repos.
- `qwen-mtp-research/README.md` references `docs/the-bug.md`, `docs/hybrid-deltanet-notes.md`, `docs/methodology.md`, `scripts/bench-honest.sh`, `compare-decode.py` — **not present** in this repo copy (only the duplicated design/finding `.md`s are).
