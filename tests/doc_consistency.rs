use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

const VALID_VERIFICATION_METHODS: &[&str] = &["Test", "Inspection", "Analysis", "Demonstration"];

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn design_dir() -> PathBuf {
    repo_root().join("docs").join("design")
}

fn collect_design_markdown_files() -> Vec<PathBuf> {
    let dir = design_dir();
    let Ok(entries) = fs::read_dir(&dir) else {
        panic!("design directory should exist at {}", dir.display());
    };
    let mut files: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.extension().and_then(|ext| ext.to_str()) == Some("md"))
        .collect();
    files.sort();
    files
}

fn parse_table_row(line: &str) -> Option<Vec<String>> {
    let trimmed = line.trim();
    if !trimmed.starts_with('|') || !trimmed.ends_with('|') {
        return None;
    }
    let inner = &trimmed[1..trimmed.len() - 1];
    let cells: Vec<String> = inner
        .split('|')
        .map(|cell| cell.trim().to_owned())
        .collect();
    if cells.is_empty() { None } else { Some(cells) }
}

fn is_separator_row(cells: &[String]) -> bool {
    cells.iter().all(|cell| {
        let trimmed = cell.trim();
        !trimmed.is_empty()
            && trimmed
                .chars()
                .all(|ch| ch == '-' || ch == ':' || ch == ' ')
    })
}

fn strip_markdown_code(cell: &str) -> String {
    cell.trim().trim_matches('`').trim().to_owned()
}

fn is_valid_req_id(id: &str) -> Option<&'static str> {
    let (prefix, num) = id.split_once('-')?;
    let canonical = match prefix {
        "FR" => "FR",
        "QR" => "QR",
        "CON" => "CON",
        "ASM" => "ASM",
        "OUT" => "OUT",
        _ => return None,
    };
    if num.len() >= 2 && num.chars().all(|ch| ch.is_ascii_digit()) {
        Some(canonical)
    } else {
        None
    }
}

fn extract_concrete_req_ids(text: &str) -> Vec<String> {
    let mut found = Vec::new();
    let prefixes = ["FR-", "QR-", "CON-", "ASM-", "OUT-"];
    for prefix in prefixes {
        let mut search_from = 0;
        while let Some(rel_idx) = text[search_from..].find(prefix) {
            let start = search_from + rel_idx;
            let before_ok = start == 0
                || !text[..start]
                    .chars()
                    .next_back()
                    .is_some_and(|ch| ch.is_ascii_alphanumeric() || ch == '_');
            let after_prefix = start + prefix.len();
            let digits: String = text[after_prefix..]
                .chars()
                .take_while(|ch| ch.is_ascii_digit())
                .collect();
            let after_digits = after_prefix + digits.len();
            let after_ok = after_digits == text.len()
                || !text[after_digits..]
                    .chars()
                    .next()
                    .is_some_and(|ch| ch.is_ascii_alphanumeric() || ch == '_');
            if before_ok && after_ok && digits.len() >= 2 {
                found.push(format!("{prefix}{digits}"));
            }
            search_from = after_prefix;
        }
    }
    found
}

fn extract_markdown_links(content: &str) -> Vec<String> {
    let mut links = Vec::new();
    let mut in_fence = false;
    for line in content.lines() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        let mut cursor = 0;
        while let Some(open_bracket) = line[cursor..].find('[') {
            let abs_open = cursor + open_bracket;
            // Skip image syntax ![alt](...) or handle both — relative image links should also resolve.
            let Some(close_bracket_rel) = line[abs_open + 1..].find(']') else {
                break;
            };
            let abs_close = abs_open + 1 + close_bracket_rel;
            if line[abs_close + 1..].starts_with('(')
                && let Some(close_paren_rel) = line[abs_close + 2..].find(')')
            {
                let target = line[abs_close + 2..abs_close + 2 + close_paren_rel].trim();
                if !target.is_empty() {
                    // Strip optional title after whitespace
                    let url_part = target.split_whitespace().next().unwrap_or(target);
                    links.push(url_part.to_owned());
                }
                cursor = abs_close + 2 + close_paren_rel + 1;
                continue;
            }
            cursor = abs_open + 1;
        }
    }
    links
}

