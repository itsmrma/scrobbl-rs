//! Supervised fine-tuning data for the local Ask SQL model.
//!
//! `evals/ask/train_templates.json` holds question templates (English and
//! Italian paraphrases), the reference SQL that answers them and the answer
//! metadata. [`generate`] expands every template with synthetic values (artist
//! and track names, years, months, seasons, devices, countries, Spotify
//! start/end reasons, ...) and a varying "today", applies realistic casing,
//! slang and Italian informal surface variations, adds multi-turn follow-ups
//! and sanitized SQL repair rounds, then renders each example exactly as the
//! runtime will see it: the production prompt from [`crate::ask::prompt`] as
//! the prompt, and the JSON the grammar allows plus `<|im_end|>` as the
//! completion.
//!
//! Nothing here reads an archive: every value comes from the fixed pools below.
//! The questions of `evals/ask/sql_corpus.jsonl` are never emitted, so the
//! evaluation corpus stays a held-out test set. See `docs/ask-training.md` and
//! `docs/ask-training-nanbeige-colab.md`.
use crate::ask::{
    SqlColumn, history_link,
    parser::{Previous, SqlPrevious},
    prompt,
    sandbox::{self, SandboxLimits, SqlValue},
    schema::ColumnFormat,
};
use chrono::{Datelike, Duration, NaiveDate};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};

