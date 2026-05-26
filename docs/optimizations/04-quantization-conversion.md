# Quantization & conversion

> Sources: `/home/moest/autoawq-qwen35/` (README.md, qwen3_5.py, inject_mtp_weights.py, *.patch) · `/home/moest/qwen-ops/quantization/autoawq-qwen35/` (identical copy, no README/.git) · `/home/moest/qwen-ops/llamacpp/tensor-mapping/` (README.md, 01/02 diffs) · `/home/moest/qwen-mtp-tensors/` (README.md, diffs/01-qwen35-tensor-load.diff, diffs/02-qwen35-graph-tensors.diff, docs/index.html) · `/home/moest/qwen-ops/research/benchmarks/autoawq-benchmarks.md` · `/home/moest/qwen-ops/research/findings/HUIHUI_ABLITERATED.md` · `/home/moest/qwen-ops/research/findings/tensor-layout.md`

The hard problem for Qwen3.5-27B is not the quantization arithmetic — it is keeping the **MTP (Multi-Token Prediction / NextN) head alive through every conversion and quant step**. Every default tool in the pipeline (AutoAWQ save, `mlx_lm.convert`, llama.cpp's `convert_hf_to_gguf.py`) **silently drops the MTP tensors**, producing a head-less artifact whose draft graph aborts. This section captures what survives, what breaks, and the measured accuracy/size/speed costs of each quant scheme. Key numbers are MEASURED on RTX 5090 (vLLM W4A16) and M4 Max (MLX 4-bit / GGUF Q4_K_M); a few sizing figures are design estimates and flagged as such.

## TL;DR — what we learned
- **GPTQ W4A16 beats AWQ W4A16 for MTP serving**: 151 vs 77 tok/s single-stream, MTP acceptance 51% vs 31% — Hessian-optimal rounding preserves the draft head better than AWQ's activation-aware scaling (autoawq-benchmarks.md).
- **Every default converter drops the MTP head silently**: AutoAWQ `save_quantized`, `mlx_lm.convert`, and stock `convert_hf_to_gguf.py` all discard the `mtp.*` tensors with no warning → head-less artifact → draft graph aborts.
- **The fix is to NOT quantize the head**: keep `mtp` (and `visual`) in `modules_to_not_convert`, then re-inject the fp16 MTP weights post-quant (`inject_mtp_weights.py`).
- **GGUF MTP survival needs 5 separate code fixes** across converter + constants + arch classifier + loader + hparam — a one-line `if name.startswith("mtp"): return` in the upstream converter is the original bug.
- **The real HF tensor names are `mtp.fc` / `mtp.norm` / `mtp.pre_fc_norm_embedding` / `mtp.pre_fc_norm_hidden`** — NOT the `eh_proj`/`shared_head.norm` names in the README tables (those are the GGUF/MLX-side names). The converter remap is the authoritative mapping.
- **MTP head is cheap to quantize**: ~210 MB per head at Q4_K_M (~0.56 B/param), ~+5.25% over a ~16 GB base; `llama-quantize` treats `blk.N.nextn.*` as ordinary block tensors, no special-casing.
- **GDN/DeltaNet layers break standard AWQ packing**: `in_proj_b`/`in_proj_a` have 48 out_features (not divisible by pack_num=8) → must be excluded from quantization; AWQ's `oc_batch_size` assertion also fails on non-256/64-aligned dims.
- **Abliteration preserves the MTP head intact** (all 15 tensors present); measured MTP-spec cost from abliteration is ~3% (51.1 → 49.5 tok/s, MLX), via slightly noisier draft confidence (avg chain 1.27 → 1.17).
- **`mtp_use_dedicated_embeddings: false`** in Qwen3.5-27B means the head shares the main `output.weight`/`lm_head`; loaders/converters that expect a dedicated `shared_head_head` tensor crash on a null pointer — must fall back to the main output weight.

## Entries

### AWQ W4A16 vs GPTQ W4A16 for MTP serving (measured)
- **Status:** measured
- **What:** Head-to-head of two 4-bit weight-only schemes on Qwen3.5-27B with MTP speculative decoding enabled.
- **Mechanism:** Both quantize to W4A16. AWQ uses activation-aware per-channel scaling; GPTQ uses Hessian-optimal (error-compensating) rounding. Tested under vLLM 0.19.0 with MTP=5.
- **Result/Evidence:** RTX 5090, vLLM 0.19.0, MTP=5 (autoawq-benchmarks.md / autoawq-qwen35/README.md):

  | Metric | GPTQ W4A16 | AWQ W4A16 |
  |---|---:|---:|
  | Single 256 tok | **151 tok/s** | 77 tok/s |
  | MTP acceptance | **51%** | 31% |
  | Batch=4 agg | **347 tok/s** | 313 tok/s |
  | Model size | 19.5 GB | 18.6 GB |

  GPTQ ~2x single-stream and ~20pp higher MTP acceptance. AWQ is marginally smaller (18.6 vs 19.5 GB) and closes the gap under batching (313 vs 347 agg).
- **Source:** `/home/moest/qwen-ops/research/benchmarks/autoawq-benchmarks.md`; `/home/moest/autoawq-qwen35/README.md` (Benchmarks table).
- **Takeaway:** For MTP-enabled serving, **use GPTQ** — its rounding preserves the draft head's confidence distribution, which directly drives acceptance rate. AWQ is competitive only for non-MTP / heavily-batched workloads where its slightly smaller footprint helps.

### AutoAWQ `qwen3_5` model support (hybrid GDN + full-attention + vision + MTP)
- **Status:** implemented (quantization runs; benchmarked via the AWQ row above)
- **What:** New `Qwen3_5AWQForCausalLM` class teaching AutoAWQ how to quantize Qwen3.5's hybrid architecture.
- **Mechanism:** Qwen3.5-27B interleaves full-attention layers (standard transformer, with a 2x-width gated q_proj) and linear-attention GDN/DeltaNet layers (conv1d + gated delta rule), plus a vision encoder and an MTP head. `get_layers_for_scaling` branches on `self_attn` vs `linear_attn`; QKV fusion is applied only to full-attention layers (GDN's conv1d + delta-rule structure can't be fused); GDN `out_proj` is skipped for scaling (output comes after the delta rule, no clean prev_op). `move_embed` aliases `model.model.rotary_emb` so the quantizer's hardcoded rotary path works on the nested `language_model` layout. Glue: `auto.py`/`__init__.py`/`base.py` patches register the arch and map it to `AutoModelForImageTextToText` with `use_cache` excluded.
- **Result/Evidence:** Produces a working AWQ W4A16 model (18.6 GB, numbers in the entry above). No standalone perplexity measured — design + the comparative throughput/acceptance numbers only.
- **Source:** `/home/moest/autoawq-qwen35/qwen3_5.py`, `base.py.patch`, `auto.py.patch`, `__init__.py.patch`, `README.md`.
- **Takeaway:** Hybrid (attention + linear-attention) models need per-layer-type scaling/fusion logic; you cannot apply one AWQ recipe across both. GDN layers are the awkward case — limited scaling, no fusion.

### GDN projection packing failure + `oc_batch_size` fallback
- **Status:** implemented (negative-result origin: default AWQ crashes on these layers)
- **What:** Two AWQ pitfalls specific to GDN/DeltaNet projections.
- **Mechanism:** (1) `in_proj_b`/`in_proj_a` (the GDN beta/alpha projections) have **48 out_features, not divisible by pack_num=8**, so AWQ's int4 packing fails — they are added to `modules_to_not_convert` and excluded from scaling. (2) AWQ computes `oc_batch_size = 256 if shape[0] % 256 == 0 else 64`; for small/odd dims (e.g. 48) even 64 doesn't divide, tripping `assert org_w_shape[0] % oc_batch_size == 0`. The quantizer patch adds a fallback: `if shape[0] % oc_batch_size != 0: oc_batch_size = shape[0]`.
- **Result/Evidence:** No measured accuracy delta — these tensors stay at full precision. Without the fixes, quantization aborts (assertion / pack failure). Design + crash-fix.
- **Source:** `/home/moest/autoawq-qwen35/quantizer.py.patch`, `qwen3_5.py` (`modules_to_not_convert`, GDN scaling branch).
- **Takeaway:** Quant tooling assumes power-of-two-friendly output dims; non-standard linear-attention projection widths (48) break int4 packing and batch-size asserts. Exclude them rather than fight the packer.

### MTP head dropped by AutoAWQ save → post-quant injection
- **Status:** implemented (negative-result origin: AWQ silently drops the head)
- **What:** AutoAWQ keeps MTP in `modules_to_not_convert`, but `save_quantized` then drops the unconverted MTP tensors from the output entirely — the saved model is head-less.
- **Mechanism:** `inject_mtp_weights.py` re-extracts every `^mtp.*` tensor from the original fp16 source, writes them to a dedicated `model_mtp.safetensors`, patches `model.safetensors.index.json` (`weight_map` + `total_size`), verifies byte-equality, and back-fills `mtp_num_hidden_layers` into `config.json` (handles nested `text_config`). The injected head stays at full precision (fp16/bf16).
- **Result/Evidence:** Restores MTP so vLLM speculative decoding works (this is what makes the AWQ-row acceptance of 31% measurable at all). MTP head size measured in the MLX path: ~265 MB extracted (HUIHUI doc). Mechanism is verified by byte-equality asserts in the script.
- **Source:** `/home/moest/autoawq-qwen35/inject_mtp_weights.py`, `README.md` (line 16: "AWQ drops MTP during save").
- **Takeaway:** "Keep at full precision" (`modules_to_not_convert`) is not the same as "kept in the file". With AWQ you must re-inject the head after quantization or the GGUF/safetensors is head-less and the draft graph aborts.

### `mlx_lm.convert` silently drops MTP head → separate extraction
- **Status:** measured (the drop is observed; the workaround is implemented + benchmarked)
- **What:** Stock `mlx_lm.convert --q-bits 4` discards the 15 MTP tensors during its load-and-resave.
- **Mechanism:** The MLX Python model class has no `mtp` field, so unknown safetensors keys are discarded without warning during load. Workaround (`extract_mtp_huihui.py`, referenced): load the 4 fp16 shards holding MTP tensors via `mx.load` (native bf16), apply the `+1.0` norm-shift convention, quantize 2D weight matrices to 4-bit (group_size=64), keep small tensors as bf16; output a 265 MB standalone safetensors, symlinked so existing code picks it up.
- **Result/Evidence:** fp16 source ~52 GB (11 shards) → MLX 4-bit base ~14 GB; extracted MTP head = **265 MB**. End-to-end MTP-spec throughput on M4 Max: vanilla 51.1 tok/s, abliterated 49.5 tok/s (HUIHUI doc).
- **Source:** `/home/moest/qwen-ops/research/findings/HUIHUI_ABLITERATED.md` (Workflow steps 2–4).
- **Takeaway:** MLX has the same head-less failure mode as AWQ and llama.cpp — the head must be extracted and quantized as a separate artifact. group_size=64 4-bit on the 2D matrices, bf16 on norms.

### HF → GGUF MTP tensor mapping + 5-fix converter survival
- **Status:** implemented (head loads and runs end-to-end; spec rollback noted as a separate open issue)
- **What:** Teaching llama.cpp's `convert_hf_to_gguf.py` + loader + arch classifier to preserve the MTP head instead of stripping it.
- **Mechanism (the 5 fixes, from commit `53075d24c`):**
  1. **Converter** — replace the `if name.startswith("mtp"): return` strip with a remap. The real HF names map as: `mtp.layers.0.*` → `model.layers.64.*`; `mtp.fc` → `eh_proj`; `mtp.pre_fc_norm_embedding` → `enorm`; `mtp.pre_fc_norm_hidden` → `hnorm`; `mtp.norm` → `shared_head.norm`. (NOTE: the README "HuggingFace tensor names" table uses idealized names `model.mtp.eh_proj` / `model.mtp.shared_head.norm` — the converter remap above is the authoritative HF→GGUF mapping.)
  2. **Block count** — `Qwen3NextModel.__init__` bumps `block_count += mtp_num_hidden_layers` and rebuilds `tensor_map`, gated on `n_mtp > 0` so the 80B-A3B MoE path is untouched; otherwise the remapped tensors target an out-of-range bid and are rejected.
  3. **`gguf-py/constants.py` + `src/llama-arch.cpp`** — add `FFN_NORM` and the six `NEXTN_*` entries to the QWEN35 tensor list, and **reclassify `NEXTN_*` from `LAYER_OUTPUT` to `LAYER_REPEATING`** (the GGUF name is `blk.<i>.nextn.*` — per-layer, not a global output tensor; misclassification trips the layer-index sanity check in `create_tensor`).
  4. **Loader (`src/llama-model.cpp`)** — read `LLM_KV_NEXTN_PREDICT_LAYERS`; ensure the MTP layer at index `n_base` is never marked recurrent (MTP is always dense full-attention); map `(n_layer - nextn_predict_layers) == 64` → `LLM_TYPE_27B`; allocate `nextn.{eh_proj,enorm,hnorm,shared_head_norm}` (required) and `{embed_tokens,shared_head_head}` (optional). **Load `post_attention_layernorm` from the `FFN_NORM` slot, not `ATTN_POST_NORM`** — the Llama-family tensor_map emits it as `blk.N.ffn_norm.weight`; reading the wrong slot yields a null tensor + misleading "tensor not found".
  5. **Hparam** — store `nextn_predict_layers` in `llama_hparams`.
- **Result/Evidence:** Converted Qwen3.5-27B GGUF loads and the MTP head runs end-to-end. Decode (M4 Max, Q4_K_M): **plain baseline 17.90 tok/s**; K=1 MTP spec on this branch **7.64 tok/s (0.43x)** but output validates (qwen-mtp-tensors/docs/index.html). Known remaining issue: spec-decode rollback hits backend scheduling errors ("find_slot: non-consecutive token position") during verify — a separate subsystem, not a conversion bug.
- **Source:** `/home/moest/qwen-mtp-tensors/diffs/01-qwen35-tensor-load.diff` (commit message + 5 fixes), `README.md`; identical copy at `/home/moest/qwen-ops/llamacpp/tensor-mapping/01-qwen35-tensor-load.diff`.
- **Takeaway:** A head-bearing GGUF requires coordinated edits across **converter → constants → arch classifier → loader → hparam**. The two highest-value gotchas: (a) `NEXTN_*` must be `LAYER_REPEATING` not `LAYER_OUTPUT`; (b) `post_attention_layernorm` lives in the `FFN_NORM` slot for QWEN35.

### MTP head shapes & the `eh_proj` concat order
- **Status:** measured (shapes confirmed against real Huihui fp16 checkpoint)
- **What:** Exact tensor inventory of the Qwen3.5-27B MTP head and the critical `eh_proj` ordering.
- **Mechanism:** The head is one transformer block at layer 64. It RMS-norms the previous-layer hidden (`hnorm`) and the just-decoded token embedding (`enorm`), **concatenates embed-first then hidden** `[e; h]` → `[2*hidden]`, projects down through `eh_proj`/`fc` `[2*5120 → 5120]`, runs a gated self-attention block (q_proj is 2x width for gating, GQA k/v) + RoPE, a dense SiLU MLP, `shared_head_norm`, then the shared `lm_head`. Confirmed shapes (n_embd=5120, ffn=17408): `mtp.fc [5120,10240]`, `q_proj [12288,5120]`, `k/v_proj [1024,5120]`, `o_proj [5120,6144]`, `q/k_norm [256]`, `mlp.{gate,up,down} [17408,5120]`, norms `[5120]`. 15 tensors total.
- **Result/Evidence:** Shapes verified by listing the Huihui fp16 repo (HUIHUI_ABLITERATED.md). Concat order ("embed first, hidden second — matches the GGUF `eh_proj` name") is load-bearing — getting it backwards silently corrupts drafts (graph diff `02-qwen35-graph-tensors.diff`).
- **Source:** `/home/moest/qwen-mtp-tensors/README.md` (mapping table), `/home/moest/qwen-mtp-tensors/diffs/02-qwen35-graph-tensors.diff` (build_mtp_head, "embed-first is the critical eh_proj order"), `/home/moest/qwen-ops/research/findings/HUIHUI_ABLITERATED.md` (real shapes), `/home/moest/qwen-ops/research/findings/tensor-layout.md`.
- **Takeaway:** The MTP head is a self-contained block + a single fusion projection (`eh_proj`/`fc`). The embed-then-hidden concat order and the GQA k/v widths are the two things a converter must get exactly right.

### `mtp_use_dedicated_embeddings: false` → share the main lm_head
- **Status:** implemented (negative-result origin: null-pointer crash)
- **What:** Qwen3.5-27B sets `mtp_use_dedicated_embeddings: false`, so the head's `shared_head` LM projection reuses the main model's `output.weight` (tied lm_head), not a dedicated tensor.
- **Mechanism:** The converter does NOT emit `shared_head_head`/`embed_tokens` for this model; the loader marks them `TENSOR_NOT_REQUIRED`, and the graph builder falls back to `model.output` (or `model.tok_embd` if tied) when `nextn.shared_head_head` is null. Initial loader code assumed a dedicated tensor and crashed on a null pointer.
- **Result/Evidence:** Crash-fix; no accuracy number. Confirmed by the optional `TENSOR_NOT_REQUIRED` allocations in the loader diff and the fallback in `build_mtp_head`.
- **Source:** `/home/moest/qwen-mtp-tensors/README.md` (Discoveries), `diffs/01-...diff` (loader), `diffs/02-...diff` (build_mtp_head fallback).
- **Takeaway:** Don't assume the MTP head owns its embedding/output weights — check `mtp_use_dedicated_embeddings` and fall back to the main tied `output.weight`, or you ship a head-bearing GGUF that still crashes.

### MTP head quantizes as ordinary block tensors (Q4_K_M sizing)
- **Status:** measured sizing / design (N=4 is a design estimate)
- **What:** Cost and handling of quantizing the MTP head(s) inside the GGUF pipeline.
- **Mechanism:** Because the converter remaps `mtp.*` into the standard `blk.N.nextn.*` namespace, `llama-quantize` treats them as ordinary per-block tensors — they get the same quant tier (Q4_K_M) as the main model with no special-casing, as long as `LLM_TENSOR_NEXTN_*` carry a quant tier (inherited from the existing MTP path).
- **Result/Evidence:** Per head @ Q4_K_M ≈ ~0.56 B/param: attn q/k/v/o ≈ 29 MB, ffn gate/up/down ≈ 150 MB, eh_proj ≈ 29 MB, norms < 1 MB → **~210 MB/head**. N=4 heads = **~840 MB**, ~+5.25% over a ~16 GB base (tensor-layout.md). The N=1 production head is ~210 MB. (N=4 is a design projection, not yet built; N=1 is what ships.)
- **Source:** `/home/moest/qwen-ops/research/findings/tensor-layout.md` (Storage estimate + Quantization sections).
- **Takeaway:** Once the head is in the `blk.N.nextn.*` namespace, quantization is free — no separate quant path needed, and at Q4_K_M the head is a ~5% size tax. The whole game is namespace placement during conversion.

### Abliteration cost on MTP speculative decoding
- **Status:** measured
- **What:** Quantify the throughput cost of running an uncensored (refusal-direction abliterated) Qwen3.5-27B through the MTP-spec stack vs the vanilla model.
- **Mechanism:** Same MLX 4-bit conversion + extracted MTP head + adaptive confidence chain (threshold=0.8, max_chain=2). Abliteration surgically edits the main model's refusal direction; the MTP subnetwork's own weights are unchanged but ride the shifted residual stream.
- **Result/Evidence:** M4 Max, MLX 0.31.1, mean of 3 runs (HUIHUI doc): vanilla **51.1 tok/s** (tokens/step 2.29, avg chain 1.27, 0 rollbacks) vs Huihui abliterated **49.5 tok/s** (2.17, 1.17, 1 rollback). ~3% cost. Mechanism: noisier draft confidence → more chains terminate after 1 draft instead of 2. (Separate ~2% from MLX version drift 52.0 → 51.1.)
- **Source:** `/home/moest/qwen-ops/research/findings/HUIHUI_ABLITERATED.md`.
- **Takeaway:** Abliteration preserves the MTP head's weights intact but costs ~3% of MTP-spec throughput via slightly degraded draft confidence; a lower acceptance threshold (0.7–0.75) would likely recover most of it (not yet measured).

## Notes on duplication / lineage
- `/home/moest/qwen-ops/quantization/autoawq-qwen35/` is a byte-identical copy of `/home/moest/autoawq-qwen35/` minus the README and `.git` (the standalone repo is the source of record).
- `/home/moest/qwen-ops/llamacpp/tensor-mapping/` and `/home/moest/qwen-mtp-tensors/` carry identical 01/02 diffs; the qwen-mtp-tensors repo adds `docs/index.html` (where the 17.90 / 7.64 tok/s numbers live) and an extended README. Both READMEs are identical.
- The converter diffs are extracted from infra commits `53075d24c` (load) and `83babcae7` (graph); applied at upstream llama.cpp commit `9c7911f4f`.
