#![allow(clippy::disallowed_methods)]
//! Writes the supervised fine-tuning dataset for the local Ask SQL model.
//!
//! Expands `evals/ask/train_templates.json` (see `src/ask/training.rs`), runs
//! full execution-guided verification against the multi-year training fixture:
//! 1. every template returns non-empty rows and valid `history_link` `/music/...`
//!    entity links;
//! 2. every distinct generated SQL query passes `ask::sandbox::execute` with its
//!    exact declared columns;
//! 3. zero evaluation questions from `evals/ask/sql_corpus.jsonl` leak into the
//!    training data.
//!
//! Writes `train.jsonl` and `validation.jsonl` with `prompt`/`completion`
//! pairs rendered identically to the production runtime prompt. Reads no
//! archive and makes no network request.
//!
//! ```text
//! cargo run --locked --no-default-features --bin ask-train-data -- \
//!   --out /path/to/ask-sft-v2 --samples 8 --seed 2026
//! ```
use scrobbl_rs::ask::{
    fixture,
    sandbox::{self, SandboxLimits},
    training,
};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::Write,
    path::PathBuf,
    process::ExitCode,
};

#[tokio::main]
async fn main() -> ExitCode {
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("ask-train-data: {error}");
            ExitCode::FAILURE
        }
    }
}

async fn run() -> Result<(), String> {
    let mut out: Option<PathBuf> = None;
    let mut samples = 8_usize;
    let mut seed = 2026_u64;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        let mut value = || args.next().ok_or_else(|| format!("{arg} needs a value"));
        match arg.as_str() {
            "--out" => out = Some(PathBuf::from(value()?)),
            "--samples" => samples = value()?.parse().map_err(|_| "--samples expects a number")?,
            "--seed" => seed = value()?.parse().map_err(|_| "--seed expects a number")?,
            "-h" | "--help" => {
                eprintln!("usage: ask-train-data --out <dir> [--samples 8] [--seed 2026]");
                return Ok(());
            }
            other => return Err(format!("unknown argument {other}")),
        }
    }
    let out = out.ok_or("--out <dir> is required")?;
    std::fs::create_dir_all(&out).map_err(|e| format!("{}: {e}", out.display()))?;

    let examples = training::generate(samples, seed)?;
    eprintln!(
        "ask-train-data: {} examples, running execution-guided verification…",
        examples.len()
    );

    // A fresh private folder for the synthetic multi-year training fixture; removed below.
    let work = std::env::temp_dir().join(format!("scrobbl-ask-train-{}", std::process::id()));
    if work.exists() {
        let _ = std::fs::remove_dir_all(&work);
    }
    std::fs::create_dir_all(&work).map_err(|e| format!("{}: {e}", work.display()))?;
    let fixture = fixture::build_training_fixture(&work)
        .await
        .map_err(|e| format!("could not build the training fixture: {e}"))?;

    // Stage 1: Non-vacuity & history_link verification across every SQL template.
    let audit = training::verify_templates_against_training_fixture(fixture.projection_path())?;
    eprintln!(
        "ask-train-data: template audit passed ({} non-empty SQL templates, {} entity columns linked via history_link)",
        audit.non_empty_templates, audit.entity_link_columns_verified
    );

    // Stage 2: Execute every distinct generated SQL query in the sandbox.
    let mut checked = BTreeSet::new();
    for example in &examples {
        if example.sql.is_empty() || !checked.insert(example.sql.clone()) {
            continue;
        }
        let output = sandbox::execute(
            fixture.projection_path(),
            &example.sql,
            SandboxLimits::default(),
        )
        .map_err(|r| {
            format!(
                "{}: sandbox rejected the SQL: {}",
                example.id, r.model_error
            )
        })?;
        let declared: Vec<&str> = example.columns.iter().map(|(n, _)| n.as_str()).collect();
        if output.columns != declared {
            return Err(format!(
                "{}: columns {:?} differ from the declared {:?}",
                example.id, output.columns, declared
            ));
        }
    }

    drop(fixture);
    let _ = std::fs::remove_dir_all(&work);

    let mut files = BTreeMap::new();
    let mut tags: BTreeMap<String, usize> = BTreeMap::new();
    let mut langs: BTreeMap<String, usize> = BTreeMap::new();
    let mut refusals = 0_usize;
    let mut followups = 0_usize;
    let mut repairs = 0_usize;
    let mut max_chars = 0_usize;

    for example in &examples {
        let split = if example.is_validation() {
            "validation"
        } else {
            "train"
        };
        let file = match files.entry(split) {
            std::collections::btree_map::Entry::Occupied(entry) => entry.into_mut(),
            std::collections::btree_map::Entry::Vacant(entry) => {
                let path = out.join(format!("{split}.jsonl"));
                let file =
                    std::fs::File::create(&path).map_err(|e| format!("{}: {e}", path.display()))?;
                entry.insert((std::io::BufWriter::new(file), 0_usize))
            }
        };
        let record = example.record();
        let prompt_len = record["prompt"].as_str().map_or(0, str::len);
        let comp_len = record["completion"].as_str().map_or(0, str::len);
        max_chars = max_chars.max(prompt_len + comp_len);
        serde_json::to_writer(&mut file.0, &record).map_err(|e| e.to_string())?;
        file.0.write_all(b"\n").map_err(|e| e.to_string())?;
        file.1 += 1;
        *langs.entry(example.lang.clone()).or_default() += 1;
        if example.answer_kind == "unsupported" {
            refusals += 1;
        }
        if example.previous.is_some() {
            followups += 1;
        }
        if !example.repair_attempts.is_empty() {
            repairs += 1;
        }
        for tag in &example.tags {
            *tags.entry(tag.clone()).or_default() += 1;
        }
    }
    for (split, (mut writer, count)) in files {
        writer.flush().map_err(|e| e.to_string())?;
        eprintln!("ask-train-data: {count} {split} examples");
    }
    let refusal_pct = if examples.is_empty() {
        0.0
    } else {
        100.0 * refusals as f64 / examples.len() as f64
    };
    eprintln!(
        "ask-train-data: {} distinct queries verified; langs: {}; refusals={} ({:.2}%); followups={}; repairs={}; max_chars={}",
        checked.len(),
        langs
            .iter()
            .map(|(l, n)| format!("{l}={n}"))
            .collect::<Vec<_>>()
            .join(", "),
        refusals,
        refusal_pct,
        followups,
        repairs,
        max_chars
    );
    eprintln!(
        "ask-train-data: top tags: {}",
        tags.iter()
            .map(|(tag, n)| format!("{tag}={n}"))
            .collect::<Vec<_>>()
            .join(", ")
    );
    Ok(())
}