pub const TEMPLATES: &str = include_str!("../../evals/ask/train_templates.json");
const EVAL_CORPUS: &str = include_str!("../../evals/ask/sql_corpus.jsonl");

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Template {
    pub id: String,
    pub tags: Vec<String>,
    pub kind: String,
    pub columns: Vec<(String, String)>,
    pub en: Vec<String>,
    pub it: Vec<String>,
    pub title: Localized,
    pub computed: Localized,
    pub sql: String,
    #[serde(default)]
    pub followup: Option<Followup>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Localized {
    pub en: String,
    pub it: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Followup {
    pub en: Vec<String>,
    pub it: Vec<String>,
}

impl Localized {
    fn get(&self, lang: &str) -> &str {
        if lang == "it" { &self.it } else { &self.en }
    }
}

/// One rendered training example.
#[derive(Clone, Debug)]
pub struct Example {
    pub id: String,
    pub template: String,
    pub lang: String,
    pub tags: Vec<String>,
    pub today: String,
    pub question: String,
    pub previous: Option<Previous>,
    /// Failed `(sql, sanitized_error)` pairs when this example trains the
    /// SQL repair prompt (`prompt::build_sql_repair_prompt`).
    pub repair_attempts: Vec<(String, String)>,
    pub title: String,
    pub computed: String,
    pub answer_kind: String,
    pub sql: String,
    pub columns: Vec<(String, String)>,
}

impl Example {
    /// The assistant turn, with fields in the order the SQL grammar emits.
    pub fn completion_json(&self) -> String {
        let columns: Vec<Value> = self
            .columns
            .iter()
            .map(|(name, format)| json!({"name": name, "format": format}))
            .collect();
        // Built by hand: serde_json maps would reorder the keys.
        format!(
            "{{\"title\":{},\"computed\":{},\"answer_kind\":{},\"sql\":{},\"columns\":{}}}",
            json!(self.title),
            json!(self.computed),
            json!(self.answer_kind),
            json!(self.sql),
            Value::Array(columns)
        )
    }

    /// The exact runtime prompt, ending with the empty thinking block.
    pub fn prompt(&self) -> String {
        if self.repair_attempts.is_empty() {
            prompt::build_sql_prompt_with_previous(
                &self.question,
                self.previous.as_ref(),
                &self.today,
            )
        } else {
            let refs: Vec<(&str, &str)> = self
                .repair_attempts
                .iter()
                .map(|(sql, error)| (sql.as_str(), error.as_str()))
                .collect();
            prompt::build_sql_repair_prompt(
                &self.question,
                self.previous.as_ref(),
                &refs,
                &self.today,
            )
        }
    }

    /// Whether the example belongs to the held-out validation split (~5%).
    pub fn is_validation(&self) -> bool {
        fnv1a(&self.id).is_multiple_of(20)
    }

    pub fn record(&self) -> Value {
        json!({
            "id": self.id,
            "template": self.template,
            "lang": self.lang,
            "tags": self.tags,
            "today": self.today,
            "question": self.question,
            "previous": self.previous.as_ref().map(|p| json!({
                "question": p.question,
                "sql": p.sql.as_ref().map(|s| s.sql.clone()),
            })),
            "repair": !self.repair_attempts.is_empty(),
            "split": if self.is_validation() { "validation" } else { "train" },
            "prompt": self.prompt(),
            "completion": format!("{}<|im_end|>", self.completion_json()),
        })
    }
}

pub fn templates() -> Result<Vec<Template>, String> {
    let templates: Vec<Template> =
        serde_json::from_str(TEMPLATES).map_err(|e| format!("train_templates.json: {e}"))?;
    let mut ids = BTreeSet::new();
    for t in &templates {
        if !ids.insert(t.id.clone()) {
            return Err(format!("duplicate template id {}", t.id));
        }
        if t.en.is_empty() || t.it.is_empty() {
            return Err(format!("{} needs English and Italian questions", t.id));
        }
        let kinds = ["value", "table", "series", "ranking", "unsupported"];
        if !kinds.contains(&t.kind.as_str()) {
            return Err(format!("{}: unknown kind {}", t.id, t.kind));
        }
        let formats = [
            "count",
            "duration_ms",
            "date",
            "datetime",
            "percent",
            "text",
            "artist",
            "album",
            "track",
        ];
        if let Some((name, format)) = t
            .columns
            .iter()
            .find(|(_, f)| !formats.contains(&f.as_str()))
        {
            return Err(format!(
                "{}: column {name} has unknown format {format}",
                t.id
            ));
        }
        if (t.kind == "unsupported") != t.sql.is_empty() {
            return Err(format!("{}: only unsupported templates have no SQL", t.id));
        }
    }
    Ok(templates)
}

/// Questions of the evaluation corpus, strictly normalised, so training never sees them.
pub fn held_out_questions() -> BTreeSet<String> {
    EVAL_CORPUS
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .filter_map(|v| v["question"].as_str().map(normalize_for_leak_check))
        .collect()
}

fn normalize(text: &str) -> String {
    text.trim().to_lowercase()
}

/// Aggressive normalization for zero-leakage checks: lowercases, strips accents
/// on common Latin vowels and drops punctuation so minor punctuation or accent
/// tweaks cannot leak an eval corpus question into training.
pub fn normalize_for_leak_check(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut prev_space = true;
    for ch in text.trim().to_lowercase().chars() {
        let mapped = match ch {
            'à' | 'á' | 'â' | 'ä' | 'ã' | 'å' => 'a',
            'è' | 'é' | 'ê' | 'ë' => 'e',
            'ì' | 'í' | 'î' | 'ï' => 'i',
            'ò' | 'ó' | 'ô' | 'ö' | 'õ' => 'o',
            'ù' | 'ú' | 'û' | 'ü' => 'u',
            other => other,
        };
        if mapped.is_alphanumeric() {
            out.push(mapped);
            prev_space = false;
        } else if !prev_space {
            out.push(' ');
            prev_space = true;
        }
    }
    out.trim_end().to_owned()
}

/// Expand every template `samples` times per paraphrase and language, including
/// realistic casing/slang/informal variations, follow-up turns, and SQL repair
/// round examples.
pub fn generate(samples: usize, seed: u64) -> Result<Vec<Example>, String> {
    let held_out = held_out_questions();
    let mut rng = Rng(seed ^ 0x9e37_79b9_7f4a_7c15);
    let mut examples = Vec::new();
    let mut seen = BTreeSet::new();
    let all_templates = templates()?;

    for template in &all_templates {
        for lang in ["en", "it"] {
            let questions = if lang == "it" {
                &template.it
            } else {
                &template.en
            };
            for (q_index, question) in questions.iter().enumerate() {
                for sample in 0..samples.max(1) {
                    let params = Params::sample(&mut rng);
                    let mut example = render(template, lang, question, &params, None, Vec::new())?;
                    // Apply realistic informal / lowercase / accent / slang surface
                    // variations on a deterministic ~30% slice of samples without
                    // ever changing the SQL semantics.
                    if sample > 0 && rng.below(10) < 3 {
                        example.question =
                            augment_question(&example.question, lang, &params, &mut rng);
                    }
                    let leak_key = normalize_for_leak_check(&example.question);
                    let dedup_key = normalize(&example.question) + "\u{0}" + &example.today;
                    if held_out.contains(&leak_key) || !seen.insert(dedup_key) {
                        continue;
                    }
                    let id = format!("{}/{lang}/{q_index}/{sample}", template.id);
                    examples.push(Example {
                        id: id.clone(),
                        ..example.clone()
                    });

                    // Multi-turn follow-up generation.
                    if let Some(followup) = &template.followup {
                        let turns = if lang == "it" {
                            &followup.it
                        } else {
                            &followup.en
                        };
                        let turn = &turns[rng.below(turns.len())];
                        let mut next = params.clone();
                        next.values.insert("year".into(), params.get("year2"));
                        next.values
                            .insert("year_next".into(), params.get("year2_next"));
                        let previous = Previous {
                            question: example.question.clone(),
                            sql: Some(SqlPrevious {
                                title: example.title.clone(),
                                computed: example.computed.clone(),
                                sql: example.sql.clone(),
                            }),
                        };
                        let follow =
                            render(template, lang, turn, &params, Some(previous), Vec::new())
                                .and_then(|f| {
                                    let base =
                                        render(template, lang, question, &next, None, Vec::new())?;
                                    Ok(Example {
                                        id: format!("{id}/followup"),
                                        title: base.title,
                                        computed: base.computed,
                                        sql: base.sql,
                                        ..f
                                    })
                                })?;
                        examples.push(follow);
                    }

                    // Deterministic SQL repair-round training (~5% of SQL examples)
                    // so the model learns to recover from sandbox rejections cleanly.
                    if !example.sql.is_empty()
                        && sample == 0
                        && q_index == 0
                        && let Some((broken_sql, err)) =
                            synthesize_repair_attempt(&example.sql, &mut rng)
                    {
                        let mut repair_tags = example.tags.clone();
                        repair_tags.push("repair".into());
                        examples.push(Example {
                            id: format!("{id}/repair"),
                            tags: repair_tags,
                            repair_attempts: vec![(broken_sql, err)],
                            ..example.clone()
                        });
                    }
                }
            }
        }
    }
    Ok(examples)
}

/// Summary reported by [`verify_templates_against_training_fixture`].
#[derive(Clone, Debug, Default)]
pub struct FixtureAudit {
    pub templates_checked: usize,
    pub non_empty_templates: usize,
    pub entity_link_columns_verified: usize,
}

/// Execute every non-unsupported template against `projection_path` (built with
/// `fixture::build_training_fixture`) using fixture-matched slot values to prove:
/// 1. every query passes the SQL sandbox with its exact declared columns;
/// 2. every query returns at least one non-empty, non-all-null row (non-vacuity);
/// 3. every declared `artist` / `album` / `track` column resolves real `/music/...`
///    entity links through `history_link` without alias degradation.
pub fn verify_templates_against_training_fixture(
    projection_path: &Path,
) -> Result<FixtureAudit, String> {
    let params = Params::for_training_fixture();
    let mut audit = FixtureAudit::default();

    for template in templates()? {
        if template.kind == "unsupported" {
            continue;
        }
        let example = render(&template, "en", &template.en[0], &params, None, Vec::new())?;
        let output = sandbox::execute(projection_path, &example.sql, SandboxLimits::default())
            .map_err(|r| {
                format!(
                    "fixture audit {}: sandbox rejected `{}`: {}",
                    template.id, example.sql, r.model_error
                )
            })?;
        let declared: Vec<&str> = example.columns.iter().map(|(n, _)| n.as_str()).collect();
        if output.columns != declared {
            return Err(format!(
                "fixture audit {}: columns {:?} differ from declared {:?}",
                template.id, output.columns, declared
            ));
        }
        let has_non_null_row = output
            .rows
            .iter()
            .any(|row| row.iter().any(|cell| !matches!(cell, SqlValue::Null)));
        if !has_non_null_row {
            return Err(format!(
                "fixture audit {}: query `{}` returned empty or all-null rows on training fixture",
                template.id, example.sql
            ));
        }
        audit.templates_checked += 1;
        audit.non_empty_templates += 1;

        // Verify history_link entity column promotion & cell linking.
        let mut cols: Vec<SqlColumn> = example
            .columns
            .iter()
            .map(|(name, fmt)| SqlColumn {
                name: name.clone(),
                format: parse_column_format(fmt),
            })
            .collect();
        history_link::promote_entity_columns(&example.sql, &mut cols);
        let entity_indices: Vec<usize> = cols
            .iter()
            .enumerate()
            .filter(|(_, c)| {
                matches!(
                    c.format,
                    ColumnFormat::Artist | ColumnFormat::Album | ColumnFormat::Track
                )
            })
            .map(|(i, _)| i)
            .collect();
        if !entity_indices.is_empty() && template.id != "same_title_different_artists" {
            let links = history_link::resolve_cell_links(
                projection_path,
                &example.sql,
                &cols,
                &output.rows,
            );
            for col_idx in entity_indices {
                let any_linked = links.iter().any(|row_links| {
                    row_links
                        .get(col_idx)
                        .and_then(|cell| cell.as_deref())
                        .is_some_and(|url| url.starts_with("/music/"))
                });
                if !any_linked {
                    return Err(format!(
                        "fixture audit {}: entity column `{}` ({:?}) failed to resolve /music/... link via history_link for `{}`",
                        template.id, cols[col_idx].name, cols[col_idx].format, example.sql
                    ));
                }
                audit.entity_link_columns_verified += 1;
            }
        }
    }
    Ok(audit)
}

fn parse_column_format(fmt: &str) -> ColumnFormat {
    match fmt {
        "count" => ColumnFormat::Count,
        "duration_ms" => ColumnFormat::DurationMs,
        "date" => ColumnFormat::Date,
        "datetime" => ColumnFormat::Datetime,
        "percent" => ColumnFormat::Percent,
        "artist" => ColumnFormat::Artist,
        "album" => ColumnFormat::Album,
        "track" => ColumnFormat::Track,
        _ => ColumnFormat::Text,
    }
}

fn synthesize_repair_attempt(valid_sql: &str, rng: &mut Rng) -> Option<(String, String)> {
    let mut candidates: Vec<(String, String)> = Vec::new();
    if valid_sql.contains("t.title") {
        candidates.push((
            valid_sql.replacen("t.title", "t.name", 1),
            "sql_error (no_such_column): t.name".into(),
        ));
    }
    if valid_sql.contains("a.name") {
        candidates.push((
            valid_sql.replacen("a.name", "a.title", 1),
            "sql_error (no_such_column): a.title".into(),
        ));
    }
    if valid_sql.contains("FROM listens l") && valid_sql.contains("l.id") {
        candidates.push((
            valid_sql.replacen("FROM listens l", "FROM listens", 1),
            "sql_error (no_such_column): l.id".into(),
        ));
    }
    if valid_sql.contains("FROM listens") {
        candidates.push((
            valid_sql.replacen("FROM listens", "FROM plays", 1),
            "unauthorized_table: plays".into(),
        ));
    }
    if valid_sql.contains("local_year") {
        candidates.push((
            valid_sql.replacen("local_year", "year", 1),
            "sql_error (no_such_column): year".into(),
        ));
    }
    if candidates.is_empty() {
        return None;
    }
    let idx = rng.below(candidates.len());
    candidates.into_iter().nth(idx)
}

fn augment_question(question: &str, lang: &str, params: &Params, rng: &mut Rng) -> String {
    let mut q = question.to_owned();

    // 1. Frequently lowercase entity names (simulating real users typing "enna alouette", "bts", "damidami")
    if rng.below(10) < 6 {
        for key in [
            "artist",
            "artist2",
            "track",
            "track2",
            "track_artist",
            "album",
        ] {
            let val = params.get(key);
            if !val.is_empty() && q.contains(&val) {
                q = q.replace(&val, &val.to_lowercase());
            }
        }
    }

    // 2. Drop trailing question mark on casual queries
    if rng.below(10) < 4 && q.ends_with('?') {
        q.pop();
    }

    // 3. Language-specific casual slang / common missing-accent typing
    if lang == "it" {
        if rng.below(10) < 4 {
            q = q
                .replace("più", "piu")
                .replace("Qual è", "Qual e")
                .replace("qual è", "qual e")
                .replace("lunedì", "lunedi")
                .replace("martedì", "martedi")
                .replace("mercoledì", "mercoledi")
                .replace("giovedì", "giovedi")
                .replace("venerdì", "venerdi");
        } else if rng.below(10) < 3 {
            q = q.replace("Qual è", "Qual'è").replace("qual è", "qual'è");
        }
        if rng.below(10) < 3 {
            q = q
                .replace("brani", "pezzi")
                .replace("canzoni", "tracce")
                .replace("ascolti", "riproduzioni");
        }
    } else if rng.below(10) < 3 {
        q = q.replace("tracks", "songs").replace("plays", "listens");
    }

    q
}

fn render(
    template: &Template,
    lang: &str,
    question: &str,
    params: &Params,
    previous: Option<Previous>,
    repair_attempts: Vec<(String, String)>,
) -> Result<Example, String> {
    let fill = |text: &str, sql: bool| {
        params
            .fill(text, sql)
            .map_err(|e| format!("{}: {e}", template.id))
    };
    let mut tags = template.tags.clone();
    if previous.is_some() {
        tags.push("followup".into());
    }
    Ok(Example {
        id: String::new(),
        template: template.id.clone(),
        lang: lang.into(),
        tags,
        today: params.get("today"),
        question: fill(question, false)?,
        previous,
        repair_attempts,
        title: fill(template.title.get(lang), false)?,
        computed: fill(template.computed.get(lang), false)?,
        answer_kind: template.kind.clone(),
        sql: fill(&template.sql, true)?,
        columns: template.columns.clone(),
    })
}

#[derive(Clone, Debug)]
struct Params {
    values: BTreeMap<String, String>,
}

impl Params {
    /// Deterministic values matching `fixture::build_training_fixture` so every
    /// SQL template returns real non-empty rows during verification.
    fn for_training_fixture() -> Self {
        let mut v = BTreeMap::new();
        let mut set = |k: &str, value: &str| {
            v.insert(k.to_string(), value.to_string());
        };
        set("artist", "Ado");
        set("artist2", "BTS");
        set("track", "Show");
        set("track_artist", "Ado");
        set("track2", "Odo");
        set("track2_artist", "Ado");
        set("album", "Zanmu");
        set("album_artist", "Ado");
        set("word", "love");

        set("year", "2024");
        set("year_next", "2025");
        set("year2", "2025");
        set("year2_next", "2026");
        set("month", "1");
        set("month_en", "January");
        set("month_it", "gennaio");
        set("month2", "6");
        set("month2_en", "June");
        set("month2_it", "giugno");

        set("season_en", "summer");
        set("season_it", "estate");
        set("season_start", "2024-06-01");
        set("season_end", "2024-08-31");

        set("date", "2024-01-01");
        set("date_en", "1 January 2024");
        set("date_it", "1 gennaio 2024");

        // Training fixture ends on 2025-02-01 with listens on 2025-01-31 & 2025-02-01.
        set("today", "2025-02-01");
        set("yesterday", "2025-01-31");
        set("this_year", "2025");
        set("last_year", "2024");
        set("this_month_start", "2025-02-01");
        set("last_month_start", "2025-01-01");
        set("last_month_end", "2025-01-31");
        set("this_week_start", "2025-01-27");
        set("days", "30");
        set("days_ago", "2025-01-03");
        set("since_month_start", "2024-10-01");
        set("since_month_en", "October");
        set("since_month_it", "ottobre");

        set("n", "5");
        set("hour", "15");
        set("weekday", "1");
        set("weekday_en", "Monday");
        set("weekday_it", "lunedì");

        set("platform", "android");
        set("platform_en", "Android");
        set("platform_it", "Android");
        set("device_type", "phone");
        set("device_type_en", "phone");
        set("device_type_it", "telefono");
        set("country", "IT");
        set("country_en", "Italy");
        set("country_it", "Italia");
        set("reason_start", "clickrow");
        set("reason_start_en", "I picked it from a list");
        set("reason_start_it", "l'ho scelto da una lista");
        set("reason_end", "trackdone");
        set("reason_end_en", "the song played to the end");
        set("reason_end_it", "il brano è arrivato alla fine");
        set("source", "spotify_import");
        set("source_en", "the Spotify extended history import");
        set("source_it", "l'import della cronologia estesa di Spotify");
        Self { values: v }
    }

    fn sample(rng: &mut Rng) -> Self {
        let mut v = BTreeMap::new();
        let mut set = |k: &str, value: String| {
            v.insert(k.to_string(), value);
        };
        let artist = ARTISTS[rng.below(ARTISTS.len())];
        let mut artist2 = ARTISTS[rng.below(ARTISTS.len())];
        while artist2 == artist {
            artist2 = ARTISTS[rng.below(ARTISTS.len())];
        }
        set("artist", artist.into());
        set("artist2", artist2.into());
        let (track, track_artist) = TRACKS[rng.below(TRACKS.len())];
        let mut second = TRACKS[rng.below(TRACKS.len())];
        while second.0 == track {
            second = TRACKS[rng.below(TRACKS.len())];
        }
        set("track", track.into());
        set("track_artist", track_artist.into());
        set("track2", second.0.into());
        set("track2_artist", second.1.into());
        let (album, album_artist) = ALBUMS[rng.below(ALBUMS.len())];
        set("album", album.into());
        set("album_artist", album_artist.into());
        set("word", WORDS[rng.below(WORDS.len())].into());

        let year = 2019 + rng.below(7) as i32;
        let year2 = year + 1 + rng.below((2026 - year) as usize) as i32;
        set("year", year.to_string());
        set("year_next", (year + 1).to_string());
        set("year2", year2.to_string());
        set("year2_next", (year2 + 1).to_string());

        let month = 1 + rng.below(11) as u32; // 1..=11 so month2 > month is always valid
        let month2 = month + 1 + rng.below((12 - month) as usize) as u32;
        set("month", month.to_string());
        set("month_en", MONTHS_EN[month as usize - 1].into());
        set("month_it", MONTHS_IT[month as usize - 1].into());
        set("month2", month2.to_string());
        set("month2_en", MONTHS_EN[month2 as usize - 1].into());
        set("month2_it", MONTHS_IT[month2 as usize - 1].into());

        let (season_en, season_it, start_mmdd, end_mmdd) = SEASONS[rng.below(SEASONS.len())];
        set("season_en", season_en.into());
        set("season_it", season_it.into());
        set("season_start", format!("{year}-{start_mmdd}"));
        set("season_end", format!("{year}-{end_mmdd}"));

        let day = NaiveDate::from_ymd_opt(2019, 1, 1).unwrap_or_default()
            + Duration::days(rng.below(365 * 7) as i64);
        set("date", day.format("%Y-%m-%d").to_string());
        set(
            "date_en",
            format!(
                "{} {} {}",
                day.day(),
                MONTHS_EN[day.month0() as usize],
                day.year()
            ),
        );
        set(
            "date_it",
            format!(
                "{} {} {}",
                day.day(),
                MONTHS_IT[day.month0() as usize],
                day.year()
            ),
        );

        let today = NaiveDate::from_ymd_opt(2025, 1, 1).unwrap_or_default()
            + Duration::days(rng.below(700) as i64);
        let date = |d: NaiveDate| d.format("%Y-%m-%d").to_string();
        set("today", date(today));
        set("yesterday", date(today - Duration::days(1)));
        set("this_year", today.year().to_string());
        set("last_year", (today.year() - 1).to_string());
        let month_start = today.with_day(1).unwrap_or(today);
        let last_month_end = month_start - Duration::days(1);
        set("this_month_start", date(month_start));
        set(
            "last_month_start",
            date(last_month_end.with_day(1).unwrap_or(last_month_end)),
        );
        set("last_month_end", date(last_month_end));
        let monday = today - Duration::days(today.weekday().num_days_from_monday() as i64);
        set("this_week_start", date(monday));
        let days = [7_i64, 14, 30, 60, 90, 180, 365][rng.below(7)];
        set("days", days.to_string());
        set("days_ago", date(today - Duration::days(days - 1)));

        // Pick a start-of-month date 1..=6 months before `today` (e.g. "da inizio ottobre fino a oggi").
        let months_back = 1 + rng.below(6) as i32;
        let total_months = today.year() * 12 + (today.month() as i32 - 1) - months_back;
        let sm_year = total_months.div_euclid(12);
        let sm_month = (total_months.rem_euclid(12) + 1) as u32;
        let sm_date = NaiveDate::from_ymd_opt(sm_year, sm_month, 1).unwrap_or(month_start);
        set("since_month_start", date(sm_date));
        set("since_month_en", MONTHS_EN[sm_month as usize - 1].into());
        set("since_month_it", MONTHS_IT[sm_month as usize - 1].into());

        set("n", [3, 5, 10, 15, 20][rng.below(5)].to_string());
        set("hour", rng.below(24).to_string());
        let weekday = 1 + rng.below(7);
        set("weekday", weekday.to_string());
        set("weekday_en", WEEKDAYS_EN[weekday - 1].into());
        set("weekday_it", WEEKDAYS_IT[weekday - 1].into());

        for (key, pool) in [
            ("platform", PLATFORMS),
            ("device_type", DEVICE_TYPES),
            ("country", COUNTRIES),
            ("reason_start", REASONS_START),
            ("reason_end", REASONS_END),
            ("source", SOURCES),
        ] {
            let (value, en, it) = pool[rng.below(pool.len())];
            set(key, value.into());
            set(&format!("{key}_en"), en.into());
            set(&format!("{key}_it"), it.into());
        }
        Self { values: v }
    }

    /// Replace `{name}` placeholders. Inside SQL, values are string-escaped.
    fn fill(&self, text: &str, sql: bool) -> Result<String, String> {
        let mut out = String::with_capacity(text.len());
        let mut rest = text;
        while let Some((before, after)) = rest.split_once('{') {
            out.push_str(before);
            let (name, tail) = after
                .split_once('}')
                .ok_or_else(|| format!("unclosed placeholder in {text}"))?;
            let value = self
                .values
                .get(name)
                .ok_or_else(|| format!("unknown placeholder {{{name}}}"))?;
            if sql {
                out.push_str(&value.replace('\'', "''"));
            } else {
                out.push_str(value);
            }
            rest = tail;
        }
        out.push_str(rest);
        Ok(out)
    }

    fn get(&self, key: &str) -> String {
        self.values.get(key).cloned().unwrap_or_default()
    }
}

/// Small deterministic generator, so a seed always yields the same dataset.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    fn below(&mut self, bound: usize) -> usize {
        if bound == 0 {
            return 0;
        }
        (self.next() % bound as u64) as usize
    }
}

