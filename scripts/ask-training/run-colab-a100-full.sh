#!/usr/bin/env bash
# Bulletproof headless Google Colab CLI runner for scrobbl.rs Ask SFT v2:
#   - Re-attaches automatically to an existing live A100 80GB session if present.
#   - Polls `colab new --gpu A100 --high-mem` until an A100 80GB High-RAM VM is granted.
#   - Wraps EVERY `colab exec` / `colab upload` / `colab download` in resilient retries
#     so transient WebSocket drops ("RuntimeError: Connection was lost.") NEVER kill the VM.
#   - Uploads `ask-sft-v2.zip` + self-contained `/content/run_remote.py` (no Google Drive!).
#   - Runs `/content/run_remote.py` DETACHED in the background on the A100 VM so WebSocket
#     hiccups during the multi-hour Preset B (Full bf16 Fine-Tuning) NEVER interrupt training.
#   - Polls `/content/out/job.log` (incremental byte offset) + `/content/out/job.status`
#     every 25s, streaming live logs and keeping Colab's kernel liveness awake.
#   - Converts merged bf16 -> Q6_K GGUF via llama.cpp, uploads GGUF + SHA256SUMS.txt +
#     smoke_test.txt to Hugging Face via HF_TOKEN from `.env`, downloads summaries locally,
#     and releases the A100 VM automatically on completion.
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
: "${GPU_TYPE:=A100}"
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
: "${POLL_SECONDS:=25}"
: "${STOP_ON_REMOTE_FAILURE:=1}"

# Normalize GPU_TYPE and build `colab new` flags (--high-mem only applies to A100/T4)
GPU_TYPE_UPPER="$(printf '%s' "$GPU_TYPE" | tr '[:lower:]' '[:upper:]')"
COLAB_NEW_FLAGS=(--gpu "$GPU_TYPE_UPPER")
if [[ "$GPU_TYPE_UPPER" == "A100" || "$GPU_TYPE_UPPER" == "T4" ]]; then
  COLAB_NEW_FLAGS+=(--high-mem)
fi

ZIP_PATH="${SCRIPT_DIR}/${ZIP_FILE}"
[[ -f "$ZIP_PATH" ]] || die "Dataset zip not found: ${ZIP_PATH}"
command -v colab >/dev/null 2>&1 || die "'colab' CLI not found. Install with: uv tool install google-colab-cli"
command -v curl >/dev/null 2>&1 || die "'curl' is required."
command -v python3 >/dev/null 2>&1 || die "'python3' is required."

COLAB_GLOBAL=()
if [[ -n "$COLAB_AUTH_ARGS" ]]; then
  # shellcheck disable=SC2206
  COLAB_GLOBAL=($COLAB_AUTH_ARGS)
fi

