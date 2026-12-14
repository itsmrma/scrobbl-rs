# Ask SQL fine-tune evaluation (`Nanbeige4.3 3B`, SFT v2, Colab A100)

This report records the offline evaluation of the `Nanbeige/Nanbeige4.3-3B` fine-tune produced for [#258](https://github.com/itsmrma/scrobbl-rs/issues/258) following [Training the Ask SQL model](../ask-training.md) and the [Colab fine-tuning guide](../ask-training-nanbeige-colab.md).

## Artifact & conversion

- **Base model:** `Nanbeige/Nanbeige4.3-3B` (16-bit bf16, `trust_remote_code=True`)
- **Dataset:** `ask-sft-v2` (`ask-train-data --samples 8 --seed 2026`, 20,466 train / 1,086 validation examples, 182 templates, 12,239 IT / 9,313 EN)
- **Quantization:** `llama.cpp` `convert_hf_to_gguf.py` -> `llama-quantize` (`Q6_K`, `3,262.50 MiB`, `6.5633 BPW`)
- **Published artifact:** [`itsmrma/scrobbl-ask-nanbeige4.3-3b-sql-GGUF`](https://huggingface.co/itsmrma/scrobbl-ask-nanbeige4.3-3b-sql-GGUF)
  - **File:** `scrobbl-ask-nanbeige4.3-3b-sql-Q6_K.gguf`
  - **Revision:** `8615babf2de751ddc00034c15a6e639e495695d4`
  - **Size:** `3,424,946,720` bytes
  - **SHA-256:** `70e5a38b6b1755e64bdb9ffe817630e54de30b7e5831aad8e181de46d19e3f3c`

## Held-out SQL corpus (`evals/ask/sql_corpus.jsonl`)

Measured on Apple Silicon (`backend=cpu`, `--threads 8`, 2 warm-up turns, `context_tokens = 8192`, greedy decoding, `max_new_tokens = 1024`, fixture version 2, today `2025-02-01`):

| model | set | cases | correct | honest failure | wrong but plausible | p50 | p95 | TTFT p50 | TTFT p95 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `scrobbl-ask-nanbeige4.3-3b-sql-q6_k` | all | 26 | **25** | **0** | **1** | 21876 ms | 40843 ms | 3397 ms | 4514 ms |
| `scrobbl-ask-nanbeige4.3-3b-sql-q6_k` | en | 13 | **12** | **0** | **1** | 21876 ms | 50881 ms | 3136 ms | 3636 ms |
| `scrobbl-ask-nanbeige4.3-3b-sql-q6_k` | it | 13 | **13** | **0** | **0** | 22720 ms | 40843 ms | 3778 ms | 4548 ms |

### Remaining failure

Only 1 of 26 cases failed (`0` honest failures, `0` sandbox rejections, `0` malformed JSON/schema failures):

| case | language | outcome | detail |
| --- | --- | --- | --- |
| `sql-en-012` | en | `wrong_but_plausible` | `expected 1 columns, got 2` |

## Runtime integration (`tests/ask_runtime.rs`)

`SCROBBL_ASK_TIMEOUT_MS=180000 SCROBBL_TEST_MODEL=~/models/scrobbl-ask-nanbeige4.3-3b-sql-Q6_K.gguf cargo test --locked --release --test ask_runtime -- --ignored --nocapture` (`real_model_answers_three_supported_questions`) passed (`1 passed; 0 failed`):

- `"How many times did I listen to Björk?"` -> `SELECT COUNT(DISTINCT l.id) AS plays FROM listens l JOIN track_artists ta ON ta.track_id = l.track_id JOIN artists a ON a.id = ta.artist_id WHERE l.counted = 1 AND LOWER(a.name) = LOWER('Björk')`
- `"When did I first listen to Radiohead?"` -> `SELECT MIN(l.local_date) AS first_play FROM listens l JOIN track_artists ta ON ta.track_id = l.track_id JOIN artists a ON a.id = ta.artist_id WHERE l.counted = 1 AND LOWER(a.name) = LOWER('Radiohead')`
- `"How many plays did I have last month?"` -> `SELECT COUNT(*) AS plays FROM listens WHERE counted = 1 AND local_date >= '2026-11-01' AND local_date <= '2026-11-30'`

Note: with the default 90s timeout (`DEFAULT_TIMEOUT_MS = 90_000`) and 4 CPU threads hardcoded in `tests/ask_runtime.rs`, the cold first-turn prompt evaluation timed out at 92s (`SCROBBL_ASK_TIMEOUT_MS=180000` was needed for 4-thread CPU inference).

## Catalog pin

Pinned in `src/ai/catalog.rs` as:

- `nanbeige4.3-3b-q4_k_m` (recommended for CPU-only hosts): `itsmrma/scrobbl-ask-nanbeige4.3-3b-sql-GGUF` (`1dd96059e884a07b6f8e4efe37770b72821860ca`, `scrobbl-ask-nanbeige4.3-3b-sql-Q4_K_M.gguf`, `2,574,807,584` bytes, SHA-256 `b51a684cbc966f3810cd3da10f9b3ff44bccfbf10eeeb96be6d5dcd18873d643`).
  - Evaluated on x86_64 CPU (`backend=cpu`, `--threads 8`, `context_tokens = 8192`, greedy decoding, `max_new_tokens = 1024`, fixture version 2, today `2025-02-01`): **25 / 26** (`12/13` EN, `13/13` IT, `0` honest failures, `1` `wrong_but_plausible` on `sql-en-012`), `p50 = 32410 ms`, `p95 = 58315 ms`, `TTFT p50 = 2999 ms`, `TTFT p95 = 3800 ms`.
- `nanbeige4.3-3b-q6_k`: `itsmrma/scrobbl-ask-nanbeige4.3-3b-sql-GGUF` (`8615babf2de751ddc00034c15a6e639e495695d4`, `scrobbl-ask-nanbeige4.3-3b-sql-Q6_K.gguf`, `3,424,946,720` bytes, SHA-256 `70e5a38b6b1755e64bdb9ffe817630e54de30b7e5831aad8e181de46d19e3f3c`).