fn fnv1a(text: &str) -> u64 {
    text.bytes().fold(0xcbf2_9ce4_8422_2325, |hash, byte| {
        (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3)
    })
}

// Rich synthetic catalog covering fixture artists, Italian artists, VTubers/J-Pop/K-Pop,
// accents, apostrophes, symbols, multi-word names, and non-Latin scripts.
const ARTISTS: &[&str] = &[
    "Bjork",
    "Ado",
    "BTS",
    "Halsey",
    "Radiohead",
    "Sigur Ros",
    "Enna Alouette",
    "Björk",
    "Sigur Rós",
    "Massive Attack",
    "Daft Punk",
    "Rosalía",
    "Måneskin",
    "Lucio Battisti",
    "Mina",
    "Fabrizio De André",
    "Pinguini Tattici Nucleari",
    "Caparezza",
    "Annalisa",
    "Lazza",
    "Geolier",
    "Calcutta",
    "Cesare Cremonini",
    "Vasco Rossi",
    "Laura Pausini",
    "Elodie",
    "Marracash",
    "Taylor Swift",
    "Kendrick Lamar",
    "Beyoncé",
    "Bad Bunny",
    "The Beatles",
    "Pink Floyd",
    "Billie Eilish",
    "Arctic Monkeys",
    "米津玄師",
    "YOASOBI",
    "宇多田ヒカル",
    "Hoshimachi Suisei",
    "Mori Calliope",
    "NewJeans",
    "SEVENTEEN",
    "Guns N' Roses",
    "Florence + The Machine",
    "AC/DC",
    "Sawano Hiroyuki",
    "Linkin Park",
    "System of a Down",
];

