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

fn adr_dir() -> PathBuf {
    repo_root().join("docs").join("adr")
}

fn collect_markdown_files(dir: &Path, label: &str) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(dir) else {
        panic!("{label} directory should exist at {}", dir.display());
    };
    let mut files: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.extension().and_then(|ext| ext.to_str()) == Some("md"))
        .collect();
    files.sort();
    files
}

fn collect_design_markdown_files() -> Vec<PathBuf> {
    collect_markdown_files(&design_dir(), "design")
}

fn collect_adr_markdown_files() -> Vec<PathBuf> {
    collect_markdown_files(&adr_dir(), "ADR")
}

fn read_doc(path: &Path) -> String {
    fs::read_to_string(path)
        .unwrap_or_else(|err| panic!("failed to read {}: {err}", path.display()))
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

fn markdown_table_rows(content: &str) -> Vec<(usize, Vec<String>)> {
    let mut rows = Vec::new();
    let mut in_fence = false;
    for (line_idx, line) in content.lines().enumerate() {
        if line.trim_start().starts_with("```") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        if let Some(cells) = parse_table_row(line)
            && !is_separator_row(&cells)
        {
            rows.push((line_idx + 1, cells));
        }
    }
    rows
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

fn extract_prefixed_ids(text: &str, prefixes: &[&str], min_digits: usize) -> Vec<String> {
    let mut found = Vec::new();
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
            if before_ok && after_ok && digits.len() >= min_digits {
                found.push(format!("{prefix}{digits}"));
            }
            search_from = after_prefix;
        }
    }
    found
}

fn extract_concrete_req_ids(text: &str) -> Vec<String> {
    extract_prefixed_ids(text, &["FR-", "QR-", "CON-", "ASM-", "OUT-"], 2)
}

fn extract_adr_ids(text: &str) -> Vec<String> {
    extract_prefixed_ids(text, &["ADR-"], 4)
}

fn extract_contract_ids(text: &str) -> Vec<String> {
    extract_prefixed_ids(text, &["C-"], 2)
}

fn parse_adr_number(path: &Path) -> String {
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_else(|| panic!("invalid ADR path {}", path.display()));
    let Some((prefix, rest)) = file_name.split_once('-') else {
        panic!("ADR filename `{file_name}` must follow NNNN-title.md convention");
    };
    assert!(
        prefix.len() == 4 && prefix.chars().all(|ch| ch.is_ascii_digit()),
        "ADR filename `{file_name}` must start with a 4-digit number"
    );
    assert!(
        !rest.trim_end_matches(".md").is_empty(),
        "ADR filename `{file_name}` must include a descriptive title"
    );
    prefix.to_owned()
}

fn is_valid_iso_date(date: &str) -> bool {
    let bytes = date.as_bytes();
    if !date.is_ascii() || bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return false;
    }
    let year_ok = date[0..4].chars().all(|c| c.is_ascii_digit());
    let month: u8 = date[5..7].parse().unwrap_or(0);
    let day: u8 = date[8..10].parse().unwrap_or(0);
    year_ok && (1..=12).contains(&month) && (1..=31).contains(&day)
}

fn parse_adr_metadata(content: &str) -> BTreeMap<String, String> {
    let mut metadata = BTreeMap::new();
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("## ") {
            break;
        }
        let stripped = trimmed.strip_prefix("- ").unwrap_or(trimmed).trim();
        if let Some(rest) = stripped.strip_prefix("**")
            && let Some((key, value)) = rest.split_once(":**")
        {
            metadata.insert(key.trim().to_ascii_lowercase(), value.trim().to_owned());
        } else if let Some((key, value)) = stripped.split_once(':')
            && !stripped.starts_with('#')
            && matches!(
                key.trim().to_ascii_lowercase().as_str(),
                "status" | "date" | "related" | "superseded by" | "supersedes"
            )
        {
            metadata.insert(key.trim().to_ascii_lowercase(), value.trim().to_owned());
        }
    }
    metadata
}

fn load_defined_requirement_ids() -> BTreeSet<String> {
    let req_path = design_dir().join("01-requirements.md");
    let req_content = read_doc(&req_path);

    let mut defined_ids = BTreeSet::new();
    for (_, cells) in markdown_table_rows(&req_content) {
        let first = strip_markdown_code(&cells[0]);
        if is_valid_req_id(&first).is_some() {
            defined_ids.insert(first);
        }
    }
    defined_ids
}

