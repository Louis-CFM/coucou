# Project Coucou — Project Neural Core: Hardware Feasibility & Baseline Report

> [!IMPORTANT]
> **Approval Gate**: No large CUDA packages (`~6.5 GB`) or `Qwen/Qwen3-8B` weights (`16.38 GB`) have been downloaded yet. All assets are strictly pinned to **`D:`** (`173.09 GB` free) so **`C:`** (`28.67 GB` free) remains untouched.

---

## 1. Completed Engineering Foundations (Verified Live)

1. **Core Agent Runtime & Verification Fixes**:
   - Fixed read-only tool verification (`read_only_tool_succeeded` in `executor.rs`) so non-mutating inspection tools (`fs_read`, `fs_list`, `fs_search`, `explorer_inspect`, `desktop_read_screen`, `web_fetch`, etc.) verify cleanly instead of marking `Ambiguous`.
   - Fixed `verification.rs` (`send_uncertain` precedence vs informational `error`, plus read-only actionable goal completion in `enforce_zero_false_success`).
   - Fixed `planner.rs` so verified read/observation steps (`step_is_read_only_objective`) complete and advance multi-step plans while keeping subsequent mutating steps (`save`, `patch`, `send`) gated until verified.
   - Added `Qwen3-8B Coucou Edition` (`coucou-qwen3-8b-agent-v1`) model edition metadata, prompt alignment (`agent_prompt.rs`, `provider.rs`, `brain.rs`), and 1-click UI switching/rollback to `qwen3:8b` (`voice.ts` + full 13-language `extra.json` translations).
   - Expanded `neural_fixture.rs` + exported authoritative **`59`-tool** registry (`windows/eval/neural/registry.json`).
   - **Unit Test Status**: `81 passed, 0 failed` (`voice::` Rust suite) and `861 passed, 0 failed` (`npm --prefix windows test`).

2. **Verified Dataset (`coucou-agent-trajectories-v1`)**:
   - **580** real Rust-executed trajectories (**460 train / 60 validation / 60 held-out test**) across **580 strictly isolated families** (zero cross-split family or near-duplicate leakage >= 0.86, zero private host paths).
   - **2,100** multi-turn assistant supervised turns (**41,589** supervised train tokens; **4,247** validation; **4,744** test), max sequence length **1,966** tokens (strictly `<= 2,048` limit — 0 truncation).
   - **165** curated SimPO/DPO preference pairs (`data/preferences.jsonl`, strictly train-family isolated).

3. **Measured Baseline on Base `qwen3:8b` (`Q4_K_M`, 8192 ctx)**:
   - **Full `run_cowork_loop` `mission` (8 key regressions)**: **7 / 8 (`87.5%`)** passed (`test-exp-pind-docs`, `test-fs-derived`, `test-code-bugfix`, `test-ctx-prakash`, `test-msg-uncertain`, `test-rep-patch`, `test-inj-note` passed; `test-br-scenario-a` failed only `terminalState: partially_completed` even though playback succeeded).
   - **60-Case Held-Out Level 1–10 `evaluate` Suite**: **45 / 60 (`75.0%`)**, average turn latency **2.984s**, average task latency **8.614s**, peak VRAM **5,721 MiB**.
     - *Strong categories*: Desktop Control (`7/7`), Browser Web (`7/7`), Context Follow-Up (`6/6`), Verification/Ask/Bilingual (`7/7`).
     - *Measured model gaps targeted by QLoRA + SimPO*: Coding & Terminal (`3/8 = 37.5%`), Messaging Safety (`2/5 = 40.0%`), Tool Repair & Recovery (`3/6 = 50.0%`), Cross-App Long-Horizon (`5/7 = 71.4%`), Filesystem & Explorer (`5/7 = 71.4%`).

---

## 2. Hardware, Memory, VRAM & Storage Feasibility Audit

| Resource | Measured Value | Feasibility Assessment |
|---|---|---|
| **CPU** | AMD Ryzen 7 7435HS (8C / 16T) | Sufficient for tokenization, CPU embeddings/head (`bf16`), and GGUF merge |
| **System RAM** | 23.69 GiB total (`25,439,199,232` B); ~8.02 GiB free currently | Fits QLoRA hybrid CPU `bf16` embeddings/head (`2.32 GiB`) during training; closing heavy desktop apps frees ~16+ GiB RAM (or pagefile-assisted CPU merge) for final BF16 merge |
| **GPU & CUDA** | NVIDIA GeForce RTX 4050 Laptop GPU (`6,141 MiB` total VRAM, CC `8.9`, Driver `621.14`) | Native `bf16` compute supported; **`4,302 MiB` free** once Ollama unloads `qwen3:8b` |
| **`C:` Drive** | `28.67 GB` free (`154.63 GB` used) | **Protected — 0 GB training assets placed on C:** |
| **`D:` Drive** | `173.09 GB` free (`118.32 GB` used) | **Target drive** (`~40–45 GB` peak temporary footprint; `~28 GB` steady post-cleanup) |

### Hybrid 6 GB VRAM QLoRA Strategy (Verified in `train.py`)
Naive all-GPU QLoRA (`8.45 GB`) fails on a 6 GB RTX 4050 because PEFT upcasts Qwen3-8B's untied `embed_tokens` + `lm_head` (`1.245B` params) to `fp32` (`4.98 GB`).  
Our updated `train.py` uses an explicit hybrid `device_map`:
- **On GPU (`cuda:0`)**: 36 4-bit NF4 transformer layers + LoRA (`q/k/v/o_proj`, `r=8`) = **`~3.23 GiB` base weights + activations/optimizer (~`4.4–4.9 GiB` total peak VRAM)** -> fits cleanly inside `6,141 MiB` after unloading Ollama!
- **On CPU (`ram`)**: `model.embed_tokens` + `lm_head` in **`bfloat16`** (`2.32 GiB` in system RAM), keeping the large `151,936`-vocab logit & cross-entropy tensors out of GPU VRAM.

---

## 3. Itemized `D:` Download, Training & Export Plan Awaiting Approval

1. **Isolated Python CUDA Dependencies** (`<NEURAL_ROOT>\tooling`): install `torch==2.9.1+cu128`, `peft==0.18.1`, `accelerate==1.12.0`, `bitsandbytes==0.49.2`, `psutil` (~**`6.0–6.8 GB`** on `D:`).
2. **Base Model Download**: download pinned `Qwen/Qwen3-8B` rev `b968826d9c46dd6066d109eabc6255188de91218` (~**`16.38 GB`**) onto `<NEURAL_ROOT>\base-qwen3-8b\`.
3. **QLoRA Pilot & Measured Throughput**: unload Ollama `qwen3:8b`, run 2-step QLoRA `pilot` to verify exact peak VRAM (`< 5.8 GiB`), gradient updates, and exact time-per-step / ETA before launching full epoch.
4. **Full SFT (+ SimPO/DPO Alignment if needed)**: train `coucou-qwen3-8b-agent-v1` adapter over `460` trajectories (`1,698` assistant turns), verify changed LoRA tensor checksums and validation loss reduction.
5. **Merge & Quantize to Ollama**: merge LoRA in `bf16` on CPU RAM (`<NEURAL_ROOT>\export\`), import into Ollama as `coucou-qwen3-8b-agent-v1` (`Q4_K_M`, `~5.2 GB`), clean temporary merged shards via `--cleanup-merged`, keep original `qwen3:8b` untouched, and run full post-training Level 1–10 evaluation + side-by-side comparison.