const TRACKS: &[(&str, &str)] = &[
    ("Joga", "Bjork"),
    ("Show", "Ado"),
    ("Odo", "Ado"),
    ("Usseewa", "Ado"),
    ("Damidami", "Enna Alouette"),
    ("Wish of this Songbird", "Enna Alouette"),
    ("Boy With Luv", "BTS"),
    ("Mikrokosmos", "BTS"),
    ("Dynamite", "BTS"),
    ("Weird Fishes", "Radiohead"),
    ("Hoppipolla", "Sigur Ros"),
    ("Teardrop", "Massive Attack"),
    ("Get Lucky", "Daft Punk"),
    ("Malamente", "Rosalía"),
    ("Zitti e buoni", "Måneskin"),
    ("Emozioni", "Lucio Battisti"),
    ("Anti-Hero", "Taylor Swift"),
    ("HUMBLE.", "Kendrick Lamar"),
    ("Sweet Child O' Mine", "Guns N' Roses"),
    ("Lemon", "米津玄師"),
    ("Idol", "YOASOBI"),
    ("Stellar Stellar", "Hoshimachi Suisei"),
    ("bad guy", "Billie Eilish"),
    ("Do I Wanna Know?", "Arctic Monkeys"),
    ("Albachiara", "Vasco Rossi"),
    ("La canzone di Marinella", "Fabrizio De André"),
    ("Fuori dal tunnel", "Caparezza"),
    ("Ringo Starr", "Pinguini Tattici Nucleari"),
    ("Sinceramente", "Annalisa"),
    ("Numb", "Linkin Park"),
];

