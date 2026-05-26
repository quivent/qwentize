# vLLM speculative decoding / MTP

> Sources: `/home/moest/qwen-ops/vllm/` (optimizations/, microgreens/, patches/, scripts/); `/home/moest/vllm-qwen-speculative-decode/` (same core files + docs/, plv_full_attn_results.json, probes/results.json); `/home/moest/vllm-qwen-patches/` (patches + docs/03-WHAT-WE-TRIED.md); `/home/moest/modal-mtp/` (README.md, docs/design.md, validate_extended.py, test_partial_skip.py).

This section covers the vLLM-side work on Qwen3.5-27B MTP (NextN / "MultiTokenPredictor") speculative decoding on a GH200 (96GB HBM3e, ~900 GB/s). The serving model is the W4A16 GPTQ quant; the MTP head is a single Qwen decoder layer chained `num_speculative_tokens` times. The central problem driving every experiment: the stock MTP head was trained for 1-step prediction, so per-position acceptance decays monotonically (~87% → 16% over 7 steps), and most variants here try to either (a) stop drafting low-value tail positions, (b) make deeper positions more accurate, or (c) verify cheaper. **The deployed, measured winner is plain MTP=5 (not the fancier proposers).**

Note on repo lineage: `qwen-ops/vllm` is the consolidated copy; its `optimizations/*.py` and `microgreens/*.py` are byte-identical to the originals in `vllm-qwen-speculative-decode`. `qwen-ops/vllm/patches/` mirrors `vllm-qwen-patches/`. Numbers below are cited to wherever the measured data actually lives.

## TL;DR — what we learned
- **MTP=5 + interactivity scheduling is the deployed config and the real winner: 149 tok/s single-stream, 410 tok/s batch-4, ~50% MTP acceptance** (vllm-qwen-patches/docs/03-WHAT-WE-TRIED.md). Stock MTP=7 with no tuning was only ~132 tok/s / 43% accept. MTP=3 hit the highest accept (65%) but lower single-stream tok/s (131).
- **Acceptance is content-dominated, not config-dominated**: same model/config gives 236 tok/s on code, 188 mixed, 130 on prose (vllm-qwen-speculative-decode/README.md). Content type is the dominant variable in MTP acceptance.
- **Chain length is the key lever — fewer steps = higher per-step accept**: MTP=3 → 65%, MTP=5 → 50%, MTP=7 → 43% (WHAT-WE-TRIED.md benchmark table). This is the empirical basis for the adaptive-chain idea.
- **Adaptive MTP (EMA-gated chain shortening) is designed + simulated, not measured in vLLM.** Simulation shows ~55% of draft forwards saved on low-acceptance workloads; no end-to-end vLLM tok/s number exists.
- **Partial-layer / early-exit verification is a measured NEGATIVE result**: on Qwen3.5's hybrid stack, intermediate layers are useless for verification until very late — layer 56 (87.5% depth) only 30% top-1 / 57% top-5, layer 60 (93.8%) 53% / 83%. "Run half the layers" is ruled out.
- **DeltaNet-only "Modal MTP" self-draft is a precision/kernel-fragile result**: 100% draft match at FP32-on-CPU, but only ~15% (FP16 GPU) / ~50% (BF16 GPU) on real GPU kernels. Same precision, different device → divergence is a CUDA-kernel artifact, not a design flaw. Never validated end-to-end in vLLM.
- **Sibling / cascade multi-head proposers: all measured training attempts to beat the stock head landed at 0% acceptance** for concrete reasons (wrong hidden-state source, dropped decoder layer, diversity-not-accuracy). Cascade-with-MSE-loss is the proposed fix but is unvalidated.
- **vLLM 0.19 tree attention + MTP is broken** (`propose_tree()` assumes Eagle-style model). This blocked every branching/tree variant; sequential sibling routing was written specifically to dodge the TREE_ATTN requirement.
- **INT8 embeddings + recurrent-rollback are the two "free-ish" infra wins**: INT8 embed gave +18% KV cache at zero throughput cost (deployed); O(1) GDN state rollback saves ~3.7ms per MTP rejection (patch tested, not integrated).

## Entries