#[test]
fn design_suite_index_exists_and_documents_policy_and_order() {
    let index_path = design_dir().join("README.md");
    let content = fs::read_to_string(&index_path).unwrap_or_else(|err| {
        panic!("missing design suite index {}: {err}", index_path.display());
    });
    assert!(
        !content.trim().is_empty(),
        "design suite index {} must not be empty",
        index_path.display()
    );
    assert!(
        content.contains("English"),
        "design suite index must state the English-only documentation policy"
    );
    assert!(
        content.contains("01-requirements.md"),
        "design suite index must reference 01-requirements.md in the reading order"
    );
    assert!(
        content.contains("GLOSSARY.md"),
        "design suite index must link to GLOSSARY.md"
    );
    assert!(
        content.contains("../adr/"),
        "design suite index must link to docs/adr/"
    );
}

#[test]
fn requirements_catalog_tables_ids_and_fields_are_valid() {
    let req_path = design_dir().join("01-requirements.md");
    let content = fs::read_to_string(&req_path).unwrap_or_else(|err| {
        panic!("missing requirements catalog {}: {err}", req_path.display());
    });

    let mut seen_ids = BTreeSet::new();
    let mut counts_by_prefix: BTreeMap<&'static str, usize> = BTreeMap::new();
    let mut asm_rows: Vec<(String, String)> = Vec::new();
    let mut in_fence = false;

    for (line_idx, line) in content.lines().enumerate() {
        let line_no = line_idx + 1;
        if line.trim_start().starts_with("```") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        let Some(cells) = parse_table_row(line) else {
            continue;
        };
        if is_separator_row(&cells) {
            continue;
        }
        let first = strip_markdown_code(&cells[0]);
        let Some(prefix) = is_valid_req_id(&first) else {
            continue;
        };

        assert!(
            seen_ids.insert(first.clone()),
            "duplicate requirement ID {first} at {}:{}",
            req_path.display(),
            line_no
        );
        *counts_by_prefix.entry(prefix).or_insert(0) += 1;

        match prefix {
            "FR" => {
                assert!(
                    cells.len() >= 5,
                    "{first} at line {line_no} must have at least 5 columns (ID, Source, Expectation, Acceptance Criterion, Verification)"
                );
                let source = cells[1].trim();
                let expectation = cells[2].trim();
                let acceptance = cells[3].trim();
                let verification = strip_markdown_code(&cells[4]);
                assert!(!source.is_empty(), "{first} must declare a source");
                assert!(
                    !expectation.is_empty(),
                    "{first} must declare an expectation"
                );
                assert!(
                    !acceptance.is_empty(),
                    "{first} must declare an observable acceptance criterion"
                );
                assert!(
                    VALID_VERIFICATION_METHODS.contains(&verification.as_str()),
                    "{first} has invalid verification method `{verification}`; expected one of {VALID_VERIFICATION_METHODS:?}"
                );
            }
            "QR" => {
                assert!(
                    cells.len() >= 6,
                    "{first} at line {line_no} must have at least 6 columns (ID, ISO/IEC 25010 Characteristic, Source, Expectation, Acceptance Criterion, Verification)"
                );
                let characteristic = cells[1].trim();
                let source = cells[2].trim();
                let expectation = cells[3].trim();
                let acceptance = cells[4].trim();
                let verification = strip_markdown_code(&cells[5]);
                assert!(
                    !characteristic.is_empty(),
                    "{first} must declare an ISO/IEC 25010 characteristic"
                );
                assert!(!source.is_empty(), "{first} must declare a source");
                assert!(
                    !expectation.is_empty(),
                    "{first} must declare an expectation"
                );
                assert!(
                    !acceptance.is_empty(),
                    "{first} must declare an observable acceptance criterion"
                );
                assert!(
                    VALID_VERIFICATION_METHODS.contains(&verification.as_str()),
                    "{first} has invalid verification method `{verification}`; expected one of {VALID_VERIFICATION_METHODS:?}"
                );
            }
            "CON" => {
                assert!(
                    cells.len() >= 4,
                    "{first} at line {line_no} must have at least 4 columns (ID, Source, Constraint, Impact)"
                );
                assert!(
                    cells[1..4].iter().all(|c| !c.trim().is_empty()),
                    "{first} must have non-empty cells"
                );
            }
            "ASM" => {
                assert!(
                    cells.len() >= 4,
                    "{first} at line {line_no} must have at least 4 columns (ID, Assumption, Source/Basis, If False / Consequence)"
                );
                assert!(
                    cells[1..4].iter().all(|c| !c.trim().is_empty()),
                    "{first} must have non-empty cells"
                );
                asm_rows.push((first, cells[3].clone()));
            }
            "OUT" => {
                assert!(
                    cells.len() >= 3,
                    "{first} at line {line_no} must have at least 3 columns (ID, Excluded Scope, Rationale)"
                );
                assert!(
                    cells[1..3].iter().all(|c| !c.trim().is_empty()),
                    "{first} must have non-empty cells"
                );
            }
            _ => unreachable!(),
        }
    }

    for required_prefix in ["FR", "QR", "CON", "ASM", "OUT"] {
        let count = counts_by_prefix.get(required_prefix).copied().unwrap_or(0);
        assert!(
            count > 0,
            "requirements catalog must contain at least one {required_prefix}-xx entry"
        );
    }

    for (asm_id, consequence) in asm_rows {
        let refs = extract_concrete_req_ids(&consequence);
        assert!(
            refs.iter()
                .any(|id| id.starts_with("OUT-") || id.starts_with("QR-")),
            "{asm_id} consequence `{consequence}` must link to at least one OUT-xx or QR-xx ID"
        );
    }

    let lower = content.to_ascii_lowercase();
    for characteristic in [
        "performance efficiency",
        "reliability",
        "security",
        "compatibility",
        "maintainability",
        "portability",
    ] {
        assert!(
            lower.contains(characteristic),
            "requirements catalog must cover ISO/IEC 25010 characteristic `{characteristic}`"
        );
    }
    assert!(
        lower.contains("usability") || lower.contains("interaction capability"),
        "requirements catalog must cover ISO/IEC 25010 usability / interaction capability"
    );
}

