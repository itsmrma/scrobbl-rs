# Fine-tuning `Nanbeige4.3-3B` for Ask SQL (EN + IT) on Google Colab

This guide provides the complete, reproducible Google Colab workflow to fine-tune **[`Nanbeige/Nanbeige4.3-3B`](https://huggingface.co/Nanbeige/Nanbeige4.3-3B)** (Apache-2.0, 3B non-embedding parameters, Looped Transformer with `num_loops = 2`, 44 effective layers) on the expanded bilingual (English + Italian) `scrobbl.rs` Ask SQL dataset and export a **`Q6_K` GGUF** ready for `scrobbl-rs` (`llama-cpp-2 = "=0.1.161"`).

> [!IMPORTANT]
> **Why standard Hugging Face `transformers` + `peft` instead of Unsloth?**
> `Nanbeige4.3-3B` uses a custom Looped Transformer architecture (`NanbeigeForCausalLM`, `trust_remote_code=True`, `num_loops=2`) authored against `transformers 4.51.x`. Standard `transformers` + `peft` in native `bfloat16` works out-of-the-box with exact completion-only loss masking and zero architecture-patching risk.

---

## 1. Recommended Google Colab Instance

Because every prompt contains the full `ask_projection.db` schema (~4.5–5.5k tokens) and `Nanbeige4.3-3B` evaluates 44 effective transformer layers per forward pass (`22 physical × 2 loops`), pick a **`bfloat16`-capable GPU**:

| Colab GPU | VRAM | Recommended Mode | Effective Batch | Est. Time (~20k examples × 3 epochs) | Verdict |
| --- | ---: | --- | ---: | --- | --- |
| **NVIDIA A100 80GB** (Colab Pro/Pro+ High-RAM) | 80 GB | **High-Rank bf16 LoRA (`r=64, α=128` + `--train-embeddings`)** *or* **Full bf16 Fine-Tuning** | 16 (`bs=2, accum=8`) | ~2.5–4 hours | **Best possible quality** |
| **NVIDIA A100 40GB** (Colab Pro) | 40 GB | **High-Rank bf16 LoRA (`r=64, α=128`)** | 16 (`bs=2, accum=8`) | ~3–4.5 hours | **Recommended** |
| **NVIDIA L4** (Colab Pro) | 24 GB | bf16 LoRA (`r=64, α=128`) | 16 (`bs=1, accum=16`) | ~7–10 hours | Viable budget option |
| NVIDIA T4 | 16 GB | — | — | — | **Avoid** (no native `bf16`, OOM risk at 6k context) |

**Quality recommendation (when training time is not a constraint):**
1. Choose **A100 80GB** (or **A100 40GB**) with **High-RAM** enabled.
2. Run **Preset A (`--mode lora --rank 64 --alpha 128 --train-embeddings --epochs 3`)**: because `Nanbeige4.3-3B` was pre-trained on `en` + `zh` (not Italian), adapting `embed_tokens` + `lm_head` alongside high-rank `r=64` LoRA on every attention and MLP projection gives strong Italian comprehension and natural Italian `title`/`computed` phrasing while preserving the base model's strong SQL/coding reasoning.
3. If you have **A100 80GB** and want to compare against maximum parameter capacity, you can also run **Preset B (`--mode full --epochs 2 --lr 2e-5`)** and pick whichever checkpoint scores highest on `ask-eval`.

---

## 2. Prepare the Dataset Locally (Before Opening Colab)

Run this once on your local machine from the `scrobbl-rs` repository root to generate and execution-verify the dataset (~20,000+ examples across 182 templates, ~57% Italian / ~43% English, including follow-ups, SQL repair rounds, lowercase/slang augmentation, and ~6% out-of-scope refusals):

```bash
cargo run --locked --no-default-features --bin ask-train-data -- \
  --out ../ask-sft-v2 --samples 8 --seed 2026

cp scripts/ask-training/train.py scripts/ask-training/requirements.txt ../ask-sft-v2/
cd ../ask-sft-v2 && zip -r ../ask-sft-v2.zip train.jsonl validation.jsonl train.py requirements.txt
```

Upload `ask-sft-v2.zip` to your **Google Drive** root (e.g. `MyDrive/scrobbl-ask/ask-sft-v2.zip`) so checkpoints and the final `Q6_K` GGUF persist even if the Colab runtime disconnects.

*(Optional)* Before training, you can also run the LLM-as-a-Judge semantic auditor on one example per `(template, lang)`:

```bash
OPENAI_API_KEY=... python3 scripts/ask-training/judge_dataset.py \
  --data ../ask-sft-v2/train.jsonl \
  --model gpt-4.1-mini \
  --per-template 1 \
  --out ../ask-sft-v2/judge_report.json
```

---

## 3. Automated Headless Runner via `google-colab-cli` (No Google Drive Required)

If Colab repeatedly rejects A100 High-RAM capacity interactively, you can run the unattended shell script [`scripts/ask-training/run-colab-a100-full.sh`](../scripts/ask-training/run-colab-a100-full.sh) on a Linux/macOS server inside `tmux`/`screen`:

1. Install the official Google Colab CLI (`uv tool install google-colab-cli`) and authenticate once (`colab sessions`, or `colab --auth adc sessions` on headless Linux without a desktop keyring).
2. Place `run-colab-a100-full.sh`, `ask-sft-v2.zip`, and `.env` (copied from [`scripts/ask-training/.env.example`](../scripts/ask-training/.env.example) with your `HF_TOKEN` and `HF_REPO`) in the same folder.
3. Run `./run-colab-a100-full.sh`:
   - validates `HF_TOKEN` upfront before requesting any GPU;
   - loops `colab new --gpu A100 --high-mem` (checking `VRAM >= 70000 MiB` via `nvidia-smi`) until an A100 80GB High-RAM VM is granted;
   - uploads `ask-sft-v2.zip` directly over Jupyter Contents API (no Google Drive needed);
   - executes **Preset B (Full bf16 Fine-Tuning)**, runs smoke tests on all 5 `#258` Italian questions, builds `llama.cpp`, quantizes to `Q6_K`, uploads the `.gguf` + `SHA256SUMS.txt` + `smoke_test.txt` to Hugging Face, downloads the summaries locally, and automatically tears down the VM via an `EXIT` trap.

---

## 4. Google Colab Interactive Notebook Snippets (Alternative)

Create a new Colab notebook, go to **Runtime → Change runtime type → A100 GPU (High-RAM)**, and run the cells below in order.

### Cell 1 — Verify GPU, `bf16` support, and mount Google Drive

```python
!nvidia-smi
import torch
print("PyTorch:", torch.__version__)
print("CUDA available:", torch.cuda.is_available())
print("GPU:", torch.cuda.get_device_name(0))
print("bf16 supported:", torch.cuda.is_bf16_supported())
assert torch.cuda.is_bf16_supported(), "Switch runtime to A100 or L4 GPU!"

from google.colab import drive
drive.mount("/content/drive")
```

### Cell 2 — Install pinned dependencies for `Nanbeige4.3-3B`

```bash
%%bash
pip install -q --upgrade pip
pip install -q --upgrade \
  "transformers==4.51.3" \
  "peft>=0.14.0,<0.16.0" \
  "accelerate>=1.3.0" \
  "datasets>=3.2.0" \
  "bitsandbytes>=0.45.0" \
  "safetensors>=0.4.5" \
  "huggingface_hub>=0.28.0,<1.0.0" \
  "sentencepiece>=0.2.3" \
  "protobuf>=7.36.1" \
  "pyyaml>=5.1"

# Optional (A100/L4 speedup): install FlashAttention-2 if wheel matches Colab's torch/CUDA
pip install -q flash-attn --no-build-isolation || echo "FlashAttention-2 skipped; using PyTorch SDPA."
```

### Cell 3 — Unpack the verified dataset & inspect statistics

```bash
%%bash
mkdir -p /content/ask-sft-v2 /content/drive/MyDrive/scrobbl-ask/run-nanbeige43-v2
unzip -qo /content/drive/MyDrive/scrobbl-ask/ask-sft-v2.zip -d /content/ask-sft-v2
ls -lh /content/ask-sft-v2
wc -l /content/ask-sft-v2/train.jsonl /content/ask-sft-v2/validation.jsonl
```

### Cell 4 — Tokenizer & BOS sanity check (critical for `Nanbeige4.3-3B`)

`Nanbeige4.3-3B` sets `bos_token = "<|im_start|>"` and `add_bos_token = true`. Because our prompts already start with `<|im_start|>system\n`, both `train.py` (`add_special_tokens=False`) and `src/ask/runtime.rs` (`should_add_bos`) avoid prepending a duplicate `<|im_start|>`. Verify this before starting a multi-hour run:

```python
import json
from transformers import AutoTokenizer

tok = AutoTokenizer.from_pretrained("Nanbeige/Nanbeige4.3-3B", trust_remote_code=True)
print("bos_token:", repr(tok.bos_token), "id:", tok.bos_token_id)
print("eos_token:", repr(tok.eos_token), "id:", tok.eos_token_id)

with open("/content/ask-sft-v2/train.jsonl", encoding="utf-8") as f:
    sample = json.loads(f.readline())

p_ids = tok(sample["prompt"], add_special_tokens=False)["input_ids"]
c_ids = tok(sample["completion"], add_special_tokens=False)["input_ids"]
print("Prompt tokens:", len(p_ids), "first 4:", p_ids[:4], "last 6:", p_ids[-6:])
print("Completion tokens:", len(c_ids), "first 4:", c_ids[:4], "last 4:", c_ids[-4:])
assert p_ids[0] == tok.bos_token_id and p_ids[1] != tok.bos_token_id, "Duplicate BOS!"
assert c_ids[-1] == tok.eos_token_id, "Missing <|im_end|> EOS!"
print("Tokenizer parity check PASSED.")
```

### Cell 5 — Run Fine-Tuning (checkpoints saved directly to Google Drive)

Choose **Preset A (recommended)** or **Preset B (full fine-tuning on A100 80GB)**. If Colab ever disconnects mid-run, re-run the same cell with `--resume` appended — it automatically continues from the latest checkpoint in Google Drive.

#### Preset A — High-Rank bf16 LoRA (`r=64, α=128` + embeddings, best quality/stability)

```bash
%%bash
python /content/ask-sft-v2/train.py \
  --data /content/ask-sft-v2 \
  --out /content/drive/MyDrive/scrobbl-ask/run-nanbeige43-v2 \
  --base Nanbeige/Nanbeige4.3-3B \
  --mode lora \
  --rank 64 \
  --alpha 128 \
  --lora-dropout 0.05 \
  --train-embeddings \
  --epochs 3 \
  --lr 1.5e-4 \
  --batch-size 2 \
  --grad-accum 8 \
  --max-seq-length 6144 \
  --neftune-alpha 5.0 \
  --eval-steps 200 \
  --save-steps 200 \
  --merge \
  --resume
```

*(Note: on **L4 24GB** or **A100 40GB** if VRAM is tight, drop `--train-embeddings` and use `--batch-size 1 --grad-accum 16`.)*

#### Preset B — Full bf16 Fine-Tuning (A100 80GB only, maximum capacity)

```bash
%%bash
python /content/ask-sft-v2/train.py \
  --data /content/ask-sft-v2 \
  --out /content/drive/MyDrive/scrobbl-ask/run-nanbeige43-v2-full \
  --base Nanbeige/Nanbeige4.3-3B \
  --mode full \
  --epochs 2 \
  --lr 2e-5 \
  --batch-size 1 \
  --grad-accum 16 \
  --max-seq-length 6144 \
  --neftune-alpha 5.0 \
  --eval-steps 200 \
  --save-steps 200 \
  --resume
```

### Cell 6 — Smoke-test the merged model on all 5 GitHub issue `#258` Italian questions

```python
import json, torch
from transformers import AutoModelForCausalLM, AutoTokenizer

MERGED = "/content/drive/MyDrive/scrobbl-ask/run-nanbeige43-v2/merged-bf16"
tok = AutoTokenizer.from_pretrained(MERGED, trust_remote_code=True)
model = AutoModelForCausalLM.from_pretrained(
    MERGED, trust_remote_code=True, torch_dtype=torch.bfloat16, device_map="auto"
)
model.eval()

# Reuse the exact system prompt prefix from validation.jsonl
with open("/content/ask-sft-v2/validation.jsonl", encoding="utf-8") as f:
    first_prompt = json.loads(f.readline())["prompt"]
system_prefix = first_prompt.split("<|im_start|>user\n")[0]

probe_questions = [
    "su che dispositivo ho ascoltato più canzoni di Ado",
    "quante canzoni di enna alouette ho ascoltato",
    "quando ho ascoltato la prima volta enna alouette e che canzone",
    "quando ho ascoltato per la prima volta damidami",
    "qual è la mia media di numero di ascolti al giorno di bts da inizio ottobre fino a oggi",
    "How much listening time did my counted plays have in total, counting only plays with a known duration?",
    "When did I first listen to Show by Ado?",
    "How many artists did I first play in 2024 and still play in 2025?",
    "che genere musicale ascolto di più?",
]

for q in probe_questions:
    prompt = f"{system_prefix}<|im_start|>user\n{q}<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n"
    inputs = tok(prompt, add_special_tokens=False, return_tensors="pt").to(model.device)
    with torch.no_grad():
        out = model.generate(
            **inputs,
            max_new_tokens=512,
            do_sample=False,
            eos_token_id=tok.eos_token_id,
            pad_token_id=tok.pad_token_id,
        )
    reply = tok.decode(out[0][inputs["input_ids"].shape[1]:], skip_special_tokens=False)
    print("Q:", q)
    print("A:", reply)
    print("-" * 80)

del model
torch.cuda.empty_cache()
```

### Cell 7 — Convert merged bf16 checkpoint to `Q6_K` GGUF directly on Colab

`ggml-org/llama.cpp` natively converts `NanbeigeForCausalLM` (`conversion/nanbeige.py`, preserving `num_loops = 2` and `skip_loop_final_norm = false`), which loads directly inside `scrobbl-rs`'s pinned `llama-cpp-2 = "=0.1.161"`.

```bash
%%bash
set -euo pipefail

MERGED="/content/drive/MyDrive/scrobbl-ask/run-nanbeige43-v2/merged-bf16"
GGUF_OUT="/content/drive/MyDrive/scrobbl-ask/run-nanbeige43-v2/gguf"
mkdir -p "$GGUF_OUT"

# 1. Clone and build llama.cpp (llama-quantize only — fast build)
if [ ! -d /content/llama.cpp ]; then
  git clone --depth 1 https://github.com/ggml-org/llama.cpp /content/llama.cpp
fi
pip install -q --no-deps -e /content/llama.cpp/gguf-py
cmake -S /content/llama.cpp -B /content/llama.cpp/build -DGGML_CUDA=OFF -DLLAMA_BUILD_TESTS=OFF
cmake --build /content/llama.cpp/build --target llama-quantize -j "$(nproc)"

# 2. Convert HF bf16 -> BF16 GGUF (preserves num_loops = 2)
python /content/llama.cpp/convert_hf_to_gguf.py "$MERGED" \
  --outfile /content/scrobbl-ask-nanbeige4.3-3b-sql-BF16.gguf \
  --outtype bf16

# 3. Quantize BF16 GGUF -> Q6_K (~3.5 GiB, near-bf16 fidelity)
/content/llama.cpp/build/bin/llama-quantize \
  /content/scrobbl-ask-nanbeige4.3-3b-sql-BF16.gguf \
  "$GGUF_OUT/scrobbl-ask-nanbeige4.3-3b-sql-Q6_K.gguf" \
  Q6_K

# 4. Compute exact byte size and SHA-256 for src/ai/catalog.rs
ls -l "$GGUF_OUT/scrobbl-ask-nanbeige4.3-3b-sql-Q6_K.gguf"
sha256sum "$GGUF_OUT/scrobbl-ask-nanbeige4.3-3b-sql-Q6_K.gguf"
```

### Cell 8 — (Optional) Upload the fine-tuned `Q6_K` GGUF to Hugging Face

```python
from huggingface_hub import HfApi, login

login()  # paste a Hugging Face write token
api = HfApi()
REPO_ID = "itsmrma/scrobbl-ask-nanbeige4.3-3b-sql-GGUF"
api.create_repo(repo_id=REPO_ID, repo_type="model", exist_ok=True)
commit = api.upload_file(
    path_or_fileobj="/content/drive/MyDrive/scrobbl-ask/run-nanbeige43-v2/gguf/scrobbl-ask-nanbeige4.3-3b-sql-Q6_K.gguf",
    path_in_repo="scrobbl-ask-nanbeige4.3-3b-sql-Q6_K.gguf",
    repo_id=REPO_ID,
    repo_type="model",
    commit_message="Upload Nanbeige4.3-3B Ask SQL fine-tune (Q6_K)",
)
print("Uploaded! Commit URL:", commit.commit_url)
```

---

## 5. Local Evaluation & Updating the Catalog Pin

Download `scrobbl-ask-nanbeige4.3-3b-sql-Q6_K.gguf` from Google Drive (or Hugging Face) onto your Mac and run the offline evaluation harness against the held-out corpus (`evals/ask/sql_corpus.jsonl`):

```bash
# 1. Held-out SQL benchmark (EN + IT, 26 cases)
cargo run --locked --release --bin ask-eval -- \
  --model ~/models/scrobbl-ask-nanbeige4.3-3b-sql-Q6_K.gguf \
  --label scrobbl-ask-nanbeige4.3-3b-sql-q6_k \
  --threads 8 \
  --corpus evals/ask/sql_corpus.jsonl \
  --out /tmp/nanbeige43-3b-sql-eval.json

# 2. Live runtime integration test
SCROBBL_TEST_MODEL=~/models/scrobbl-ask-nanbeige4.3-3b-sql-Q6_K.gguf \
  cargo test --locked --test ask_runtime -- --ignored --nocapture
```

Once the acceptance gate passes (strictly beating base `Nanbeige4.3-3B-Q6_K` in both EN and IT, 0 sandbox violations, 100% unsupported refusals):

1. Record the report in `docs/reports/ask-eval-sql-nanbeige4.3-3b.md`.
2. Update the pinned entry in [`src/ai/catalog.rs`](../src/ai/catalog.rs) with the Hugging Face repo, commit revision, exact byte size, and LFS SHA-256 (matching the `sha256sum` output from Cell 7).
3. Update [`docs/ai.md`](ai.md) and [`tests/ai.rs`](../tests/ai.rs) in the same PR and verify `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings`, and `cargo test --locked --all-targets`.