### MTP=5 speculative decoding (deployed baseline)
- **Status:** measured / deployed
- **What:** Standard vLLM NextN/MTP spec decode with `num_speculative_tokens=5` plus "interactivity" scheduling, prefix caching, INT8 embeddings, thinking disabled, vision stripped.
- **Mechanism:** Single MTP head chained 5×, batched verify, rejection sampling. The stack of small wins (interactivity +28% batch-1, prefix cache free on repeats, INT8 embed +18% KV) compounds on top.
- **Result/Evidence:** 149 tok/s s256 / 410 tok/s batch-4 / 50% accept (vllm-qwen-patches/docs/03-WHAT-WE-TRIED.md benchmark table). With prefix+INT8 layered on: 140 tok/s / 453 batch-4 / 53%. Stock MTP=7 baseline = ~132/299/43%; MTP=3 = 131/418/65%. Content split (same config): code 236, mixed 188, prose 130 tok/s (vllm-qwen-speculative-decode/README.md).
- **Source:** vllm-qwen-patches/docs/03-WHAT-WE-TRIED.md; vllm-qwen-speculative-decode/README.md.
- **Takeaway:** The boring config won. K=5 is the sweet spot between per-step accept (decays with K) and tokens-per-verify (grows with K). Everything fancier below either didn't beat it or was never measured against it.

### Adaptive MTP — EMA-gated chain shortening + rollback
- **Status:** designed + simulated (no vLLM measurement)
- **What:** Drop-in `EagleProposer` subclass that shortens the draft chain per-step when tail positions stop paying for their forward-pass cost.
- **Mechanism:** Two mechanisms share an `AdaptiveMTPController`. (1) Per-position EMA of unconditional accept rate; stop extending at position K when EMA[K] < threshold (default 0.05, derived from MTP-head-cost ≈ 3% of a verify and a 0.03 break-even), with a suppression window (default 32) to prevent flapping and periodic re-probing (every 64). (2) Immediate rollback: if the last 3 steps all had 0 accepted at a tail position, shorten now. Feedback comes from vLLM's existing `SpecDecodingStats.num_accepted_tokens_per_pos` — zero extra instrumentation.
- **Result/Evidence:** No measured vLLM data. The built-in synthetic simulator (`simulate()`) on the assumed Qwen3.5 profile `[0.80,0.70,…,0.20]` reports "~55% of draft forward passes saved on low-acceptance workloads" (README.md claim). All tok/s figures in the module are from a hand-coded GH200 heuristic (`T_verify_ms=60`, `T_draft_ms=2`), explicitly a model, not a benchmark. The per-position decay profile itself is asserted/heuristic, not from a logged run.
- **Source:** qwen-ops/vllm/optimizations/adaptive_mtp.py; vllm-qwen-speculative-decode/README.md. Also wired as an env-gated in-tree variant via patches/eagle.patch (`MTP_CHAIN_KMAX`, `MTP_CHAIN_THRESH=0.85`) which adds confidence-gated chain extension directly inside `EagleProposer.propose()`.
- **Takeaway:** Sound idea, cleanly engineered to need zero vLLM internals changes, but its win exists only in simulation. The truncate-not-lengthen limitation (it can shorten but `num_draft_tokens` is fixed by the scheduler before propose) means real integration needs a model-runner hook that was never finished.

### Enhanced MTP proposer — DeltaNet hidden-state adjustment between chain steps
- **Status:** designed (FLOP-model analysis only)
- **What:** Wrap a proposer and inject DeltaNet "adjuster" layers between MTP chain steps to correct hidden-state drift so deeper positions (3–6) draft tokens closer to the full model.
- **Mechanism:** After each MTP step beyond `adjust_after` (default 1), run the hidden state through N DeltaNet layers pulled from the backbone before feeding it to the next step. Implemented by monkey-patching the draft model's `forward`.
- **Result/Evidence:** No measured data. `analyze_tradeoff()` uses an assumed current profile `[0.87,0.68,0.54,0.39,0.28,0.21,0.16]` and a "50% drift correction" guess; all "net throughput change" numbers are FLOP-ratio arithmetic, not benchmarks.
- **Source:** qwen-ops/vllm/optimizations/enhanced_mtp_proposer.py (+ deltanet_adjuster.py).
- **Takeaway:** Captures the right diagnosis (drift compounds across chain steps) but the cure was never trained or measured; superseded conceptually by the cascade-MTP training approach below.