#[test]
fn all_cross_references_in_design_suite_resolve() {
    let req_path = design_dir().join("01-requirements.md");
    let req_content = fs::read_to_string(&req_path).unwrap_or_else(|err| {
        panic!("missing requirements catalog {}: {err}", req_path.display());
    });

    let mut defined_ids = BTreeSet::new();
    for line in req_content.lines() {
        if let Some(cells) = parse_table_row(line)
            && !is_separator_row(&cells)
        {
            let first = strip_markdown_code(&cells[0]);
            if is_valid_req_id(&first).is_some() {
                defined_ids.insert(first);
            }
        }
    }

    for file in collect_design_markdown_files() {
        let content = fs::read_to_string(&file)
            .unwrap_or_else(|err| panic!("failed to read {}: {err}", file.display()));
        for id in extract_concrete_req_ids(&content) {
            assert!(
                defined_ids.contains(&id),
                "broken requirement cross-reference `{id}` in {}",
                file.display()
            );
        }
    }
}

#[test]
fn all_relative_markdown_links_in_design_suite_resolve() {
    for file in collect_design_markdown_files() {
        let content = fs::read_to_string(&file)
            .unwrap_or_else(|err| panic!("failed to read {}: {err}", file.display()));
        let parent = file.parent().unwrap_or_else(|| Path::new("."));
        for target in extract_markdown_links(&content) {
            if target.starts_with("http://")
                || target.starts_with("https://")
                || target.starts_with("mailto:")
                || target.starts_with('#')
            {
                continue;
            }
            let path_part = target.split('#').next().unwrap_or(&target);
            if path_part.is_empty() {
                continue;
            }
            let resolved = parent.join(path_part);
            assert!(
                resolved.exists(),
                "broken relative Markdown link `{target}` in {} (resolved to {})",
                file.display(),
                resolved.display()
            );
        }
    }
}

#[test]
fn all_mermaid_fences_in_design_suite_are_balanced() {
    for file in collect_design_markdown_files() {
        let content = fs::read_to_string(&file)
            .unwrap_or_else(|err| panic!("failed to read {}: {err}", file.display()));
        let mut in_fence = false;
        let mut in_mermaid = false;
        let mut mermaid_start_line = 0usize;

        for (idx, line) in content.lines().enumerate() {
            let trimmed = line.trim_start();
            if trimmed.starts_with("```") {
                if !in_fence {
                    in_fence = true;
                    let lang = trimmed.trim_start_matches('`').trim();
                    if lang == "mermaid" {
                        in_mermaid = true;
                        mermaid_start_line = idx + 1;
                    }
                } else {
                    assert!(
                        trimmed == "```" || trimmed.trim_start_matches('`').trim().is_empty(),
                        "malformed closing fence `{trimmed}` in {}:{}",
                        file.display(),
                        idx + 1
                    );
                    in_fence = false;
                    in_mermaid = false;
                }
            }
        }

        assert!(
            !in_mermaid,
            "unclosed ```mermaid block starting at {}:{}",
            file.display(),
            mermaid_start_line
        );
        assert!(!in_fence, "unclosed code fence in {}", file.display());
    }
}

