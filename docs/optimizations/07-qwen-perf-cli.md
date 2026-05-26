# Lambda & inference perf tooling
> Sources: `~/lambda/cli/cmd/{optimize_qwen,perf,lithos,lithos_theory,lithos_optimize,lithos_gradient}.go`;
> `~/inference/cli/internal/calibrate/{calibrate,frequency,cat,acceptance,drafttokens}.go`,
> `~/inference/cli/internal/engine/engine.go`, `~/inference/cli/internal/monitor/collector.go`,
> `~/inference/cli/cmd/calibrate.go`, `~/inference/POSTMORTEM.md`.

Two Go CLIs, two very different hardware stories. **`lambda`** manages Lambda Labs **GH200** boxes: `optimize qwen` codifies the *proven optimal llama-server flag set* for Qwen3.6-27B + MTP spec decode and pushes/applies the qwen-ops patch series remotely; `perf` is a static reference scoreboard; `lithos` is a no-Python native CUDA inference engine for GH200 (roofline predictor + AI kernel-tuning loop). **`inference`** is a *CPU-only* "sovereign inference" CLI for **AMD EPYC** (zero GPU): it runs the draft model on a dedicated CPU CCD with L3 cache partitioning (CAT), per-CCD clock locking, and NUMA isolation, and auto-calibrates draft-token count `k`, acceptance `alpha`, CPU frequency, and CAT split. Its `POSTMORTEM.md` is the real payload — a measured account of why CCD-partitioned CPU spec decode stalled at ~5.4 tok/s vs a 73 tok/s target.

