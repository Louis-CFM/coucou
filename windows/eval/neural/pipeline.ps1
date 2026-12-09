[CmdletBinding()]
param(
    [ValidateSet("all", "dpo", "export", "bench", "test", "cleanup")]
    [string]$Stage = "all",
    [switch]$SkipDpo,
    [switch]$FullMission,
    [string]$ModelName = "coucou-qwen3-8b-agent-v1"
)

$ErrorActionPreference = "Stop"

$repoRoot = (& git -C $PSScriptRoot rev-parse --show-toplevel).Trim()
if ($LASTEXITCODE -ne 0 -or -not $repoRoot) {
    throw "Could not resolve Coucou git repository root from $PSScriptRoot"
}
Set-Location $repoRoot

$root = if ($env:COUCOU_NEURAL_ROOT) {
    $env:COUCOU_NEURAL_ROOT
} else {
    Join-Path (Split-Path -Parent (Split-Path -Parent $repoRoot)) "Coucou Neural Core"
}
$py = Join-Path $root "tooling\Scripts\python.exe"
if (-not (Test-Path $py)) {
    throw "Isolated Python venv not found at $py"
}

$env:HF_HOME                 = "$root\cache\hf"
$env:HF_HUB_CACHE            = "$root\cache\hf\hub"
$env:HUGGINGFACE_HUB_CACHE   = "$root\cache\hf\hub"
$env:TORCH_HOME              = "$root\cache\torch"
$env:TMP                     = "$root\cache\tmp"
$env:TEMP                    = "$root\cache\tmp"
$env:PYTORCH_ALLOC_CONF      = "max_split_size_mb:128"
$env:PYTORCH_CUDA_ALLOC_CONF = ""
New-Item -ItemType Directory -Force $env:TMP | Out-Null

function Assert-NoActiveTraining {
    $active = Get-CimInstance Win32_Process -Filter "Name='python.exe'" |
        Where-Object { $_.CommandLine -like "*windows\eval\neural\train.py*" }
    if ($active) {
        $pids = ($active | Select-Object -ExpandProperty ProcessId) -join ", "
        throw "Another train.py process is already running (PID: $pids). Let it finish or stop it before starting a new run."
    }
}

function Invoke-Checked {
    param([string]$Label, [scriptblock]$Body)
    Write-Host "`n=== $Label ===" -ForegroundColor Cyan
    & $Body
    if ($LASTEXITCODE -ne 0) {
        throw "$Label failed with exit code $LASTEXITCODE"
    }
}

$baseDir   = "$root\base-qwen3-8b"
$dpoRun    = "$root\runs\coucou-qwen3-dpo-v1"
$exportDir = "$root\exports\$ModelName"
$missionIds = "test-exp-pind-docs-156,test-fs-derived-158,test-br-scenario-a-222,test-code-bugfix-310,test-ctx-prakash-372,test-msg-uncertain-425,test-rep-patch-483,test-inj-note-575"

$runDpo    = ($Stage -eq "dpo") -or ($Stage -eq "all" -and -not $SkipDpo)
$runExport = $Stage -in @("all", "export")
$runBench  = $Stage -in @("all", "bench")
$runTest   = $Stage -in @("all", "test")