fn is_valid_contract_id(id: &str) -> bool {
    let Some(num) = id.strip_prefix("C-") else {
        return false;
    };
    num.len() >= 2 && num.chars().all(|ch| ch.is_ascii_digit())
}

fn skip_ws_and_comments(bytes: &[u8], mut idx: usize) -> usize {
    while idx < bytes.len() {
        if bytes[idx].is_ascii_whitespace() {
            idx += 1;
        } else if bytes[idx..].starts_with(b"//") {
            while idx < bytes.len() && bytes[idx] != b'\n' {
                idx += 1;
            }
        } else {
            break;
        }
    }
    idx
}

fn extract_methods_from_handler_expr(expr: &str) -> BTreeSet<String> {
    let mut methods = BTreeSet::new();
    for (needle, method) in [
        ("get(", "GET"),
        ("post(", "POST"),
        ("put(", "PUT"),
        ("patch(", "PATCH"),
        ("delete(", "DELETE"),
    ] {
        let mut search_from = 0;
        while let Some(rel) = expr[search_from..].find(needle) {
            let start = search_from + rel;
            let before_ok = start == 0
                || !expr[..start]
                    .chars()
                    .next_back()
                    .is_some_and(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == ':');
            if before_ok {
                methods.insert(method.to_owned());
            }
            search_from = start + needle.len();
        }
    }
    methods
}

fn extract_routes_from_source(source: &str) -> BTreeSet<(String, String)> {
    let mut routes = BTreeSet::new();
    let bytes = source.as_bytes();
    let mut cursor = 0;

    while let Some(rel) = source[cursor..].find(".route(") {
        let call_start = cursor + rel + ".route(".len();
        let mut idx = skip_ws_and_comments(bytes, call_start);
        if idx >= bytes.len() || bytes[idx] != b'"' {
            cursor = call_start;
            continue;
        }
        idx += 1;
        let path_start = idx;
        while idx < bytes.len() && bytes[idx] != b'"' {
            if bytes[idx] == b'\\' {
                idx += 2;
            } else {
                idx += 1;
            }
        }
        let path = &source[path_start..idx];
        idx += 1; // closing quote
        idx = skip_ws_and_comments(bytes, idx);
        if idx < bytes.len() && bytes[idx] == b',' {
            idx += 1;
        }

        // Balance parentheses to find the end of `.route(...)`.
        let expr_start = idx;
        let mut depth = 1usize;
        let mut in_string = false;
        while idx < bytes.len() && depth > 0 {
            let b = bytes[idx];
            if in_string {
                if b == b'\\' {
                    idx += 2;
                    continue;
                }
                if b == b'"' {
                    in_string = false;
                }
                idx += 1;
                continue;
            }
            if b == b'"' {
                in_string = true;
            } else if bytes[idx..].starts_with(b"//") {
                while idx < bytes.len() && bytes[idx] != b'\n' {
                    idx += 1;
                }
                continue;
            } else if b == b'(' {
                depth += 1;
            } else if b == b')' {
                depth -= 1;
                if depth == 0 {
                    break;
                }
            }
            idx += 1;
        }

        let handler_expr = &source[expr_start..idx];
        if path.starts_with("/api/") || path.starts_with("/auth/") {
            let methods = extract_methods_from_handler_expr(handler_expr);
            assert!(
                !methods.is_empty(),
                "could not determine HTTP methods for route `{path}` in handler `{handler_expr}`"
            );
            for method in methods {
                routes.insert((method, path.to_owned()));
            }
        }
        cursor = idx;
    }

    routes
}