const ALBUMS: &[(&str, &str)] = &[
    ("Homogenic", "Bjork"),
    ("Zanmu", "Ado"),
    ("Kyougen", "Ado"),
    ("Persona", "BTS"),
    ("Songbird", "Enna Alouette"),
    ("In Rainbows", "Radiohead"),
    ("Takk...", "Sigur Ros"),
    ("Mezzanine", "Massive Attack"),
    ("Random Access Memories", "Daft Punk"),
    ("El Mal Querer", "Rosalía"),
    ("Teatro d'ira: Vol. I", "Måneskin"),
    ("Anima latina", "Lucio Battisti"),
    ("Verità supposte", "Caparezza"),
    ("Midnights", "Taylor Swift"),
    ("DAMN.", "Kendrick Lamar"),
    ("AM", "Arctic Monkeys"),
    ("The Dark Side of the Moon", "Pink Floyd"),
    ("Abbey Road", "The Beatles"),
];

const WORDS: &[&str] = &[
    "love", "night", "amore", "rain", "live", "remix", "home", "notte", "cuore", "star",
];

const SEASONS: &[(&str, &str, &str, &str)] = &[
    ("winter", "inverno", "01-01", "02-28"),
    ("spring", "primavera", "03-01", "05-31"),
    ("summer", "estate", "06-01", "08-31"),
    ("autumn", "autunno", "09-01", "11-30"),
];

