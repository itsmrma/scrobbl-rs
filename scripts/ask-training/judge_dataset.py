#!/usr/bin/env python3
"""Optional LLM-as-a-Judge semantic auditor for Ask SFT training templates.

Audits distinct templates (or sampled JSONL records) against an OpenAI-compatible
chat completions endpoint (local or remote — never sends real archive rows,
only synthetic templates/questions and SQL) to catch subtle semantic bugs:
  - off-by-one date filters (`>=` vs `>`, leap years, month ends)
  - wrong ordering (`ASC` vs `DESC`) or missing `LIMIT`
  - missing `counted = 1` or `NULLIF(..., 0)` guards
  - mismatched column aliases or formats (`date` vs `datetime`, `duration_ms` vs `count`)
  - unnatural Italian phrasing in `title` / `computed`

Usage:
  OPENAI_API_KEY=... python scripts/ask-training/judge_dataset.py \
    --data /path/to/ask-sft-v2/train.jsonl \
    --base-url https://api.openai.com/v1 \
    --model gpt-4.1-mini \
    --per-template 1 \
    --out judge_report.json
"""
from __future__ import annotations

import argparse
import json
import os
import urllib.request
from pathlib import Path

JUDGE_SYSTEM = """You are a strict SQLite & domain-semantics auditor for scrobbl.rs Ask.
Given a synthetic user question (EN or IT), the reference `today` date, and the target JSON answer
(`title`, `computed`, `answer_kind`, `sql`, `columns`), verify whether the SQL and metadata
EXACTLY answer the question under scrobbl.rs rules:
- `counted = 1` for plays/stats unless explicitly asking for short plays (`counted = 0`) or all attempts.
- Artist queries join `track_artists` + `artists` and count `DISTINCT l.id` to avoid double-counting collaborations.
- Distinct songs use `COUNT(DISTINCT t.edition_key)`.
- First/last play date uses `MIN/MAX(l.local_date)` (`date`); `played_at_local` (`datetime`) only when exact time is requested.
- Divisions guard denominators with `NULLIF(..., 0)`.
- Date ranges have no off-by-one errors relative to `today`.
- `title` and `computed` are natural in the question's language (Italian for IT, English for EN).
- Out-of-scope questions use `answer_kind = "unsupported"`, `sql = ""`, `columns = []`.

Respond ONLY with compact JSON:
{"pass": true|false, "severity": "none"|"minor"|"major", "issue": "<short explanation or empty>"}"""


def call_judge(base_url: str, api_key: str, model: str, payload_text: str) -> dict:
    url = base_url.rstrip("/") + "/chat/completions"
    body = json.dumps(
        {
            "model": model,
            "temperature": 0.0,
            "response_format": {"type": "json_object"},
            "messages": [
                {"role": "system", "content": JUDGE_SYSTEM},
                {"role": "user", "content": payload_text},
            ],
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    content = data["choices"][0]["message"]["content"]
    return json.loads(content)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    parser.add_argument("--data", required=True, type=Path, help="Path to train.jsonl or validation.jsonl")
    parser.add_argument("--base-url", default=os.environ.get("OPENAI_BASE_URL", "https://api.openai.com/v1"))
    parser.add_argument("--model", default="gpt-4.1-mini")
    parser.add_argument("--per-template", type=int, default=1, help="Examples to audit per (template, lang)")
    parser.add_argument("--limit", type=int, default=0, help="Optional cap on total audited records (0 = all)")
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()

    api_key = os.environ.get("OPENAI_API_KEY", "")
    if not api_key:
        raise SystemExit("Set OPENAI_API_KEY in the environment.")

    selected = []
    counts: dict[tuple[str, str], int] = {}
    with args.data.open(encoding="utf-8") as handle:
        for line in handle:
            if not line.strip():
                continue
            rec = json.loads(line)
            if rec.get("repair"):
                continue
            key = (rec["template"], rec["lang"])
            if counts.get(key, 0) >= args.per_template:
                continue
            counts[key] = counts.get(key, 0) + 1
            selected.append(rec)
            if args.limit and len(selected) >= args.limit:
                break

    results = []
    failures = 0
    for idx, rec in enumerate(selected, 1):
        completion = rec["completion"].removesuffix("<|im_end|>")
        prompt_text = json.dumps(
            {
                "id": rec["id"],
                "lang": rec["lang"],
                "today": rec["today"],
                "previous": rec.get("previous"),
                "question": rec["question"],
                "target": json.loads(completion),
            },
            ensure_ascii=False,
            indent=2,
        )
        verdict = call_judge(args.base_url, api_key, args.model, prompt_text)
        passed = bool(verdict.get("pass", False))
        if not passed:
            failures += 1
            print(f"[FAIL {idx}/{len(selected)}] {rec['id']}: {verdict.get('severity')} - {verdict.get('issue')}")
        else:
            print(f"[PASS {idx}/{len(selected)}] {rec['id']}")
        results.append({"id": rec["id"], "template": rec["template"], "lang": rec["lang"], **verdict})

    summary = {
        "audited": len(results),
        "passed": len(results) - failures,
        "failed": failures,
        "results": results,
    }
    args.out.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Done: {summary['passed']}/{summary['audited']} passed -> {args.out}")


if __name__ == "__main__":
    main()