if ($runDpo) {
    Assert-NoActiveTraining
    $sftRun = @("$root\runs\coucou-qwen3-sft-v2", "$root\runs\coucou-qwen3-sft-v1") |
        Where-Object { Test-Path "$_\adapter\adapter_model.safetensors" } |
        Select-Object -First 1
    if (-not $sftRun) {
        throw "No completed SFT adapter found under $root\runs"
    }
    Write-Host "Using SFT adapter: $sftRun\adapter"
    if (Test-Path $dpoRun) { Remove-Item -Recurse -Force $dpoRun }

    Invoke-Checked "Step 2: Stage-2 SimPO / DPO Alignment" {
        & $py -u windows\eval\neural\train.py dpo `
            --base $baseDir `
            --adapter "$sftRun\adapter" `
            --out $dpoRun `
            --data "windows\eval\neural\data" `
            --validation "windows\eval\neural\results\dataset.json" `
            --audit "windows\eval\neural\results\hardware.json" `
            --max-steps 165 `
            --grad-accum 8 `
            --unload-ollama
    }
    Get-Content "$dpoRun\optimization.json"
}

if ($runExport) {
    Assert-NoActiveTraining
    $candidates = if ($SkipDpo) {
        @("$root\runs\coucou-qwen3-sft-v2", "$root\runs\coucou-qwen3-sft-v1")
    } else {
        @("$root\runs\coucou-qwen3-dpo-v1", "$root\runs\coucou-qwen3-sft-v2", "$root\runs\coucou-qwen3-sft-v1")
    }
    $finalRun = $candidates |
        Where-Object { Test-Path "$_\adapter\adapter_model.safetensors" } |
        Select-Object -First 1
    if (-not $finalRun) {
        throw "No completed SFT/DPO adapter found under $root\runs"
    }
    Write-Host "Exporting adapter from: $finalRun"
    if (Test-Path $exportDir) { Remove-Item -Recurse -Force $exportDir }

    Invoke-Checked "Step 3: CPU Merge + Q4_K_M GGUF + Ollama Import" {
        & $py -u windows\eval\neural\export.py `
            --base $baseDir `
            --run $finalRun `
            --out $exportDir `
            --backend ollama `
            --model-name $ModelName `
            --quantize q4_K_M `
            --cleanup-merged
    }
    ollama list
    Get-Content "$exportDir\export.json"
}

if ($runBench) {
    $dpoOpt  = "$dpoRun\optimization.json"
    $expMeta = "$exportDir\export.json"
    $isDpo   = (Test-Path $dpoOpt) -and (Test-Path $expMeta) -and
        ((Get-Content $dpoOpt | ConvertFrom-Json).adapterSha256 -eq (Get-Content $expMeta | ConvertFrom-Json).adapterSha256)
    $evalOut    = if ($isDpo) { "windows\eval\neural\results\finetuned-coucou-v1-dpo" } else { "windows\eval\neural\results\finetuned-coucou-v1" }
    $missionOut = "$evalOut-mission"

    Invoke-Checked "Step 4A: Held-Out Test Suite (60)" {
        & $py -u windows\eval\neural\bench.py evaluate `
            --model $ModelName `
            --split test `
            --ctx 8192 `
            --out $evalOut
    }

    Invoke-Checked "Step 4B: Live Rust Mission Suite" {
        if ($FullMission) {
            & $py -u windows\eval\neural\bench.py mission `
                --model $ModelName `
                --ctx 8192 `
                --out $missionOut
        } else {
            & $py -u windows\eval\neural\bench.py mission `
                --model $ModelName `
                --ctx 8192 `
                --ids $missionIds `
                --out $missionOut
        }
    }

    Invoke-Checked "Step 4C: Baseline Comparison" {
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
    }
}

if ($runTest) {
    Invoke-Checked "Step 5A (Rust): cargo test --lib voice::" {
        cargo test --offline --locked --manifest-path "windows\src-tauri\Cargo.toml" --lib voice:: -- --test-threads=1
    }
    Invoke-Checked "Step 5A (Frontend): npm --prefix windows test" {
        npm --prefix windows test
    }
}

if ($Stage -eq "cleanup") {
    Assert-NoActiveTraining
    Remove-Item -Recurse -Force "$root\runs\pilot-v1", "$root\runs\pilot-v2" -ErrorAction SilentlyContinue
    Get-ChildItem "$root\runs\coucou-qwen3-sft-*" -Directory | ForEach-Object {
        Get-ChildItem $_.FullName -Filter "checkpoint-*" -Directory | Remove-Item -Recurse -Force
    }
    Write-Host "Cleaned pilot runs and intermediate SFT checkpoints under $root\runs"
}

Write-Host "`n[OK] Pipeline finished cleanly for Stage=$Stage." -ForegroundColor Green
