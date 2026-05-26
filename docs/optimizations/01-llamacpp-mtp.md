# llama.cpp & MTP core

> Sources:
> - `/home/moest/qwen-mtp-llamacpp/` (README.md + patches/00..11 — infrastructure series)
> - `/home/moest/qwen-mtp-optimizations/` (README.md + patches/01..09 — optimization variants)
> - `/home/moest/qwen-ops/llamacpp/{infrastructure,optimizations}/*.patch` (byte-identical duplicates of the two repos above) + `/home/moest/qwen-ops/README.md`
> - `/home/moest/qwen-ops/research/findings/{the-recipe.md, TIMELINE.md, BANDWIDTH_ANALYSIS.md, DISPATCH_BARRIER_PROFILING.md, modal-mtp-precision-divergence.md}`
> - `/home/moest/qwen-ops/research/designs/{integration-plan.md, MTP-TREE-CONFIG-PATH.md}`
> - `/home/moest/llama.cpp-quivent` fork (git log; `docs/speculative.md`) — see note below

This domain covers porting Qwen3.5-27B's **MTP / NextN head** (Multi-Token Prediction, one transformer layer used as a self-speculative drafter) into llama.cpp on a hybrid **48× DeltaNet (recurrent) + 16× full-attention** architecture, and the speculative-decoding loop (draft-K → verify → accept/rollback) built around it. Headline learnings: (1) the whole spec path produced corrupt output for an entire session because of **one host-side cache-bookkeeping line** (`id_last = corr`); fixing it (patch 11) yielded a correct K=1 baseline of **7.64 tok/s** vs **17.90 tok/s** plain decode. (2) The "winning recipe" — **chained MTP + top-1 confidence gating** (`MTP_CHAIN_KMAX=2 MTP_CHAIN_THRESH=0.85`) — hits **13.98 tok/s (1.99× over K=1, 0.78× of plain decode)**, the closest any llama.cpp Qwen3.5-27B spec path has come. (3) Single-head MTP spec **does not beat plain decode on this model** in llama.cpp: the draft pass costs nearly a full forward, and DeltaNet's irreversible recurrent state forces expensive snapshot/restore that MLX/vLLM avoid.

