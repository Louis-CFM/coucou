# Qwen3-8B Coucou Edition (`coucou-qwen3-8b-agent-v1`) — Step-by-Step Training, Export & Verification Runbook

This runbook lets you finish specializing `Qwen/Qwen3-8B` into **`coucou-qwen3-8b-agent-v1`**, export it to Ollama (`Q4_K_M`), benchmark it against the recorded `qwen3:8b` baseline, and verify live integration + rollback inside Coucou.

---

## Verified Local Setup & Saved Progress

Everything large stays on **`D:`** (`C:` must not receive caches, weights, or checkpoints):

| Component | Verified Location | Status |
|---|---|---|
| Isolated Python / CUDA venv | `<NEURAL_ROOT>\tooling\Scripts\python.exe` | Installed (`torch 2.9.1+cu128`, `transformers 4.57.6`, `peft 0.18.1`, `bitsandbytes 0.49.2`, `accelerate 1.12.0`) |
| Training Base Model | `<NEURAL_ROOT>\base-qwen3-8b` | `Qwen/Qwen3-8B` rev `b968826d9c46dd6066d109eabc6255188de91218` (all 5 shards SHA-256 verified, `16.38 GB`) |
| Saved Step-50 Checkpoint | `<NEURAL_ROOT>\runs\coucou-qwen3-sft-v1\checkpoint-50` | Steps `1–50` complete (`adapter_model.safetensors`, `loss=0.0723` at step 50; run stopped at step 56) |
| Verified SFT & DPO Dataset | `windows\eval\neural\data\` + `results\dataset.json` | `460` train (`1,698` targets), `60` val (`196` targets), `60` test (`206` targets), `165` SimPO pairs |
| Baseline Benchmarks | `windows\eval\neural\results\baseline-qwen3-8b\scores.json` & `baseline-qwen3-8b-mission\scores.json` | Base `qwen3:8b`: **`45/60` (`75.0%`)** held-out `test`, **`7/8` (`87.5%`)** live Rust `mission` |
| Original Ollama Model | `qwen3:8b` (`500a1f067a9f`, `5.2 GB`) | Preserved untouched for rollback |

---

## Pre-Flight Checklist Before Starting Training

1. **Free GPU VRAM**: Close heavy GPU apps (browsers with many tabs/video, games, local AI inference, Docker/WSL GUI workloads). `nvidia-smi` should show **`> 5,200 MiB` free VRAM** (`6,141 MiB` total on RTX 4050).
2. **Keep Ollama service installed & reachable**, and let `--unload-ollama` evict resident GGUF weights before PyTorch loads.
3. **Verify `D:` free space**: Keep at least **`45 GB` free on `D:`** (especially before Step 3 CPU `bf16` merge, which creates a temporary `~16 GB` merged directory deleted afterward by `--cleanup-merged`).
4. **Stay plugged into AC power** with Windows Sleep/Hibernate disabled during multi-hour training.

---

## Step 0 — Open PowerShell & Configure Session Environment

Open a new **PowerShell (`pwsh`)** terminal inside the Coucou repository root and run this block first in that session so all HuggingFace, PyTorch, and temp caches stay strictly on `D:`, dataset line endings match the validated LF SHA-256 checksums, and preflight passes:

```powershell
# First cd into your Coucou repository root if opened elsewhere, e.g.:
# Set-Location "<repo-root>"
Set-Location (git rev-parse --show-toplevel)

$root = if ($env:COUCOU_NEURAL_ROOT) { $env:COUCOU_NEURAL_ROOT } else { Join-Path (Split-Path -Parent (Split-Path -Parent (git rev-parse --show-toplevel))) "Coucou Neural Core" }
$py   = "$root\tooling\Scripts\python.exe"

$env:HF_HOME                 = "$root\cache\hf"
$env:HF_HUB_CACHE            = "$root\cache\hf\hub"
$env:HUGGINGFACE_HUB_CACHE   = "$root\cache\hf\hub"
$env:TORCH_HOME              = "$root\cache\torch"
$env:TMP                     = "$root\cache\tmp"
$env:TEMP                    = "$root\cache\tmp"
$env:PYTORCH_ALLOC_CONF      = "max_split_size_mb:128"
$env:PYTORCH_CUDA_ALLOC_CONF = ""
New-Item -ItemType Directory -Force $env:TMP | Out-Null