fn load_defined_contract_ids() -> BTreeSet<String> {
    let contracts_path = design_dir().join("03-communication-contracts.md");
    let content = read_doc(&contracts_path);

    let mut defined_ids = BTreeSet::new();
    for (_, cells) in markdown_table_rows(&content) {
        let first = strip_markdown_code(&cells[0]);
        if is_valid_contract_id(&first) {
            defined_ids.insert(first);
        }
    }
    defined_ids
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
    let content = read_doc(&index_path);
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
    let content = read_doc(&req_path);

    let mut seen_ids = BTreeSet::new();
    let mut counts_by_prefix: BTreeMap<&'static str, usize> = BTreeMap::new();
    let mut asm_rows: Vec<(String, String)> = Vec::new();

    for (line_no, cells) in markdown_table_rows(&content) {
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

fn collect_adr_numbers(files: &[PathBuf]) -> BTreeMap<String, PathBuf> {
    let mut map = BTreeMap::new();
    for file in files {
        let num = parse_adr_number(file);
        assert!(
            map.insert(num.clone(), file.clone()).is_none(),
            "duplicate ADR number {num} at {}",
            file.display()
        );
    }
    map
}

fn check_relative_links(files: &[PathBuf]) {
    for file in files {
        let content = read_doc(file);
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

fn check_balanced_fences(files: &[PathBuf]) {
    for file in files {
        let content = read_doc(file);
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
        if path.starts_with("/api/") || path.starts_with("/auth/") || path == "/mcp" {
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
        let content = read_doc(&path);
        routes.extend(extract_routes_from_source(&content));
    }
    routes
}

#[test]
fn communication_contracts_match_server_routes_and_ids_are_unique() {
    let contracts_path = design_dir().join("03-communication-contracts.md");
    let content = read_doc(&contracts_path);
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
            path_cell.starts_with("/api/")
                || path_cell.starts_with("/auth/")
                || path_cell == "/mcp",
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

#[test]
fn all_cross_references_in_design_suite_resolve() {
    let defined_ids = load_defined_requirement_ids();
    let defined_contract_ids = load_defined_contract_ids();
    let defined_adr_nums: BTreeSet<String> = collect_adr_numbers(&collect_adr_markdown_files())
        .into_keys()
        .collect();

    for file in collect_design_markdown_files() {
        let content = read_doc(&file);
        for id in extract_concrete_req_ids(&content) {
            assert!(
                defined_ids.contains(&id),
                "broken requirement cross-reference `{id}` in {}",
                file.display()
            );
        }
        for contract_id in extract_contract_ids(&content) {
            assert!(
                defined_contract_ids.contains(&contract_id),
                "broken contract cross-reference `{contract_id}` in {}",
                file.display()
            );
        }
        for adr_id in extract_adr_ids(&content) {
            let num = adr_id.trim_start_matches("ADR-");
            assert!(
                defined_adr_nums.contains(num),
                "broken ADR cross-reference `{adr_id}` in {}",
                file.display()
            );
        }
    }
}

#[test]
fn all_relative_markdown_links_in_design_suite_resolve() {
    check_relative_links(&collect_design_markdown_files());
}

#[test]
fn all_mermaid_fences_in_design_suite_are_balanced() {
    check_balanced_fences(&collect_design_markdown_files());
}

#[test]
fn adr_files_follow_naming_metadata_and_canonical_sections() {
    let adr_files = collect_adr_markdown_files();
    let adr_map = collect_adr_numbers(&adr_files);

    for expected in 1..=11 {
        let num = format!("{expected:04}");
        assert!(
            adr_map.contains_key(&num),
            "expected ADR-{num} to exist in {}",
            adr_dir().display()
        );
    }

    let valid_statuses = [
        "accepted",
        "proposed",
        "deprecated",
        "superseded",
        "partially superseded",
    ];
    let canonical_sections = [
        "## Context",
        "## Alternatives",
        "## Decision",
        "## Consequences",
    ];

    for file in &adr_files {
        let content = read_doc(file);

        let has_title = content
            .lines()
            .any(|l| l.trim_start().starts_with("# ") && l.trim().len() > 2);
        assert!(
            has_title,
            "ADR {} must start with a `# Title` heading",
            file.display()
        );

        let metadata = parse_adr_metadata(&content);

        let status = metadata.get("status").unwrap_or_else(|| {
            panic!("ADR {} is missing `Status` metadata", file.display());
        });
        let status_lower = status.to_ascii_lowercase();
        assert!(
            valid_statuses.iter().any(|s| status_lower.starts_with(s)),
            "ADR {} has invalid Status `{status}`",
            file.display()
        );

        let date = metadata.get("date").unwrap_or_else(|| {
            panic!("ADR {} is missing `Date` metadata", file.display());
        });
        assert!(
            is_valid_iso_date(date.trim_matches('`').trim()),
            "ADR {} has invalid Date `{date}` (expected YYYY-MM-DD)",
            file.display()
        );

        let related = metadata.get("related").unwrap_or_else(|| {
            panic!("ADR {} is missing `Related` metadata", file.display());
        });
        assert!(
            !extract_concrete_req_ids(related).is_empty() || !extract_adr_ids(related).is_empty(),
            "ADR {} `Related` metadata (`{related}`) must reference at least one FR/QR/CON/ASM/OUT or ADR-xxxx ID",
            file.display()
        );

        let mut last_pos = 0usize;
        for (idx, heading) in canonical_sections.iter().enumerate() {
            let needle = format!("\n{heading}");
            let pos = content
                .find(&needle)
                .map(|p| p + 1)
                .or_else(|| content.starts_with(heading).then_some(0))
                .unwrap_or_else(|| {
                    panic!(
                        "ADR {} is missing canonical section `{heading}`",
                        file.display()
                    );
                });
            assert!(
                pos >= last_pos,
                "ADR {} canonical section `{heading}` is out of order",
                file.display()
            );
            let after_heading = pos + heading.len();
            let next_heading = content[after_heading..]
                .find("\n## ")
                .map(|rel| after_heading + rel)
                .unwrap_or(content.len());
            let body = content[after_heading..next_heading].trim();
            assert!(
                !body.is_empty(),
                "ADR {} section `{heading}` (index {idx}) must not be empty",
                file.display()
            );
            last_pos = after_heading;
        }
    }
}

#[test]
fn adr_cross_references_and_superseding_links_resolve() {
    let defined_req_ids = load_defined_requirement_ids();
    let defined_contract_ids = load_defined_contract_ids();
    let adr_files = collect_adr_markdown_files();
    let adr_map = collect_adr_numbers(&adr_files);

    for file in &adr_files {
        let content = read_doc(file);

        for id in extract_concrete_req_ids(&content) {
            assert!(
                defined_req_ids.contains(&id),
                "broken requirement cross-reference `{id}` in {}",
                file.display()
            );
        }

        for contract_id in extract_contract_ids(&content) {
            assert!(
                defined_contract_ids.contains(&contract_id),
                "broken contract cross-reference `{contract_id}` in {}",
                file.display()
            );
        }

        for adr_id in extract_adr_ids(&content) {
            let num = adr_id.trim_start_matches("ADR-");
            assert!(
                adr_map.contains_key(num),
                "broken ADR cross-reference `{adr_id}` in {}",
                file.display()
            );
        }

        let metadata = parse_adr_metadata(&content);
        if let Some(status) = metadata.get("status")
            && status.to_ascii_lowercase().contains("superseded by")
        {
            let refs = extract_adr_ids(status);
            assert!(
                !refs.is_empty(),
                "ADR {} Status `{status}` mentions `superseded by` without an ADR-xxxx reference",
                file.display()
            );
        }
        if let Some(superseded_by) = metadata.get("superseded by") {
            let refs = extract_adr_ids(superseded_by);
            assert!(
                !refs.is_empty(),
                "ADR {} `Superseded by` metadata `{superseded_by}` must reference at least one ADR-xxxx",
                file.display()
            );
        }
    }

    // Verify bidirectional partial supersession between ADR-0004 and ADR-0006.
    let adr_0004_content = read_doc(&adr_map["0004"]);
    let meta_0004 = parse_adr_metadata(&adr_0004_content);
    let status_0004 = meta_0004.get("status").map(String::as_str).unwrap_or("");
    assert!(
        status_0004
            .to_ascii_lowercase()
            .contains("partially superseded by")
            && status_0004.contains("ADR-0006"),
        "ADR-0004 Status must declare partial supersession by ADR-0006 (found `{status_0004}`)"
    );

    let adr_0006_content = read_doc(&adr_map["0006"]);
    assert!(
        adr_0006_content.contains("ADR-0004"),
        "ADR-0006 must reference ADR-0004 to maintain bidirectional supersession link"
    );
}

#[test]
fn adr_relative_markdown_links_and_fences_are_valid() {
    let adr_files = collect_adr_markdown_files();
    check_relative_links(&adr_files);
    check_balanced_fences(&adr_files);
}

async fn query_sqlite_user_tables(pool: &sqlx::SqlitePool, label: &str) -> BTreeSet<String> {
    let rows: Vec<(String,)> = sqlx::query_as(
        "SELECT name FROM sqlite_master \
         WHERE type = 'table' \
           AND name NOT LIKE 'sqlite_%' \
           AND name != '_sqlx_migrations' \
         ORDER BY name",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_else(|err| panic!("failed to query sqlite_master for {label}: {err}"));

    rows.into_iter().map(|(name,)| name).collect()
}

#[tokio::test]
async fn architecture_design_data_dictionary_matches_real_sqlite_migrations() {
    let dir = tempfile::tempdir().unwrap_or_else(|err| panic!("tempdir failed: {err}"));
    let store = scrobbl_rs::storage::open(dir.path())
        .await
        .unwrap_or_else(|err| panic!("storage::open failed on temp dir: {err}"));

    let archive_tables = query_sqlite_user_tables(&store.readers, "archive.db").await;
    let private_tables = query_sqlite_user_tables(&store.private, "private/auth.db").await;
    assert!(
        !archive_tables.is_empty(),
        "expected non-empty archive.db schema after migrations"
    );
    assert!(
        !private_tables.is_empty(),
        "expected non-empty private/auth.db schema after migrations"
    );

    let design_path = design_dir().join("02-architecture-and-design.md");
    let content = read_doc(&design_path);
    assert!(
        !content.trim().is_empty(),
        "architecture & design document {} must not be empty",
        design_path.display()
    );

    #[derive(Copy, Clone, Eq, PartialEq)]
    enum DictSection {
        None,
        Archive,
        Private,
    }

    let mut section = DictSection::None;
    let mut doc_archive_tables = BTreeSet::new();
    let mut doc_private_tables = BTreeSet::new();
    let mut in_fence = false;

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
        if trimmed.starts_with("## ") || trimmed.starts_with("### ") {
            let lower = trimmed.to_ascii_lowercase();
            if lower.contains("data dictionary") && lower.contains("archive") {
                section = DictSection::Archive;
            } else if lower.contains("data dictionary") && lower.contains("private") {
                section = DictSection::Private;
            } else if trimmed.starts_with("## ") || lower.contains("filesystem") {
                section = DictSection::None;
            }
            continue;
        }
        if section == DictSection::None {
            continue;
        }
        let Some(cells) = parse_table_row(line) else {
            continue;
        };
        if is_separator_row(&cells) {
            continue;
        }
        let first = strip_markdown_code(&cells[0]);
        if first.eq_ignore_ascii_case("Table") || first.is_empty() {
            continue;
        }
        assert!(
            cells.len() >= 6,
            "Data Dictionary row for `{first}` at {}:{} must have at least 6 columns (Table, Key Attributes & Types, Units & Formats, Constraints, Ownership, Compact Retention / Lifecycle)",
            design_path.display(),
            line_no
        );
        assert!(
            cells.iter().all(|c| !c.trim().is_empty()),
            "Data Dictionary row for `{first}` at {}:{} must have non-empty cells",
            design_path.display(),
            line_no
        );

        match section {
            DictSection::Archive => {
                assert!(
                    doc_archive_tables.insert(first.clone()),
                    "duplicate archive.db table `{first}` in Data Dictionary at line {line_no}"
                );
            }
            DictSection::Private => {
                assert!(
                    doc_private_tables.insert(first.clone()),
                    "duplicate private/auth.db table `{first}` in Data Dictionary at line {line_no}"
                );
            }
            DictSection::None => unreachable!(),
        }
    }

    let missing_archive: Vec<_> = archive_tables.difference(&doc_archive_tables).collect();
    assert!(
        missing_archive.is_empty(),
        "archive.db tables missing from Data Dictionary in 02-architecture-and-design.md: {missing_archive:?}"
    );
    let extra_archive: Vec<_> = doc_archive_tables.difference(&archive_tables).collect();
    assert!(
        extra_archive.is_empty(),
        "Data Dictionary lists archive.db tables that do not exist in migrations: {extra_archive:?}"
    );

    let missing_private: Vec<_> = private_tables.difference(&doc_private_tables).collect();
    assert!(
        missing_private.is_empty(),
        "private/auth.db tables missing from Data Dictionary in 02-architecture-and-design.md: {missing_private:?}"
    );
    let extra_private: Vec<_> = doc_private_tables.difference(&private_tables).collect();
    assert!(
        extra_private.is_empty(),
        "Data Dictionary lists private/auth.db tables that do not exist in migrations: {extra_private:?}"
    );
}

#[test]
fn behavioral_views_in_architecture_design_are_complete_and_valid() {
    let design_path = design_dir().join("02-architecture-and-design.md");
    let content = read_doc(&design_path);

    let behavioral_start = content
        .find("\n## 5. Behavioral Views")
        .or_else(|| content.find("\n## Behavioral Views"))
        .unwrap_or_else(|| {
            panic!(
                "{} must contain a `## 5. Behavioral Views` section",
                design_path.display()
            );
        });
    let behavioral_section = &content[behavioral_start..];

    // Parse mermaid blocks and markdown tables within `## 5. Behavioral Views`,
    // grouped by `###` subsections.
    let mut state_diagrams = Vec::new();
    let mut sequence_diagrams = Vec::new();
    let mut flowcharts = Vec::new();
    let mut current_subsection = String::new();
    let mut subsection_tables: BTreeMap<String, Vec<Vec<Vec<String>>>> = BTreeMap::new();
    let mut subsection_text: BTreeMap<String, String> = BTreeMap::new();

    let mut in_mermaid = false;
    let mut in_other_fence = false;
    let mut current_mermaid = String::new();
    let mut current_table: Vec<Vec<String>> = Vec::new();

    let flush_table =
        |current_table: &mut Vec<Vec<String>>,
         current_subsection: &str,
         subsection_tables: &mut BTreeMap<String, Vec<Vec<Vec<String>>>>| {
            if !current_table.is_empty() {
                subsection_tables
                    .entry(current_subsection.to_owned())
                    .or_default()
                    .push(std::mem::take(current_table));
            }
        };

    for line in behavioral_section.lines() {
        let trimmed = line.trim_start();
        if !in_mermaid && !in_other_fence && trimmed.starts_with("```mermaid") {
            flush_table(
                &mut current_table,
                &current_subsection,
                &mut subsection_tables,
            );
            in_mermaid = true;
            current_mermaid.clear();
            continue;
        }
        if in_mermaid {
            if trimmed.starts_with("```") {
                in_mermaid = false;
                let block = std::mem::take(&mut current_mermaid);
                let first_non_empty = block
                    .lines()
                    .map(str::trim)
                    .find(|l| !l.is_empty())
                    .unwrap_or("");
                assert!(
                    !first_non_empty.is_empty(),
                    "empty mermaid block in {} under `{current_subsection}`",
                    design_path.display()
                );
                if first_non_empty.starts_with("stateDiagram-v2") {
                    state_diagrams.push((current_subsection.clone(), block));
                } else if first_non_empty.starts_with("sequenceDiagram") {
                    sequence_diagrams.push((current_subsection.clone(), block));
                } else if first_non_empty.starts_with("flowchart") {
                    flowcharts.push((current_subsection.clone(), block));
                }
            } else {
                current_mermaid.push_str(line);
                current_mermaid.push('\n');
            }
            continue;
        }

        if trimmed.starts_with("```") {
            in_other_fence = !in_other_fence;
            continue;
        }
        if in_other_fence {
            continue;
        }

        if trimmed.starts_with("### ") {
            flush_table(
                &mut current_table,
                &current_subsection,
                &mut subsection_tables,
            );
            current_subsection = trimmed.trim_start_matches("### ").trim().to_owned();
            continue;
        }

        if !current_subsection.is_empty() {
            let entry = subsection_text
                .entry(current_subsection.clone())
                .or_default();
            entry.push_str(line);
            entry.push('\n');
        }

        if let Some(cells) = parse_table_row(line) {
            if !is_separator_row(&cells) {
                current_table.push(cells);
            }
        } else {
            flush_table(
                &mut current_table,
                &current_subsection,
                &mut subsection_tables,
            );
        }
    }
    flush_table(
        &mut current_table,
        &current_subsection,
        &mut subsection_tables,
    );

    assert!(
        state_diagrams.len() >= 3,
        "expected at least 3 `stateDiagram-v2` blocks in Behavioral Views, found {}",
        state_diagrams.len()
    );
    for (subsec, _) in &state_diagrams {
        let tables = subsection_tables.get(subsec).unwrap_or_else(|| {
            panic!("state machine `{subsec}` must include a (State, Event) transition table");
        });
        let has_transition_table = tables.iter().any(|rows| {
            let Some(header) = rows.first() else {
                return false;
            };
            let header_lower: Vec<String> = header.iter().map(|c| c.to_ascii_lowercase()).collect();
            let has_state = header_lower.iter().any(|c| c.contains("state"));
            let has_event = header_lower.iter().any(|c| c.contains("event"));
            let has_rejected_or_ignored = rows.iter().skip(1).any(|row| {
                let joined = row.join(" ").to_ascii_lowercase();
                joined.contains("ignored")
                    || joined.contains("rejected")
                    || joined.contains("no-op")
            });
            has_state && has_event && rows.len() >= 5 && has_rejected_or_ignored
        });
        assert!(
            has_transition_table,
            "state machine `{subsec}` must have an exhaustive `(State, Event)` transition table explicitly documenting ignored or rejected events"
        );
    }

    assert!(
        sequence_diagrams.len() >= 4,
        "expected at least 4 `sequenceDiagram` blocks in Behavioral Views, found {}",
        sequence_diagrams.len()
    );
    for (subsec, block) in &sequence_diagrams {
        let has_error_branch = block
            .lines()
            .map(str::trim_start)
            .any(|l| l.starts_with("alt ") || l.starts_with("opt "));
        assert!(
            has_error_branch,
            "sequence diagram `{subsec}` must include at least one `alt` or `opt` failure/alternative branch"
        );
        let text = subsection_text
            .get(subsec)
            .map(String::as_str)
            .unwrap_or("");
        assert!(
            !extract_concrete_req_ids(text).is_empty() && !extract_contract_ids(text).is_empty(),
            "sequence diagram `{subsec}` must reference requirement IDs (`FR-xx`/`QR-xx`) and contract IDs (`C-xx`)"
        );
    }

    assert!(
        !flowcharts.is_empty(),
        "expected at least 1 `flowchart` block for the counting & reconciliation algorithm in Behavioral Views"
    );

    let lower = behavioral_section.to_ascii_lowercase();
    for required in [
        "bootstatus",
        "queued",
        "running",
        "waiting",
        "completed",
        "failed",
        "cancelled",
        "30",
        "actual",
        "estimated",
        "unknown",
        "assigned calendar",
        "trash",
    ] {
        assert!(
            lower.contains(required),
            "Behavioral Views section must document `{required}`"
        );
    }
}

fn load_defined_fr_and_qr_with_verification() -> BTreeMap<String, String> {
    let req_path = design_dir().join("01-requirements.md");
    let content = read_doc(&req_path);

    let mut reqs = BTreeMap::new();
    for (_, cells) in markdown_table_rows(&content) {
        let first = strip_markdown_code(&cells[0]);
        match is_valid_req_id(&first) {
            Some("FR") => {
                let verification = strip_markdown_code(&cells[4]);
                reqs.insert(first, verification);
            }
            Some("QR") => {
                let verification = strip_markdown_code(&cells[5]);
                reqs.insert(first, verification);
            }
            _ => {}
        }
    }
    reqs
}

#[test]
fn traceability_matrix_covers_all_requirements_and_links_valid() {
    let index_path = design_dir().join("README.md");
    let index_content = read_doc(&index_path);
    assert!(
        index_content.contains("(04-traceability.md)"),
        "docs/design/README.md must link to 04-traceability.md"
    );
    assert!(
        !index_content.contains("04-traceability.md` *(planned)*"),
        "docs/design/README.md must no longer mark 04-traceability.md as planned"
    );

    let trace_path = design_dir().join("04-traceability.md");
    let content = read_doc(&trace_path);
    assert!(
        !content.trim().is_empty(),
        "traceability document {} must not be empty",
        trace_path.display()
    );

    let expected_reqs = load_defined_fr_and_qr_with_verification();
    assert!(
        !expected_reqs.is_empty(),
        "expected non-empty FR-xx and QR-xx catalog"
    );

    let mut covered_reqs = BTreeSet::new();

    for (line_no, cells) in markdown_table_rows(&content) {
        let first = strip_markdown_code(&cells[0]);
        let Some(prefix) = is_valid_req_id(&first) else {
            continue;
        };
        if !matches!(prefix, "FR" | "QR") {
            continue;
        }

        assert!(
            expected_reqs.contains_key(&first),
            "traceability matrix references unknown requirement `{first}` at {}:{}",
            trace_path.display(),
            line_no
        );
        assert!(
            covered_reqs.insert(first.clone()),
            "duplicate traceability row for `{first}` at {}:{}",
            trace_path.display(),
            line_no
        );
        assert!(
            cells.len() >= 6,
            "{first} at line {line_no} in 04-traceability.md must have at least 6 columns (ID, Realizing Component(s), Contracts (C-xx), ADRs, Verification, Verification Target)"
        );

        let components = cells[1].trim();
        let contracts = cells[2].trim();
        let adrs = cells[3].trim();
        let verification = strip_markdown_code(&cells[4]);
        let target = cells[5].trim();

        assert!(
            !components.is_empty(),
            "{first} at line {line_no} must name at least one realizing component"
        );
        assert!(
            !contracts.is_empty(),
            "{first} at line {line_no} must fill Contracts column (use `—` if non-HTTP)"
        );
        assert!(
            !extract_adr_ids(adrs).is_empty(),
            "{first} at line {line_no} must reference at least one relevant ADR-xxxx"
        );
        let expected_verification = &expected_reqs[&first];
        assert_eq!(
            &verification, expected_verification,
            "{first} verification method `{verification}` in 04-traceability.md must match `{expected_verification}` in 01-requirements.md"
        );
        assert!(
            !target.is_empty(),
            "{first} at line {line_no} must declare a concrete verification target"
        );
    }

    let expected_ids: BTreeSet<String> = expected_reqs.keys().cloned().collect();
    let missing: Vec<&String> = expected_ids.difference(&covered_reqs).collect();
    assert!(
        missing.is_empty(),
        "04-traceability.md is missing 100% coverage for requirements: {missing:?}"
    );

    let lower = content.to_ascii_lowercase();
    assert!(
        lower.contains("github issues") && lower.contains("pr"),
        "04-traceability.md must document lightweight rules for linking GitHub Issues and PRs to stable IDs"
    );
}

#[test]
fn all_relative_markdown_links_across_repo_docs_resolve() {
    let root = repo_root();
    let mut files = vec![root.join("README.md"), root.join("AGENTS.md")];
    files.extend(collect_markdown_files(
        &root.join("docs").join("agents"),
        "agents",
    ));
    files.extend(collect_design_markdown_files());
    files.extend(collect_adr_markdown_files());
    check_relative_links(&files);
}

#[test]
fn readme_and_agent_docs_enforce_navigation_and_two_way_loop() {
    let root = repo_root();

    let readme = read_doc(&root.join("README.md"));
    for expected_link in [
        "docs/design/README.md",
        "docs/design/01-requirements.md",
        "docs/design/02-architecture-and-design.md",
        "docs/design/03-communication-contracts.md",
        "docs/design/04-traceability.md",
        "docs/adr/",
        "GLOSSARY.md",
    ] {
        assert!(
            readme.contains(expected_link),
            "README.md documentation navigation must link `{expected_link}`"
        );
    }

    for rel in ["AGENTS.md", "docs/agents/domain.md"] {
        let content = read_doc(&root.join(rel));
        let lower = content.to_ascii_lowercase();
        assert!(
            lower.contains("two-way loop"),
            "{rel} must document the Two-Way Loop"
        );
        assert!(
            lower.contains("docs/design/"),
            "{rel} must reference `docs/design/` as binding project context"
        );
        assert!(
            lower.contains("cargo test --locked --all-targets"),
            "{rel} must require running `cargo test --locked --all-targets`"
        );
    }
}

fn collect_files_with_extensions(dir: &Path, extensions: &[&str], out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut paths: Vec<PathBuf> = entries.filter_map(Result::ok).map(|e| e.path()).collect();
    paths.sort();
    for path in paths {
        if path.is_dir() {
            let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
            if matches!(name, "node_modules" | "dist" | "target" | ".git") {
                continue;
            }
            collect_files_with_extensions(&path, extensions, out);
        } else if path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|ext| extensions.contains(&ext))
        {
            out.push(path);
        }
    }
}

fn strip_urls(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut rest = line;
    while let Some(pos) = rest.find("http://").or_else(|| rest.find("https://")) {
        out.push_str(&rest[..pos]);
        let after = &rest[pos..];
        let end = after
            .find(|ch: char| ch.is_whitespace() || ch == ')' || ch == ']' || ch == '"' || ch == '`')
            .unwrap_or(after.len());
        rest = &after[end..];
    }
    out.push_str(rest);
    out
}

fn contains_ascii_word(haystack_lower: &str, word: &str) -> bool {
    let mut search_from = 0;
    while let Some(rel) = haystack_lower[search_from..].find(word) {
        let start = search_from + rel;
        let end = start + word.len();
        let before_ok = start == 0
            || !haystack_lower[..start]
                .chars()
                .next_back()
                .is_some_and(|ch| ch.is_ascii_alphanumeric() || ch == '_');
        let after_ok = end == haystack_lower.len()
            || !haystack_lower[end..]
                .chars()
                .next()
                .is_some_and(|ch| ch.is_ascii_alphanumeric() || ch == '_');
        if before_ok && after_ok {
            return true;
        }
        search_from = start + word.len();
    }
    false
}

#[test]
fn english_only_policy_has_no_italian_prose_regressions() {
    let root = repo_root();

    // Narrow, explicit exemptions for synthetic multilingual music metadata
    // fixtures (Japanese/Korean/accented titles) and compiled assets.
    let exempted_rel_paths: BTreeSet<&'static str> = [
        "demo/src/catalog.ts",
        "site/public/demo/app.js",
        // Self-reference inside this guard test itself.
        "tests/doc_consistency.rs",
    ]
    .into_iter()
    .collect();

    let mut files = Vec::new();
    for rel in [
        "README.md",
        "AGENTS.md",
        "PRODUCT.md",
        "DESIGN.md",
        "GLOSSARY.md",
        "site/CLAIMS.md",
        "site/README.md",
    ] {
        let path = root.join(rel);
        if path.exists() {
            files.push(path);
        }
    }
    collect_files_with_extensions(&root.join("docs"), &["md"], &mut files);
    collect_files_with_extensions(
        &root.join("frontend").join("src"),
        &["ts", "tsx"],
        &mut files,
    );
    collect_files_with_extensions(&root.join("src"), &["rs"], &mut files);
    if let Ok(entries) = fs::read_dir(root.join("tests")) {
        let mut test_paths: Vec<PathBuf> = entries
            .filter_map(Result::ok)
            .map(|e| e.path())
            .filter(|p| {
                let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
                p.is_file() && (name.ends_with(".spec.cjs") || name.ends_with(".rs"))
            })
            .collect();
        test_paths.sort();
        files.extend(test_paths);
    }
    collect_files_with_extensions(&root.join("demo").join("src"), &["ts", "tsx"], &mut files);
    collect_files_with_extensions(
        &root.join("demo").join("tests"),
        &["cjs", "mjs", "js", "ts"],
        &mut files,
    );
    collect_files_with_extensions(
        &root.join("site").join("tests"),
        &["cjs", "mjs", "js", "ts"],
        &mut files,
    );

    // Distinct Italian glossary phrases and prose tokens that should never
    // appear in English-only documentation, glossary, UI source, or tests.
    let forbidden_phrases: &[&str] = &[
        "conservazione compatta",
        "variante originale",
        "osservazione originale",
        "occorrenza sorgente",
        "calendario assegnato",
        "calendario degli ascolti",
        "traguardo di ascolto",
        "serie di giorni di ascolto",
        "riconciliazione di ascolti",
        "possibile duplicato di ascolto",
        "tempo ascoltato effettivo",
        "tempo ascoltato stimato",
        "tempo ascoltato sconosciuto",
        "edizione ascoltata",
        "correzione locale",
        "voto personale",
        "regola di pulizia",
        "unione di identità",
        "identità provvisoria",
        "raggruppamento di brani",
        "raggruppamento di album",
        "raggruppamento per nome",
        "separazione dal gruppo",
        "template di pagina musicale",
        "artista dell'album",
        "baseline mobile",
        "isolamento a container del widget",
        "schermata di caricamento di avvio",
        "schermata di transizione dell'applicazione",
        "scheda di stato del collegamento",
        "controllo a segmenti",
        "token di accesso mcp",
        "server mcp",
        "con possibilità di annullamento",
        "non cancella ascolti",
    ];

    let forbidden_words: &[&str] = &[
        "ascolto",
        "ascolti",
        "ascoltato",
        "ascoltata",
        "cestino",
        "fondamenta",
        "consultazione",
        "leggibilità",
        "comprimibile",
        "riconciliazione",
        "impostazioni",
        "configurazione",
        "cronologia",
        "ripristino",
        "schermata",
        "collegamento",
        "raggruppamento",
        "implementare",
        "verificare",
        "correggere",
        "affidabile",
        "dell'archivio",
        "dell’archivio",
        "dell'attività",
        "dell’attività",
    ];

    let mut violations = Vec::new();
    for path in files {
        let rel = path
            .strip_prefix(&root)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        if exempted_rel_paths.contains(rel.as_str()) {
            continue;
        }
        let content = read_doc(&path);
        for (idx, line) in content.lines().enumerate() {
            let line_no = idx + 1;
            let cleaned = strip_urls(line);
            let lower = cleaned.to_lowercase();

            for phrase in forbidden_phrases {
                if lower.contains(phrase) {
                    // Allow "server mcp" only if it is actually Italian; here
                    // English writes "mcp server", so "server mcp" is always Italian.
                    violations.push(format!(
                        "{rel}:{line_no}: forbidden Italian phrase `{phrase}`"
                    ));
                }
            }
            for word in forbidden_words {
                if contains_ascii_word(&lower, word) {
                    violations.push(format!("{rel}:{line_no}: forbidden Italian token `{word}`"));
                }
            }
            // Catch residual single-line parenthetical italic citations like (*term*)
            // in docs and comments (excluding SQL wildcards or markdown syntax).
            for (start, _) in cleaned.match_indices("(*") {
                if let Some(rel_end) = cleaned[start + 2..].find("*)")
                    && rel_end >= 2
                    && !cleaned[start + 2..start + 2 + rel_end].contains('*')
                    && !cleaned[..start].ends_with("COUNT")
                {
                    let snippet = &cleaned[start..start + 2 + rel_end + 2];
                    violations.push(format!(
                        "{rel}:{line_no}: residual parenthetical italic citation `{snippet}`"
                    ));
                }
            }
        }
    }

    assert!(
        violations.is_empty(),
        "English-only policy violations found ({}):\n{}",
        violations.len(),
        violations.join("\n")
    );
}