> **Fork note (`llama.cpp-quivent`):** The 9 custom commits on its `mtp-build`/`socratic-kv-signals` branches are all *server-side KV/forward-pass signal extraction for the Socratic Tuner* (Agent E domain), not MTP. The base commit `9c7911f4 fix: V tensor extraction with transposed KV cache` is the parent the patch series applies against; that fix is for the signal-extraction server (V stats when `--flash-attn` off), also not MTP. `docs/speculative.md` is pure upstream (PRs #18471 self-speculative, #19253 ngram-map). **No MTP/NextN code is committed to the fork — the entire MTP body of work lives only as the patch series.** Upstream llama.cpp already ships generic self-speculative + ngram-map speculation.

## TL;DR — what we learned
- **One-line bug masked everything:** `id_last = corr` double-wrote the correction token into the KV cache after a rollback re-decode, corrupting every downstream position by one slot → digit-loop garbage within ~10 tokens of any rejection. Fix = read tail-logits argmax instead. (patch 11)
- **Post-fix honest numbers (Qwen3.5-27B Q4_K_M, M4 Max):** plain decode **17.90 tok/s**; K=1 MTP spec **7.64 tok/s (0.43×)**; chained K=2 + gate **13.98 tok/s (1.99× over K=1, 0.78× of plain)**.
- **The winning recipe is `MTP_CHAIN_KMAX=2 MTP_CHAIN_THRESH=0.85`** — chain the MTP head feeding its own `t_mtp_out_hidden` forward, gated on top-1 confidence ≥ 0.85. Peak 2.83× on a haiku prompt.
- **Qwen3.5 has ONE MTP head trained for +1 only.** Chaining it for K>1 is out-of-distribution: +1 ~80% accurate, +2 ~60%, +3 ~40%. K=2 is the local optimum; K=3's marginal accept doesn't pay back rollback cost.
- **DeltaNet recurrent state is irreversible** — no algebraic undo. Rejection requires snapshot/restore of conv/rnn state (KB/layer) plus attn-only KV trim. This snapshot/restore overhead is the dominant reason llama.cpp lags MLX (which slices immutable arrays for free) and vLLM.
- **CRITICAL correctness pitfall: MTP concat order must be `[embed, hidden]`** (embed first) to match the GGUF `eh_proj` weight layout. `[hidden, embed]` → garbage logits.
- **`[embed,hidden]` chunking-vs-AR numerical drift was a red herring** — verified chunking and the in-graph AR loop produce identical draft/target IDs (patch 09). The accept-rate collapse was the bookkeeping bug, not kernel numerics.
- **Memory-bandwidth ceiling (M4 Max):** 13.7 GB weights/token at 546 GB/s = 25.1 ms = **39.8 tok/s theoretical max** (~34.6 at 85% BW). Plain decode at 17.9 is well under ceiling, so **spec (more tokens/forward) is the right lever, not faster kernels.**
- **NEGATIVE — perturbed/stacked-noise ensembling the MTP head does nothing:** the head's argmax is structurally saturated/insensitive to input noise (accept count byte-identical at N=1,2,4,8). Costs extra passes for zero accept gain → strictly worse (5.4 tok/s @N=2 vs 7.8 vanilla). Optimal N=1. (patch 09)
- **NEGATIVE — `MTP_SKIP_ROLLBACK` / ensemble fast-path:** forcing recurrent position metadata forward instead of restoring leaves contamination → visible output drift AND flat throughput (higher reject rate cancels savings). Dead end on this hybrid model. (the-recipe.md; opt-patch 08)
- **Process lesson:** after fixing a measurement-affecting bug, **re-run every experiment previously dismissed as ineffective** — the winning recipe was already in the codebase, masked by the bug the whole time.

## Entries

### One-line rollback bookkeeping bug (the session's biggest win)
- **Status:** measured (fixed)
- **What:** A single host-side line corrupted all speculative output across every variant.
- **Mechanism:** After a batched rollback re-decode of `[id_last, drafts…, corr]`, `corr` was already written as the last cache slot, but the code then set `id_last = corr`. The next verify wrote `corr` a *second* time at `n_past+n_commit`, duplicating the token and shifting every later position by one slot → model sees garbage context, emits `1. 2. 3. … 1000000` digit loops within ~10 tokens of any rejection. Fix mirrors the accept-all branch: `id_last = argmax(tail_logits)`; `n_past` advances by exactly `n_commit`, no double-write.
- **Result/Evidence:** Post-fix K=1 spec output matches plain decode structurally on planets/photosynthesis/fibonacci/haiku/translate; K=1 spec **7.64 tok/s** vs plain **17.90 tok/s**. (`qwen-mtp-llamacpp/patches/11-fix-mtp-rollback-re-decode-bookkeeping*.patch`; `qwen-ops/research/findings/the-recipe.md`)
- **Source:** `qwen-mtp-llamacpp/patches/11-*.patch`; `qwen-ops/README.md` ("Critical Bug Found").
- **Takeaway:** Six agents missed it because they all hunted for *numerical* bugs in forward passes; it was plain host-side bookkeeping. After finding a measurement-corrupting bug, re-validate everything — the 1.99× recipe was sitting in the tree the whole time, dismissed as ineffective because it was measured on broken output.

### Chained MTP + top-1 confidence gate — THE WINNER (1.99×)
- **Status:** measured
- **What:** Recurrent-chain the single MTP head, gated by top-1 probability; `MTP_CHAIN_KMAX=2 MTP_CHAIN_THRESH=0.85`.
- **Mechanism:** Per cycle: run MTP head once `(prev_hidden=main_hidden, seed=id_last)` → `d1, h_mtp1`. If top-1 prob of `d1` ≥ thresh, **chain**: run same head again `(prev_hidden=h_mtp1, seed=d1)` → `d2` (the head's own output hidden `t_mtp_out_hidden` becomes the next input). Verify `[id_last,d1,d2]` in one main forward; if both accept, commit d1+d2+bonus tail-logits token = **3 tokens for 1 main forward**. Threading lives at `src/llama-context.cpp` (chain at ~4180, gate at ~4140); ported from MLX `stacked_v2.py`.
- **Result/Evidence:** 5-prompt mean **13.98 tok/s vs 7.02 K=1 vanilla = 1.99×**, 78% accept, coherent. Peak **2.83×** (haiku 4.6→13.0). Plain decode baseline 17.90 → chain reaches 0.78×. K-sweep: K=2/0.85 = 15.0 tok/s (sweet spot), K=3/0.85 = 12.8 (3rd step ~50% accept doesn't amortize), K=3/0.9 = 13.2. (`qwen-ops/research/findings/the-recipe.md`; `qwen-mtp-optimizations/README.md`)
- **Source:** `qwen-mtp-optimizations/patches/01-feat-mtp-adaptive-chain-via-top-1-probability-thre.patch`; `qwen-ops/research/findings/the-recipe.md`. Lineage: idea ported from MLX `stacked_v2.py` (Agent C domain).
- **Takeaway:** Confidence-gated chaining ("chain further when sure, stop when not") is the single biggest software lever on this model. Even chained, the single Qwen3.5 head only profitably reaches +2; the bonus verify token is what makes it 3-for-1.

### MTP/NextN head port: graph builder + loader + converter (infra patches 0001–03)
- **Status:** implemented (correct, measured end-to-end)
- **What:** Full HF→GGUF→loader→graph-builder port of the NextN head for both qwen3next and dense Qwen3.5.
- **Mechanism:** MTP head = one transformer layer: `h=hnorm(prev_hidden); e=enorm(tok_embed); h=eh_proj(concat([e,h]))` (**embed first**) `+ gated-attn(SDPA at pos 0, q/k norm, MRoPE via ggml_rope_multi with rope_sections) + dense SiLU MLP; logits=shared_head_head(shared_head_norm(h))`. New `LLM_GRAPH_TYPE_MTP` builds only the head over a 1-token ubatch with `prev_hidden` host-uploaded; main forward skipped so no main KV touched. Public C API: `llama_model_has_mtp_head()`, `llama_mtp_draft(ctx,last_token,n_draft,out_tokens,out_logits)`. Patch 03 fixes 5 separate infra gaps: converter strips MTP tensors (bump `block_count` by `mtp_num_hidden_layers`, rebuild tensor_map); loader doesn't read `nextn_predict_layers`; MTP layer wrongly marked recurrent (it's dense); tensor classifier put NEXTN_* in `LAYER_OUTPUT` not `LAYER_REPEATING`; `ATTN_POST_NORM` vs `FFN_NORM` mismatch (pre-existing upstream bug — QWEN35 loader never exercised against a real GGUF). Use `build_attn_inp_no_cache()`+`build_attn()` not manual K*Q/softmax (manual had ggml_repeat_4d shape bugs). Falls back to `model.output`/`tok_embd` when `shared_head_head` null (tied-embedding models like Qwen3.5-27B).
- **Result/Evidence:** Head runs end-to-end, produces plausible drafts; correctness verified by argmax-matching against MLX reference. No standalone tok/s for the head alone here; head forward ≈ ~3ms per pass per TIMELINE (MLX measurement). (`qwen-mtp-llamacpp/patches/0001,02,03`)
- **Source:** `qwen-mtp-llamacpp/patches/0001-base-…head-graph-builder-load*.patch`, `02-qwen35-add-MTP-draft-graph-path*.patch`, `03-fix-mtp-end-to-end-MTP-head-load-execute*.patch`.
- **Takeaway:** Reusable hard-won plumbing. The embed-first `eh_proj` concat order and the LAYER_REPEATING reclassification are the two non-obvious correctness traps; the loader/converter for NextN was simply never exercised upstream.

### DeltaNet recurrent-state snapshot/restore + attn-only KV trim (rollback primitives)
- **Status:** implemented (measured)
- **What:** The primitives needed to roll back a hybrid attn+recurrent model on draft rejection.
- **Mechanism:** `llama_memory_snapshot_recurrent/restore/release` copy only the small per-layer conv_state+rnn_state tensors (KB/layer) + cell metadata. Attention half handled separately: new `llama_memory_seq_rm_attn_only()` trims only attn KV without triggering `llama_memory_recurrent`'s partial-tail refusal. On rejection: restore recurrent → attn-only seq_rm → re-decode `[id_last, accepted_drafts, corr]`. Patch 06 isolates `mtp_graph_compute` in a private `ggml_backend_sched` to fix a cross-decode state leak (the " (copy)" mask-tensor scheduler bug diagnosed in patch 04, where `ggml_backend_sched_reset` didn't fully clean gallocr state across two graph_result instances sharing one sched).
- **Result/Evidence:** Eliminates the no-trim contamination that dropped sustained throughput from 1.44× to 0.81× at n=64. `MTP_FORCE_AR=1` (drafting off) → byte-identical to llama-simple: 18.3 vs 17.1 tok/s ("capital of France"), 18.2 vs 17.3 ("once upon a time"). (`qwen-mtp-llamacpp/patches/07,08`)
- **Source:** `qwen-mtp-llamacpp/patches/0000-base-…snapshot-restore*.patch`, `04`, `06`, `07-feat-mtp-v1-host-side-rollback*.patch`, `08-feat-mtp-AR-re-decode-path*.patch`.
- **Takeaway:** Irreversible recurrent state is *the* structural cost of spec decoding on hybrid models. MLX gets rollback for free (immutable array refs); llama.cpp must explicitly snapshot/restore, and that overhead is why it trails MLX/vLLM on the same algorithm.

### Single-head K-step chain limit (why Qwen3.5 caps at K=2)
- **Status:** measured (negative for K>2)
- **What:** Correctly chaining `prev_hidden` across K steps does not improve K>1 accept — the head is intrinsically +1 only.
- **Mechanism:** Patch 05 added `t_mtp_out_hidden` graph output and rewrote the K-loop to feed each step's own output hidden forward (Karpathy's original port `83babcae7` reused the stale `ctx->mtp_prev_hidden` for all K). After the fix, K>1 numbers were **identical** to pre-fix: the head is a single layer trained to predict exactly one token ahead, so chaining through its own output is out-of-distribution and degenerates regardless of correct threading.
- **Result/Evidence:** Single-iteration acceptance: K=1 → 100% (1/1), 25.5 tok/s, 1.43× vs llama-completion; K=2 → 50% (1/2), 19.2 tok/s; K=3 → 33% (1/3), 14.5 tok/s. (`qwen-mtp-llamacpp/patches/05`)
- **Source:** `qwen-mtp-llamacpp/patches/05-fix-mtp-correctly-chain-prev_hidden*.patch`.
- **Takeaway:** DeepSeek V3 ships K dedicated heads (one per k-step-ahead position) — that architecture would benefit from this chaining fix. A single trained head is correctly operated at K=1 (or K=2 with a confidence gate + bonus token, per the winning recipe). This motivates the per-position-heads training plan (Agent E).