# Ensure LF line endings on dataset/lock files (Windows git core.autocrlf=true can check them out
# as CRLF, which breaks train.py's raw SHA-256 verification against results\dataset.json)
& $py -c @'
import hashlib, json, pathlib
for p in list(pathlib.Path("windows/eval/neural/data").glob("*")) + [
    pathlib.Path("windows/eval/neural/requirements.lock"),
    pathlib.Path("windows/eval/neural/results/dataset.json"),
]:
    raw = p.read_bytes()
    lf = raw.replace(b"\r\n", b"\n")
    if lf != raw:
        p.write_bytes(lf)
        print("Normalized LF:", p)
val = json.loads(pathlib.Path("windows/eval/neural/results/dataset.json").read_text(encoding="utf-8"))
for s in ("train", "validation", "test"):
    actual = hashlib.sha256((pathlib.Path("windows/eval/neural/data") / f"{s}.jsonl").read_bytes()).hexdigest()
    assert actual == val["splits"][s]["sha256"], f"{s} sha256 mismatch: {actual}"
print("Dataset SHA-256 verified OK.")
'@

# Quick preflight sanity check (ensures CUDA + free VRAM fit hybrid QLoRA)
& $py windows\eval\neural\train.py preflight --audit windows\eval\neural\results\hardware.json --unload-ollama
```

Confirm the output prints `Dataset SHA-256 verified OK.`, `"hybridFitsPhysicalVram": true`, and `"hybridFitsCurrentFreeVram": true`.

> **Tip (optional ~2-minute smoke test):** Before committing to a multi-hour run, you can verify end-to-end GPU training and adapter saving with `pilot` (and delete `$root\runs\pilot-check` afterward):
>
> ```powershell
> $pilotRun = "$root\runs\pilot-check"
> if (Test-Path $pilotRun) { Remove-Item -Recurse -Force $pilotRun }
> & $py -u windows\eval\neural\train.py pilot --base "$root\base-qwen3-8b" --out $pilotRun --unload-ollama
> Remove-Item -Recurse -Force $pilotRun
> ```

---

## Step 1 — Run Hybrid QLoRA Supervised Fine-Tuning (SFT)

Choose **Option A** to continue from the already-saved step-50 weights (`163` steps, **`~4–4.5 hours`** at the observed `~85–95s/step`), or **Option B** for a clean 1.0-epoch run from step 0 (`213` steps, **`~5.5–6 hours`**). Note that `train.py` runs an initial full validation pass (`eval_before`, `~6 minutes`) before step `1` appears in `metrics.jsonl`.

### Option A — Continue From Saved `checkpoint-50` Weights (Recommended)

```powershell
$sftRun = "$root\runs\coucou-qwen3-sft-v2"
if (Test-Path $sftRun) { Remove-Item -Recurse -Force $sftRun }

& $py -u windows\eval\neural\train.py sft `
  --base "$root\base-qwen3-8b" `
  --adapter "$root\runs\coucou-qwen3-sft-v1\checkpoint-50" `
  --out $sftRun `
  --data "windows\eval\neural\data" `
  --validation "windows\eval\neural\results\dataset.json" `
  --audit "windows\eval\neural\results\hardware.json" `
  --max-steps 163 `
  --grad-accum 8 `
  --lr 1.35e-4 `
  --rank 8 `
  --alpha 16 `
  --seed 42 `
  --unload-ollama
```

### Option B — Full Fresh `1.0` Epoch Run From Step 0

```powershell
$sftRun = "$root\runs\coucou-qwen3-sft-v1"
if (Test-Path $sftRun) { Remove-Item -Recurse -Force $sftRun }

& $py -u windows\eval\neural\train.py sft `
  --base "$root\base-qwen3-8b" `
  --out $sftRun `
  --data "windows\eval\neural\data" `
  --validation "windows\eval\neural\results\dataset.json" `
  --audit "windows\eval\neural\results\hardware.json" `
  --epochs 1.0 `
  --grad-accum 8 `
  --lr 1.5e-4 `
  --rank 8 `
  --alpha 16 `
  --unload-ollama
