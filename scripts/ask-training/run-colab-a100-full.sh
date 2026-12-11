#!/usr/bin/env bash
# Automated headless Google Colab CLI runner for scrobbl.rs Ask SFT v2:
#   1. Polls Google Colab via `google-colab-cli` until an A100 High-RAM (80GB)
#      runtime is granted (no Google Drive required).
#   2. Uploads `ask-sft-v2.zip` from the same folder as this script.
#   3. Runs Preset B (Full bf16 Fine-Tuning of Nanbeige/Nanbeige4.3-3B).
#   4. Runs smoke tests on all 5 GitHub issue #258 Italian queries + eval probes.
#   5. Builds llama.cpp, converts to BF16 GGUF, and quantizes to Q6_K.
#   6. Uploads the Q6_K GGUF + SHA256SUMS.txt + smoke_test.txt to Hugging Face
#      using `HF_TOKEN` from `.env`, downloads summaries locally, and stops the VM.
#
# Prerequisites on your server:
#   - `uv tool install google-colab-cli` (or `pip install google-colab-cli`)
#   - One-time Colab CLI auth completed (`colab sessions` works; on headless Linux
#     without a keyring, authenticate via ADC and set COLAB_AUTH_ARGS="--auth adc")
#   - Place `ask-sft-v2.zip` and `.env` (copied from `.env.example`) next to this script
#   - Run inside `tmux` or `screen`: `./run-colab-a100-full.sh`
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${SCRIPT_DIR}/.env"

log() {
  printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"
}

die() {
  log "ERROR: $*" >&2
  exit 1
}

# ---------------------------------------------------------------------------
# 1. Load .env safely (without ever echoing HF_TOKEN)
# ---------------------------------------------------------------------------
[[ -f "$ENV_FILE" ]] || die "Missing ${ENV_FILE}. Copy .env.example to .env and fill in HF_TOKEN."

set -a
# shellcheck source=/dev/null
source "$ENV_FILE"
set +a

: "${HF_TOKEN:?HF_TOKEN must be set in .env}"
: "${HF_REPO:=itsmrma/scrobbl-ask-nanbeige4.3-3b-sql-GGUF}"
: "${ZIP_FILE:=ask-sft-v2.zip}"
: "${GGUF_NAME:=scrobbl-ask-nanbeige4.3-3b-sql-Q6_K.gguf}"
: "${SESSION:=scrobbl-nanbeige-a100}"
: "${RETRY_SECONDS:=120}"
: "${MAX_RETRIES:=0}"
: "${MIN_VRAM_MIB:=70000}"
: "${COLAB_AUTH_ARGS:=}"
: "${EPOCHS:=2}"
: "${LR:=2e-5}"
: "${BATCH_SIZE:=1}"
: "${GRAD_ACCUM:=16}"
: "${MAX_SEQ_LENGTH:=6144}"
: "${NEFTUNE_ALPHA:=5.0}"

ZIP_PATH="${SCRIPT_DIR}/${ZIP_FILE}"
[[ -f "$ZIP_PATH" ]] || die "Dataset zip not found: ${ZIP_PATH}"
command -v colab >/dev/null 2>&1 || die "'colab' CLI not found. Install with: uv tool install google-colab-cli"
command -v curl >/dev/null 2>&1 || die "'curl' is required."

# Split optional COLAB_AUTH_ARGS safely into an array.
COLAB_GLOBAL=()
if [[ -n "$COLAB_AUTH_ARGS" ]]; then
  # shellcheck disable=SC2206
  COLAB_GLOBAL=($COLAB_AUTH_ARGS)
fi

colab_cmd() {
  colab "${COLAB_GLOBAL[@]}" "$@"
}

# Execute Python on the remote kernel with no silence timeout (`--timeout 0`).
colab_exec() {
  colab_cmd exec -s "$SESSION" --timeout 0 "$@"
}

# ---------------------------------------------------------------------------
# 2. Pre-flight validation (fail fast BEFORE waiting for an A100!)
# ---------------------------------------------------------------------------
log "Validating HF_TOKEN against Hugging Face API..."
HF_WHOAMI="$(curl -fsS -H "Authorization: Bearer ${HF_TOKEN}" "https://huggingface.co/api/whoami-v2")" \
  || die "HF_TOKEN validation failed. Check that HF_TOKEN is a valid Hugging Face write token."