### Batched rollback re-decode + AR vs chunking investigation
- **Status:** measured
- **What:** Replace N sequential T=1 re-decodes after rollback with one T=N batched decode; investigate chunking-vs-AR numerical drift.
- **Mechanism:** Patch 10 batches the post-rejection commit into a single T=N `llama_decode` (chunking path) instead of N T=1 calls; numerical divergence bounded by `n_commit` per rollback. Patch 09 added an in-graph AR loop (`MTP_VERIFY_FORCE_AR=1`, gated `n_seq_tokens≤16`) that loops `build_delta_net_autoregressive` per token while keeping input/output projections batched — to test whether chunking-vs-AR drift caused the accept collapse. Plus `MTP_DEBUG_CAPTURE=1` (hidden-state checksums), `MTP_DEBUG_VERIFY` (draft vs target argmax per step), `MTP_DEBUG_SLOT0`.
- **Result/Evidence:** Chunking and AR loop produce **identical** draft/target IDs on the test prompt for iters 1–3 → chunking-vs-AR numerics are **NOT** the root cause of accept collapse (that was the patch-11 bookkeeping bug). Patch 10: K=1 vanilla 5-prompt mean **3.68 tok/s** (up from ~2.0 estimated). (`qwen-mtp-llamacpp/patches/09,10`)
- **Source:** `qwen-mtp-llamacpp/patches/09-wip-mtp-in-graph-AR-loop*.patch`, `10-perf-mtp-batch-rollback-re-decode*.patch`, `qwen-mtp-optimizations/patches/02-diag-mtp-MTP_DEBUG_VERIFY*.patch`.
- **Takeaway:** The intuitive "kernel numerical divergence" culprit was a red herring; instrument and bisect the host-side bookkeeping. Batching the rollback re-decode is a real (if modest) win.

