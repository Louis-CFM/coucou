"""Merge verified Qwen3-8B PEFT adapter on CPU RAM and export Q4_K_M to Ollama (or llama.cpp GGUF)."""
import argparse
import gc
import json
import math
from pathlib import Path
import shutil
import subprocess
import sys
import urllib.request

from bench import HERE, write
from train import free_disk_bytes, sha


def query_ollama_base_modelfile(base_model="qwen3:8b"):
    req = urllib.request.Request(
        "http://127.0.0.1:11434/api/show",
        data=json.dumps({"model": base_model}).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        data = json.load(resp)
    return data.get("template", ""), data.get("parameters", "")


def build_modelfile(merged_dir, template, parameters):
    lines = [f"FROM {merged_dir.resolve()}"]
    if template:
        lines.append(f'TEMPLATE """{template}"""')
    for line in (parameters or "").splitlines():
        clean = line.strip()
        if not clean:
            continue
        parts = clean.split(None, 1)
        if len(parts) == 2:
            lines.append(f"PARAMETER {parts[0]} {parts[1]}")
    return "\n".join(lines) + "\n"


def merge_lora_shards(base_dir, adapter_dir, merged_dir):
    """Merge a LoRA adapter into base safetensors one shard at a time to keep CPU commit low."""
    import torch
    from safetensors import safe_open
    from safetensors.torch import load_file, save_file
    from transformers import AutoTokenizer

    index_path = base_dir / "model.safetensors.index.json"
    cfg_path = adapter_dir / "adapter_config.json"
    weights_path = adapter_dir / "adapter_model.safetensors"
    if not (index_path.exists() and cfg_path.exists() and weights_path.exists()):
        return False

    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    if (
        cfg.get("peft_type") != "LORA"
        or cfg.get("use_dora")
        or cfg.get("fan_in_fan_out")
        or cfg.get("lora_bias")
        or cfg.get("modules_to_save")
        or cfg.get("rank_pattern")
        or cfg.get("alpha_pattern")
    ):
        return False

    rank = int(cfg["r"])
    alpha = float(cfg["lora_alpha"])
    scale = (alpha / math.sqrt(rank)) if cfg.get("use_rslora") else (alpha / rank)

    raw_adapter = load_file(str(weights_path), device="cpu")
    lora_pairs = {}
    for key, tensor in raw_adapter.items():
        if key.endswith(".lora_A.weight"):
            prefix = key[: -len(".lora_A.weight")]
            b_key = prefix + ".lora_B.weight"
            if b_key not in raw_adapter:
                raise ValueError(f"missing matching lora_B for {key}")
            base_mod = prefix.removeprefix("base_model.model.")
            lora_pairs[f"{base_mod}.weight"] = (tensor, raw_adapter[b_key])
        elif not key.endswith(".lora_B.weight"):
            raise ValueError(f"unsupported adapter tensor key for streaming merge: {key}")

    index_data = json.loads(index_path.read_text(encoding="utf-8"))
    shard_files = sorted(set(index_data["weight_map"].values()))
    merged_dir.mkdir(parents=True, exist_ok=True)

    for shard_name in shard_files:
        out_tensors = {}
        with safe_open(str(base_dir / shard_name), framework="pt", device="cpu") as f:
            shard_meta = f.metadata() or {"format": "pt"}
            for key in f.keys():
                tensor = f.get_tensor(key)
                pair = lora_pairs.pop(key, None)
                if pair is not None:
                    a_w, b_w = pair
                    delta = (b_w.float() @ a_w.float()) * scale
                    merged_w = tensor + delta.to(tensor.dtype)
                    if not torch.isfinite(merged_w).all():
                        raise ValueError(f"NaNs/Infs detected in merged tensor: {key}")
                    out_tensors[key] = merged_w
                else:
                    out_tensors[key] = tensor
        save_file(out_tensors, str(merged_dir / shard_name), metadata=shard_meta)
        del out_tensors
        gc.collect()

    if lora_pairs:
        raise ValueError(f"unmerged adapter weights remaining: {sorted(lora_pairs)}")

    for fname in ("config.json", "generation_config.json", "model.safetensors.index.json"):
        src = base_dir / fname
        if src.exists():
            shutil.copy2(src, merged_dir / fname)
    AutoTokenizer.from_pretrained(adapter_dir, local_files_only=True).save_pretrained(merged_dir)
    return True


def resolve_llama_cpp(llama_cpp, base, out):
    """Locate convert_hf_to_gguf.py and llama-quantize for GGUF export."""
    candidates = [llama_cpp] if llama_cpp else []
    candidates.extend([
        out.resolve().parents[1] / "llama-cpp",
        base.resolve().parent / "llama-cpp",
        Path(sys.executable).resolve().parents[1] / "llama-cpp",
    ])
    converter = next((c / "convert_hf_to_gguf.py" for c in candidates if c and (c / "convert_hf_to_gguf.py").exists()), None)
    quantizer = shutil.which("llama-quantize")
    if not quantizer:
        ollama_bin = shutil.which("ollama")
        if ollama_bin:
            bundled = Path(ollama_bin).resolve().parent / "lib" / "ollama" / "llama-quantize.exe"
            if bundled.exists():
                quantizer = str(bundled)
    return converter, quantizer


def build_quantized_gguf(merged, out, model_name, quantize, converter, quantizer):
    """Convert merged HF safetensors to BF16 GGUF, quantize to `quantize`, and remove BF16 temp file."""
    qtype = quantize.upper()
    full = out / "merged-bf16.gguf"
    final = out / f"{model_name}.{qtype}.gguf"
    try:
        subprocess.run(
            [sys.executable, str(converter), str(merged), "--outtype", "bf16", "--outfile", str(full)],
            check=True,
        )
        subprocess.run([quantizer, str(full), str(final), qtype], check=True)
    finally:
        if full.exists():
            full.unlink()
    return final


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--base", type=Path, required=True)
    p.add_argument("--run", type=Path, required=True)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--backend", choices=["ollama", "llama-cpp"], default="ollama")
    p.add_argument("--model-name", default="coucou-qwen3-8b-agent-v1")
    p.add_argument("--quantize", default="q4_K_M")
    p.add_argument("--llama-cpp", type=Path)
    p.add_argument("--cleanup-merged", action="store_true")
    a = p.parse_args()

    audit = json.loads((HERE / "results" / "hardware.json").read_text(encoding="utf-8-sig"))
    run = json.loads((a.run / "run.json").read_text(encoding="utf-8"))
    proof = json.loads((a.run / "optimization.json").read_text(encoding="utf-8"))
    adapter = a.run / "adapter"

    if run["revision"] != audit["trainingRevision"] or proof["optimizerSteps"] < 1 or proof["changedTensors"] < 1:
        raise ValueError("missing optimization evidence for the approved base")
    if sha(adapter / "adapter_model.safetensors") != proof["adapterSha256"]:
        raise ValueError("adapter checksum differs from training output")
    for shard in audit["shards"]:
        if sha(a.base / shard["file"]) != shard["sha256"]:
            raise ValueError(f"training base checksum mismatch: {shard['file']}")

    min_free = int(2.5 * audit["trainingWeightBytes"])
    if a.out.exists() or free_disk_bytes(a.out) < min_free:
        raise ValueError("choose a fresh export directory with sufficient space for merge and quantization")

    import psutil
    template, params = query_ollama_base_modelfile("qwen3:8b")
    converter, quantizer = resolve_llama_cpp(a.llama_cpp, a.base, a.out)
    ollama_gguf_types = {"Q4_K_M", "Q4_K_S", "Q5_K_M", "Q5_K_S", "Q8_0", "Q6_K", "Q3_K_M", "Q2_K"}
    use_gguf = a.backend == "llama-cpp" or (converter is not None and quantizer is not None and a.quantize.upper() in ollama_gguf_types)
    if a.backend == "llama-cpp" and (not converter or not quantizer):
        raise ValueError("--llama-cpp with convert_hf_to_gguf.py and llama-quantize required for llama-cpp backend")
    if a.backend == "ollama" and a.quantize.upper() in ollama_gguf_types and not use_gguf:
        raise ValueError(
            "GGUF quantization requires convert_hf_to_gguf.py (pass --llama-cpp or place it in <NEURAL_ROOT>\\llama-cpp) and llama-quantize"
        )

    a.out.mkdir(parents=True)
    merged = a.out / "merged"
    try:
        if not merge_lora_shards(a.base, adapter, merged):
            if psutil.virtual_memory().available < audit["trainingWeightBytes"] * 1.1:
                raise ValueError("insufficient available RAM for full CPU BF16 merge")
            import torch
            from accelerate.hooks import remove_hook_from_submodules
            from peft import PeftModel
            from transformers import AutoModelForCausalLM, AutoTokenizer

            model = AutoModelForCausalLM.from_pretrained(
                a.base, local_files_only=True, dtype=torch.bfloat16, low_cpu_mem_usage=True, device_map={"": "cpu"}
            )
            remove_hook_from_submodules(model)
            if hasattr(model, "hf_device_map"):
                delattr(model, "hf_device_map")
            model = PeftModel.from_pretrained(
                model, adapter, torch_device="cpu", local_files_only=True
            ).merge_and_unload(safe_merge=True)
            model.save_pretrained(merged, safe_serialization=True, max_shard_size="4GB")
            AutoTokenizer.from_pretrained(adapter, local_files_only=True).save_pretrained(merged)
            del model
    except Exception:
        shutil.rmtree(a.out, ignore_errors=True)
        raise

    modelfile_path = a.out / "Modelfile"

    export_meta = dict(
        edition="Qwen3-8B Coucou Edition",
        modelName=a.model_name,
        baseModel="qwen3:8b",
        baseRevision=run["revision"],
        adapterSha256=proof["adapterSha256"],
        optimizerSteps=proof["optimizerSteps"],
        changedTensors=proof["changedTensors"],
        quantization=a.quantize.upper(),
        dataset=run["dataset"],
        backend=a.backend,
        rollbackNote="Original qwen3:8b preserved untouched; switch back anytime in Coucou Settings -> OK Coucou -> Selected model.",
    )

    if use_gguf:
        final_gguf = build_quantized_gguf(merged, a.out, a.model_name, a.quantize, converter, quantizer)
        export_meta["ggufSha256"] = sha(final_gguf)
        from_target = final_gguf
    else:
        from_target = merged

    write(modelfile_path, build_modelfile(from_target, template, params))

    if a.backend == "ollama":
        cmd = ["ollama", "create", a.model_name, "-f", str(modelfile_path)]
        if not use_gguf:
            cmd[3:3] = ["--quantize", a.quantize]
        subprocess.run(cmd, check=True)
        req = urllib.request.Request(
            "http://127.0.0.1:11434/api/show",
            data=json.dumps({"model": a.model_name}).encode(),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            shown = json.load(resp)
        export_meta["ollamaCapabilities"] = shown.get("capabilities", [])
        export_meta["ollamaDetails"] = shown.get("details", {})
        if a.cleanup_merged and merged.exists():
            shutil.rmtree(merged)
        export_meta["status"] = "deployed_to_ollama_awaiting_verification"
    else:
        export_meta["status"] = "gguf_ready_awaiting_import"

    write(a.out / "export.json", json.dumps(export_meta, indent=2) + "\n")
    write(a.out / "model_metadata.json", json.dumps(export_meta, indent=2) + "\n")
    print(json.dumps(export_meta, indent=2))


if __name__ == "__main__":
    main()