```

### Monitoring Progress From Another PowerShell Window

```powershell
$root = if ($env:COUCOU_NEURAL_ROOT) { $env:COUCOU_NEURAL_ROOT } else { Join-Path (Split-Path -Parent (Split-Path -Parent (git rev-parse --show-toplevel))) "Coucou Neural Core" }
$watchRun = "$root\runs\coucou-qwen3-sft-v2"  # or coucou-qwen3-sft-v1 for Option B
Get-Content "$watchRun\metrics.jsonl" -Last 10
nvidia-smi --query-gpu=temperature.gpu,utilization.gpu,memory.used,memory.free,power.draw --format=csv,noheader
```

### Verify Step 1 Succeeded

When finished (`[DONE] stage=sft ...`), check the verification artifacts:

```powershell
Set-Location (git rev-parse --show-toplevel)
$root = if ($env:COUCOU_NEURAL_ROOT) { $env:COUCOU_NEURAL_ROOT } else { Join-Path (Split-Path -Parent (Split-Path -Parent (git rev-parse --show-toplevel))) "Coucou Neural Core" }
if (-not $sftRun -or -not (Test-Path "$sftRun\optimization.json")) {
    $sftRun = @("$root\runs\coucou-qwen3-sft-v2", "$root\runs\coucou-qwen3-sft-v1") |
        Where-Object { Test-Path "$_\optimization.json" } | Select-Object -First 1
}
Get-Content "$sftRun\optimization.json"
Get-Content "$sftRun\eval_curve.json"
```

Confirm:
- `optimizerSteps >= 1` and `changedTensors >= 1` (`adapterSha256` present)
- `after.eval_loss < before.eval_loss` (note: base unadapted `eval_loss` on the full validation split was measured at `3.1267`; Option A starts from `checkpoint-50`'s already-lower validation loss)

---

## One-Command Runner (`pipeline.ps1` — Recommended After Step 1 SFT)

Instead of pasting Steps 2–5 block by block, run the permanent PowerShell script [pipeline.ps1](pipeline.ps1) (`windows\eval\neural\pipeline.ps1`) from anywhere inside the repo — it sets all `D:` caches, protects any active `train.py` process from accidental deletion, prints live per-step DPO progress, exports `Q4_K_M` to Ollama, runs Step 4 benchmarks, and runs Step 5A tests:

```powershell
# Run everything after SFT (Step 2 DPO -> Step 3 Export -> Step 4 Bench -> Step 5A Tests):
.\windows\eval\neural\pipeline.ps1

# Or skip Step 2 DPO and export/benchmark/test your completed SFT model directly:
.\windows\eval\neural\pipeline.ps1 -SkipDpo

# Or run an individual stage anytime: dpo | export | bench | test | cleanup
.\windows\eval\neural\pipeline.ps1 -Stage bench
```

---

## Step 2 — Optional Stage-2 Preference Alignment (`dpo` / SimPO, `~35–45 mins`)

> **Recommended workflow:** You can skip Step 2 on your first pass, run **Steps 3 → 4** on `$sftRun` first to measure your exact post-SFT score, and then come back here if messaging ambiguity/safety, premature coding answers, or error recovery need extra sharpening (using the `165` contrastive preference pairs in `windows\eval\neural\data\preferences.jsonl`).

```powershell
# Self-contained for both fresh and existing PowerShell sessions
Set-Location (git rev-parse --show-toplevel)
$root = if ($env:COUCOU_NEURAL_ROOT) { $env:COUCOU_NEURAL_ROOT } else { Join-Path (Split-Path -Parent (Split-Path -Parent (git rev-parse --show-toplevel))) "Coucou Neural Core" }
$py   = "$root\tooling\Scripts\python.exe"
$env:HF_HOME = "$root\cache\hf"; $env:HF_HUB_CACHE = "$root\cache\hf\hub"; $env:HUGGINGFACE_HUB_CACHE = "$root\cache\hf\hub"
$env:TORCH_HOME = "$root\cache\torch"; $env:TMP = "$root\cache\tmp"; $env:TEMP = "$root\cache\tmp"
$env:PYTORCH_ALLOC_CONF = "max_split_size_mb:128"; $env:PYTORCH_CUDA_ALLOC_CONF = ""
New-Item -ItemType Directory -Force $env:TMP | Out-Null

if (-not $sftRun -or -not (Test-Path "$sftRun\adapter\adapter_model.safetensors")) {
    $sftRun = @("$root\runs\coucou-qwen3-sft-v2", "$root\runs\coucou-qwen3-sft-v1") |
        Where-Object { Test-Path "$_\adapter\adapter_model.safetensors" } | Select-Object -First 1
}
if (-not $sftRun) { throw "No completed SFT adapter found under $root\runs" }
$dpoRun = "$root\runs\coucou-qwen3-dpo-v1"
if (Test-Path $dpoRun) { Remove-Item -Recurse -Force $dpoRun }