### Drift refresh `MTP_REFRESH_EVERY=N`
- **Status:** implemented (superseded post-fix)
- **What:** Every N committed tokens, skip MTP and do a plain T=1 decode of `id_last` to refresh the recurrent hidden and bound DeltaNet drift.
- **Mechanism:** The single-token decode traverses `build_delta_net_autoregressive` cleanly, resetting `mtp_prev_hidden` drift that compounded across verify iterations.
- **Result/Evidence:** Pre-fix showed a ~10× accept jump; **redundant post-fix** (the chain path already bounds drift via re-decode). No standalone post-fix tok/s. (`qwen-mtp-optimizations/README.md`)
- **Source:** `qwen-mtp-optimizations/patches/03-feat-mtp-MTP_REFRESH_EVERY*.patch`.
- **Takeaway:** Cleanest single-knob drift mitigation, works on any hybrid model, but its apparent win was an artifact of the masking bug.

### Predictive hidden draft `MTP_PREDICTIVE_ALPHA`
- **Status:** implemented (superseded)
- **What:** Predict the next-step `prev_hidden` instead of running the main model for it.
- **Mechanism:** `h_{t+k} ≈ h_main + alpha · Σ_{j<k} embed(draft_token_j)` — linear extrapolation from cached main hidden plus scaled embeddings of drafted tokens, replacing the (broken) MTP-output-hidden chaining for k≥1.
- **Result/Evidence:** Pre-fix, K=2 accept jumped 8→83% on short prefixes; **superseded by variant 01** (chained recipe) post-fix; no clean post-fix number. (`qwen-mtp-optimizations/README.md`)
- **Source:** `qwen-mtp-optimizations/patches/04-feat-mtp-predictive-hidden-draft*.patch`.
- **Takeaway:** Avoiding a main forward just to obtain a fresh hidden is the right instinct, but the chained `t_mtp_out_hidden` path won.