HF_USER="$(python3 -c 'import sys, json; print(json.loads(sys.argv[1]).get("name", "unknown"))' "$HF_WHOAMI" 2>/dev/null || echo "verified")"
log "Hugging Face token valid for user '${HF_USER}'. Target repo: ${HF_REPO}"

log "Checking Colab CLI authentication..."
colab_cmd sessions >/dev/null || die "Colab CLI is not authenticated. Run 'colab sessions' (or 'colab --auth adc sessions') interactively once first."

# ---------------------------------------------------------------------------
# 3. Cleanup trap so the Colab VM is ALWAYS released on exit / error / Ctrl-C
# ---------------------------------------------------------------------------
SESSION_ACTIVE=0
TMP_TOKEN_FILE=""

cleanup() {
  local exit_code=$?
  if [[ -n "$TMP_TOKEN_FILE" && -f "$TMP_TOKEN_FILE" ]]; then
    rm -f "$TMP_TOKEN_FILE"
  fi
  if [[ "$SESSION_ACTIVE" -eq 1 ]]; then
    log "Stopping Colab session '${SESSION}' to release compute units..."
    colab_cmd stop -s "$SESSION" >/dev/null 2>&1 || true
    SESSION_ACTIVE=0
  fi
  exit "$exit_code"
}
trap cleanup EXIT INT TERM

# ---------------------------------------------------------------------------
# 4. Retry loop until Colab grants an A100 High-RAM (80GB) VM
# ---------------------------------------------------------------------------
# Clean up any leftover session with the same name before starting.
colab_cmd stop -s "$SESSION" >/dev/null 2>&1 || true

attempt=0
while true; do
  attempt=$((attempt + 1))
  if [[ "$MAX_RETRIES" -gt 0 && "$attempt" -gt "$MAX_RETRIES" ]]; then
    die "Reached MAX_RETRIES=${MAX_RETRIES} without obtaining an A100 High-RAM runtime."
  fi

  log "Attempt #${attempt}: requesting Colab A100 High-RAM (--gpu A100 --high-mem)..."
  if colab_cmd new -s "$SESSION" --gpu A100 --high-mem; then
    SESSION_ACTIVE=1
    log "Session '${SESSION}' allocated. Verifying GPU model, VRAM >= ${MIN_VRAM_MIB} MiB, and system RAM..."

    HW_INFO="$(colab_exec <<'PY' || true
import subprocess, os
gpu = subprocess.check_output(
    ["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
    text=True,
).strip()
ram_gb = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") / (1024**3)
print(f"HW|{gpu}|{ram_gb:.1f}")
PY
)"
    HW_LINE="$(printf '%s\n' "$HW_INFO" | grep '^HW|' | tail -n 1 || true)"
    if [[ -n "$HW_LINE" ]]; then
      GPU_PART="$(printf '%s' "$HW_LINE" | cut -d'|' -f2)"
      RAM_GB="$(printf '%s' "$HW_LINE" | cut -d'|' -f3)"
      GPU_NAME="$(printf '%s' "$GPU_PART" | cut -d',' -f1 | xargs)"
      VRAM_MIB="$(printf '%s' "$GPU_PART" | cut -d',' -f2 | xargs)"
      log "Allocated hardware: GPU='${GPU_NAME}', VRAM=${VRAM_MIB} MiB, System RAM=${RAM_GB} GiB"

      if [[ "$GPU_NAME" == *"A100"* && "${VRAM_MIB:-0}" -ge "$MIN_VRAM_MIB" ]]; then
        log "Confirmed A100 High-RAM target met! Starting training pipeline."
        break
      else
        log "Hardware below target (need A100 with >= ${MIN_VRAM_MIB} MiB VRAM). Releasing VM and retrying..."
      fi
    else
      log "Could not verify GPU hardware on allocated session. Releasing VM and retrying..."
    fi

    colab_cmd stop -s "$SESSION" >/dev/null 2>&1 || true
    SESSION_ACTIVE=0
  else
    log "Colab rejected A100 High-RAM allocation (capacity unavailable)."
  fi

  log "Sleeping ${RETRY_SECONDS}s before next attempt..."
  sleep "$RETRY_SECONDS"