## TL;DR — what we learned
- **The "optimal GH200 llama-server flag set" is hard-coded:** `-ngl 99 -fa on -c 8192 -b 2048 -ub 2048 -t 34 --mlock --no-mmap -ctk q8_0 -ctv q4_0 --parallel 8 --cont-batching`; MTP spec decode adds `--spec-type draft-mtp --spec-draft-n-max 3`. That's what `optimize_qwen` actually tunes.
- **KV cache is asymmetrically quantized: keys at q8_0, values at q4_0** — values tolerate harsher quant, buying KV headroom for the `--parallel 8` concurrent slots.
- **GPU "frequency calibration" here is *CPU CCD* clock locking, not GPU SM/mem clocks.** The draft model runs on a pinned AMD CCD; the calibrator sweeps that CCD's cpufreq from base→boost in 200 MHz steps, measuring draft tok/s and stopping at thermal throttle (>90 °C). It reports an optimal MHz and a "knee point" (marginal gain <5%).
- **The frequency *trap* is the headline negative result:** the setup wizard once pinned verify CCDs to 1200 MHz (base) → **10× slower verify** until reset to 5 GHz. Under-clocking the verify cores is actively harmful; only down-clock idle CCDs for thermal headroom.
- **Optimal draft-token count is `k = round(-1/ln(alpha))`**, clamped [1,12], cross-checked against an empirical sweep (`k=1..12` / `4..20`). Sweep wins when they disagree (theory ignores draft/verify latency ratio).
- **Measured CPU spec decode: 90.5% acceptance (Llama-3.2-1B-Q8 draft + 70B-Q4 verify), yet only 5.4 tok/s best-case** — blocked by OpenMP, which ignores ggml's per-context thread affinity so draft+verify can't be pinned to separate cores in one process.
- **Memory bandwidth, not compute, is the stated #1 bottleneck** everywhere; the EPYC box hit only ~186 GB/s of 460.8 GB/s peak (~40%) under NPS1.
- **`lithos` (lambda's CUDA engine) is Qwen-relevant but ships no committed measured tok/s** — only a roofline predictor and an AI-driven `bench→profile→patch→rebuild→bench` loop. The separate **ARM64/assembly "Lithos" language** (the `lithos-bench`/`port-sixth` skills) is a *different project* and out of scope.

## Entries

### optimize qwen — proven GH200 llama-server flag set + MTP spec
- **Status:** implemented (flags are codified defaults; no tok/s logged in this file)
- **What:** One command that launches Qwen3.6-27B Q4_K_M on a remote GH200 with the team's known-good flags, optionally enabling MTP draft speculation.
- **Mechanism:** `qwBuildServeArgs` hard-codes `-ngl 99 -fa on -c 8192 -b 2048 -ub 2048 -t 34 --mlock --no-mmap -ctk q8_0 -ctv q4_0 --parallel 8 --cont-batching`. `--spec` appends `--spec-type draft-mtp --spec-draft-n-max 3` (default n=3, matching the library's "K=2–3 chain is the optimum" law). It SSHes in, kills the old server, launches under `nohup`, and polls `/v1/models` for up to 90 s for health.
- **Result/Evidence:** No measured tok/s in `optimize_qwen.go` — it is the *launcher* for numbers the scoreboard already records (vLLM/GH200 GPTQ MTP=5 ≈ 176 tok/s lives in the main README, not here). The tuned constants themselves are the artifact: full GPU offload, flash-attention on, asymmetric KV quant (K=q8_0 / V=q4_0), 34 threads, 8 parallel slots.
- **Source:** `~/lambda/cli/cmd/optimize_qwen.go` (`qwBuildServeArgs` ~L592; serve flags ~L1313).
- **Takeaway:** The real optimization output of this tool is the *flag set*, not a benchmark — asymmetric KV quant (V coarser than K) plus continuous batching with 8 slots is the GH200 Qwen serving recipe, and `--spec-draft-n-max 3` is the encoded MTP chain depth.

### optimize qwen — MTP / vLLM patch series management
- **Status:** implemented (plumbing)
- **What:** Sync + `git apply` the qwen-ops MTP patches onto a remote `~/llama.cpp` or `~/vllm` checkout, in sorted order, with a `--optimize` tier for performance patches after infrastructure patches.
- **Mechanism:** Reads `.patch`/`.diff` from `~/qwen-ops/llamacpp/{infrastructure,optimizations}` and `~/qwen-ops/vllm/{patches,optimizations}`, streams each over SSH, applies with `git apply` (falls back to `--3way`). This is the deploy arm for the head-bearing-GGUF / MTP work documented elsewhere in the library.
- **Result/Evidence:** No measured data — it applies the patches whose effects are measured in sections 01/02. Two-tier ordering (infra then optimizations) is the only design choice of note.
- **Source:** `~/lambda/cli/cmd/optimize_qwen.go` (`runMtpApplyRemote`, `runPatchesApplyRemote`).
- **Takeaway:** Infra-before-optimization patch ordering is enforced; the MTP head fixes are treated as "infrastructure" (must land first), perf kernels as optional second tier.

### optimize qwen mtp bench — GH200 bench flags
- **Status:** implemented (harness; numbers not stored)
- **What:** Runs `llama-bench`/`llama-cli` on the remote build.
- **Mechanism:** `llama-bench -m MODEL -ngl 99 -fa 1 -t 34`; CLI fallback adds `--mlock --no-mmap`. Same 34-thread / full-offload profile as serve.
- **Result/Evidence:** No measured data — emits live bench output, persists nothing.
- **Source:** `~/lambda/cli/cmd/optimize_qwen.go` (`runMtpBenchRemote` ~L497).
- **Takeaway:** `-t 34` (not all cores) is the recurring GH200 thread count across serve and bench — leaving headroom for the Grace CPU's other duties.

### lambda perf — static throughput reference scoreboard
- **Status:** reference data (curated estimates, not freshly measured in-repo)
- **What:** A `perf` command tree (`models`/`specdec`/`engines`/`quant`/`context`/`gpu`) printing curated throughput tables and tuning advice.
- **Mechanism:** Hard-coded tables. Spec-dec table (Llama-3.1-70B + 8B draft on 2×H100) recommends **5 draft tokens as the default** (1.70× speedup, 78% accept); 16+ tokens go net-negative (52% accept). GPU table lists **GH200: 4800 GB/s, 96 GB, 72 tok/s on 70B at TP=1** vs H100 SXM 3350 GB/s. Quant table: FP8 ≈99.5% quality / 1.26×, AWQ-4bit 1.53×, GGUF Q4_K_M 1.32×.
- **Result/Evidence:** These are reference estimates ("approximate", "Apr 2025 rates"), not the project's own MTP measurements — treat as orientation. The library's own measured scoreboard (README) supersedes these for Qwen.
- **Source:** `~/lambda/cli/cmd/perf.go`.
- **Takeaway:** Independent confirmation of two library laws — memory bandwidth is the #1 inference bottleneck, and draft-token count has a sweet spot (~5) past which verification cost dominates. Don't cite its Qwen-absent numbers as measured.

### inference — CPU-side CCD-partitioned speculative decode (the architecture)
- **Status:** measured (negative-leaning) — see POSTMORTEM
- **What:** Run the draft model on one pinned AMD CCD and the 70B verify on the rest, partitioning L3 cache (CAT), locking per-CCD clocks, isolating NUMA — *zero GPU*.
- **Mechanism:** Engine abstraction (`engine.go`) wraps llama.cpp/vLLM/SGLang/llamafile behind one interface with `SpecConfig` fields for `DraftCPUMask`/`VerifyCPUMask`/`DraftNUMANode`/CAT. A forked `speculative-parallel.cpp` runs draft+verify as a dual-thread pipeline (IDLE→DRAFT→VERIFY state machine) with `pthread_setaffinity_np` core pinning. Target was 70B-Q4 at 55–73 tok/s on EPYC 9575F (64c/8 CCD, 460.8 GB/s DDR5).
- **Result/Evidence:** **Model pair is correct: 90.5% acceptance** (Llama-3.2-1B-Q8 draft + 70B-Q4 verify) once threads aren't thrashing. But best measured **5.4 tok/s** (vs ~8 tok/s plain baseline). Sequential spec decode tops out at **5.09 tok/s (k=4, 66% accept)** — worse than baseline because cycle = draft+verify, never amortized. Theoretical ceiling *with proven sub-numbers* (draft 42 ms, verify 188 ms, 90.5% accept → 8.34 tokens/cycle) = **44 tok/s**; full 73 tok/s needs NPS4 + bandwidth fixes to halve verify from 188→97 ms.
- **Source:** `~/inference/POSTMORTEM.md`; `~/inference/cli/internal/engine/engine.go`.
- **Takeaway:** Acceptance was never the problem (90.5%); **parallelism was**. CPU spec decode only wins if draft and verify run *concurrently* on *isolated* cores — and on this stack that proved impossible in-process (next entry).

### inference — the OpenMP per-context affinity blocker (the core negative result)
- **Status:** negative-result (measured)
- **What:** Why CCD-partitioned spec decode couldn't reach its ceiling.
- **Mechanism:** llama.cpp built with `GGML_OPENMP=ON`; OpenMP's `#pragma omp parallel` ignores ggml's threadpool cpumask, so draft and verify *cannot* be pinned to different cores within one process. Building `GGML_OPENMP=OFF` makes ggml's native pthread pool honor affinity but it is **~240× slower for the small draft model** (42 ms → 19,053 ms per cycle — ggml pthreads lack OpenMP's barrier/sync primitives). Attaching a draft threadpool with OpenMP ON segfaults.
- **Result/Evidence:** Measured cycle times: unpinned draft (steals verify cores) 656 ms but 5.4 tok/s @ 90.5%; both-pinned OpenMP-OFF → draft 19,053 ms (0.25 tok/s); verify-only pinned → verify 5,178 ms. The two-process orchestrator (HTTP between draft and verify) is the proposed escape hatch but timed out loading 70B (>5 min) and was never validated.
- **Source:** `~/inference/POSTMORTEM.md` (Key Findings 2–4, Root Cause Gap 1).
- **Takeaway:** Per-context thread affinity is the missing primitive. Don't retry single-process CPU draft/verify pinning on an OpenMP llama.cpp build — either get `GGML_OPENMP_PER_CONTEXT` upstream or go two-process and solve the load-time/timeout problem first.

### inference calibrate frequency — per-CCD CPU clock sweep for draft tok/s
- **Status:** implemented (sweep harness); one decisive measured negative downstream
- **What:** Sweep the *draft CCD's* CPU clock and find the throughput-optimal frequency + knee point. (This is the repo's "frequency calibration" — CPU cpufreq, not GPU clocks.)
- **Mechanism:** Requires root + cpufreq access. Writes `scaling_max_freq`/`scaling_min_freq` (forced) for every core on the draft CCD, base→boost in **200 MHz steps**; after a 500 ms settle, measures draft tok/s via `taskset`-pinned `llama-cli` over 50 tokens; reads k10temp/zenpower; **aborts at >90 °C (throttle)**. Picks max-tok/s as optimal and the "knee" where marginal gain drops below 5%. Restores `schedutil` governor after.
- **Result/Evidence:** No clock→tok/s curve is committed. The decisive *measured* fact is the inverse: pinning the **verify** CCDs to 1200 MHz (base) caused **10× slower verify**; resetting to 5 GHz fixed it. CAT calibrator analogously reports a "min adequate" L3 size at >95% of peak draft tok/s, freeing the rest for verify.
- **Source:** `~/inference/cli/internal/calibrate/frequency.go`; trap in `POSTMORTEM.md` (Finding 5); `suggestFrequency` in `calibrate.go` recommends draft-CCD=max-boost, idle CCDs=base+200 for thermal headroom only.
- **Takeaway:** "GPU clock calibration" intuition transfers to CPU: lock the *active* (draft) cores at max boost; the only safe down-clocking is idle CCDs for thermal headroom — never the verify cores, where under-clocking is a 10× regression. The 200 MHz step + 5%-gain knee is a reusable sweep recipe; expect a knee well below max boost since spec decode is memory-bound, not clock-bound.