colab_cmd() {
  if [[ ${#COLAB_GLOBAL[@]} -gt 0 ]]; then
    colab "${COLAB_GLOBAL[@]}" "$@"
  else
    colab "$@"
  fi
}

# Retry any `colab upload` / `colab download` on transient HTTP/WebSocket errors.
colab_retry() {
  local max_attempts=10
  local wait_s=5
  local attempt=1
  while true; do
    if colab_cmd "$@"; then
      return 0
    fi
    if [[ "$attempt" -ge "$max_attempts" ]]; then
      log "colab command failed after ${max_attempts} attempts: $*"
      return 1
    fi
    log "Transient colab CLI error (attempt ${attempt}/${max_attempts}); retrying in ${wait_s}s..."
    sleep "$wait_s"
    attempt=$((attempt + 1))
    if [[ "$wait_s" -lt 30 ]]; then
      wait_s=$((wait_s + 5))
    fi
  done
}

# Execute a Python script file on the remote kernel with retries on WebSocket drops.
# Uses an outer OS `timeout` (when available) so a hung WebSocket handshake is
# automatically killed and retried without manual intervention.
colab_exec_file_retry() {
  local py_file="$1"
  local timeout_s="${2:-120}"
  local max_attempts="${3:-12}"
  local hard_timeout=$((timeout_s + 30))
  local wait_s=5
  local attempt=1
  local out_tmp err_tmp
  out_tmp="$(mktemp)"
  err_tmp="$(mktemp)"
  while true; do
    local rc=0
    if command -v timeout >/dev/null 2>&1; then
      timeout --kill-after=10 "${hard_timeout}" colab "${COLAB_GLOBAL[@]+"${COLAB_GLOBAL[@]}"}" exec -s "$SESSION" --timeout "$timeout_s" -f "$py_file" >"$out_tmp" 2>"$err_tmp" || rc=$?
    else
      colab_cmd exec -s "$SESSION" --timeout "$timeout_s" -f "$py_file" >"$out_tmp" 2>"$err_tmp" || rc=$?
    fi
    if [[ "$rc" -eq 0 ]]; then
      cat "$out_tmp"
      rm -f "$out_tmp" "$err_tmp"
      return 0
    fi
    local err_text
    err_text="$(cat "$err_tmp" 2>/dev/null || true)"
    if [[ "$attempt" -ge "$max_attempts" ]]; then
      log "colab exec failed after ${max_attempts} attempts (rc=${rc}). Last stderr:"
      printf '%s\n' "$err_text" >&2
      rm -f "$out_tmp" "$err_tmp"
      return 1
    fi
    log "Transient colab exec error (rc=${rc}, attempt ${attempt}/${max_attempts}): $(printf '%s' "$err_text" | tail -n 1); retrying in ${wait_s}s..." >&2
    sleep "$wait_s"
    attempt=$((attempt + 1))
    if [[ "$wait_s" -lt 30 ]]; then
      wait_s=$((wait_s + 5))
    fi
  done
}

# ---------------------------------------------------------------------------
# 2. Pre-flight validation (fail fast in 1s BEFORE touching Colab!)
# ---------------------------------------------------------------------------
log "Validating HF_TOKEN and write access to '${HF_REPO}' against Hugging Face API..."
HF_WHOAMI="$(curl -fsS -H "Authorization: Bearer ${HF_TOKEN}" "https://huggingface.co/api/whoami-v2")" \
  || die "HF_TOKEN validation failed. Check that HF_TOKEN is a valid Hugging Face token."
HF_USER="$(python3 -c 'import sys, json; print(json.loads(sys.argv[1]).get("name", "unknown"))' "$HF_WHOAMI" 2>/dev/null || echo "verified")"
log "Hugging Face token valid for user '${HF_USER}'. Verifying repo create/write permission for '${HF_REPO}'..."
HF_CREATE_JSON="$(python3 -c '
import json, sys
repo = sys.argv[1]
org, name = repo.split("/", 1) if "/" in repo else ("", repo)
payload = {"type": "model", "name": name}
if org:
    payload["organization"] = org
print(json.dumps(payload))
' "$HF_REPO")"
HF_CREATE_STATUS="$(curl -sS -o "${TMPDIR:-/tmp}/hf_preflight_resp.txt" -w '%{http_code}' \
  -X POST "https://huggingface.co/api/repos/create" \
  -H "Authorization: Bearer ${HF_TOKEN}" \
  -H "Content-Type: application/json" \
  -d "$HF_CREATE_JSON")"
# 200/201 = created, 409 = already exists (valid write token); 401/403 = missing Write permission!
if [[ "$HF_CREATE_STATUS" != "200" && "$HF_CREATE_STATUS" != "201" && "$HF_CREATE_STATUS" != "409" ]]; then
  HF_CREATE_ERR="$(cat "${TMPDIR:-/tmp}/hf_preflight_resp.txt" 2>/dev/null || true)"
  rm -f "${TMPDIR:-/tmp}/hf_preflight_resp.txt"
  die "HF_TOKEN cannot create/write '${HF_REPO}' (HTTP ${HF_CREATE_STATUS}): ${HF_CREATE_ERR}. Create a Write token at https://huggingface.co/settings/tokens and update .env."
fi
rm -f "${TMPDIR:-/tmp}/hf_preflight_resp.txt"
log "Verified Hugging Face write/create access for '${HF_REPO}' (HTTP ${HF_CREATE_STATUS})."

log "Checking Colab CLI authentication..."
colab_retry sessions >/dev/null || die "Colab CLI is not authenticated. Run 'colab sessions' (or 'colab --auth adc sessions') once first."

# ---------------------------------------------------------------------------
# 3. Cleanup trap — NEVER kills a running A100 on a transient local hiccup!
#    Releases the VM on: explicit Ctrl+C/TERM, completed job (STOP_VM=1),
#    or remote job failure when STOP_ON_REMOTE_FAILURE=1.
# ---------------------------------------------------------------------------
STOP_VM=0
WORK_TMP="$(mktemp -d)"

cleanup() {
  local exit_code=$?
  rm -rf "$WORK_TMP"
  if [[ "$STOP_VM" -eq 1 ]]; then
    log "Stopping Colab session '${SESSION}' to release compute units..."
    colab_cmd stop -s "$SESSION" >/dev/null 2>&1 || true
    STOP_VM=0
  fi
  exit "$exit_code"
}

on_interrupt() {
  log "Interrupt received; releasing Colab session '${SESSION}'..."
  STOP_VM=1
  exit 130
}

trap cleanup EXIT
trap on_interrupt INT TERM

# Helper: verify allocated VM hardware matches GPU_TYPE and >= MIN_VRAM_MIB
verify_target_gpu() {
  local check_py="${WORK_TMP}/check_hw.py"
  cat > "$check_py" <<'PY'
import os, subprocess
gpu = subprocess.check_output(
    ["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
    text=True,
).strip()
ram_gb = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") / (1024**3)
print(f"HW|{gpu}|{ram_gb:.1f}")
PY
  local hw_out hw_line gpu_part ram_gb gpu_name vram_mib
  hw_out="$(colab_exec_file_retry "$check_py" 60 8 || true)"
  hw_line="$(printf '%s\n' "$hw_out" | grep '^HW|' | tail -n 1 || true)"
  if [[ -z "$hw_line" ]]; then
    return 1
  fi
  gpu_part="$(printf '%s' "$hw_line" | cut -d'|' -f2)"
  ram_gb="$(printf '%s' "$hw_line" | cut -d'|' -f3)"
  gpu_name="$(printf '%s' "$gpu_part" | cut -d',' -f1 | xargs)"
  vram_mib="$(printf '%s' "$gpu_part" | cut -d',' -f2 | xargs)"
  log "Hardware check: GPU='${gpu_name}', VRAM=${vram_mib} MiB, System RAM=${ram_gb} GiB"
  local gpu_match=0
  case "$GPU_TYPE_UPPER" in
    H100) [[ "$gpu_name" == *"H100"* ]] && gpu_match=1 ;;
    A100) [[ "$gpu_name" == *"A100"* ]] && gpu_match=1 ;;
    G4)   [[ "$gpu_name" == *"RTX PRO 6000"* || "$gpu_name" == *"Blackwell"* || "$gpu_name" == *"6000"* ]] && gpu_match=1 ;;
    L4)   [[ "$gpu_name" == *"L4"* ]] && gpu_match=1 ;;
    *)    gpu_match=1 ;;
  esac
  [[ "$gpu_match" -eq 1 && "${vram_mib:-0}" -ge "$MIN_VRAM_MIB" ]]
}