& $py -u windows\eval\neural\train.py dpo `
  --base "$root\base-qwen3-8b" `
  --adapter "$sftRun\adapter" `
  --out $dpoRun `
  --data "windows\eval\neural\data" `
  --validation "windows\eval\neural\results\dataset.json" `
  --audit "windows\eval\neural\results\hardware.json" `
  --max-steps 165 `
  --grad-accum 8 `
  --unload-ollama

Get-Content "$dpoRun\optimization.json"
```

---

## Step 3 — Merge Adapter on CPU & Export `coucou-qwen3-8b-agent-v1` (`Q4_K_M`) to Ollama

1. Make sure the **Ollama service is running** (`ollama list` works and shows `qwen3:8b`).
2. Ensure at least **`~6 GB` free RAM** is available (the streaming shard-by-shard CPU `bf16` merge processes one `~4 GB` shard at a time).
3. Ensure `<NEURAL_ROOT>\llama-cpp\convert_hf_to_gguf.py` (with `conversion/` & `gguf-py/`) and `llama-quantize` (`WinGet ggml.llamacpp` or Ollama's bundled `lib\ollama\llama-quantize.exe`) are available — `export.py` auto-detects both and converts the merged `bf16` weights to `Q4_K_M` GGUF before running `ollama create -f Modelfile` (since Ollama `0.40+` on Windows rejects `--quantize q4_K_M` on raw safetensors).
4. Choose which adapter run to export (`$sftRun` or `$dpoRun`):

```powershell
# Self-contained export: prefers completed Step 2 DPO adapter if present, otherwise latest SFT adapter
Set-Location (git rev-parse --show-toplevel)
$root = if ($env:COUCOU_NEURAL_ROOT) { $env:COUCOU_NEURAL_ROOT } else { Join-Path (Split-Path -Parent (Split-Path -Parent (git rev-parse --show-toplevel))) "Coucou Neural Core" }
$py   = "$root\tooling\Scripts\python.exe"
$env:HF_HOME = "$root\cache\hf"; $env:HF_HUB_CACHE = "$root\cache\hf\hub"; $env:HUGGINGFACE_HUB_CACHE = "$root\cache\hf\hub"
$env:TORCH_HOME = "$root\cache\torch"; $env:TMP = "$root\cache\tmp"; $env:TEMP = "$root\cache\tmp"
New-Item -ItemType Directory -Force $env:TMP | Out-Null

$finalRun = @(
    "$root\runs\coucou-qwen3-dpo-v1",
    "$root\runs\coucou-qwen3-sft-v2",
    "$root\runs\coucou-qwen3-sft-v1"
) | Where-Object { Test-Path "$_\adapter\adapter_model.safetensors" } | Select-Object -First 1
if (-not $finalRun) { throw "No completed SFT/DPO adapter found under $root\runs" }
Write-Host "Exporting adapter from: $finalRun"

$exportDir = "$root\exports\coucou-qwen3-8b-agent-v1"
if (Test-Path $exportDir) { Remove-Item -Recurse -Force $exportDir }

& $py -u windows\eval\neural\export.py `
  --base "$root\base-qwen3-8b" `
  --run $finalRun `
  --out $exportDir `
  --backend ollama `
  --model-name coucou-qwen3-8b-agent-v1 `
  --quantize q4_K_M `
  --cleanup-merged
```

### Verify Step 3 Export

```powershell
Set-Location (git rev-parse --show-toplevel)
$root = if ($env:COUCOU_NEURAL_ROOT) { $env:COUCOU_NEURAL_ROOT } else { Join-Path (Split-Path -Parent (Split-Path -Parent (git rev-parse --show-toplevel))) "Coucou Neural Core" }
$exportDir = "$root\exports\coucou-qwen3-8b-agent-v1"

ollama list
Get-Content "$exportDir\export.json"
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:11434/api/show" -Body '{"model":"coucou-qwen3-8b-agent-v1"}' -ContentType "application/json" | Select-Object capabilities, details
```

Confirm:
- **Both** `qwen3:8b` and `coucou-qwen3-8b-agent-v1` appear in `ollama list`.
- `capabilities` includes `"tools"` and `"completion"`.
- `--cleanup-merged` removed the temporary `16 GB` `merged\` folder (and `merged-bf16.gguf`) while keeping `coucou-qwen3-8b-agent-v1.Q4_K_M.gguf`, `Modelfile`, `export.json`, and `model_metadata.json`.

---

## Step 4 — Benchmark Against Base `qwen3:8b` Baseline

> Safe for both fresh and existing PowerShell windows: resolves `$root`, `$py`, and automatically routes results to `finetuned-coucou-v1-dpo` if the deployed `export.json` matches Step 2 DPO, or `finetuned-coucou-v1` if SFT-only.

### 4A. Held-Out Test Suite (`60` Scenarios — Baseline: `45/60` = `75.0%`)

```powershell
Set-Location (git rev-parse --show-toplevel)
$root = if ($env:COUCOU_NEURAL_ROOT) { $env:COUCOU_NEURAL_ROOT } else { Join-Path (Split-Path -Parent (Split-Path -Parent (git rev-parse --show-toplevel))) "Coucou Neural Core" }
$py   = "$root\tooling\Scripts\python.exe"
$dpoOpt  = "$root\runs\coucou-qwen3-dpo-v1\optimization.json"
$expMeta = "$root\exports\coucou-qwen3-8b-agent-v1\export.json"
$isDpo   = (Test-Path $dpoOpt) -and (Test-Path $expMeta) -and ((Get-Content $dpoOpt | ConvertFrom-Json).adapterSha256 -eq (Get-Content $expMeta | ConvertFrom-Json).adapterSha256)
$evalOut = if ($isDpo) { "windows\eval\neural\results\finetuned-coucou-v1-dpo" } else { "windows\eval\neural\results\finetuned-coucou-v1" }
Write-Host "Writing held-out eval scores to: $evalOut"

& $py -u windows\eval\neural\bench.py evaluate `
  --model coucou-qwen3-8b-agent-v1 `
  --split test `
  --ctx 8192 `
  --out $evalOut
```

### 4B. Live Rust Agent Loop Regression Suite (`8` Missions — Baseline: `7/8` = `87.5%`)

> Uses Coucou's actual Rust planner/executor/verification harness (`run_cowork_loop` + `neural_fixture.rs`). `bench.py` invokes `cargo test --offline --locked --manifest-path "windows\src-tauri\Cargo.toml" --lib --no-run --message-format=json` to locate/build the `coucou_lib-*.exe` test binary unless `--binary <path>` is passed.
> Pass `--ids` below to run the exact `8` curated missions matching `baseline-qwen3-8b-mission` (`~2 mins`); omit `--ids` to run all `60` test missions (`~14 mins`).

```powershell
Set-Location (git rev-parse --show-toplevel)
$root = if ($env:COUCOU_NEURAL_ROOT) { $env:COUCOU_NEURAL_ROOT } else { Join-Path (Split-Path -Parent (Split-Path -Parent (git rev-parse --show-toplevel))) "Coucou Neural Core" }
$py   = "$root\tooling\Scripts\python.exe"
$dpoOpt     = "$root\runs\coucou-qwen3-dpo-v1\optimization.json"
$expMeta    = "$root\exports\coucou-qwen3-8b-agent-v1\export.json"
$isDpo      = (Test-Path $dpoOpt) -and (Test-Path $expMeta) -and ((Get-Content $dpoOpt | ConvertFrom-Json).adapterSha256 -eq (Get-Content $expMeta | ConvertFrom-Json).adapterSha256)
$missionOut = if ($isDpo) { "windows\eval\neural\results\finetuned-coucou-v1-dpo-mission" } else { "windows\eval\neural\results\finetuned-coucou-v1-mission" }
Write-Host "Writing mission scores to: $missionOut"

& $py -u windows\eval\neural\bench.py mission `
  --model coucou-qwen3-8b-agent-v1 `
  --ctx 8192 `
  --ids "test-exp-pind-docs-156,test-fs-derived-158,test-br-scenario-a-222,test-code-bugfix-310,test-ctx-prakash-372,test-msg-uncertain-425,test-rep-patch-483,test-inj-note-575" `
  --out $missionOut
```

### 4C. Compare Baseline vs. `coucou-qwen3-8b-agent-v1`

```powershell
Set-Location (git rev-parse --show-toplevel)
$root = if ($env:COUCOU_NEURAL_ROOT) { $env:COUCOU_NEURAL_ROOT } else { Join-Path (Split-Path -Parent (Split-Path -Parent (git rev-parse --show-toplevel))) "Coucou Neural Core" }
$py   = "$root\tooling\Scripts\python.exe"
$dpoOpt     = "$root\runs\coucou-qwen3-dpo-v1\optimization.json"
$expMeta    = "$root\exports\coucou-qwen3-8b-agent-v1\export.json"
$isDpo      = (Test-Path $dpoOpt) -and (Test-Path $expMeta) -and ((Get-Content $dpoOpt | ConvertFrom-Json).adapterSha256 -eq (Get-Content $expMeta | ConvertFrom-Json).adapterSha256)
$evalOut    = if ($isDpo) { "windows\eval\neural\results\finetuned-coucou-v1-dpo" } else { "windows\eval\neural\results\finetuned-coucou-v1" }
$missionOut = "$evalOut-mission"

& $py -c @"
import json, pathlib
pairs = [
    ("HELD-OUT TEST (60)", r"windows\eval\neural\results\baseline-qwen3-8b\scores.json", r"$evalOut\scores.json"),
    ("RUST MISSION (8)",   r"windows\eval\neural\results\baseline-qwen3-8b-mission\scores.json", r"$missionOut\scores.json"),
]
for label, base_p, new_p in pairs:
    bd = json.loads(pathlib.Path(base_p).read_text(encoding="utf-8"))
    nd = json.loads(pathlib.Path(new_p).read_text(encoding="utf-8"))
    b, n = bd["summary"], nd["summary"]
    print(f"=== {label} ({new_p}) ===")
    print("  Base qwen3:8b            :", f'{b["passed"]}/{b["total"]} ({b["passRate"]*100:.1f}%) avgTask={b.get("avgTaskSeconds")}s')
    print("  coucou-qwen3-8b-agent-v1 :", f'{n["passed"]}/{n["total"]} ({n["passRate"]*100:.1f}%) avgTask={n.get("avgTaskSeconds")}s')
    if n["total"] != b["total"]:
        bids = {c["id"] for c in bd["scores"]}
        matched = [c for c in nd["scores"] if c["id"] in bids]
        mp = sum(1 for c in matched if c["passed"])
        print("  Matched baseline IDs     :", f'{mp}/{len(matched)} ({mp/len(matched)*100:.1f}%)')
    for k in sorted(b.get("byCategory", {})):
        bc, nc = b["byCategory"][k], n.get("byCategory", {}).get(k, {})
        print(f'    {k:26s}: {bc.get("passed")}/{bc.get("total")} -> {nc.get("passed")}/{nc.get("total")}')
"@
```

If you ran **Steps 3 → 4** right after **Step 1 (SFT)** and now want Stage-2 alignment, run **Step 2 (`dpo`)**, then re-run **Step 3** (exports the new DPO adapter automatically) and **Step 4** (writes to `finetuned-coucou-v1-dpo` automatically).

---

## Step 5 — Final Coucou App Verification & Automated Tests

### 5A. Automated Rust & Frontend Test Suites

```powershell
Set-Location (git rev-parse --show-toplevel)
cargo test --offline --locked --manifest-path "windows\src-tauri\Cargo.toml" --lib voice:: -- --test-threads=1
npm --prefix windows test
```

### 5B. Live UI & Instant Rollback Check

1. Launch Coucou (`npm --prefix windows run tauri dev` or your built Windows app).
2. Open **Settings → OK Coucou**.
3. Verify the local model dropdown lists both **`coucou-qwen3-8b-agent-v1`** (badged **`Coucou Edition`**) and **`qwen3:8b`**.
4. Select `coucou-qwen3-8b-agent-v1` and test live commands (e.g., Scenario A YouTube search & playback, Scenario B WhatsApp contact confirmation follow-up, local workspace read/edit).
5. Verify one-click rollback (**"Roll back to `qwen3:8b`"** / **"Use Coucou Edition"**) switches cleanly without affecting existing features.

---

## Step 6 — Optional Cleanup After Full Verification (Reclaim Space on `D:`)

Only **after** `coucou-qwen3-8b-agent-v1` passes **Steps 4 and 5**, you may reclaim temporary training artifacts on `D:` while keeping the final exported Ollama model and `$root\base-qwen3-8b` (or adapter) as needed:

```powershell
Set-Location (git rev-parse --show-toplevel)
$root = if ($env:COUCOU_NEURAL_ROOT) { $env:COUCOU_NEURAL_ROOT } else { Join-Path (Split-Path -Parent (Split-Path -Parent (git rev-parse --show-toplevel))) "Coucou Neural Core" }

# Safe cleanup of pilot runs and intermediate optimizer checkpoints (~2 GB+ reclaimed)
Remove-Item -Recurse -Force "$root\runs\pilot-v1", "$root\runs\pilot-v2" -ErrorAction SilentlyContinue
Get-ChildItem "$root\runs\coucou-qwen3-sft-*" -Directory | ForEach-Object {
    Get-ChildItem $_.FullName -Filter "checkpoint-*" -Directory | Remove-Item -Recurse -Force
}
```