### inference calibrate cat — L3 cache-partition sweep for the draft model
- **Status:** implemented (sweep harness; no committed curve)
- **What:** Find the smallest L3 CAT partition the draft model needs, so the rest of L3 stays with verify (KV + weights).
- **Mechanism:** Via `resctrl` (root): create a partition, set a contiguous-bit CBM bitmask sized to N ways, assign draft cores, settle 200 ms, measure draft tok/s. Tests {16,24,32,40,48,full} MB on a 64 MB CCD (or {8..32} on 32 MB). Reports optimal size and **"min adequate" = smallest partition at ≥95% of peak draft tok/s**; remaining L3 = verify budget.
- **Result/Evidence:** No committed measurements. One hardware-correctness fix is logged: the CAT mask was hardcoded 32-way `0xffffffff`, but the 9575F has **16-way `0xffff`** — now read from hardware.
- **Source:** `~/inference/cli/internal/calibrate/cat.go`; POSTMORTEM (CLI fix #3).
- **Takeaway:** Give the draft model the *minimum* L3 it needs (95%-of-peak knee), not the maximum — every spared way is verify cache. Always read CAT geometry (ways) from hardware; hardcoded masks silently mis-partition.

### inference calibrate — optimal-k formula + alpha fit + effective-tok/s estimator
- **Status:** implemented (formula + sweep); fed by acceptance probe
- **What:** Compute the optimal draft-token count `k` from the measured acceptance rate, and estimate effective tok/s.
- **Mechanism:** `ComputeOptimalK(alpha) = round(-1/ln(alpha))`, clamped [1,12]. Acceptance is fit by least-squares over draft counts {4,8,12,16,20} against the model `R(N) = (1−alphaᴺ)/(N·(1−alpha))` (mean accept over N positions). Expected alpha priors: **0.85 for a 1B draft, 0.90 for 3B**. Both a theory `k` and an empirical sweep (`k=1..12` and `4..20` step 2) are computed; **sweep wins on disagreement** (theory ignores draft/verify latency ratio). Effective-tok/s estimate: `(E[accepted]+1) / ((draft_ms + ~50ms verify) / 1000)` with `E[accepted]=alpha(1−alphaᴺ)/(1−alpha)`.
- **Result/Evidence:** No committed sweep table; the formula and the alpha model are the artifact. Cross-checks against POSTMORTEM's measured 90.5% accept (alpha≈0.85→k≈6, but they ran k=16 chasing the 73 tok/s spec — over-chained for the latency profile, consistent with "sweep beats theory").
- **Source:** `~/inference/cli/internal/calibrate/{calibrate,acceptance,drafttokens}.go`, `~/inference/cli/cmd/calibrate.go`.
- **Takeaway:** `k = -1/ln(alpha)` is a good first guess but always sweep — the latency-aware optimum is usually lower than the acceptance-only optimum. A 1B/3B draft maps to alpha priors of 0.85/0.90.

### inference monitor — live spec-decode + EPYC efficiency dashboard
- **Status:** implemented (infra; surfaces optimization signals)
- **What:** TUI / JSON / Prometheus exporter for sovereign-inference health and throughput.
- **Mechanism:** Collector samples effective vs target tok/s + efficiency%, verify ms, draft tok/s, accept rate, **per-CCD clock MHz / L3 hit-rate / bandwidth / temp**, memory BW used vs peak, hugepages, SMI rate, and boolean tuning flags (`isolation_active`, `cat_active`, `nps4_active`, `smt_disabled`, `numa_balancing_off`).
- **Result/Evidence:** No stored numbers — it is the instrument that produced the POSTMORTEM measurements (per-CCD freq, L3 hit, mem BW%). The `nps4_active`/`mem_bw_*` fields directly track the two biggest open gaps (NPS4 not set; ~186/460.8 GB/s ≈ 40% bandwidth).
- **Source:** `~/inference/cli/internal/monitor/collector.go`.
- **Takeaway:** The right CPU-inference dashboard tracks per-CCD clock + L3 hit-rate + memory-BW-percent and the tuning-flag booleans, because those are exactly the levers (and the unrealized ones — NPS4, channel population) that gate throughput.

### lambda lithos — native CUDA inference engine for GH200 (no Python)
- **Status:** designed/implemented engine; **no committed measured tok/s**
- **What:** A 1 MB binary that mmaps `.lion` model files and dispatches CUDA graphs directly — no torch, no Python, no Docker — embedded in the lambda binary and pushed to GH200 boxes.
- **Mechanism:** `lithos theory` is a pure-math **roofline predictor** (GH200 = 4000 GB/s peak / 3500 achievable, 132 SMs, includes a `qwen3.6-27b` spec: 64 layers, d=5120, dFF=17408, vocab 248320); it estimates a bandwidth-bound theoretical tok/s, applies a fixed **~30% 5-kernel overhead** to get a practical ceiling, and flags every kernel as memory-bound for single-token Q4 decode. `lithos optimize` runs an autonomous **bench→nsys profile→Claude patches `lithos-infer.cu`→nvcc rebuild→re-bench, keep-or-revert** loop; `lithos gradient` treats tok/s as f(kernel params) and does finite-difference gradient ascent over tile/block knobs (`Q4MV_TILE_ROWS`, `ROWS_PER_BLOCK`, `BLOCK_256`).
- **Result/Evidence:** No measured tok/s committed in these files — `lithos theory` literally prints "Current actual: ??? tok/s (run 'lambda lithos bench')". The roofline numbers (4000/3500 GB/s, 30% overhead) are the only hard constants. This is a *tuning harness*, not a result.
- **Source:** `~/lambda/cli/cmd/{lithos,lithos_theory,lithos_optimize,lithos_gradient}.go`.
- **Takeaway:** In-scope for Qwen (it has a Qwen3.6-27B model spec and targets GH200 decode), but it contributes *method* not *numbers*: a roofline-first "is this kernel change even worth a rebuild?" predictor, plus an AI-driven kernel-tuning loop. Use the roofline gate before sweeping. **Not to be confused** with the separate ARM64/assembly "Lithos" language project (the `lithos-bench`/`port-sixth` skills) — that is unrelated and excluded.