done

# ---------------------------------------------------------------------------
# 5. Upload dataset zip and temporary HF token file (NO Google Drive)
#    Note: Colab's Jupyter Contents API root is `/`, so paths under `/content`
#    use the `content/...` prefix.
# ---------------------------------------------------------------------------
log "Uploading ${ZIP_PATH} to Colab VM (/content/ask-sft-v2.zip)..."
colab_cmd upload -s "$SESSION" "$ZIP_PATH" content/ask-sft-v2.zip

TMP_TOKEN_FILE="$(mktemp)"
chmod 600 "$TMP_TOKEN_FILE"
printf '%s' "$HF_TOKEN" > "$TMP_TOKEN_FILE"
log "Uploading HF_TOKEN securely to /content/hf_token.txt..."
colab_cmd upload -s "$SESSION" "$TMP_TOKEN_FILE" content/hf_token.txt
rm -f "$TMP_TOKEN_FILE"
TMP_TOKEN_FILE=""

# ---------------------------------------------------------------------------
# 6. Install dependencies, unpack dataset, verify HF write access & tokenizer
# ---------------------------------------------------------------------------
log "Step 1/5: Unpacking dataset, installing dependencies, and running pre-training checks..."
colab_exec <<PY
import json, os, shutil, subprocess, sys
from pathlib import Path

def locate(name: str) -> Path:
    for candidate in (Path("/content") / name, Path("/") / name, Path.cwd() / name):
        if candidate.is_file():
            return candidate
    raise FileNotFoundError(f"Uploaded file not found: {name} (cwd={Path.cwd()})")

token_src = locate("hf_token.txt")
token_dst = Path("/content/.hf_token")
if token_src != token_dst:
    shutil.move(str(token_src), str(token_dst))
os.chmod(token_dst, 0o600)

zip_src = locate("ask-sft-v2.zip")
subprocess.run(["mkdir", "-p", "/content/ask-sft-v2", "/content/out"], check=True)
subprocess.run(["unzip", "-qo", str(zip_src), "-d", "/content/ask-sft-v2"], check=True)

print("Installing Python dependencies (using native PyTorch SDPA FlashAttention on A100)...", flush=True)
subprocess.run([sys.executable, "-m", "pip", "install", "--upgrade", "pip"], check=True)
subprocess.run(
    [
        sys.executable, "-m", "pip", "install",
        "transformers>=4.51.1,<5.0.0",
        "peft>=0.14.0",
        "accelerate>=1.3.0",
        "datasets>=3.2.0",
        "bitsandbytes>=0.45.0",
        "safetensors>=0.4.5",
        "huggingface_hub>=0.28.0",
        "sentencepiece>=0.2.0",
        "protobuf>=4.25.0",
    ],
    check=True,
)

# Verify HF repo write access before spending hours training.
from huggingface_hub import HfApi
token = Path("/content/.hf_token").read_text(encoding="utf-8").strip()
api = HfApi(token=token)
api.create_repo(repo_id="${HF_REPO}", repo_type="model", exist_ok=True)
print("Verified Hugging Face repo write access: ${HF_REPO}", flush=True)

# Tokenizer & single-BOS sanity check.
from transformers import AutoTokenizer
tok = AutoTokenizer.from_pretrained("Nanbeige/Nanbeige4.3-3B", trust_remote_code=True)
with open("/content/ask-sft-v2/train.jsonl", encoding="utf-8") as f:
    sample = json.loads(f.readline())
p_ids = tok(sample["prompt"], add_special_tokens=False)["input_ids"]
c_ids = tok(sample["completion"], add_special_tokens=False)["input_ids"]
assert p_ids[0] == tok.bos_token_id and p_ids[1] != tok.bos_token_id, "Duplicate BOS detected!"
assert c_ids[-1] == tok.eos_token_id, "Missing <|im_end|> EOS token!"
print(f"Tokenizer check PASSED (prompt_tokens={len(p_ids)}, completion_tokens={len(c_ids)})", flush=True)
PY