### Perturbed-head ensemble (top-K tree-fork) `MTP_ENSEMBLE_K`
- **Status:** implemented (needs post-fix re-validation)
- **What:** Emit top-N sibling candidates from ONE MTP forward, verify as a tree fork.
- **Mechanism:** Instead of chaining, take top-N argmax candidates for position t+1 from a single head pass. Verify batch: slot-0 logits predict the true next token; whichever sibling matches is accepted. Top-1 hit → 1 forward commits 2 tokens (d0 + slot-1 lookahead); alt/miss → snapshot-rollback + T=2 re-decode (2 forwards).
- **Result/Evidence:** Orthogonal to variant 01; "needs post-fix re-validation." (`qwen-mtp-optimizations/README.md`)
- **Source:** `qwen-mtp-optimizations/patches/05-feat-mtp-perturbed-head-ensemble*.patch`.
- **Takeaway:** Explores breadth (siblings) instead of depth (chain) for one head pass; unmeasured on the corrected baseline.

### Branching speculative tree `MTP_TREE_B` / `MTP_TREE_DEPTH`
- **Status:** implemented (output broken past ~3 tokens)
- **What:** Full B×D speculative tree with multi-sequence batched verify.
- **Mechanism:** Take top-B roots, chain each to depth D, fork seqs 1..B-1 from seq 0, build one multi-seq verify batch, find longest accepted prefix, restore recurrent state, re-decode committed prefix AR. **Key infra discovery:** hybrid recurrent memory needs `params.kv_unified=true` for cross-stream `seq_cp` with partial range; and each branch must get its **own** `id_last` slot (not a shared coupled slot) because `split_equal(sequential=true)` rejects tokens belonging to multiple sequences. Bump `n_parallel` to B before context creation. Batch layout `B*(1+D)` slots.
- **Result/Evidence:** B=2/D=1, B=2/D=2, B=3/D=2 all complete end-to-end, but **first ~1–3 tokens clean then DeltaNet state drifts → token repetition**. Same root as linear path's split-rec-v2 TODO: any multi-token verify batch on hybrid memory runs DeltaNet through chunking not AR, and forked seqs corrupt aliased recurrent cells (`seq_cp` is alias-only on recurrent state). (`qwen-mtp-optimizations/patches/06,07`)
- **Source:** `qwen-mtp-optimizations/patches/06-feat-mtp-tree-branching*.patch`, `07-fix-mtp-tree-bump-n_parallel-unified-KV*.patch`.
- **Takeaway:** The multi-seq batching infra (`kv_unified`, per-branch id_last, n_parallel) is correct and reusable, but tree spec is fundamentally blocked on hybrid models until DeltaNet recurrence runs AR (T=1 split) inside the verify graph — `seq_cp` cannot truly fork recurrent state.

