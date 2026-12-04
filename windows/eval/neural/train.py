"""Offline Qwen3-8B Hybrid 6GB-VRAM QLoRA SFT & Reference-Free Preference Alignment.

Places the 36 NF4 4-bit transformer layers + LoRA adapters on cuda:0 (~3.48 GiB base) while keeping
untied embed_tokens + lm_head in bfloat16 on CPU system RAM (~2.32 GiB), allowing genuine gradient
optimization on 6 GiB RTX 4050 Laptop GPUs once Ollama unloads its inference GGUF.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
import urllib.request

from bench import HERE, digest, dump, write


def sha(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def free_disk_bytes(path):
    """Return free bytes on the filesystem for `path`, walking up to the nearest existing parent."""
    probe = Path(path).resolve()
    while not probe.exists() and probe.parent != probe:
        probe = probe.parent
    return shutil.disk_usage(probe).free


def unload_ollama_models():
    try:
        with urllib.request.urlopen("http://127.0.0.1:11434/api/ps", timeout=3) as resp:
            running = json.load(resp).get("models", [])
        for m in running:
            name = m.get("name")
            if name:
                req = urllib.request.Request(
                    "http://127.0.0.1:11434/api/generate",
                    data=json.dumps({"model": name, "keep_alive": 0, "prompt": ""}).encode(),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                urllib.request.urlopen(req, timeout=5).read()
        time.sleep(1.0)
    except Exception:
        pass


def build_hybrid_device_map(num_layers=36):
    dmap = {
        "model.embed_tokens": "cpu",
        "lm_head": "cpu",
        "model.norm": 0,
        "model.rotary_emb": 0,
    }
    for i in range(num_layers):
        dmap[f"model.layers.{i}"] = 0
    return dmap


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("stage", choices=["preflight", "pilot", "sft", "dpo"])
    p.add_argument("--base", type=Path)
    p.add_argument("--out", type=Path)
    p.add_argument("--adapter", type=Path, help="Optional initial LoRA adapter (for resume or dpo stage)")
    p.add_argument("--data", type=Path, default=HERE / "data")
    p.add_argument("--audit", type=Path, default=HERE / "results" / "hardware.json")
    p.add_argument("--validation", type=Path, default=HERE / "results" / "dataset.json")
    p.add_argument("--epochs", type=float, default=1.0)
    p.add_argument("--max-steps", type=int, default=-1)
    p.add_argument("--grad-accum", type=int, default=8)
    p.add_argument("--lr", type=float, default=1.5e-4)
    p.add_argument("--rank", type=int, default=8)
    p.add_argument("--alpha", type=int, default=16)
    p.add_argument("--unload-ollama", action="store_true")
    p.add_argument("--seed", type=int, default=41)
    a = p.parse_args()

    audit = json.loads(a.audit.read_text(encoding="utf-8-sig"))
    if a.unload_ollama:
        unload_ollama_models()

    sample = subprocess.check_output(
        ["nvidia-smi", "-i", "0", "--query-gpu=memory.total,memory.free", "--format=csv,noheader,nounits"],
        text=True,
    )
    total, free = [int(v) * 1024**2 for v in sample.strip().split(",")]

    gpu_floor = audit.get("hybridGpuResidentFloorBytes")
    if gpu_floor is None:
        emb = audit["unquantizedEmbeddingAndHeadParams"]
        gpu_floor = int((audit["parameters"] - emb) // 2)
    cpu_emb = audit.get("hybridCpuBf16Bytes") or int(2 * audit["unquantizedEmbeddingAndHeadParams"])

    report = {
        "gpu": 0,
        "totalVramBytes": total,
        "freeVramBytes": free,
        "naiveFullGpuLowerBoundBytes": audit["baseResidentLowerBoundBytes"],
        "hybridGpu4BitFloorBytes": gpu_floor,
        "hybridCpuBf16Bytes": cpu_emb,
        "hybridFitsPhysicalVram": gpu_floor + 512 * 1024**2 <= total,
        "hybridFitsCurrentFreeVram": gpu_floor + 512 * 1024**2 <= free,
    }
    print(json.dumps(report, indent=2), flush=True)

    if a.stage == "preflight":
        return 0 if report["hybridFitsPhysicalVram"] else 2

    if not report["hybridFitsCurrentFreeVram"]:
        p.exit(
            2,
            f"Insufficient free VRAM ({free / 1024**3:.2f} GiB) for hybrid 4-bit GPU blocks "
            f"({gpu_floor / 1024**3:.2f} GiB). Unload Ollama/apps or pass --unload-ollama.\n",
        )

    if not a.base or not a.out:
        p.error("training requires --base and a fresh --out")
    if a.out.exists():
        p.error("choose a fresh run directory")
    if free_disk_bytes(a.out) < 3 * 1024**3:
        p.error("insufficient checkpoint space (< 3 GiB free)")

    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
    if os.name == "nt":
        os.environ.setdefault("PYTORCH_ALLOC_CONF", "max_split_size_mb:128")
    else:
        os.environ.setdefault("PYTORCH_ALLOC_CONF", "expandable_segments:True")

    from dataset import BASE, REVISION, examples
    import torch
    import torch.nn.functional as F
    from accelerate.hooks import remove_hook_from_module
    from peft import LoraConfig, PeftModel, get_peft_model, get_peft_model_state_dict
    from safetensors.torch import load_file
    from transformers import (
        AutoModelForCausalLM,
        AutoTokenizer,
        BitsAndBytesConfig,
        Trainer,
        TrainerCallback,
        TrainingArguments,
        set_seed,
    )

    class _ChunkedCausalCE(torch.autograd.Function):
        @staticmethod
        def forward(ctx, x_act, y_act, w_cpu, scale, vocab_chunk):
            dev = x_act.device
            dtype = x_act.dtype
            m_rows, vocab = x_act.shape[0], w_cpu.shape[0]
            logits = torch.empty((m_rows, vocab), device=dev, dtype=torch.float32)
            with torch.no_grad():
                for s in range(0, vocab, vocab_chunk):
                    e = min(s + vocab_chunk, vocab)
                    w_slice = w_cpu[s:e].to(dev, non_blocking=True)
                    logits[:, s:e] = (x_act.detach() @ w_slice.t()).float()
                log_probs = F.log_softmax(logits, dim=-1)
                del logits
                loss_sum = -log_probs[torch.arange(m_rows, device=dev), y_act].sum()
                if ctx.needs_input_grad[0]:
                    probs = log_probs.exp_()
                    probs[torch.arange(m_rows, device=dev), y_act] -= 1.0
                    probs.mul_(scale)
                    grad_x = torch.zeros_like(x_act)
                    for s in range(0, vocab, vocab_chunk):
                        e = min(s + vocab_chunk, vocab)
                        w_slice = w_cpu[s:e].to(dev, non_blocking=True)
                        grad_x.add_(probs[:, s:e].to(dtype) @ w_slice)
                    ctx.save_for_backward(grad_x)
                else:
                    ctx.save_for_backward()
                del log_probs
            return loss_sum * scale

        @staticmethod
        def backward(ctx, grad_out):
            (grad_x,) = ctx.saved_tensors
            return grad_x * grad_out, None, None, None, None

    def chunked_causal_loss(hidden_states, labels, w_cpu, tok_chunk=32, vocab_chunk=16384, num_items_in_batch=None):
        shift_h = hidden_states[:, :-1, :].reshape(-1, hidden_states.shape[-1])
        shift_y = labels[:, 1:].reshape(-1)
        mask = shift_y != -100
        if not mask.any():
            return hidden_states.sum() * 0.0
        x_act = shift_h[mask]
        y_act = shift_y[mask].to(x_act.device)
        if num_items_in_batch is not None:
            denom = float(num_items_in_batch.item() if hasattr(num_items_in_batch, "item") else num_items_in_batch)
        else:
            denom = float(y_act.numel())
        scale = 1.0 / max(denom, 1.0)
        total_loss = x_act.new_zeros((), dtype=torch.float32)
        for i in range(0, x_act.shape[0], tok_chunk):
            total_loss = total_loss + _ChunkedCausalCE.apply(
                x_act[i : i + tok_chunk],
                y_act[i : i + tok_chunk],
                w_cpu,
                scale,
                vocab_chunk,
            )
        return total_loss

    def get_backbone(m):
        return m.base_model.model.model if hasattr(m, "base_model") else m.model

    class _HybridCausalTrainer(Trainer):
        def __init__(self, *args, lm_head_cpu=None, **kwargs):
            super().__init__(*args, **kwargs)
            self.lm_head_cpu = lm_head_cpu

        def compute_loss(self, model, inputs, return_outputs=False, num_items_in_batch=None):
            hidden = get_backbone(model)(input_ids=inputs["input_ids"].to("cpu"), use_cache=False).last_hidden_state
            loss = chunked_causal_loss(
                hidden,
                inputs["labels"],
                self.lm_head_cpu,
                num_items_in_batch=num_items_in_batch,
            )
            return (loss, hidden) if return_outputs else loss

    if a.adapter and not a.adapter.exists():
        p.error(f"adapter directory not found: {a.adapter}")

    if audit["trainingBase"] != BASE or audit["trainingRevision"] != REVISION:
        p.error("audit identifies a different base")
    for shard in audit["shards"]:
        if sha(a.base / shard["file"]) != shard["sha256"]:
            p.error(f"base shard mismatch: {shard['file']}")

    validation = json.loads(a.validation.read_text(encoding="utf-8"))
    tok = AutoTokenizer.from_pretrained(a.base, local_files_only=True)
    if hashlib.sha256(tok.chat_template.encode()).hexdigest() != validation["templateSha256"]:
        p.error("tokenizer template differs from validation")
    registry = json.loads((a.data / "registry.json").read_text(encoding="utf-8"))
    if digest(dump(registry).encode()) != validation["registrySha256"]:
        p.error("registry changed since validation")

    def split_examples(name):
        path = a.data / (name + ".jsonl")
        if sha(path) != validation["splits"][name]["sha256"]:
            p.error(f"{name} corpus changed since validation")
        max_len = int(validation.get("maxSeqLen", 2048))
        return [
            batch
            for line in path.read_text(encoding="utf-8").splitlines()
            if line.strip()
            for batch in examples(json.loads(line), tok, registry["prompt"], max_len)
        ]

    if a.stage == "dpo":
        pref_path = a.data / "preferences.jsonl"
        pref_sha = (validation.get("dpoPreferences") or {}).get("sha256")
        if pref_sha and sha(pref_path) != pref_sha:
            p.error("preferences corpus changed since validation")
        prefs = [json.loads(l) for l in pref_path.read_text(encoding="utf-8").splitlines() if l.strip()]
    else:
        train_data, dev = split_examples("train"), split_examples("validation")
        if a.stage == "pilot":
            train_data = train_data[:16]
            dev = dev[:16]

    set_seed(a.seed)
    dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
    target_modules = ["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"]
    a.out.mkdir(parents=True)

    meta = dict(
        base=BASE,
        revision=REVISION,
        quantization="NF4 double quantization (hybrid GPU blocks + CPU bf16 embeddings/lm_head)",
        rank=a.rank,
        alpha=a.alpha,
        target_modules=target_modules,
        seed=a.seed,
        dataset=validation["splits"]["train"]["sha256"],
        registry=validation["registrySha256"],
        stage=a.stage,
        precision=str(dtype),
        lock=sha(HERE / "requirements.lock") if (HERE / "requirements.lock").exists() else None,
    )
    write(a.out / "run.json", json.dumps(meta, indent=2) + "\n")

    dmap = build_hybrid_device_map(36)
    model = AutoModelForCausalLM.from_pretrained(
        a.base,
        local_files_only=True,
        device_map=dmap,
        dtype=dtype,
        quantization_config=BitsAndBytesConfig(
            load_in_4bit=True,
            bnb_4bit_quant_type="nf4",
            bnb_4bit_use_double_quant=True,
            bnb_4bit_compute_dtype=dtype,
            llm_int8_skip_modules=["lm_head", "model.embed_tokens"],
            llm_int8_enable_fp32_cpu_offload=True,
        ),
    )
    if model.config.model_type != "qwen3" or model.config.num_hidden_layers != 36:
        raise ValueError("unexpected Qwen3 architecture")

    # Materialize embed_tokens and lm_head cleanly on CPU RAM without Accelerate CUDA offload copies.
    for mod_name in ("model.embed_tokens", "lm_head"):
        sub = model.get_submodule(mod_name)
        hook = getattr(sub, "_hf_hook", None)
        if hook is not None and getattr(hook, "weights_map", None) is not None:
            w = hook.weights_map["weight"].to("cpu", dtype=dtype)
            remove_hook_from_module(sub)
            sub._parameters["weight"] = torch.nn.Parameter(w, requires_grad=False)
        else:
            remove_hook_from_module(sub)
            sub.to("cpu")
    lm_head_cpu = model.lm_head.weight.data.pin_memory()
    model.model.embed_tokens.register_forward_pre_hook(lambda _m, args: (args[0].to("cpu"),) + args[1:])
    model.model.embed_tokens.register_forward_hook(lambda _m, _args, out: out.to("cuda:0"))
    torch.cuda.empty_cache()

    model.config.use_cache = False
    for param in model.parameters():
        param.requires_grad_(False)
    model.gradient_checkpointing_enable(gradient_checkpointing_kwargs={"use_reentrant": False})
    model.enable_input_require_grads()

    if a.adapter:
        # Temporarily hide hf_device_map so PeftModel.from_pretrained does not trigger
        # Accelerate's infer_auto_device_map/dispatch_model and move GPU layers back to CPU.
        saved_dmap = getattr(model, "hf_device_map", None)
        if saved_dmap is not None:
            delattr(model, "hf_device_map")
        model = PeftModel.from_pretrained(model, a.adapter, is_trainable=True, local_files_only=True)
        if saved_dmap is not None:
            model.base_model.model.hf_device_map = saved_dmap
            model.hf_device_map = saved_dmap
    else:
        model = get_peft_model(
            model,
            LoraConfig(
                r=a.rank,
                lora_alpha=a.alpha,
                lora_dropout=0.05,
                target_modules=target_modules,
                bias="none",
                task_type="CAUSAL_LM",
            ),
        )

    initial = {n: t.detach().cpu().clone() for n, t in get_peft_model_state_dict(model).items()}

    if a.stage == "dpo":
        # Lightweight reference-free ORPO/SimPO margin optimization over curated DPO pairs.

        def encode_pair(row):
            opts = dict(tools=row["tools"] or None, tokenize=False, enable_thinking=False)
            prefix = tok.apply_chat_template(row["messages"], add_generation_prompt=True, **opts)
            out = {}
            for key in ("chosen", "rejected"):
                full = tok.apply_chat_template(row["messages"] + [row[key]], add_generation_prompt=False, **opts)
                enc = tok(full, add_special_tokens=False, return_offsets_mapping=True)
                ids = enc["input_ids"]
                labels = [tid if s >= len(prefix) else -100 for tid, (s, _e) in zip(ids, enc["offset_mapping"])]
                out[key] = (
                    torch.tensor([ids], dtype=torch.long),
                    torch.tensor([labels], dtype=torch.long),
                )
            return out

        encoded_pairs = [encode_pair(r) for r in prefs]
        optimizer = torch.optim.AdamW([p for p in model.parameters() if p.requires_grad], lr=5e-5)
        beta = 2.0
        gamma = 0.5
        start = time.monotonic()
        torch.cuda.reset_peak_memory_stats()
        model.train()
        steps = 0
        max_steps = a.max_steps if a.max_steps > 0 else len(encoded_pairs)
        total_opt_steps = (max_steps + a.grad_accum - 1) // a.grad_accum
        optimizer.zero_grad()

        def mean_logp(input_ids, labels):
            hidden = get_backbone(model)(input_ids=input_ids.to("cpu"), use_cache=False).last_hidden_state
            return -chunked_causal_loss(hidden, labels, lm_head_cpu)

        for idx in range(max_steps):
            pair = encoded_pairs[idx % len(encoded_pairs)]
            c_ids, c_lbl = pair["chosen"]
            r_ids, r_lbl = pair["rejected"]
            lp_w = mean_logp(c_ids, c_lbl)
            lp_l = mean_logp(r_ids, r_lbl)
            simpo_loss = -F.logsigmoid(beta * (lp_w - lp_l) - gamma)
            loss = simpo_loss / a.grad_accum
            loss.backward()
            if (idx + 1) % a.grad_accum == 0 or idx + 1 == max_steps:
                optimizer.step()
                optimizer.zero_grad()
                steps += 1
                torch.cuda.empty_cache()
                elapsed = round(time.monotonic() - start, 3)
                loss_val = round(float(simpo_loss.item()), 4)
                margin_val = round(float((lp_w - lp_l).item()), 4)
                peak_bytes = torch.cuda.max_memory_allocated()
                print(
                    f"[dpo] step={steps}/{total_opt_steps} pair={idx + 1}/{max_steps} "
                    f"loss={loss_val:.4f} margin={margin_val:.4f} "
                    f"peakVramMiB={peak_bytes / (1024 * 1024):.1f} elapsed={elapsed:.1f}s",
                    flush=True,
                )
                a.out.mkdir(parents=True, exist_ok=True)
                with (a.out / "metrics.jsonl").open("a", encoding="utf-8") as log:
                    log.write(
                        json.dumps(
                            dict(
                                step=steps,
                                loss=loss_val,
                                margin=margin_val,
                                elapsedSeconds=elapsed,
                                peakVramBytes=peak_bytes,
                            )
                        )
                        + "\n"
                    )
    else:

        class Metrics(TrainerCallback):
            def on_log(self, args, state, control, logs=None, **kwargs):
                with (a.out / "metrics.jsonl").open("a", encoding="utf-8") as log:
                    log.write(
                        json.dumps(
                            dict(
                                logs or {},
                                step=state.global_step,
                                elapsedSeconds=round(time.monotonic() - start, 3),
                                peakVramBytes=torch.cuda.max_memory_allocated(),
                            )
                        )
                        + "\n"
                    )

        def collate(rows):
            return {k: torch.tensor([r[k] for r in rows], dtype=torch.long) for k in ("input_ids", "labels")}

        pilot = a.stage == "pilot"
        max_steps = 2 if pilot else a.max_steps
        opts = TrainingArguments(
            output_dir=str(a.out),
            per_device_train_batch_size=1,
            per_device_eval_batch_size=1,
            gradient_accumulation_steps=1 if pilot else a.grad_accum,
            max_steps=max_steps,
            num_train_epochs=a.epochs,
            learning_rate=a.lr,
            lr_scheduler_type="cosine",
            warmup_ratio=0.05,
            gradient_checkpointing=True,
            gradient_checkpointing_kwargs={"use_reentrant": False},
            bf16=dtype == torch.bfloat16,
            fp16=dtype == torch.float16,
            seed=a.seed,
            logging_steps=1,
            save_strategy="steps" if not pilot else "no",
            save_steps=50,
            eval_strategy="no",
            prediction_loss_only=True,
            save_total_limit=2,
            report_to="none",
            push_to_hub=False,
            dataloader_pin_memory=False,
            optim="adamw_bnb_8bit",
            torch_empty_cache_steps=8,
            remove_unused_columns=False,
        )
        trainer = _HybridCausalTrainer(
            model=model,
            args=opts,
            train_dataset=train_data,
            eval_dataset=dev,
            data_collator=collate,
            callbacks=[Metrics()],
            lm_head_cpu=lm_head_cpu,
        )
        start = time.monotonic()
        torch.cuda.reset_peak_memory_stats()
        eval_before = trainer.evaluate()
        trainer.train()
        eval_after = trainer.evaluate()
        steps = trainer.state.global_step
        write(
            a.out / "eval_curve.json",
            json.dumps(dict(before=eval_before, after=eval_after), indent=2) + "\n",
        )

    adapter = a.out / "adapter"
    model.save_pretrained(adapter, safe_serialization=True)
    tok.save_pretrained(adapter)
    saved = load_file(str(adapter / "adapter_model.safetensors"))
    live = get_peft_model_state_dict(model)
    changed = [k for k in initial if not torch.equal(initial[k], saved[k])]
    if steps < 1 or not changed or any(not torch.equal(live[k].detach().cpu(), saved[k]) for k in live):
        raise RuntimeError("adapter optimization or serialization verification failed")

    peak_bytes = torch.cuda.max_memory_allocated()
    elapsed = round(time.monotonic() - start, 3)
    write(
        a.out / "optimization.json",
        json.dumps(
            dict(
                stage=a.stage,
                optimizerSteps=steps,
                changedTensors=len(changed),
                totalLoRATensors=len(saved),
                adapterSha256=sha(adapter / "adapter_model.safetensors"),
                peakVramBytes=peak_bytes,
                peakVramMiB=round(peak_bytes / (1024**2), 2),
                elapsedSeconds=elapsed,
                secondsPerStep=round(elapsed / max(steps, 1), 3),
                deviceMap=dmap,
            ),
            indent=2,
        )
        + "\n",
    )
    print(f"[DONE] stage={a.stage} steps={steps} peakVramMiB={peak_bytes / 1024**2:.1f} elapsed={elapsed}s")
    return 0


if __name__ == "__main__":
    sys.exit(main())