# ---------------------------------------------------------------------------
# 4. Reuse existing live target GPU session OR poll until Colab grants one
# ---------------------------------------------------------------------------
REUSED=0
if colab_cmd status -s "$SESSION" >/dev/null 2>&1; then
  log "Found existing Colab session '${SESSION}'. Checking if it matches ${GPU_TYPE_UPPER} (>= ${MIN_VRAM_MIB} MiB)..."
  if verify_target_gpu; then
    log "Re-attaching to existing ${GPU_TYPE_UPPER} session '${SESSION}'!"
    REUSED=1
  else
    log "Existing session '${SESSION}' is unreachable or does not match ${GPU_TYPE_UPPER}; stopping it..."
    colab_cmd stop -s "$SESSION" >/dev/null 2>&1 || true
  fi
fi

if [[ "$REUSED" -eq 0 ]]; then
  attempt=0
  while true; do
    attempt=$((attempt + 1))
    if [[ "$MAX_RETRIES" -gt 0 && "$attempt" -gt "$MAX_RETRIES" ]]; then
      die "Reached MAX_RETRIES=${MAX_RETRIES} without obtaining a ${GPU_TYPE_UPPER} runtime."
    fi

    log "Attempt #${attempt}: requesting Colab ${GPU_TYPE_UPPER} (${COLAB_NEW_FLAGS[*]})..."
    if colab_cmd new -s "$SESSION" "${COLAB_NEW_FLAGS[@]}"; then
      log "Session '${SESSION}' allocated. Waiting 5s for proxy to settle before hardware check..."
      sleep 5
      if verify_target_gpu; then
        log "Confirmed ${GPU_TYPE_UPPER} target met!"
        break
      else
        log "Hardware below target (need ${GPU_TYPE_UPPER} with >= ${MIN_VRAM_MIB} MiB VRAM). Releasing VM and retrying..."
        colab_cmd stop -s "$SESSION" >/dev/null 2>&1 || true
      fi
    else
      log "Colab rejected ${GPU_TYPE_UPPER} allocation (capacity unavailable)."
    fi

    log "Sleeping ${RETRY_SECONDS}s before next attempt..."
    sleep "$RETRY_SECONDS"
  done
fi