### Ensemble fast-path skip second forward `MTP_ENSEMBLE_FAST` — NEGATIVE (broken)
- **Status:** negative-result
- **What:** On a top-1 ensemble hit, skip the snapshot/restore + T=2 commit re-decode.
- **Mechanism:** Trim attn KV at `[P+2, +inf)` and force the recurrent tail position back to P+1 via new `llama_memory_seq_force_recurrent_pos()` (overwrites `cells[seq].tail->pos` without touching hidden state), instead of a clean snapshot/restore. Leaves recurrent hidden contaminated by `d1..d_{K-1}`.
- **Result/Evidence:** Pre-fix it *looked* like a win: K=3 ensemble fast **8.50 tok/s (1.72× vs K=1 4.94)** vs slow 6.74. But **post-fix it breaks output** — recurrent contamination on this hybrid model → drift; the one variant with post-fix evidence, and it fails. (`qwen-mtp-optimizations/patches/08`; `qwen-mtp-optimizations/README.md`)
- **Source:** `qwen-mtp-optimizations/patches/08-perf-mtp-ensemble-happy-path-skip-second-forward*.patch`.
- **Takeaway:** You cannot skip the recurrent restore on a DeltaNet hybrid — forcing position metadata forward leaves state contamination that the head can't tolerate. The apparent 1.72× was on corrupt output. (Same conclusion as the `MTP_SKIP_ROLLBACK` experiment in the-recipe.md.)

