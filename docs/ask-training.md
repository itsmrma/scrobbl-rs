# Training the Ask SQL model

Ask ships **Nanbeige4.3 3B** (`nanbeige4.3-3b-q4_k_m` for CPU-only hosts and `nanbeige4.3-3b-q6_k` for higher precision, Apache-2.0 Looped Transformer). Out of the box it reads the projection schema and the rules in the prompt and writes SQLite well, but because its pre-training focuses on English and Chinese (`en`/`zh`), fine-tuning on bilingual English/Italian scrobbl.rs SQL makes both Italian comprehension and domain conventions (multi-artist tracks, editions, `counted`, relative dates, daily averages, streaks, and Spotify export columns) much more reliable. See also the step-by-step [Colab fine-tuning guide for Nanbeige4.3-3B](ask-training-nanbeige-colab.md).

The training pipeline is reproducible and synthetic. It never reads an archive.

## 1. What the model must learn

Every question is answered from the [Ask projection](ask-projection.md). The
model must handle every table and column in it. A test
(`every_projection_column_is_taught_by_some_template`) fails if any column of
`projection::TABLES` has no training template.

| Area | Columns | Example questions |
| --- | --- | --- |
| Volume | `listens.counted`, `local_year`, `local_month`, `local_date`, `week_date` | plays per year/month/day, this week, last month, the last *N* days, yesterday |
| Time | `listened_ms`, `duration_kind` | total, per artist/device/year; actual-only time; unknown durations |
| Entities | `artists`, `albums`, `tracks`, `track_artists.ordinal`, `album_artists`, `edition_key`, `duration_ms` | top N with ties, featured artists, collaborations, editions, longest tracks, rank position |
| Calendar | `calendar.*`, `weekday`, `local_hour`, `played_at_local`, `played_at_ms` | streaks, longest gaps, silent days, weekday/hour habits, first/last play |
| Device | `platform`, `device_type`, raw `device` | phone vs computer, Android/iPhone/Xbox/Alexa, top artists per platform |
| Spotify context | `country`, `shuffle`, `skipped`, `offline`, `reason_start`, `reason_end` | listening abroad, shuffle share, skip rate, songs finished, hand-picked artists |
| Provenance | `sources`, `needs_review`, `meta.*`, `week_start` | plays per source, duplicates to review, data freshness |
| Conversation | previous question + SQL | "And in 2024?" follow-ups |
| Refusals | — | weather, writes ("delete my plays"), data the archive lacks (genres, podcasts, BPM) |

The Spotify export `platform` string is unusable for a small model: real exports
mix `ios`, `iOS 14.4 (iPhone12,1)`, `Windows 10 (…)`, `Partner amazon_salmon
Amazon;Echo_Dot;…` and `not_applicable`. The projection groups it into
`platform` (`android`, `ios`, `windows`, `macos`, `linux`, `web`, `xbox`,
`playstation`, `alexa`, `sonos`, `google_cast`, `tv`, `car`, `other`) and
`device_type` (`phone`, `tablet`, `computer`, `web`, `console`, `speaker`, `tv`,
`car`, `other`). Placeholder values become `NULL`
(`projection::classify_platform`). The schema also lists the known
`reason_start`/`reason_end` codes, so a question like "songs I skipped" maps to
real values.

## 2. Dataset

- **Templates:** `evals/ask/train_templates.json` holds 182 templates (171 with SQL, 11 refusal families covering ~6% of examples). Each has rich English and Italian paraphrases (weighted toward Italian for `Nanbeige4.3-3B`), the reference SQL with placeholders, the answer kind, columns, and title/computed text in both languages. Several templates also generate multi-turn follow-ups and sanitized SQL repair rounds (`prompt::build_sql_repair_prompt`).
- **Generator:** `src/ask/training.rs` fills the placeholders from expanded entity/date/season pools and applies deterministic casing, missing-accent, and Italian/English music-slang surface augmentation (~30% of samples, e.g. lowercase artist/track names like `enna alouette`, `bts`, `damidami`) while keeping SQL case-insensitive (`LOWER(...)`). Each example gets a varying "today" between 2025 and 2026 so relative windows ("this month", "last 30 days", "from the start of October until today") become exact dates.
- **Exact runtime format:** each record's `prompt` is `prompt::build_sql_prompt_with_previous(...)` (or `prompt::build_sql_repair_prompt(...)` for repair rounds), ending with the empty `<think>` block. Each `completion` is the JSON object in grammar field order (`title`, `computed`, `answer_kind`, `sql`, `columns`) followed by `<|im_end|>`. Both `scripts/ask-training/train.py` (`add_special_tokens=False`) and `src/ask/runtime.rs` (`should_add_bos`) avoid duplicating `<|im_start|>` for `Nanbeige4.3-3B`.
- **Execution-guided validation:** `ask-train-data` and the `ask::training` tests run every template against the multi-year synthetic training fixture (`fixture::build_training_fixture`) to verify sandbox compliance, exact declared columns, **non-vacuity** (every SQL template returns real non-empty rows), and **`history_link` `/music/...` entity linking**, plus optional LLM-as-a-Judge auditing via `scripts/ask-training/judge_dataset.py`.
- **Held out:** questions from `evals/ask/sql_corpus.jsonl` are aggressively normalized (lowercase, stripped accents/punctuation) and never generated (`evaluation_questions_never_enter_the_training_data`). That corpus stays the test set.