# ---------------------------------------------------------------------------
# 5. Generate self-contained detached worker `/content/run_remote.py` & config
# ---------------------------------------------------------------------------
CONFIG_JSON="${WORK_TMP}/job_config.json"
python3 - "$CONFIG_JSON" \
  "$HF_REPO" "$GGUF_NAME" "$EPOCHS" "$LR" "$BATCH_SIZE" "$GRAD_ACCUM" "$MAX_SEQ_LENGTH" "$NEFTUNE_ALPHA" <<'PY'
import json, sys
cfg = {
    "hf_repo": sys.argv[2],
    "gguf_name": sys.argv[3],
    "epochs": sys.argv[4],
    "lr": sys.argv[5],
    "batch_size": sys.argv[6],
    "grad_accum": sys.argv[7],
    "max_seq_length": sys.argv[8],
    "neftune_alpha": sys.argv[9],
}
with open(sys.argv[1], "w", encoding="utf-8") as f:
    json.dump(cfg, f, indent=2)
PY

REMOTE_WORKER="${WORK_TMP}/run_remote.py"
cat > "$REMOTE_WORKER" <<'REMOTE_PY'
#!/usr/bin/env python3
"""Detached remote worker for scrobbl.rs Nanbeige4.3-3B Full bf16 Fine-Tuning.

Runs completely independently of any Jupyter WebSocket connection:
  - Writes incremental progress to /content/out/job.log
  - Writes state to /content/out/job.status (RUNNING / DONE / FAILED:<msg>)
  - Writes per-stage marker files (.stage_*_ok) so restarts never redo finished stages
"""
from __future__ import annotations

import gc
import hashlib
import json
import os
import shutil
import subprocess
import sys
import traceback
from pathlib import Path

OUT = Path("/content/out")
OUT.mkdir(parents=True, exist_ok=True)
STATUS_FILE = OUT / "job.status"
DATA_DIR = Path("/content/ask-sft-v2")
TOKEN_DST = Path("/content/.hf_token")


def log(msg: str) -> None:
    print(f"[remote] {msg}", flush=True)


def set_status(text: str) -> None:
    tmp = OUT / "job.status.tmp"
    tmp.write_text(text + "\n", encoding="utf-8")
    tmp.replace(STATUS_FILE)


def locate(name: str) -> Path:
    for candidate in (Path("/content") / name, Path("/") / name, Path.cwd() / name):
        if candidate.is_file():
            return candidate
    raise FileNotFoundError(f"Uploaded file not found: {name} (cwd={Path.cwd()})")


def run_cmd(cmd: list[str], env: dict[str, str] | None = None) -> None:
    log("$ " + " ".join(cmd))
    subprocess.run(cmd, env=env, check=True)


def stage_done(name: str) -> bool:
    return (OUT / f".stage_{name}_ok").exists()


def mark_stage(name: str) -> None:
    (OUT / f".stage_{name}_ok").write_text("ok\n", encoding="utf-8")