fn extract_server_api_routes() -> BTreeSet<(String, String)> {
    let root = repo_root();
    let mut routes = BTreeSet::new();
    for rel in ["src/boot.rs", "src/web.rs"] {
        let path = root.join(rel);
        let content = fs::read_to_string(&path)
            .unwrap_or_else(|err| panic!("failed to read {}: {err}", path.display()));
        routes.extend(extract_routes_from_source(&content));
    }
    routes
}

#[test]
fn communication_contracts_match_server_routes_and_ids_are_unique() {
    let contracts_path = design_dir().join("03-communication-contracts.md");
    let content = fs::read_to_string(&contracts_path).unwrap_or_else(|err| {
        panic!(
            "missing communication contracts document {}: {err}",
            contracts_path.display()
        );
    });
    assert!(
        !content.trim().is_empty(),
        "communication contracts document {} must not be empty",
        contracts_path.display()
    );

    let server_routes = extract_server_api_routes();
    assert!(
        !server_routes.is_empty(),
        "expected non-empty /api/ and /auth/ routes from src/boot.rs and src/web.rs"
    );

    let mut seen_ids = BTreeSet::new();
    let mut documented_http_routes = BTreeSet::new();
    let mut in_fence = false;
    let mut in_outbound_section = false;

    for (line_idx, line) in content.lines().enumerate() {
        let line_no = line_idx + 1;
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        if trimmed.starts_with("## ") {
            in_outbound_section = trimmed.to_ascii_lowercase().contains("outbound");
            continue;
        }

        let Some(cells) = parse_table_row(line) else {
            continue;
        };
        if is_separator_row(&cells) {
            continue;
        }
        let first = strip_markdown_code(&cells[0]);
        if !is_valid_contract_id(&first) {
            continue;
        }

        assert!(
            seen_ids.insert(first.clone()),
            "duplicate contract ID {first} at {}:{}",
            contracts_path.display(),
            line_no
        );

        if in_outbound_section {
            assert!(
                cells.len() >= 6,
                "{first} at line {line_no} in outbound contracts must have at least 6 columns"
            );
            assert!(
                cells.iter().all(|c| !c.trim().is_empty()),
                "{first} at line {line_no} must have non-empty cells"
            );
            let req_refs = extract_concrete_req_ids(cells.last().map_or("", String::as_str));
            assert!(
                req_refs
                    .iter()
                    .any(|id| id.starts_with("FR-") || id.starts_with("QR-")),
                "{first} at line {line_no} must reference at least one FR-xx or QR-xx"
            );
            continue;
        }

        assert!(
            cells.len() >= 7,
            "{first} at line {line_no} must have at least 7 columns (ID, Method(s), Path, Caller & Auth / CSRF, DTO, Error Codes, Requirements)"
        );
        assert!(
            cells.iter().all(|c| !c.trim().is_empty()),
            "{first} at line {line_no} must have non-empty cells"
        );

        let methods_cell = strip_markdown_code(&cells[1]);
        let path_cell = strip_markdown_code(&cells[2]);
        assert!(
            path_cell.starts_with("/api/") || path_cell.starts_with("/auth/"),
            "{first} at line {line_no} has invalid HTTP contract path `{path_cell}`"
        );

        let req_refs = extract_concrete_req_ids(&cells[6]);
        assert!(
            req_refs
                .iter()
                .any(|id| id.starts_with("FR-") || id.starts_with("QR-")),
            "{first} at line {line_no} must reference at least one FR-xx or QR-xx"
        );

        let mut method_count = 0usize;
        for raw_method in methods_cell.split(',') {
            let method = strip_markdown_code(raw_method).to_ascii_uppercase();
            if method.is_empty() {
                continue;
            }
            method_count += 1;
            let pair = (method.clone(), path_cell.clone());
            assert!(
                server_routes.contains(&pair),
                "contract {first} at line {line_no} references nonexistent server route `{method} {path_cell}`"
            );
            documented_http_routes.insert(pair);
        }
        assert!(
            method_count > 0,
            "{first} at line {line_no} must declare at least one HTTP method"
        );
    }

    assert!(
        !seen_ids.is_empty(),
        "communication contracts document must define at least one C-xx contract"
    );

    let missing_routes: Vec<String> = server_routes
        .difference(&documented_http_routes)
        .map(|(method, path)| format!("{method} {path}"))
        .collect();
    assert!(
        missing_routes.is_empty(),
        "server routes missing from 03-communication-contracts.md: {missing_routes:#?}"
    );
}