Generate it (about 21,000+ verified examples with `--samples 8`):

```bash
cargo run --locked --no-default-features --bin ask-train-data -- \
  --out ../ask-sft-v2 --samples 8 --seed 2026
```

The output is `train.jsonl` (~95%) and `validation.jsonl` (~5%, split by a stable hash of the example id). Each prompt is roughly 4.5–5.5k tokens.

## 3. Training recipe

`scripts/ask-training/train.py` uses standard Hugging Face `transformers` + `peft` (`trust_remote_code=True`) on one bf16 CUDA GPU (Colab **A100 80GB** / **A100 40GB** recommended; see [Colab fine-tuning guide for Nanbeige4.3-3B](ask-training-nanbeige-colab.md) for all copy-paste Colab cells and `Q6_K` GGUF export):

```bash
python -m venv .venv && . .venv/bin/activate
pip install -r scripts/ask-training/requirements.txt
python scripts/ask-training/train.py \
  --data ../ask-sft-v2 --out ../ask-nanbeige43-3b-sql \
  --base Nanbeige/Nanbeige4.3-3B --mode lora --rank 64 --alpha 128 \
  --train-embeddings --epochs 3 --merge
```

| Choice | Value | Why |
| --- | --- | --- |
| Base | `Nanbeige/Nanbeige4.3-3B` (16-bit bf16, `trust_remote_code=True`) | Apache-2.0 3B Looped Transformer (`num_loops = 2`), natively supported by `llama-cpp-2 = "=0.1.161"` |
| Method | High-rank bf16 LoRA (`r=64, α=128`, all attention + MLP + optional `embed_tokens`/`lm_head`) or Full bf16 FT on A100 80GB | High capacity for both complex SQLite patterns and Italian adaptation |
| Loss | Exact completion-only masking (`-100` on prompt tokens, `add_special_tokens=False`) | Learn the JSON + SQL + Italian/English copy without duplicating BOS or fitting the 5k-token schema |
| Schedule | 3 epochs (LoRA) / 2 epochs (Full), cosine LR, 4% warm-up, effective batch 16, NEFTune `α=5` | Keep the best checkpoint by validation loss |
| Context | 6,144 tokens | Prompt plus answer; stops immediately if an example exceeds the limit |
| Export | `llama.cpp` `convert_hf_to_gguf.py` (`conversion/nanbeige.py`) -> `llama-quantize ... Q6_K` | Matches the curated 6-bit `Q6_K` catalog tier with near-bf16 fidelity |

## 4. Acceptance gate

A fine-tune replaces the base model only if, on the held-out corpus:

1. `ask-eval` (`cargo run --release --bin ask-eval -- --model <gguf>`) scores
   **strictly more correct answers** than base `Nanbeige4.3-3B-Q6_K` on the same
   machine, in both English and Italian;
2. no `unsupported` case regresses into SQL, and no answer leaves the
   sandbox's read-only rules;
3. p95 latency stays within 10% of the base model, because the quantisation
   and size are unchanged;
4. `tests/ask_runtime.rs` (`cargo test --test ask_runtime -- --ignored` with
   `SCROBBL_TEST_MODEL`) still passes.

Keep the evaluation report under `docs/reports/` next to the existing
[Ask SQL evaluation report](reports/ask-eval-sql.md).

## 5. Shipping the trained model

1. Publish the GGUF under the project's Hugging Face account, for example
   `itsmrma/scrobbl-ask-nanbeige4.3-3b-sql-GGUF`, under Apache-2.0 like the base
   model, with a model card that links this document and the evaluation report.
2. Replace the single entry in `src/ai/catalog.rs` with the new repository,
   **pinned revision, file name, exact byte size and LFS SHA-256** read from the
   Hugging Face API. Never guess a checksum. Keep the id stable or add a
   migration of `ai_active_model`.
3. Update the table in [docs/ai.md](ai.md) and the catalog test.

Until then, anyone can try a fine-tune without a release: copy the `.gguf` into
`<data_dir>/models/<folder>/` or set **Settings → AI → Custom local model path**.
`validate_gguf_file` checks it like any custom model.

## 6. Improving it over time

- When Ask answers a question wrongly, write a template for that question shape
  (not the personal value). The sandbox test proves the reference SQL. Then
  regenerate the data and retrain from the base model or the previous adapter.
- Prefer new *shapes* over more samples of an existing shape. Add paraphrases in
  both languages, including informal wording and typos.
- Never train on archive rows, real result values or owner-edited SQL copied
  from an instance. Ask's privacy promise covers the training data too.