# ---------------------------------------------------------------------------
# 7. Run Preset B: Full bf16 Fine-Tuning of Nanbeige/Nanbeige4.3-3B
# ---------------------------------------------------------------------------
log "Step 2/5: Running Preset B (Full bf16 Fine-Tuning: epochs=${EPOCHS}, lr=${LR}, eff_batch=$((BATCH_SIZE * GRAD_ACCUM)))..."
colab_exec <<PY
import os, shutil, subprocess, sys, threading, time

env = dict(os.environ)
env["PYTHONUNBUFFERED"] = "1"
cmd = [
    sys.executable, "-u", "/content/ask-sft-v2/train.py",
    "--data", "/content/ask-sft-v2",
    "--out", "/content/out",
    "--base", "Nanbeige/Nanbeige4.3-3B",
    "--mode", "full",
    "--epochs", "${EPOCHS}",
    "--lr", "${LR}",
    "--batch-size", "${BATCH_SIZE}",
    "--grad-accum", "${GRAD_ACCUM}",
    "--max-seq-length", "${MAX_SEQ_LENGTH}",
    "--neftune-alpha", "${NEFTUNE_ALPHA}",
    "--eval-steps", "200",
    "--save-steps", "200",
]
print("Running:", " ".join(cmd), flush=True)
done = threading.Event()
def heartbeat():
    while not done.wait(60):
        print(f"[heartbeat {time.strftime('%H:%M:%S')}] training still running...", flush=True)
t = threading.Thread(target=heartbeat, daemon=True)
t.start()
try:
    subprocess.run(cmd, env=env, check=True)
finally:
    done.set()

# Free disk space from intermediate checkpoints now that merged-bf16 is saved.
shutil.rmtree("/content/out/checkpoints", ignore_errors=True)
print("Full bf16 training finished and intermediate checkpoints cleaned.", flush=True)
PY

# ---------------------------------------------------------------------------
# 8. Smoke-test fine-tuned model on all 5 issue #258 Italian queries + eval probes
# ---------------------------------------------------------------------------
log "Step 3/5: Running smoke tests on issue #258 Italian questions & v1 eval probes..."
colab_exec <<'PY'
import gc, json, torch
from pathlib import Path
from transformers import AutoModelForCausalLM, AutoTokenizer

MERGED = "/content/out/merged-bf16"
tok = AutoTokenizer.from_pretrained(MERGED, trust_remote_code=True)
model = AutoModelForCausalLM.from_pretrained(
    MERGED, trust_remote_code=True, torch_dtype=torch.bfloat16, device_map="auto"
)
model.eval()

with open("/content/ask-sft-v2/validation.jsonl", encoding="utf-8") as f:
    first_prompt = json.loads(f.readline())["prompt"]
system_prefix = first_prompt.split("<|im_start|>user\n")[0]