### Stacked hidden-noise ensemble `MTP_STACK_N` — DECISIVELY NEGATIVE
- **Status:** negative-result
- **What:** Run the MTP head N times/step with Gaussian noise on `prev_hidden`, sum logits, argmax — hoping noisy logits average into a more reliable argmax.
- **Mechanism:** `MTP_STACK_N` passes (pass 0 noise-free), `MTP_STACK_NOISE`=σ (default 1e-3) added to `prev_hidden`, logits summed before argmax.
- **Result/Evidence:** **Doesn't work.** The head's argmax is structurally saturated — small perturbations don't move it at all (accept count byte-identical at N=1,2,4,8); large perturbations only shift within run-to-run noise. Bottleneck isn't noisy logits — the head's top-1 is *structurally* wrong ~90% of the time at K>1. Per-pass cost makes it strictly worse: **5.4 tok/s @N=2 vs 7.8 vanilla** (0.58×–0.69× range). Optimal N=1. (`qwen-mtp-optimizations/patches/09`; README)
- **Source:** `qwen-mtp-optimizations/patches/09-feat-mtp-stacked-hidden-noise-ensemble-NEGATIVE.patch`.
- **Takeaway:** Ensembling a single deterministic, saturated head doesn't decorrelate its errors — you can't fix a structurally-wrong predictor by jittering its inputs. Published as the implementation record so nobody retries it.

### Per-pass overhead breakdown + the path above plain decode (design)
- **Status:** designed (with measured cost decomposition)
- **What:** Where the 4200ms/64-token wall time goes, and the two levers to cross plain decode (17.9 tok/s).
- **Mechanism / Result:** For K=2, thresh=0.85, 78% accept, 8 rollbacks: 1 main verify ×34 ≈ 3400ms (~100ms avg, T=1..T=3 mix), 1 MTP draft ×24 ≈ 720ms (~30ms each *incl. graph-rebuild overhead*), snapshot/restore ×8 ≈ 80ms → ~4200ms → 15.2 tok/s (matches observed 14.8). Two identified wins: (1) **MTP graph is rebuilt every draft call** (`model.build_graph` + sched_reset + alloc, 24× over 64 tokens) though shapes are identical → cache the graph at init, only set inputs/dispatch → est. +200–300ms → ~16.5 tok/s. (2) **Fuse the MTP head into the main decode graph** (conditional `cparams.draft_mtp_inline` branch in `qwen35.cpp::build_graph`) so every main verify produces its own next draft for free → −720ms → **~19.8 tok/s (crosses plain decode)**. This is DeepSeek-V3-style architecture at inference time without training. (`qwen-ops/research/findings/the-recipe.md`)
- **Source:** `qwen-ops/research/findings/the-recipe.md` (§ per-pass costs, theoretical ceiling).
- **Takeaway:** The remaining llama.cpp gap vs MLX is *per-forward-pass fixed overhead* (graph alloc, snapshot/restore, KV bookkeeping), not algorithm. Graph caching + inline-MTP-in-main-graph are the highest-leverage, untried-in-llama.cpp moves.

### Memory-bandwidth ceiling (why spec is the only lever)
- **Status:** measured (MLX-side, but bounds llama.cpp too)
- **What:** Hard hardware ceiling for Qwen3.5-27B Q4 on M4 Max.
- **Mechanism:** 13.7 GB weights/token (12.2 GB 4-bit weights + 1.52 GB scales/biases at group_size=64, ~11% metadata tax) read at 546 GB/s peak → 25.1 ms = 39.8 tok/s theoretical; ~34.6 at 85% sustained BW. Individual matmuls hit 40–43% peak; pipelined ~439 GB/s (80%).
- **Result/Evidence:** Plain decode 17.9 tok/s (llama.cpp Q4_K_M) / 29.5 (MLX) sit under the ceiling. group_size=128 saves ~5.5% BW but 2.3× quant error — not worth it. (`qwen-ops/research/findings/BANDWIDTH_ANALYSIS.md`, `DISPATCH_BARRIER_PROFILING.md` — detailed kernel-fusion numbers are Agent C/MLX domain.)
- **Source:** `qwen-ops/research/findings/BANDWIDTH_ANALYSIS.md`.
- **Takeaway:** The model is memory-bandwidth-bound. You cannot beat 25.1 ms/token by making forward passes faster — you must verify more tokens per forward pass. Speculative decoding is the only structural lever; even 79% accept amortizes the 34ms cost over 1.79 tokens.