const MONTHS_EN: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];
const MONTHS_IT: [&str; 12] = [
    "gennaio",
    "febbraio",
    "marzo",
    "aprile",
    "maggio",
    "giugno",
    "luglio",
    "agosto",
    "settembre",
    "ottobre",
    "novembre",
    "dicembre",
];
const WEEKDAYS_EN: [&str; 7] = [
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
];
const WEEKDAYS_IT: [&str; 7] = [
    "lunedì",
    "martedì",
    "mercoledì",
    "giovedì",
    "venerdì",
    "sabato",
    "domenica",
];

type Choice = (&'static str, &'static str, &'static str);

const PLATFORMS: &[Choice] = &[
    ("android", "Android", "Android"),
    ("ios", "my iPhone", "iPhone"),
    ("windows", "my Windows PC", "PC Windows"),
    ("macos", "my Mac", "Mac"),
    ("linux", "Linux", "Linux"),
    ("web", "the web player", "web player"),
    ("xbox", "the Xbox", "Xbox"),
    ("playstation", "the PlayStation", "PlayStation"),
    ("alexa", "Alexa", "Alexa"),
    ("google_cast", "Chromecast", "Chromecast"),
    ("sonos", "Sonos", "Sonos"),
    ("tv", "the smart TV", "smart TV"),
];
const DEVICE_TYPES: &[Choice] = &[
    ("phone", "phone", "telefono"),
    ("computer", "computer", "computer"),
    ("tablet", "tablet", "tablet"),
    ("console", "game console", "console"),
    ("speaker", "smart speaker", "smart speaker"),
    ("tv", "TV", "televisore"),
    ("web", "web player", "web player"),
    ("car", "car", "sistema dell'auto"),
];
const COUNTRIES: &[Choice] = &[
    ("IT", "Italy", "Italia"),
    ("DE", "Germany", "Germania"),
    ("AT", "Austria", "Austria"),
    ("US", "the United States", "Stati Uniti"),
    ("GB", "the United Kingdom", "Regno Unito"),
    ("FR", "France", "Francia"),
    ("ES", "Spain", "Spagna"),
    ("JP", "Japan", "Giappone"),
];
const REASONS_START: &[Choice] = &[
    (
        "trackdone",
        "the previous song ended",
        "è finito il brano precedente",
    ),
    (
        "clickrow",
        "I picked it from a list",
        "l'ho scelto da una lista",
    ),
    ("fwdbtn", "I pressed next", "ho premuto avanti"),
    ("backbtn", "I pressed back", "ho premuto indietro"),
    ("playbtn", "I pressed play", "ho premuto play"),
    (
        "remote",
        "another device started it",
        "l'ha avviato un altro dispositivo",
    ),
    ("appload", "the app opened", "si è aperta l'app"),
];
const REASONS_END: &[Choice] = &[
    (
        "trackdone",
        "the song played to the end",
        "il brano è arrivato alla fine",
    ),
    (
        "endplay",
        "I stopped playback",
        "ho fermato la riproduzione",
    ),
    (
        "fwdbtn",
        "I skipped to the next song",
        "sono passato al brano successivo",
    ),
    ("backbtn", "I went back", "sono tornato indietro"),
    ("logout", "I logged out", "ho fatto logout"),
    (
        "remote",
        "another device took over",
        "un altro dispositivo ha preso il controllo",
    ),
    (
        "unexpected-exit",
        "the app closed unexpectedly",
        "l'app si è chiusa all'improvviso",
    ),
];
const SOURCES: &[Choice] = &[
    (
        "spotify_import",
        "the Spotify extended history import",
        "l'import della cronologia estesa di Spotify",
    ),
    (
        "spotify_api",
        "the Spotify recent listening collection",
        "la raccolta degli ascolti recenti di Spotify",
    ),
    ("listenbrainz", "ListenBrainz", "ListenBrainz"),
];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ask::{
        fixture, projection,
        sandbox::{self, SandboxLimits},
    };

    #[test]
    fn templates_parse_and_every_placeholder_resolves() {
        let examples = generate(1, 7).expect("templates expand");
        assert!(examples.len() > 2_000, "only {} examples", examples.len());
        assert!(examples.iter().any(|e| e.previous.is_some()));
        assert!(examples.iter().any(|e| !e.repair_attempts.is_empty()));
        assert!(examples.iter().any(|e| e.lang == "it"));
        let refusals = examples
            .iter()
            .filter(|e| e.answer_kind == "unsupported")
            .count();
        let ratio = refusals as f64 / examples.len() as f64;
        assert!(
            (0.04..=0.10).contains(&ratio),
            "refusal ratio {ratio:.3} ({refusals}/{}) outside target 4-10% band",
            examples.len()
        );
    }

    #[test]
    fn the_same_seed_gives_the_same_dataset() {
        let a: Vec<String> = generate(1, 3)
            .unwrap()
            .iter()
            .map(|e| e.completion_json())
            .collect();
        let b: Vec<String> = generate(1, 3)
            .unwrap()
            .iter()
            .map(|e| e.completion_json())
            .collect();
        assert_eq!(a, b);
    }

    #[test]
    fn evaluation_questions_never_enter_the_training_data() {
        let held_out = held_out_questions();
        assert!(!held_out.is_empty());
        for example in generate(2, 11).unwrap() {
            assert!(
                !held_out.contains(&normalize_for_leak_check(&example.question)),
                "{} leaks an evaluation question: {}",
                example.id,
                example.question
            );
        }
    }

    #[test]
    fn completions_follow_the_grammar_field_order_and_schema() {
        for example in generate(1, 5).unwrap() {
            let json = example.completion_json();
            assert!(json.starts_with("{\"title\":"), "{json}");
            let parsed: crate::ask::schema::SqlModelOutput =
                serde_json::from_str(&json).expect("completion matches SqlModelOutput");
            assert_eq!(parsed.columns.len(), example.columns.len());
            assert!(example.prompt().ends_with(prompt::THINKING_PREFIX));
        }
    }

    #[test]
    fn every_projection_column_is_taught_by_some_template() {
        let sql: String = templates()
            .unwrap()
            .iter()
            .map(|t| t.sql.to_lowercase())
            .collect::<Vec<_>>()
            .join("\n");
        let word = |name: &str| {
            sql.match_indices(name).any(|(at, _)| {
                let before = sql[..at].chars().next_back();
                let after = sql[at + name.len()..].chars().next();
                !before.is_some_and(|c| c.is_alphanumeric() || c == '_')
                    && !after.is_some_and(|c| c.is_alphanumeric() || c == '_')
            })
        };
        for table in projection::TABLES {
            assert!(word(table.name), "no template reads table {}", table.name);
            for column in table.columns {
                assert!(
                    word(column.name),
                    "no template uses {}.{}",
                    table.name,
                    column.name
                );
            }
        }
    }

    #[tokio::test]
    async fn every_generated_query_runs_in_the_sandbox_with_its_declared_columns() {
        let dir = tempfile::tempdir().unwrap();
        let fixture = fixture::build_training_fixture(dir.path()).await.unwrap();
        let mut checked = BTreeSet::new();
        for example in generate(1, 13).unwrap() {
            if example.sql.is_empty() || !checked.insert(example.sql.clone()) {
                continue;
            }
            let output = sandbox::execute(
                fixture.projection_path(),
                &example.sql,
                SandboxLimits::default(),
            )
            .unwrap_or_else(|rejection| {
                panic!(
                    "{}: {} rejected: {}",
                    example.id, example.sql, rejection.model_error
                )
            });
            let declared: Vec<&str> = example.columns.iter().map(|(n, _)| n.as_str()).collect();
            assert_eq!(output.columns, declared, "{}: {}", example.id, example.sql);
        }
        assert!(
            checked.len() > 1_000,
            "only {} distinct queries",
            checked.len()
        );
    }

    #[tokio::test]
    async fn every_sql_template_is_non_vacuous_and_resolves_history_links() {
        let dir = tempfile::tempdir().unwrap();
        let fixture = fixture::build_training_fixture(dir.path()).await.unwrap();
        let audit = verify_templates_against_training_fixture(fixture.projection_path())
            .expect("all templates must return non-empty rows and valid entity links");
        assert!(
            audit.templates_checked >= 170,
            "expected >= 170 SQL templates, got {}",
            audit.templates_checked
        );
        assert_eq!(audit.templates_checked, audit.non_empty_templates);
        assert!(
            audit.entity_link_columns_verified >= 30,
            "expected >= 30 entity columns linked, got {}",
            audit.entity_link_columns_verified
        );
    }
}