probes = [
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

lines = []
for q in probes:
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
    block = f"Q: {q}\nA: {reply}\n" + ("-" * 80)
    print(block, flush=True)
    lines.append(block)

Path("/content/out/smoke_test.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
del model
gc.collect()
torch.cuda.empty_cache()
PY

# ---------------------------------------------------------------------------
# 9. Convert merged-bf16 -> BF16 GGUF -> Q6_K GGUF via llama.cpp
# ---------------------------------------------------------------------------
log "Step 4/5: Converting merged-bf16 to ${GGUF_NAME} (Q6_K) via llama.cpp..."
colab_exec <<PY
import hashlib, os, subprocess, sys
from pathlib import Path

gguf_dir = Path("/content/out/gguf")
gguf_dir.mkdir(parents=True, exist_ok=True)
bf16_path = Path("/content/scrobbl-ask-nanbeige4.3-3b-sql-BF16.gguf")
q6_path = gguf_dir / "${GGUF_NAME}"

if not Path("/content/llama.cpp").exists():
    subprocess.run(["git", "clone", "--depth", "1", "https://github.com/ggml-org/llama.cpp", "/content/llama.cpp"], check=True)

subprocess.run(
    [sys.executable, "-m", "pip", "install", "-q", "-r", "/content/llama.cpp/requirements/requirements-convert_hf_to_gguf.txt"],
    check=True,
)
subprocess.run(
    ["cmake", "-S", "/content/llama.cpp", "-B", "/content/llama.cpp/build", "-DGGML_CUDA=OFF", "-DLLAMA_BUILD_TESTS=OFF"],
    check=True,
)
subprocess.run(
    ["cmake", "--build", "/content/llama.cpp/build", "--target", "llama-quantize", "-j", str(os.cpu_count() or 4)],
    check=True,
)
subprocess.run(
    [
        sys.executable, "/content/llama.cpp/convert_hf_to_gguf.py",
        "/content/out/merged-bf16",
        "--outfile", str(bf16_path),
        "--outtype", "bf16",
    ],
    check=True,
)
subprocess.run(
    ["/content/llama.cpp/build/bin/llama-quantize", str(bf16_path), str(q6_path), "Q6_K"],
    check=True,
)
bf16_path.unlink(missing_ok=True)

h = hashlib.sha256()
with q6_path.open("rb") as f:
    for chunk in iter(lambda: f.read(8 * 1024 * 1024), b""):
        h.update(chunk)
sha = h.hexdigest()
size = q6_path.stat().st_size
summary = f"file: {q6_path.name}\nsize_bytes: {size}\nsha256: {sha}\n"
Path("/content/out/SHA256SUMS.txt").write_text(summary, encoding="utf-8")
print(summary, flush=True)
PY

# ---------------------------------------------------------------------------
# 10. Upload Q6_K GGUF + metadata to Hugging Face and wipe remote token
# ---------------------------------------------------------------------------
log "Step 5/5: Uploading ${GGUF_NAME} to Hugging Face (${HF_REPO})..."
colab_exec <<PY
from pathlib import Path
from huggingface_hub import HfApi

token_path = Path("/content/.hf_token")
try:
    token = token_path.read_text(encoding="utf-8").strip()
    api = HfApi(token=token)
    api.create_repo(repo_id="${HF_REPO}", repo_type="model", exist_ok=True)

    commit_gguf = api.upload_file(
        path_or_fileobj="/content/out/gguf/${GGUF_NAME}",
        path_in_repo="${GGUF_NAME}",
        repo_id="${HF_REPO}",
        repo_type="model",
        commit_message="Upload Nanbeige4.3-3B Ask SQL full fine-tune (Q6_K)",
    )
    api.upload_file(
        path_or_fileobj="/content/out/SHA256SUMS.txt",
        path_in_repo="SHA256SUMS.txt",
        repo_id="${HF_REPO}",
        repo_type="model",
        commit_message="Add SHA256 and byte size for ${GGUF_NAME}",
    )
    api.upload_file(
        path_or_fileobj="/content/out/smoke_test.txt",
        path_in_repo="smoke_test.txt",
        repo_id="${HF_REPO}",
        repo_type="model",
        commit_message="Add post-training smoke test outputs",
    )
    rev = getattr(commit_gguf, "oid", "") or getattr(commit_gguf, "commit_url", "")
    result = (
        f"repo: ${HF_REPO}\n"
        f"file: ${GGUF_NAME}\n"
        f"commit_url: {commit_gguf.commit_url}\n"
        f"revision: {rev}\n"
    )
    Path("/content/out/UPLOAD_RESULT.txt").write_text(result, encoding="utf-8")
    print(result, flush=True)
finally:
    token_path.unlink(missing_ok=True)
PY

# ---------------------------------------------------------------------------
# 11. Download small summary artifacts locally next to this script
# ---------------------------------------------------------------------------
log "Downloading SHA256SUMS.txt, smoke_test.txt, and UPLOAD_RESULT.txt locally..."
colab_cmd download -s "$SESSION" content/out/SHA256SUMS.txt "${SCRIPT_DIR}/SHA256SUMS.txt"
colab_cmd download -s "$SESSION" content/out/smoke_test.txt "${SCRIPT_DIR}/smoke_test.txt"
colab_cmd download -s "$SESSION" content/out/UPLOAD_RESULT.txt "${SCRIPT_DIR}/UPLOAD_RESULT.txt"

log "ALL DONE! Summary saved to:"
log "  - ${SCRIPT_DIR}/SHA256SUMS.txt"
log "  - ${SCRIPT_DIR}/UPLOAD_RESULT.txt"
log "  - ${SCRIPT_DIR}/smoke_test.txt"
cat "${SCRIPT_DIR}/SHA256SUMS.txt"
cat "${SCRIPT_DIR}/UPLOAD_RESULT.txt"