### Sibling MTP heads (microgreens) — K parallel heads → tree drafting
- **Status:** implemented (drafting path) but BLOCKED at verify; diversity-trained heads = measured negative
- **What:** Clone the MTP head K times (fine-tuned for diversity), run all K per draft position to get K candidates → tree-structured verification.
- **Mechanism:** Each `SiblingHead` is pure-PyTorch implementing Qwen3.5's `chain_forward` (note: asymmetric head_dim — queries 512, kv 256). Heads share embed_tokens + lm_head (so K=3 adds only the per-head fc+decoder+norm ≈ 849 MB bf16 each, ~2.5 GB total). `build_sibling_tree()` produces a flat K-per-level tree for vLLM TREE_ATTN.
- **Result/Evidence:** Diversity-trained siblings: **0% acceptance — "pushed apart but not toward better predictions… diverged from target distribution"** (vllm-qwen-speculative-decode/docs/CASCADE-MTP-TRAINING.md). Tree verification itself is blocked: vLLM 0.19 `propose_tree()` crashes on MTP (`AttributeError: 'EagleProposer' has no attribute 'positions'`); the actual `SiblingMTPProposer.propose()` therefore returns only the base head-0 draft and just logs sibling diversity (it never feeds the tree to a verifier). Per-head size 849 MB bf16 from README table.
- **Source:** qwen-ops/vllm/microgreens/sibling_mtp_proposer.py, mtp_clone.py, mtp_diversity_train.py; eagle-tree-drafting.patch; CASCADE-MTP-TRAINING.md.
- **Takeaway:** Two independent walls: (1) optimizing heads for *diversity* moves them off the target distribution → 0% accept; (2) even if heads were good, vLLM 0.19 can't tree-verify MTP. Branching is dead until upstream fixes tree attention.

### Sibling sequential / native multi-head — weight-swap routing (TREE_ATTN-free)
- **Status:** implemented (mechanism), unmeasured
- **What:** Avoid tree attention entirely. Run K sibling heads sequentially (or swap K weight sets through the one compiled EagleProposer path) and route to the best head by tracked acceptance EMA.
- **Mechanism:** `SiblingSequentialProposer`: K heads each produce a full chain via cheap `chain_forward` (~2% verify each, no KV touch), submit the active head's chain through the standard propose path, compare per-head against accepted tokens, switch active head on EMA. `NativeMultiHeadProposer`: pre-fuses safetensors into vLLM's fused qkv_proj/gate_up_proj at load, then `copy_()`-swaps weights into the same CUDA-graphed tensor addresses (~1ms/head swap = 849MB at 900GB/s, negligible vs ~5ms verify).
- **Result/Evidence:** No measured acceptance/throughput data. Weight-swap cost (~1ms/head) and chain_forward cost (~2% verify) are stated estimates.
- **Source:** qwen-ops/vllm/optimizations/sibling_sequential.py, native_multi_head.py.
- **Takeaway:** Clever way to dodge the TREE_ATTN block and confirms in-place `copy_()` weight swap is CUDA-graph compatible (graphs capture pointers, not values) — but only as good as the heads it routes between, and those heads (above / cascade below) never reached non-zero accept.

### Cascade MTP — depth-specific heads with corrective MSE loss
- **Status:** designed; prior naive variants = measured 0% acceptance
- **What:** Train a separate MTP head per chain depth, each fine-tuned on the exact hidden states produced by the chain of predecessors it follows. Loss `= CE(token) + λ_h·MSE(output_hidden, ideal_full_model_hidden)`.
- **Mechanism:** The MSE term forces each head to reduce accumulated drift so the next head gets a clean input; without it heads optimize their own token but let hidden state degrade. Deployed via per-step weight swap (CUDA-graph-safe `copy_()`, ~0.2ms/swap).
- **Result/Evidence:** No positive measured result. Documented FAILURES (all 0%): diversity-trained siblings (off-distribution); CE-only cascade trained on cached hiddens from a *different* forward pass than serving (train/serve hidden mismatch); fc+norm-only head that dropped the decoder layer (decoder attn+MLP is essential). Expected-if-correct outcome (~70–80% per-position, +~40% throughput, accepted tokens 3.1→5.2) is a projection, not a measurement. Stated stock decay profile: 87→68→54→39→28→21→16%.
- **Source:** qwen-ops/vllm/optimizations/cascade_mtp_corrective.py; vllm-qwen-speculative-decode/docs/CASCADE-MTP-TRAINING.md.
- **Takeaway:** The 0% failures are the high-value lesson — five hard non-negotiables for MTP head training: (1) hidden states must come from the *serving* checkpoint, (2) keep the full decoder layer, (3) add hidden-state MSE not just token CE, (4) match serving dtype (bf16), (5) test after each depth, not after all 7.