def main() -> None:
    set_status("RUNNING")
    cfg = json.loads(locate("job_config.json").read_text(encoding="utf-8"))
    hf_repo = cfg["hf_repo"]
    gguf_name = cfg["gguf_name"]

    # Ensure token is secured at /content/.hf_token
    if not TOKEN_DST.is_file():
        token_src = locate("hf_token.txt")
        shutil.move(str(token_src), str(TOKEN_DST))
    os.chmod(TOKEN_DST, 0o600)

    # ------------------------------------------------------------------
    # Stage 1: Unpack dataset, install pinned dependencies, verify HF & BOS
    # ------------------------------------------------------------------
    if not stage_done("deps"):
        log("=== STAGE 1/5: Unpacking dataset & installing dependencies ===")
        zip_src = locate("ask-sft-v2.zip")
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        run_cmd(["unzip", "-qo", str(zip_src), "-d", str(DATA_DIR)])

        # Pin transformers==4.51.3 matching Nanbeige/Nanbeige4.3-3B modeling_nanbeige.py.
        # Explicitly upgrade protobuf>=7.36.1 to match sentencepiece's compiled protobuf gencode.
        run_cmd([sys.executable, "-m", "pip", "install", "-q", "--upgrade", "pip"])
        run_cmd(
            [
                sys.executable, "-m", "pip", "install", "-q", "--upgrade",
                "transformers==4.51.3",
                "peft>=0.14.0,<0.16.0",
                "accelerate>=1.3.0",
                "datasets>=3.2.0",
                "bitsandbytes>=0.45.0",
                "safetensors>=0.4.5",
                "huggingface_hub>=0.28.0,<1.0.0",
                "sentencepiece>=0.2.3",
                "protobuf>=7.36.1",
                "pyyaml>=5.1",
            ]
        )

        # Verify bitsandbytes CUDA support upfront before starting training
        import bitsandbytes as bnb
        log(f"Verified bitsandbytes {bnb.__version__} loaded cleanly.")

        # Verify HF write access BEFORE spending hours training
        from huggingface_hub import HfApi
        token = TOKEN_DST.read_text(encoding="utf-8").strip()
        api = HfApi(token=token)
        api.create_repo(repo_id=hf_repo, repo_type="model", exist_ok=True)
        log(f"Verified Hugging Face repo write access: {hf_repo}")

        # Verify tokenizer single-BOS & EOS parity
        from transformers import AutoTokenizer
        tok = AutoTokenizer.from_pretrained("Nanbeige/Nanbeige4.3-3B", trust_remote_code=True)
        with (DATA_DIR / "train.jsonl").open(encoding="utf-8") as f:
            sample = json.loads(f.readline())
        p_ids = tok(sample["prompt"], add_special_tokens=False)["input_ids"]
        c_ids = tok(sample["completion"], add_special_tokens=False)["input_ids"]
        assert p_ids[0] == tok.bos_token_id and p_ids[1] != tok.bos_token_id, "Duplicate BOS detected!"
        assert c_ids[-1] == tok.eos_token_id, "Missing <|im_end|> EOS token!"
        log(f"Tokenizer check PASSED (prompt_tokens={len(p_ids)}, completion_tokens={len(c_ids)})")
        mark_stage("deps")
    else:
        log("Stage 1/5 (deps) already completed; skipping.")

    # ------------------------------------------------------------------
    # Stage 2: Preset B — Full bf16 Fine-Tuning of Nanbeige/Nanbeige4.3-3B
    # ------------------------------------------------------------------
    if not stage_done("train"):
        log("=== STAGE 2/5: Full bf16 Fine-Tuning (Preset B) ===")
        env = dict(os.environ)
        env["PYTHONUNBUFFERED"] = "1"
        env["PYTORCH_CUDA_ALLOC_CONF"] = "expandable_segments:True"
        run_cmd(
            [
                sys.executable, "-u", str(DATA_DIR / "train.py"),
                "--data", str(DATA_DIR),
                "--out", str(OUT),
                "--base", "Nanbeige/Nanbeige4.3-3B",
                "--mode", "full",
                "--epochs", str(cfg["epochs"]),
                "--lr", str(cfg["lr"]),
                "--batch-size", str(cfg["batch_size"]),
                "--grad-accum", str(cfg["grad_accum"]),
                "--max-seq-length", str(cfg["max_seq_length"]),
                "--neftune-alpha", str(cfg["neftune_alpha"]),
                "--eval-steps", "200",
                "--save-steps", "200",
                "--resume",
            ],
            env=env,
        )
        # Clean checkpoints after merged-bf16 is saved to free local disk space
        shutil.rmtree(OUT / "checkpoints", ignore_errors=True)
        mark_stage("train")
    else:
        log("Stage 2/5 (train) already completed; skipping.")

    # ------------------------------------------------------------------
    # Stage 3: Smoke test on all 5 issue #258 Italian queries + eval probes
    # ------------------------------------------------------------------
    if not stage_done("smoke"):
        log("=== STAGE 3/5: Smoke test on issue #258 & eval probes ===")
        import torch
        from transformers import AutoModelForCausalLM, AutoTokenizer

        merged_dir = OUT / "merged-bf16"
        tok = AutoTokenizer.from_pretrained(str(merged_dir), trust_remote_code=True)
        model = AutoModelForCausalLM.from_pretrained(
            str(merged_dir),
            trust_remote_code=True,
            torch_dtype=torch.bfloat16,
            device_map="auto",
        )
        model.eval()

        with (DATA_DIR / "validation.jsonl").open(encoding="utf-8") as f:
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

        (OUT / "smoke_test.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
        del model
        gc.collect()
        torch.cuda.empty_cache()
        mark_stage("smoke")
    else:
        log("Stage 3/5 (smoke) already completed; skipping.")

    # ------------------------------------------------------------------
    # Stage 4: Convert merged-bf16 -> BF16 GGUF -> Q6_K GGUF via llama.cpp
    # ------------------------------------------------------------------
    if not stage_done("gguf"):
        log(f"=== STAGE 4/5: Converting merged-bf16 to {gguf_name} (Q6_K) ===")
        gguf_dir = OUT / "gguf"
        gguf_dir.mkdir(parents=True, exist_ok=True)
        bf16_path = Path("/content/scrobbl-ask-nanbeige4.3-3b-sql-BF16.gguf")
        q6_path = gguf_dir / gguf_name
        llama_dir = Path("/content/llama.cpp")

        if not llama_dir.exists():
            run_cmd(["git", "clone", "--depth", "1", "https://github.com/ggml-org/llama.cpp", str(llama_dir)])
        # Install ONLY the bundled gguf-py package (--no-deps) so llama.cpp's legacy
        # requirements.txt never downgrades protobuf/torch/transformers!
        run_cmd([sys.executable, "-m", "pip", "install", "-q", "--no-deps", "-e", str(llama_dir / "gguf-py")])
        run_cmd(
            [
                "cmake", "-S", str(llama_dir), "-B", str(llama_dir / "build"),
                "-DGGML_CUDA=OFF", "-DLLAMA_BUILD_TESTS=OFF",
            ]
        )
        run_cmd(
            [
                "cmake", "--build", str(llama_dir / "build"),
                "--target", "llama-quantize", "-j", str(os.cpu_count() or 4),
            ]
        )
        run_cmd(
            [
                sys.executable, str(llama_dir / "convert_hf_to_gguf.py"),
                str(OUT / "merged-bf16"),
                "--outfile", str(bf16_path),
                "--outtype", "bf16",
            ]
        )
        run_cmd(
            [str(llama_dir / "build/bin/llama-quantize"), str(bf16_path), str(q6_path), "Q6_K"]
        )
        bf16_path.unlink(missing_ok=True)

        h = hashlib.sha256()
        with q6_path.open("rb") as f:
            for chunk in iter(lambda: f.read(8 * 1024 * 1024), b""):
                h.update(chunk)
        sha = h.hexdigest()
        size = q6_path.stat().st_size
        summary = f"file: {q6_path.name}\nsize_bytes: {size}\nsha256: {sha}\n"
        (OUT / "SHA256SUMS.txt").write_text(summary, encoding="utf-8")
        log(summary.strip())
        mark_stage("gguf")
    else:
        log("Stage 4/5 (gguf) already completed; skipping.")

    # ------------------------------------------------------------------
    # Stage 5: Upload Q6_K GGUF + metadata to Hugging Face and wipe token
    # ------------------------------------------------------------------
    if not stage_done("upload"):
        log(f"=== STAGE 5/5: Uploading {gguf_name} to Hugging Face ({hf_repo}) ===")
        from huggingface_hub import HfApi

        token = TOKEN_DST.read_text(encoding="utf-8").strip()
        api = HfApi(token=token)
        api.create_repo(repo_id=hf_repo, repo_type="model", exist_ok=True)

        commit_gguf = api.upload_file(
            path_or_fileobj=str(OUT / "gguf" / gguf_name),
            path_in_repo=gguf_name,
            repo_id=hf_repo,
            repo_type="model",
            commit_message="Upload Nanbeige4.3-3B Ask SQL full fine-tune (Q6_K)",
        )
        api.upload_file(
            path_or_fileobj=str(OUT / "SHA256SUMS.txt"),
            path_in_repo="SHA256SUMS.txt",
            repo_id=hf_repo,
            repo_type="model",
            commit_message=f"Add SHA256 and byte size for {gguf_name}",
        )
        api.upload_file(
            path_or_fileobj=str(OUT / "smoke_test.txt"),
            path_in_repo="smoke_test.txt",
            repo_id=hf_repo,
            repo_type="model",
            commit_message="Add post-training smoke test outputs",
        )
        rev = getattr(commit_gguf, "oid", "") or getattr(commit_gguf, "commit_url", "")
        result = (
            f"repo: {hf_repo}\n"
            f"file: {gguf_name}\n"
            f"commit_url: {commit_gguf.commit_url}\n"
            f"revision: {rev}\n"
        )
        (OUT / "UPLOAD_RESULT.txt").write_text(result, encoding="utf-8")
        log(result.strip())
        TOKEN_DST.unlink(missing_ok=True)
        mark_stage("upload")
    else:
        log("Stage 5/5 (upload) already completed; skipping.")

    set_status("DONE")
    log("=== ALL STAGES COMPLETED SUCCESSFULLY ===")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        tb = traceback.format_exc()
        print(tb, flush=True)
        set_status(f"FAILED:{type(exc).__name__}: {exc}")
        sys.exit(1)
REMOTE_PY

# ---------------------------------------------------------------------------
# 6. Check if remote detached worker is already running; if not, upload & launch
# ---------------------------------------------------------------------------
CHECK_RUNNING_PY="${WORK_TMP}/check_running.py"
cat > "$CHECK_RUNNING_PY" <<'PY'
import os
from pathlib import Path
pid_file = Path("/content/out/job.pid")
status_file = Path("/content/out/job.status")
alive = False
if pid_file.is_file():
    try:
        pid = int(pid_file.read_text().strip())
        os.kill(pid, 0)
        alive = True
    except Exception:
        alive = False
status = status_file.read_text().strip() if status_file.is_file() else "NONE"
print(f"STATE|{1 if alive else 0}|{status}")
PY

STATE_OUT="$(colab_exec_file_retry "$CHECK_RUNNING_PY" 60 12)"
STATE_LINE="$(printf '%s\n' "$STATE_OUT" | grep '^STATE|' | tail -n 1 || true)"
REMOTE_ALIVE="$(printf '%s' "$STATE_LINE" | cut -d'|' -f2)"
REMOTE_STATUS="$(printf '%s' "$STATE_LINE" | cut -d'|' -f3-)"

if [[ "$REMOTE_ALIVE" == "1" ]]; then
  log "Detached remote worker is ALREADY running (status=${REMOTE_STATUS}); attaching to its log stream!"
elif [[ "$REMOTE_STATUS" == "DONE" ]]; then
  log "Remote worker already finished with DONE! Proceeding straight to downloading summaries."
else
  log "Uploading dataset zip, job config, remote worker, and HF token to Colab VM..."
  colab_retry upload -s "$SESSION" "$ZIP_PATH" content/ask-sft-v2.zip
  colab_retry upload -s "$SESSION" "$CONFIG_JSON" content/job_config.json
  colab_retry upload -s "$SESSION" "$REMOTE_WORKER" content/run_remote.py

  TMP_TOKEN_FILE="${WORK_TMP}/hf_token.txt"
  chmod 700 "$WORK_TMP"
  printf '%s' "$HF_TOKEN" > "$TMP_TOKEN_FILE"
  chmod 600 "$TMP_TOKEN_FILE"
  colab_retry upload -s "$SESSION" "$TMP_TOKEN_FILE" content/hf_token.txt
  rm -f "$TMP_TOKEN_FILE"

  LAUNCH_PY="${WORK_TMP}/launch_remote.py"
  cat > "$LAUNCH_PY" <<'PY'
import os, shutil, subprocess, sys
from pathlib import Path

out = Path("/content/out")
out.mkdir(parents=True, exist_ok=True)

worker = None
for c in (Path("/content/run_remote.py"), Path("/run_remote.py")):
    if c.is_file():
        worker = c
        break
assert worker is not None, "run_remote.py not found after upload"
if worker != Path("/content/run_remote.py"):
    shutil.move(str(worker), "/content/run_remote.py")

(out / "job.status").write_text("RUNNING\n", encoding="utf-8")
log_handle = open("/content/out/job.log", "ab")
proc = subprocess.Popen(
    [sys.executable, "-u", "/content/run_remote.py"],
    stdin=subprocess.DEVNULL,
    stdout=log_handle,
    stderr=subprocess.STDOUT,
    start_new_session=True,
    cwd="/content",
)
(out / "job.pid").write_text(f"{proc.pid}\n", encoding="utf-8")
print(f"LAUNCHED|{proc.pid}")
PY

  LAUNCH_OUT="$(colab_exec_file_retry "$LAUNCH_PY" 60 12)"
  LAUNCH_PID="$(printf '%s\n' "$LAUNCH_OUT" | grep '^LAUNCHED|' | tail -n 1 | cut -d'|' -f2 || true)"
  [[ -n "$LAUNCH_PID" ]] || die "Failed to launch detached remote worker."
  log "Detached remote worker launched cleanly on A100 VM (PID=${LAUNCH_PID})."
fi

# ---------------------------------------------------------------------------
# 7. Resilient polling loop: tail /content/out/job.log & wait for DONE/FAILED
#    WebSocket drops NEVER interrupt the remote A100 job!
# ---------------------------------------------------------------------------
LOG_OFFSET=0
CONSECUTIVE_POLL_ERRORS=0
MAX_CONSECUTIVE_POLL_ERRORS=40

while true; do
  POLL_PY="${WORK_TMP}/poll.py"
  cat > "$POLL_PY" <<PY
import os
from pathlib import Path

offset = ${LOG_OFFSET}
log_path = Path("/content/out/job.log")
status_path = Path("/content/out/job.status")
pid_path = Path("/content/out/job.pid")

chunk = ""
new_offset = offset
if log_path.is_file():
    size = log_path.stat().st_size
    if size < offset:
        offset = 0
    if size > offset:
        with log_path.open("rb") as f:
            f.seek(offset)
            # Read at most 64 KiB per poll so stdout stays snappy
            data = f.read(65536)
        new_offset = offset + len(data)
        chunk = data.decode("utf-8", errors="replace")

alive = False
if pid_path.is_file():
    try:
        os.kill(int(pid_path.read_text().strip()), 0)
        alive = True
    except Exception:
        alive = False

status = status_path.read_text().strip() if status_path.is_file() else "UNKNOWN"
print(f"POLL_META|{new_offset}|{1 if alive else 0}|{status}")
if chunk:
    print("POLL_LOG_BEGIN")
    print(chunk, end="" if chunk.endswith("\n") else "\n")
    print("POLL_LOG_END")
PY

  if POLL_OUT="$(colab_exec_file_retry "$POLL_PY" 60 6)"; then
    CONSECUTIVE_POLL_ERRORS=0
    META_LINE="$(printf '%s\n' "$POLL_OUT" | grep '^POLL_META|' | tail -n 1 || true)"
    if [[ -n "$META_LINE" ]]; then
      LOG_OFFSET="$(printf '%s' "$META_LINE" | cut -d'|' -f2)"
      ALIVE_FLAG="$(printf '%s' "$META_LINE" | cut -d'|' -f3)"
      STATUS_STR="$(printf '%s' "$META_LINE" | cut -d'|' -f4-)"

      # Print any new remote log lines
      if printf '%s\n' "$POLL_OUT" | grep -q '^POLL_LOG_BEGIN$'; then
        printf '%s\n' "$POLL_OUT" | sed -n '/^POLL_LOG_BEGIN$/,/^POLL_LOG_END$/p' | sed '1d;$d'
      fi

      if [[ "$STATUS_STR" == "DONE" ]]; then
        log "Remote pipeline reported DONE!"
        break
      elif [[ "$STATUS_STR" == FAILED:* ]]; then
        log "Remote pipeline reported failure: ${STATUS_STR}"
        if [[ "$STOP_ON_REMOTE_FAILURE" -eq 1 ]]; then
          STOP_VM=1
        fi
        die "Training pipeline failed remotely (${STATUS_STR})."
      elif [[ "$ALIVE_FLAG" == "0" && "$STATUS_STR" == "RUNNING" ]]; then
        log "WARNING: Remote worker PID exited unexpectedly while status=RUNNING."
        if [[ "$STOP_ON_REMOTE_FAILURE" -eq 1 ]]; then
          STOP_VM=1
        fi
        die "Remote worker died unexpectedly (check logs above — possible OOM or VM preempt)."
      fi
    fi
  else
    CONSECUTIVE_POLL_ERRORS=$((CONSECUTIVE_POLL_ERRORS + 1))
    log "Transient poll failure (${CONSECUTIVE_POLL_ERRORS}/${MAX_CONSECUTIVE_POLL_ERRORS}); remote A100 job continues undisturbed..."
    if [[ "$CONSECUTIVE_POLL_ERRORS" -ge "$MAX_CONSECUTIVE_POLL_ERRORS" ]]; then
      die "Lost contact with Colab session '${SESSION}' for ${MAX_CONSECUTIVE_POLL_ERRORS} consecutive polls. Re-run this script to re-attach if the session is still alive."
    fi
  fi

  sleep "$POLL_SECONDS"
done

# ---------------------------------------------------------------------------
# 8. Download summary artifacts locally and stop the A100 VM
# ---------------------------------------------------------------------------
log "Downloading SHA256SUMS.txt, smoke_test.txt, and UPLOAD_RESULT.txt locally..."
colab_retry download -s "$SESSION" content/out/SHA256SUMS.txt "${SCRIPT_DIR}/SHA256SUMS.txt"
colab_retry download -s "$SESSION" content/out/smoke_test.txt "${SCRIPT_DIR}/smoke_test.txt"
colab_retry download -s "$SESSION" content/out/UPLOAD_RESULT.txt "${SCRIPT_DIR}/UPLOAD_RESULT.txt"

# Release the A100 VM cleanly on EXIT now that everything is safely on Hugging Face + local disk
STOP_VM=1

log "ALL DONE! Summary saved locally:"
log "  - ${SCRIPT_DIR}/SHA256SUMS.txt"
log "  - ${SCRIPT_DIR}/UPLOAD_RESULT.txt"
log "  - ${SCRIPT_DIR}/smoke_test.txt"
cat "${SCRIPT_DIR}/SHA256SUMS.txt"
cat "${SCRIPT_DIR}/UPLOAD_RESULT.txt"