### MTP head architecture reverse-engineering (concat-order trap)
- **Status:** measured (correctness validated)
- **What:** Recovering the MTP head structure and the embed-first concat convention.
- **Mechanism:** Qwen3.5 was trained with MTP heads but converters silently strip them. llama.cpp's GGUF preserves 4 simplified NextN tensors; the head = norm both inputs → concat `[embed, hidden]` → `eh_proj` (fc) → one gated-attention + MLP transformer layer → norm → shared lm_head. Initial `[hidden, embed]` concat produced garbage; the fc weight was trained with embeddings in the first half.
- **Result/Evidence:** Concat order found by comparing argmax outputs to llama.cpp's MTP — swapping to `[embed, hidden]` made them match. MTP head overhead ~3ms/pass vs ~34ms main; 79% accept; ~200 MB extra weights; no separate draft model. (`qwen-ops/research/findings/TIMELINE.md` Phase 5)
- **Source:** `qwen-ops/research/findings/TIMELINE.md`; cross-referenced in infra patch 0001/02 commit messages.
- **Takeaway:** The `[embed, hidden]` order is the #1 correctness pitfall when porting NextN/MTP; it is baked into the trained `eh_proj` weight, not arbitrary.

### Hybrid precision/divergence: CPU vs GPU kernel behavior (cross-cutting)
- **Status:** measured (vLLM/CUDA-side; relevant as a cross-backend lesson)
- **What:** DeltaNet-only "draft mode" (skip all 16 attn layers) is exactly correct at FP32/CPU but diverges early on GPU.
- **Mechanism:** Same model, two modes — draft skips attention (identity), verify runs all 64 layers. At FP32 *and* FP16 on CPU: 100% draft/target match. On GPU FP16: ~15% match (diverges token 1–10); BF16: ~50%. Same precision, different device → it's a CUDA kernel numerical-behavior difference (`causal_conv1d`, `chunk_gated_delta_rule` accumulate differently when attn corrections are absent), not a design or precision bug.
- **Result/Evidence:** CPU FP32 5/5 = 100%; CPU FP16 12/12 = 100%; GPU FP16 ~15%; GPU BF16 ~50%. (`qwen-ops/research/findings/modal-mtp-precision-divergence.md`, from the `modal-mtp` repo — a vLLM/GH200 project, Agent B domain)
- **Source:** `qwen-ops/research/findings/modal-mtp-precision-divergence.md`.
- **Takeaway:** The hybrid architecture is provably correct at all precisions on CPU; GPU draft divergence is kernel-level and fixable by matching accumulation, or tolerable if accept rate stays high. Reinforces that the llama.cpp "chunking vs AR drift" worry was a red herring — the real issues were bookkeeping (llama.cpp) and CUDA accumulation (CUDA), not the architecture.

### Per-position-heads integration plan (design; Agent E owns training)
- **Status:** designed
- **What:** DeepSeek-V3-style K dedicated MTP heads (each trained for a specific k-step-ahead) to lift the K=1 single-head limit.
- **Mechanism:** 6 gated phases with spend gates. **Phase 0 (llama.cpp-relevant):** instrument `build_mtp_head` with `ggml_time_us()`; success criterion `head_fwd ≤ 0.25× main_fwd` (≤14ms vs 56ms baseline) — if `head_fwd ≈ main_fwd` the entire per-position approach is dead. `MTP_NUM_HEADS` env gates the path. Phase 5 correctness: `MTP_NUM_HEADS=4` greedy output must be byte-exact vs plain decode.
- **Result/Evidence:** No measured results — design only. Baseline cited: single-head K=1 = 7.64 tok/s; success criterion K=4 > 1.2× plain (21.5 tok/s), stretch ≥1.5× (26.9). Training cost ~50 H100-h / ~$165. (`qwen-ops/research/designs/integration-plan.md`)
- **Source:** `qwen-ops/research/designs/integration-plan.md` (training detail is Agent E's domain).
- **Takeaway:** The architectural fix for the single-head K=1 ceiling. Phase-0 cost gate is the cheap llama.cpp-side experiment that decides whether to spend any GPU money.