### Partial-layer / early-exit verification (PLV)
- **Status:** measured NEGATIVE result
- **What:** Verify draft tokens by running only the first N of 64 layers, accept if early-exit argmax agrees, fall back to full model otherwise.
- **Mechanism:** Early-exit forward → final norm → lm_head → argmax vs draft. Needs `--enforce-eager` for the branch (CUDA graphs can't branch); a two-graph CPU-dispatch design exists to keep graph replay.
- **Result/Evidence:** Measured on Qwen3.5-27B (CPU bf16). Raw "run half the layers" is ruled out: layers 4–48 sit at ~10% p_agree (= random, 1/vocab noise); only layer 56 (87.5% depth) reaches 30% top-1 / 57% top-5 and layer 60 (93.8%) 53% / 83%. A 52M-param regression adapter (h_L→h_63) lifts layer-47 p_agree from 15.8%→36.8% but still nowhere near usable. `next_layer_input_layernorm` did not help. KL falls monotonically (6.7→3.0) even while argmax stays random. Full-attention boundaries are *not* better than DeltaNet layers in the first 75% of the stack.
- **Source:** qwen-ops/vllm/optimizations/partial_layer_verify.py; vllm-qwen-speculative-decode/docs/PLV-FULL-ATTN-BOUNDARIES.md; plv_full_attn_results.json; probes/results.json; docs/TWO-GRAPH-CUDA-DISPATCH.md (design for the branch dispatch, ~12.5% break-even hit rate).
- **Takeaway:** Qwen3.5's hybrid (3:1 DeltaNet:attention) does its decisive work in the last 16 layers; intermediate representations live in a different subspace, so aggressive early-exit verification is dead. At most, layer 56 could be a top-5 pre-filter. Two-graph CUDA dispatch is the right way to do the conditional *if* a viable exit layer existed — it doesn't here.

### Modal MTP — DeltaNet-only self-speculative draft (attention-skip)
- **Status:** measured, but result is precision/kernel-fragile; never wired into vLLM
- **What:** Use the same Qwen3.5 model in two modes — draft mode skips all 16 attention layers (identity pass-through; DeltaNet recurrence + MLPs only, O(1), no KV), verify mode runs all 64. No separate draft model, no extra weights.
- **Mechanism:** Verify → snapshot DeltaNet state (~77MB/request) → toggle `_skip_attention=True`, run K draft forwards with MTP head + confidence gate → restore state → batched verify. Saves the attention compute (~25% short-ctx, growing to ~60% at 32K because attention is O(N), DeltaNet O(1)).
- **Result/Evidence:** **Headline 100% draft match at 50 tokens was FP32-on-CPU.** On real GPU kernels it collapses: ~15% avg match at FP16, ~50% at BF16 (mixed: 4/8 prompts 100%, 4/8 diverge by token 1–10). Critically, CPU FP16 = 100% but GPU FP16 = ~15% — **same precision, different device** → the fused kernels (`causal_conv1d`, `chunk_gated_delta_rule`) produce different intermediates when attention corrections are absent. Proposed fix (BF16 compute + FP32 state via `--mamba-ssm-cache-dtype float32`, +150MB/request) is *untested in vLLM*. End-to-end vLLM throughput never measured; serving numbers in the README (176.6 tok/s W4A16, 1800+ at 32 concurrent) are plain MTP5, not Modal MTP. test_partial_skip.py explores keeping a subset of the 16 attention layers as a middle ground.
- **Source:** modal-mtp/README.md, docs/design.md, validate_extended.py, test_partial_skip.py; qwen-ops/vllm/optimizations/modal_mtp.py + patches (gdn-shadow-state, qwen3_5-shadow-state, qwen3_next).
- **Takeaway:** "The architecture IS the speculative schedule" is elegant and provably sound at FP32, but production runs on GPU kernels where DeltaNet-only diverges fast. The divergence is a kernel-numerics problem, not a representational one — but it was never resolved, and Modal MTP never reached an end-to-end vLLM benchmark. Treat the 100% headline with the FP32/CPU caveat.

### Recurrent-rollback — O(1) GDN state restoration on MTP rejection
- **Status:** implemented + unit-tested; NOT integrated
- **What:** During MTP verify, snapshot GDN (DeltaNet) recurrence + conv1d state after each speculative position; on rejection restore in O(1) (one copy/layer) instead of recomputing the forward.
- **Mechanism:** The GDN update `S_{t+1}=g·S_t+β·k(v−kᵀS_t)` is non-invertible (state-dependent retrieval term), so you must save snapshots to undo. Memory for 27B TP=1 MTP=5: ssm_state (48,128,128) fp32 ≈3.0MB/layer + conv ≈0.1MB → 48 layers × 6 positions × 3.1MB ≈ 893MB.
- **Result/Evidence:** Saves ~3.7ms per MTP rejection (WHAT-WE-TRIED.md). Patch written, all tests pass (test_recurrent_rollback.py), but not integrated into vLLM's spec-decode loop — needs deeper scheduler integration.
- **Source:** qwen-ops/vllm/patches/recurrent-rollback.patch; vllm-qwen-patches/test_recurrent_rollback.py, docs/03-WHAT-WE-TRIED.md.
- **Takeaway:** Real, bounded win (~3.7ms/rejection) for hybrid recurrent models, gated only on scheduler integration effort.

### vLLM patch set (what was actually changed)
- **Status:** implemented (apply/revert tooling)
- **What:** A managed patch bundle for vLLM 0.19.0 to make Qwen3.5 MTP variants runnable, with clean revert by re-extracting files from the pip wheel.
- **Mechanism / key patches:** `eagle.patch` — 5 fixes to `propose_tree()` for MTP + M-RoPE, plus env-gated adaptive chained MTP (`MTP_CHAIN_KMAX`/`MTP_CHAIN_THRESH`) inside `propose()`; `qwen3_next.patch` / `qwen3_5-shadow-state` / `gdn-shadow-state` — `_skip_attention` + draft-mode shadow state for Modal MTP; `speculative-dual-mode.patch` — guard `hf_config_override` for standalone draft; `speculative-mtp-tree-compat.patch` — CUDA-graph segfault fix for TREE_ATTN + spec decode; `recurrent-rollback.patch`; `int8-embedding.patch`; `eagle-tree-drafting.patch` (tuple-unpack fix, positions bug remains).
- **Result/Evidence:** No throughput numbers attached to the patch mechanics themselves; INT8 embedding measured at +18% KV cache, zero throughput penalty (WHAT-WE-TRIED.md, deployed).
- **Source:** qwen-ops/vllm/patches/apply.sh + *.patch; vllm-qwen-patches/.
- **Takeaway:** "all" only applies the two *safe* patches (eagle + qwen3_next); everything Modal-MTP-related is opt-in and experimental. Revert-from-wheel (not from .bak) is the discipline that kept a heavily-patched vLLM recoverable.

### Modal deployment / runtime (infra)
- **Status:** deployed serving config; environment learnings
- **What:** How the MTP setup was actually run/served.
- **Result/Evidence (measured serving):** GH200 480GB, vLLM 0.19.0, W4A16 abliterated GPTQ + MTP5 → **176.6 tok/s single, 1800+ tok/s at 32 concurrent**; BF16 = 125 tok/s single (modal-mtp/README.md). Infra negatives: FP8 KV cache BLOCKED on NixOS (flashinfer JIT compile fails); flashinfer attention backend CRASHES with GDN/DeltaNet layers; CPU embedding offload gave +41% KV but −53% batch-4 throughput (not deployed). GPTQ quant strips MTP weights → must clone sibling heads from the bf16 checkpoint. AWQ self-quant dropped MTP accept to 31% vs GPTQ's 51% (don't use AWQ for MTP).
- **Source:** modal-mtp/README.md; vllm-qwen-patches/docs/03-WHAT-WE-TRIED.md; vllm-qwen-speculative-decode/README.md (known issues).
- **Takeaway:** Serving wins were W4A16-GPTQ + MTP5 + concurrency; the experimental KV/attention-backend optimizations were mostly blocked by the platform (NixOS/flashinfer) or by DeltaNet incompatibility. Quantizer choice matters for MTP: GPTQ (Hessian-optimal rounding) preserves MTP-head correlations better than AWQ.
