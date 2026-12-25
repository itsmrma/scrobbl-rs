//! Public image providers, matching rules and the manual image picker.
//!
//! Every provider answers one question for one [`Target`]: "do you have an
//! image for exactly this album or artist?". The resolver in `artwork.rs`
//! asks them in the owner's order. Providers never guess between homonyms:
//! when the evidence is not good enough the answer is `Missing` and the next
//! provider is asked.
use crate::{
    AppState,
    artwork_http::{self, build_url},
    artwork_settings::{self, ImageProvider},
    auth,
    error::{AppError, Result},
    library,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::Row;
use std::time::Duration;

/// Unicode-safe, dependency-free fold used only for matching; stored names and
/// the values shown to the user are never rewritten.
fn fold(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for raw in input.chars() {
        let character = match raw {
            '\u{3000}' => ' ',
            '\u{ff01}'..='\u{ff5e}' => char::from_u32(raw as u32 - 0xfee0).unwrap_or(raw),
            other => other,
        };
        if ('\u{0300}'..='\u{036f}').contains(&character) {
            continue;
        }
        for lower in character.to_lowercase() {
            match lower {
                'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'ā' | 'ă' | 'ą' => out.push('a'),
                'ç' | 'ć' | 'č' => out.push('c'),
                'ď' | 'đ' => out.push('d'),
                'è' | 'é' | 'ê' | 'ë' | 'ē' | 'ė' | 'ę' => out.push('e'),
                'ğ' => out.push('g'),
                'ì' | 'í' | 'î' | 'ï' | 'ī' | 'į' => out.push('i'),
                'ł' => out.push('l'),
                'ñ' | 'ń' => out.push('n'),
                'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ø' | 'ō' | 'ő' => out.push('o'),
                'ř' => out.push('r'),
                'ś' | 'š' => out.push('s'),
                'ť' => out.push('t'),
                'ù' | 'ú' | 'û' | 'ü' | 'ū' | 'ů' | 'ű' => out.push('u'),
                'ý' | 'ÿ' => out.push('y'),
                'ź' | 'ż' => out.push('z'),
                'æ' => out.push_str("ae"),
                'œ' => out.push_str("oe"),
                'ß' => out.push_str("ss"),
                '’' | '‘' | '`' => out.push('\''),
                '–' | '—' => out.push('-'),
                other => out.push(other),
            }
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[derive(Clone, Debug, Serialize, Deserialize, ts_rs::TS)]
pub struct ImageCredit {
    pub provider: String,
    pub source_url: String,
    pub image_url: String,
    pub author: Option<String>,
    pub license: Option<String>,
    pub license_url: Option<String>,
    pub credit: Option<String>,
}
pub(crate) struct FoundImage {
    pub bytes: Vec<u8>,
    pub credit: ImageCredit,
}
pub(crate) enum Lookup {
    Found(FoundImage),
    Missing,
}

/// What the providers search for: the library's own names, after local
/// corrections and name grouping.
#[derive(Clone, Debug, Default)]
pub(crate) struct Target {
    pub kind: String,
    pub name: String,
    /// For albums: the album artists (primary credits), most frequent first.
    pub artists: Vec<String>,
    /// MusicBrainz id when an import linked one.
    pub mbid: Option<String>,
}

pub(crate) trait ImageLookup: Sync {
    async fn lookup(&self, provider: ImageProvider, target: &Target) -> Result<Lookup>;
}
pub(crate) struct PublicSources;

const COPYRIGHT_NOTICE: &str = "Artwork may be copyrighted by its rights holders.";

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

const BRACKET_PAIRS: [(char, char); 4] = [('(', ')'), ('[', ']'), ('（', '）'), ('【', '】')];

fn is_distinct_release_type(lower: &str) -> bool {
    ["live", "acoustic", "remix", "instrumental"]
        .iter()
        .any(|word| lower.contains(word))
}
fn is_featuring_clause(lower: &str) -> bool {
    ["feat.", "feat ", "ft.", "ft ", "featuring ", "with "]
        .iter()
        .any(|prefix| lower.starts_with(prefix))
}
fn is_edition_keyword(content: &str) -> bool {
    let lower = fold(content);
    if is_distinct_release_type(&lower) {
        return false;
    }
    if lower == "single" || lower == "ep" || is_featuring_clause(&lower) {
        return true;
    }
    let has_ver = lower == "ver"
        || lower.starts_with("ver.")
        || lower.contains(" ver.")
        || lower.ends_with(" ver");
    has_ver
        || [
            "deluxe",
            "remaster",
            "expanded",
            "edition",
            "anniversary",
            "bonus",
            "version",
            "special",
            "soundtrack",
            "ost",
            "score",
            "explicit",
            "clean",
            "reissue",
            "repackage",
            "complete",
            "collector",
            "platinum",
            "mini album",
            "mini-album",
            "初回限定盤",
            "限定盤",
            "通常盤",
        ]
        .iter()
        .any(|keyword| lower.contains(keyword))
}
fn strip_trailing_bracket(s: &str, pred: impl Fn(&str) -> bool) -> Option<&str> {
    for (open, close) in BRACKET_PAIRS {
        if let Some(without_close) = s.strip_suffix(close)
            && let Some((base, inner)) = without_close.rsplit_once(open)
            && pred(inner)
        {
            return Some(base.trim_end());
        }
    }
    None
}
fn strip_edition_suffix(s: &str) -> &str {
    let trimmed = s.trim();
    if let Some(base) = strip_trailing_bracket(trimmed, is_edition_keyword) {
        return base;
    }
    for sep in [" - ", " – ", " — ", " － "] {
        if let Some((base, suffix)) = trimmed.rsplit_once(sep)
            && is_edition_keyword(suffix)
        {
            return base.trim_end();
        }
    }
    trimmed
}
fn strip_trailing_featuring(s: &str) -> &str {
    let mut current = s.trim();
    while let Some(base) =
        strip_trailing_bracket(current, |inner| is_featuring_clause(&fold(inner)))
    {
        current = base;
    }
    current
}
/// `Map of the Soul : 7 (Deluxe Edition) [Remastered]` → `Map of the Soul : 7`.
pub(crate) fn normalize_album_title(title: &str) -> String {
    let mut current = title.trim();
    loop {
        let previous = current;
        current = strip_edition_suffix(current).trim();
        if current == previous || current.is_empty() {
            break;
        }
    }
    if current.is_empty() {
        title.trim().to_string()
    } else {
        current.to_string()
    }
}
/// Compare names ignoring case, accents, spacing and punctuation spacing.
fn key(value: &str) -> String {
    fold(value)
        .chars()
        .filter(|c| c.is_alphanumeric())
        .collect()
}
pub(crate) fn album_title_matches(candidate: &str, target: &str) -> bool {
    let (c, t) = (key(candidate), key(target));
    !t.is_empty()
        && (c == t || key(&normalize_album_title(candidate)) == key(&normalize_album_title(target)))
}
/// A credit like "BTS & Halsey" or "Ado, Vaundy" matches each of its artists.
pub(crate) fn artist_matches(candidate: &str, target: &str) -> bool {
    let t = key(target);
    if t.is_empty() {
        return false;
    }
    if key(candidate) == t {
        return true;
    }
    let base = strip_trailing_featuring(candidate);
    if key(base) == t {
        return true;
    }
    let folded = fold(base);
    let mut parts: Vec<&str> = folded.split([',', '&', '、', '×']).collect();
    for sep in [
        " feat. ",
        " feat ",
        " ft. ",
        " ft ",
        " featuring ",
        " and ",
        " with ",
        " x ",
    ] {
        parts = parts.into_iter().flat_map(|part| part.split(sep)).collect();
    }
    parts.into_iter().any(|part| key(part) == t)
}
fn various(name: &str) -> bool {
    matches!(
        key(name).as_str(),
        "variousartists" | "various" | "soundtrack" | "artistesdivers" | "variartisti"
    )
}
fn mbid(s: &str) -> bool {
    s.len() == 36
        && s.chars().enumerate().all(|(i, c)| {
            if [8, 13, 18, 23].contains(&i) {
                c == '-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
}
pub(crate) fn secure_url(value: &str) -> Option<String> {
    let mut url = url::Url::parse(value).ok()?;
    // Cover Art Archive still returns legacy HTTP links.
    if url.scheme() == "http"
        && url.host_str().is_some_and(|h| {
            h == "coverartarchive.org" || h == "archive.org" || h.ends_with(".archive.org")
        })
    {
        let _ = url.set_port(None);
        let _ = url.set_scheme("https");
    }
    (url.scheme() == "https" && url.username().is_empty() && url.password().is_none())
        .then(|| url.into())
}
fn quoted(value: &str) -> String {
    let mut escaped = String::new();
    for c in value.chars() {
        if "+-!(){}[]^\"~*?:\\/|&".contains(c) {
            escaped.push('\\');
        }
        escaped.push(c);
    }
    format!("\"{escaped}\"")
}

/// Choose the Deezer album whose title matches and whose artist is one of the
/// album artists (or any artist for a compilation).
pub(crate) fn pick_deezer_album<'a>(data: &'a Value, target: &Target) -> Option<&'a Value> {
    let items = data["data"].as_array()?;
    items.iter().find(|item| {
        let title_ok = item["title"]
            .as_str()
            .is_some_and(|title| album_title_matches(title, &target.name));
        let artist = item["artist"]["name"].as_str().unwrap_or_default();
        let artist_ok = target.artists.is_empty()
            || various(artist)
            || target.artists.iter().any(|a| artist_matches(artist, a));
        title_ok && artist_ok && item["cover_xl"].as_str().is_some()
    })
}
/// Deezer returns a grey silhouette for artists without a picture; its URL
/// has an empty image hash (`/images/artist//`).
fn deezer_placeholder(url: &str) -> bool {
    url.contains("/artist//") || url.ends_with("/artist/")
}
/// Exact-name Deezer artist; among homonyms the most followed one, which is
/// the one a listener's library almost always means.
pub(crate) fn pick_deezer_artist<'a>(data: &'a Value, name: &str) -> Option<&'a Value> {
    data["data"]
        .as_array()?
        .iter()
        .filter(|item| item["name"].as_str().is_some_and(|n| key(n) == key(name)))
        .filter(|item| {
            item["picture_xl"]
                .as_str()
                .is_some_and(|url| !deezer_placeholder(url))
        })
        .max_by_key(|item| item["nb_fan"].as_u64().unwrap_or(0))
}
fn apple_artist_slug_matches(item: &Value, artists: &[String]) -> bool {
    let Some(raw) = item["artistViewUrl"].as_str() else {
        return false;
    };
    let Ok(url) = url::Url::parse(raw) else {
        return false;
    };
    if url.scheme() != "https"
        || !matches!(url.host_str(), Some("music.apple.com" | "itunes.apple.com"))
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return false;
    }
    let Some(mut segments) = url.path_segments() else {
        return false;
    };
    if !segments.any(|segment| segment == "artist") {
        return false;
    }
    let Some(slug_raw) = segments.next().filter(|s| !s.is_empty()) else {
        return false;
    };
    let decoded =
        url::form_urlencoded::parse(format!("v={}", slug_raw.replace('+', "%2B")).as_bytes())
            .next()
            .map(|(_, v)| v.into_owned())
            .unwrap_or_default();
    if decoded.is_empty() || decoded.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    let slug_key = key(&decoded);
    !slug_key.is_empty() && artists.iter().any(|artist| key(artist) == slug_key)
}
pub(crate) fn pick_itunes_album<'a>(data: &'a Value, target: &Target) -> Option<&'a Value> {
    data["results"].as_array()?.iter().find(|item| {
        let title_ok = item["collectionName"]
            .as_str()
            .is_some_and(|title| album_title_matches(title, &target.name));
        let artist = item["artistName"].as_str().unwrap_or_default();
        let artist_ok = target.artists.is_empty()
            || various(artist)
            || target.artists.iter().any(|a| artist_matches(artist, a))
            || apple_artist_slug_matches(item, &target.artists);
        title_ok && artist_ok && item["artworkUrl100"].as_str().is_some()
    })
}
pub(crate) fn upgrade_itunes_artwork_url(url: &str) -> String {
    url.replace("/100x100bb.", "/1000x1000bb.")
        .replace("/100x100.", "/1000x1000.")
}
fn mb_artist_names(artist: &Value) -> Vec<&str> {
    let mut names: Vec<&str> = [artist["name"].as_str(), artist["sort-name"].as_str()]
        .into_iter()
        .flatten()
        .collect();
    if let Some(aliases) = artist["aliases"].as_array() {
        for alias in aliases {
            names.extend(
                [alias["name"].as_str(), alias["sort-name"].as_str()]
                    .into_iter()
                    .flatten(),
            );
        }
    }
    names
}
/// The best MusicBrainz release group: score ≥ 90, matching title and artist.
pub(crate) fn pick_release_group<'a>(data: &'a Value, target: &Target) -> Option<&'a str> {
    data["release-groups"]
        .as_array()?
        .iter()
        .filter(|group| group["score"].as_u64().unwrap_or(0) >= 90)
        .find(|group| {
            let title_ok = group["title"]
                .as_str()
                .is_some_and(|title| album_title_matches(title, &target.name));
            let artist_ok = target.artists.is_empty()
                || group["artist-credit"].as_array().is_some_and(|credits| {
                    credits.iter().any(|credit| {
                        let mut names = Vec::new();
                        if let Some(credited) = credit["name"].as_str() {
                            names.push(credited);
                        }
                        names.extend(mb_artist_names(&credit["artist"]));
                        names.into_iter().any(|name| {
                            various(name) || target.artists.iter().any(|a| artist_matches(name, a))
                        })
                    })
                });
            title_ok && artist_ok
        })
        .and_then(|group| group["id"].as_str())
        .filter(|id| mbid(id))
}
/// A unique exact-name MusicBrainz artist with score 100, or nothing.
pub(crate) fn pick_mb_artist<'a>(data: &'a Value, name: &str) -> Option<&'a str> {
    let target_key = key(name);
    let exact: Vec<_> = data["artists"]
        .as_array()?
        .iter()
        .filter(|artist| {
            !target_key.is_empty()
                && mb_artist_names(artist)
                    .into_iter()
                    .any(|n| key(n) == target_key)
        })
        .collect();
    match exact.as_slice() {
        [only] => only["id"].as_str().filter(|id| mbid(id)),
        // Homonyms: trust only a clear winner by search score.
        [first, second, ..]
            if first["score"].as_u64() == Some(100) && second["score"].as_u64() < Some(90) =>
        {
            first["id"].as_str().filter(|id| mbid(id))
        }
        _ => None,
    }
}

const MAX_FALLBACK_ARTISTS: usize = 3;

fn distinct_album_artists(artists: &[String]) -> Vec<&str> {
    let mut seen = std::collections::BTreeSet::new();
    let mut out = Vec::new();
    for artist in artists {
        let k = key(artist);
        if !k.is_empty() && seen.insert(k) {
            out.push(artist.as_str());
            if out.len() >= MAX_FALLBACK_ARTISTS {
                break;
            }
        }
    }
    out
}

fn deezer_album_queries(target: &Target) -> Vec<String> {
    let title = normalize_album_title(&target.name);
    let mut queries = Vec::new();
    for artist in distinct_album_artists(&target.artists) {
        queries.push(format!("artist:\"{artist}\" album:\"{title}\""));
        queries.push(format!("{title} {artist}"));
    }
    queries.push(title);
    queries
}
fn itunes_album_terms(target: &Target) -> Vec<String> {
    let title = normalize_album_title(&target.name);
    let artists = distinct_album_artists(&target.artists);
    if artists.is_empty() {
        return vec![title];
    }
    artists
        .into_iter()
        .map(|artist| format!("{title} {artist}"))
        .collect()
}
fn mb_release_group_queries(target: &Target) -> Vec<String> {
    let title = normalize_album_title(&target.name);
    let artists = distinct_album_artists(&target.artists);
    if artists.is_empty() {
        return vec![format!("releasegroup:{}", quoted(&title))];
    }
    artists
        .into_iter()
        .map(|artist| {
            format!(
                "releasegroup:{} AND artist:{}",
                quoted(&title),
                quoted(artist)
            )
        })
        .collect()
}

// ---------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------

async fn found(image_url: String, credit: ImageCredit) -> Result<Lookup> {
    Ok(match artwork_http::image(&image_url).await? {
        Some(bytes) => Lookup::Found(FoundImage { bytes, credit }),
        None => Lookup::Missing,
    })
}

async fn deezer_json(target: &str) -> Result<Option<Value>> {
    let data = artwork_http::json(target).await?;
    // Deezer reports its quota as `{"error":{"code":4,...}}` with HTTP 200.
    if let Some(error) = data.as_ref().and_then(|d| d.get("error")) {
        if error["code"].as_i64() == Some(4) {
            return Err(artwork_http::cool_down("api.deezer.com", Duration::from_secs(5)).await);
        }
        return Ok(None);
    }
    Ok(data)
}

async fn deezer(target: &Target) -> Result<Lookup> {
    if target.kind == "artists" {
        let Some(data) = deezer_json(&build_url(
            "https://api.deezer.com/search/artist",
            &[("q", &target.name), ("limit", "25")],
        ))
        .await?
        else {
            return Ok(Lookup::Missing);
        };
        let Some(item) = pick_deezer_artist(&data, &target.name) else {
            return Ok(Lookup::Missing);
        };
        let Some(image_url) = item["picture_xl"].as_str().and_then(secure_url) else {
            return Ok(Lookup::Missing);
        };
        let source_url = item["link"]
            .as_str()
            .and_then(secure_url)
            .unwrap_or_else(|| image_url.clone());
        return found(
            image_url.clone(),
            ImageCredit {
                provider: ImageProvider::Deezer.key().into(),
                source_url,
                image_url,
                author: None,
                license: Some(COPYRIGHT_NOTICE.into()),
                license_url: None,
                credit: Some("Deezer".into()),
            },
        )
        .await;
    }
    for query in deezer_album_queries(target) {
        let Some(data) = deezer_json(&build_url(
            "https://api.deezer.com/search/album",
            &[("q", &query), ("limit", "25")],
        ))
        .await?
        else {
            continue;
        };
        let Some(item) = pick_deezer_album(&data, target) else {
            continue;
        };
        let Some(image_url) = item["cover_xl"].as_str().and_then(secure_url) else {
            continue;
        };
        let source_url = item["link"]
            .as_str()
            .and_then(secure_url)
            .unwrap_or_else(|| image_url.clone());
        return found(
            image_url.clone(),
            ImageCredit {
                provider: ImageProvider::Deezer.key().into(),
                source_url,
                image_url,
                author: None,
                license: Some(COPYRIGHT_NOTICE.into()),
                license_url: None,
                credit: Some("Deezer".into()),
            },
        )
        .await;
    }
    Ok(Lookup::Missing)
}

async fn itunes(target: &Target) -> Result<Lookup> {
    for term in itunes_album_terms(target) {
        let Some(data) = artwork_http::json(&build_url(
            "https://itunes.apple.com/search",
            &[("term", &term), ("entity", "album"), ("limit", "25")],
        ))
        .await?
        else {
            continue;
        };
        let Some(item) = pick_itunes_album(&data, target) else {
            continue;
        };
        let Some(image_url) = item["artworkUrl100"]
            .as_str()
            .map(upgrade_itunes_artwork_url)
            .and_then(|url| secure_url(&url))
        else {
            continue;
        };
        let source_url = item["collectionViewUrl"]
            .as_str()
            .and_then(secure_url)
            .unwrap_or_else(|| image_url.clone());
        return found(
            image_url.clone(),
            ImageCredit {
                provider: ImageProvider::Itunes.key().into(),
                source_url,
                image_url,
                author: None,
                license: Some(COPYRIGHT_NOTICE.into()),
                license_url: None,
                credit: Some("Apple iTunes".into()),
            },
        )
        .await;
    }
    Ok(Lookup::Missing)
}

async fn cover_art_archive(target: &Target) -> Result<Lookup> {
    for query in mb_release_group_queries(target) {
        let Some(data) = artwork_http::json(&build_url(
            "https://musicbrainz.org/ws/2/release-group/",
            &[("query", &query), ("limit", "10"), ("fmt", "json")],
        ))
        .await?
        else {
            continue;
        };
        let Some(group) = pick_release_group(&data, target) else {
            continue;
        };
        // The front-500 shortcut redirects straight to the image: one request.
        let image_url = format!("https://coverartarchive.org/release-group/{group}/front-500");
        return found(
            image_url.clone(),
            ImageCredit {
                provider: ImageProvider::CoverArtArchive.key().into(),
                source_url: format!("https://musicbrainz.org/release-group/{group}"),
                image_url,
                author: None,
                license: Some(
                    "Cover artwork may be copyrighted; metadata licensing does not license the image."
                        .into(),
                ),
                license_url: Some("https://musicbrainz.org/doc/Copyright_and_DMCA_Compliance".into()),
                credit: Some("Cover Art Archive / MusicBrainz".into()),
            },
        )
        .await;
    }
    Ok(Lookup::Missing)
}

fn commons_file(value: &str) -> Option<String> {
    let url = url::Url::parse(value).ok()?;
    if url.host_str()? != "commons.wikimedia.org" {
        return None;
    }
    let title = url.path().strip_prefix("/wiki/")?;
    let decoded =
        url::form_urlencoded::parse(format!("v={}", title.replace('+', "%2B")).as_bytes())
            .next()?
            .1
            .into_owned();
    decoded.starts_with("File:").then_some(decoded)
}
fn decode_html_entities(text: &str) -> String {
    const ENTITIES: &[(&str, &str)] = &[
        ("amp;", "&"),
        ("lt;", "<"),
        ("gt;", ">"),
        ("quot;", "\""),
        ("#39;", "'"),
        ("#039;", "'"),
        ("apos;", "'"),
        ("nbsp;", " "),
        ("copy;", "©"),
    ];
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some((before, after)) = rest.split_once('&') {
        out.push_str(before);
        if let Some((entity, replacement)) = ENTITIES
            .iter()
            .find(|(entity, _)| after.starts_with(entity))
        {
            out.push_str(replacement);
            rest = after.strip_prefix(entity).unwrap_or(after);
        } else {
            out.push('&');
            rest = after;
        }
    }
    out.push_str(rest);
    out
}

fn strip_html_tags(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut in_tag = false;
    for ch in raw.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    let decoded = decode_html_entities(&out);
    decoded.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn text(value: &Value, key: &str) -> Option<String> {
    let raw = value[key]["value"].as_str()?;
    let cleaned = strip_html_tags(raw);
    (!cleaned.is_empty()).then_some(cleaned)
}
/// Commons image with its author and licence; files without them are skipped.
async fn commons(file: &str) -> Result<Lookup> {
    let Some(data) = artwork_http::json(&build_url(
        "https://commons.wikimedia.org/w/api.php",
        &[
            ("action", "query"),
            ("format", "json"),
            ("prop", "imageinfo"),
            ("titles", file),
            ("iiprop", "url|mime|extmetadata"),
            ("iiurlwidth", "800"),
            ("maxlag", "5"),
        ],
    ))
    .await?
    else {
        return Ok(Lookup::Missing);
    };
    let Some(info) = data["query"]["pages"].as_object().and_then(|pages| {
        pages
            .values()
            .find_map(|p| p["imageinfo"].as_array()?.first())
    }) else {
        return Ok(Lookup::Missing);
    };
    let meta = &info["extmetadata"];
    let (Some(author), Some(license), Some(source_url), Some(image_url)) = (
        text(meta, "Artist"),
        text(meta, "LicenseShortName"),
        info["descriptionurl"].as_str().and_then(secure_url),
        info["thumburl"]
            .as_str()
            .or_else(|| info["url"].as_str())
            .and_then(secure_url),
    ) else {
        return Ok(Lookup::Missing);
    };
    found(
        image_url.clone(),
        ImageCredit {
            provider: ImageProvider::Wikimedia.key().into(),
            source_url,
            image_url,
            author: Some(author),
            license: Some(license),
            license_url: text(meta, "LicenseUrl").and_then(|v| secure_url(&v)),
            credit: text(meta, "Credit"),
        },
    )
    .await
}

async fn wikimedia(target: &Target) -> Result<Lookup> {
    let artist = match &target.mbid {
        Some(id) => id.clone(),
        None => {
            let Some(data) = artwork_http::json(&build_url(
                "https://musicbrainz.org/ws/2/artist/",
                &[
                    ("query", &format!("artist:{}", quoted(&target.name))),
                    ("limit", "10"),
                    ("fmt", "json"),
                ],
            ))
            .await?
            else {
                return Ok(Lookup::Missing);
            };
            let Some(id) = pick_mb_artist(&data, &target.name) else {
                return Ok(Lookup::Missing);
            };
            id.to_owned()
        }
    };
    let Some(data) = artwork_http::json(&build_url(
        &format!("https://musicbrainz.org/ws/2/artist/{artist}"),
        &[("inc", "url-rels"), ("fmt", "json")],
    ))
    .await?
    else {
        return Ok(Lookup::Missing);
    };
    let relations = data["relations"].as_array().cloned().unwrap_or_default();
    let resource = |kind: &str| -> Vec<String> {
        relations
            .iter()
            .filter(|r| r["type"] == kind)
            .filter_map(|r| r["url"]["resource"].as_str().map(str::to_owned))
            .collect()
    };
    if let [image] = resource("image").as_slice()
        && let Some(file) = commons_file(image)
        && let Lookup::Found(image) = commons(&file).await?
    {
        return Ok(Lookup::Found(image));
    }
    let wikidata = resource("wikidata");
    let Some(qid) = wikidata
        .first()
        .and_then(|url| url::Url::parse(url).ok())
        .filter(|url| url.host_str() == Some("www.wikidata.org"))
        .and_then(|url| url.path().strip_prefix("/wiki/").map(str::to_owned))
        .filter(|q| {
            q.starts_with('Q') && q[1..].bytes().all(|c| c.is_ascii_digit()) && q.len() > 1
        })
    else {
        return Ok(Lookup::Missing);
    };
    let Some(data) = artwork_http::json(&format!(
        "https://www.wikidata.org/wiki/Special:EntityData/{qid}.json"
    ))
    .await?
    else {
        return Ok(Lookup::Missing);
    };
    let files: std::collections::BTreeSet<_> = data["entities"][&qid]["claims"]["P18"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|v| v["rank"] != "deprecated")
        .filter_map(|v| v["mainsnak"]["datavalue"]["value"].as_str())
        .collect();
    match files.first() {
        Some(file) if files.len() == 1 => commons(&format!("File:{file}")).await,
        _ => Ok(Lookup::Missing),
    }
}

impl ImageLookup for PublicSources {
    async fn lookup(&self, provider: ImageProvider, target: &Target) -> Result<Lookup> {
        if !provider.supports(&target.kind) {
            return Ok(Lookup::Missing);
        }
        match provider {
            ImageProvider::Deezer => deezer(target).await,
            ImageProvider::Itunes => itunes(target).await,
            ImageProvider::CoverArtArchive => cover_art_archive(target).await,
            ImageProvider::Wikimedia => wikimedia(target).await,
        }
    }
}

// ---------------------------------------------------------------------------
// Library side
// ---------------------------------------------------------------------------

/// Names to search for one artist or album group, after local corrections.
pub(crate) async fn target(
    conn: &mut sqlx::SqliteConnection,
    kind: &str,
    id: &str,
) -> Result<Option<Target>> {
    let (table, singular) = match kind {
        "artists" => ("artists", "artist"),
        "albums" => ("albums", "album"),
        _ => return Ok(None),
    };
    let name: Option<String> = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "{} SELECT name FROM {table} WHERE id=?",
        library::METADATA
    )))
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(name) = name.filter(|n| !n.trim().is_empty()) else {
        return Ok(None);
    };
    let artists = if kind == "albums" {
        library::album_artists(&mut *conn, id)
            .await?
            .into_iter()
            .map(|artist| artist.name)
            .collect()
    } else {
        Vec::new()
    };
    let links: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT external_id FROM entity_links WHERE namespace='musicbrainz' AND kind=? AND entity_id IN (SELECT entity_id FROM name_group_members WHERE group_id=? UNION SELECT ?)",
    )
    .bind(singular)
    .bind(id)
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    let mbid = match links.as_slice() {
        [only] if mbid(only) => Some(only.clone()),
        _ => None,
    };
    Ok(Some(Target {
        kind: kind.into(),
        name,
        artists,
        mbid,
    }))
}

pub async fn credit(state: &AppState, kind: &str, id: &str) -> Result<Option<ImageCredit>> {
    let mut conn = state.read_db.acquire().await?;
    credit_in(&mut conn, kind, id).await
}
pub(crate) async fn credit_in(
    conn: &mut sqlx::SqliteConnection,
    kind: &str,
    id: &str,
) -> Result<Option<ImageCredit>> {
    let row = sqlx::query(
        "SELECT source,provenance_json FROM artwork WHERE kind=? AND entity_id=? AND bytes IS NOT NULL ORDER BY CASE source WHEN 'custom' THEN 0 ELSE 1 END LIMIT 1",
    )
    .bind(kind)
    .bind(id)
    .fetch_optional(conn)
    .await?;
    let Some(row) = row else {
        return Ok(None);
    };
    let Some(value) = row.get::<Option<String>, _>("provenance_json") else {
        return Ok(None);
    };
    let mut credit: ImageCredit = serde_json::from_str(&value).map_err(|_| AppError::Internal)?;
    // Restored metadata is untrusted too: never publish executable links.
    credit.provider = row.get("source");
    credit.source_url = secure_url(&credit.source_url).ok_or(AppError::Internal)?;
    credit.image_url = secure_url(&credit.image_url).ok_or(AppError::Internal)?;
    credit.license_url = credit.license_url.and_then(|v| secure_url(&v));
    Ok(Some(credit))
}

// ---------------------------------------------------------------------------
// Manual picker
// ---------------------------------------------------------------------------

#[derive(Default, Deserialize)]
pub struct CandidateQuery {
    pub q: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ArtworkCandidate {
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub provider: String,
    pub provider_label: String,
    pub preview_url: String,
    pub image_url: String,
    pub source_url: String,
    pub credit: ImageCredit,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ArtworkCandidatesResponse {
    pub target_kind: String,
    pub target_id: String,
    pub target_name: String,
    pub default_query: String,
    pub query: String,
    pub current_image_url: Option<String>,
    pub current_provider: Option<String>,
    pub candidates: Vec<ArtworkCandidate>,
    pub warnings: Vec<String>,
}

fn candidate(
    provider: ImageProvider,
    id: String,
    title: String,
    subtitle: String,
    preview_url: String,
    image_url: String,
    source_url: String,
) -> ArtworkCandidate {
    ArtworkCandidate {
        id,
        title,
        subtitle,
        provider: provider.key().into(),
        provider_label: provider.label().into(),
        preview_url,
        image_url: image_url.clone(),
        source_url: source_url.clone(),
        credit: ImageCredit {
            provider: provider.key().into(),
            source_url,
            image_url,
            author: None,
            license: Some(COPYRIGHT_NOTICE.into()),
            license_url: None,
            credit: Some(provider.label().into()),
        },
    }
}

async fn search_candidates(
    provider: ImageProvider,
    kind: &str,
    query: &str,
) -> Result<Vec<ArtworkCandidate>> {
    let mut out = Vec::new();
    match (kind, provider) {
        ("albums", ImageProvider::Deezer) => {
            let data = deezer_json(&build_url(
                "https://api.deezer.com/search/album",
                &[("q", query), ("limit", "12")],
            ))
            .await?;
            for (i, item) in data
                .as_ref()
                .and_then(|d| d["data"].as_array())
                .into_iter()
                .flatten()
                .enumerate()
            {
                let (Some(image), Some(preview)) = (
                    item["cover_xl"].as_str().and_then(secure_url),
                    item["cover_medium"].as_str().and_then(secure_url),
                ) else {
                    continue;
                };
                let source = item["link"]
                    .as_str()
                    .and_then(secure_url)
                    .unwrap_or_else(|| image.clone());
                out.push(candidate(
                    provider,
                    format!("deezer-album-{i}"),
                    item["title"].as_str().unwrap_or_default().into(),
                    item["artist"]["name"].as_str().unwrap_or_default().into(),
                    preview,
                    image,
                    source,
                ));
            }
        }
        ("artists", ImageProvider::Deezer) => {
            let data = deezer_json(&build_url(
                "https://api.deezer.com/search/artist",
                &[("q", query), ("limit", "12")],
            ))
            .await?;
            for (i, item) in data
                .as_ref()
                .and_then(|d| d["data"].as_array())
                .into_iter()
                .flatten()
                .enumerate()
            {
                let (Some(image), Some(preview)) = (
                    item["picture_xl"]
                        .as_str()
                        .filter(|u| !deezer_placeholder(u))
                        .and_then(secure_url),
                    item["picture_medium"].as_str().and_then(secure_url),
                ) else {
                    continue;
                };
                let source = item["link"]
                    .as_str()
                    .and_then(secure_url)
                    .unwrap_or_else(|| image.clone());
                let fans = item["nb_fan"].as_u64().unwrap_or(0);
                out.push(candidate(
                    provider,
                    format!("deezer-artist-{i}"),
                    item["name"].as_str().unwrap_or_default().into(),
                    format!("{fans} fans"),
                    preview,
                    image,
                    source,
                ));
            }
        }
        ("albums", ImageProvider::Itunes) => {
            let data = artwork_http::json(&build_url(
                "https://itunes.apple.com/search",
                &[("term", query), ("entity", "album"), ("limit", "12")],
            ))
            .await?;
            for (i, item) in data
                .as_ref()
                .and_then(|d| d["results"].as_array())
                .into_iter()
                .flatten()
                .enumerate()
            {
                let Some(raw) = item["artworkUrl100"].as_str() else {
                    continue;
                };
                let (Some(image), Some(preview)) = (
                    secure_url(&upgrade_itunes_artwork_url(raw)),
                    secure_url(&raw.replace("/100x100bb.", "/300x300bb.")),
                ) else {
                    continue;
                };
                let source = item["collectionViewUrl"]
                    .as_str()
                    .and_then(secure_url)
                    .unwrap_or_else(|| image.clone());
                let year = item["releaseDate"]
                    .as_str()
                    .and_then(|d| d.get(..4))
                    .unwrap_or("");
                let artist = item["artistName"].as_str().unwrap_or_default();
                out.push(candidate(
                    provider,
                    format!("itunes-album-{i}"),
                    item["collectionName"].as_str().unwrap_or_default().into(),
                    if year.is_empty() {
                        artist.into()
                    } else {
                        format!("{artist} · {year}")
                    },
                    preview,
                    image,
                    source,
                ));
            }
        }
        ("albums", ImageProvider::CoverArtArchive) => {
            let data = artwork_http::json(&build_url(
                "https://musicbrainz.org/ws/2/release-group/",
                &[("query", query), ("limit", "6"), ("fmt", "json")],
            ))
            .await?;
            for group in data
                .as_ref()
                .and_then(|d| d["release-groups"].as_array())
                .into_iter()
                .flatten()
            {
                let Some(id) = group["id"].as_str().filter(|id| mbid(id)) else {
                    continue;
                };
                let artist = group["artist-credit"]
                    .as_array()
                    .and_then(|credits| credits.first())
                    .and_then(|c| c["name"].as_str())
                    .unwrap_or("MusicBrainz");
                out.push(candidate(
                    provider,
                    format!("caa-{id}"),
                    group["title"].as_str().unwrap_or_default().into(),
                    artist.into(),
                    format!("https://coverartarchive.org/release-group/{id}/front-250"),
                    format!("https://coverartarchive.org/release-group/{id}/front-500"),
                    format!("https://musicbrainz.org/release-group/{id}"),
                ));
            }
        }
        _ => {}
    }
    Ok(out)
}

pub async fn candidates(
    axum::extract::State(state): axum::extract::State<AppState>,
    headers: axum::http::HeaderMap,
    axum::extract::Path((kind, id)): axum::extract::Path<(String, String)>,
    axum::extract::Query(params): axum::extract::Query<CandidateQuery>,
) -> Result<axum::Json<ArtworkCandidatesResponse>> {
    auth::session(&state, &headers).await?;
    let mut conn = state.read_db.acquire().await?;
    // A track's artwork is its album's.
    let (target_kind, target_id) = match kind.as_str() {
        "artists" | "albums" => (
            kind.clone(),
            crate::name_groups::canonical(&mut conn, &kind, &id).await?,
        ),
        "tracks" => {
            let album: Option<String> = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
                "{} SELECT album_id FROM tracks WHERE id=?",
                library::METADATA
            )))
            .bind(&id)
            .fetch_optional(&mut *conn)
            .await?
            .flatten();
            let album = album.ok_or_else(|| {
                AppError::BadRequest(
                    "This track is not linked to an album for artwork storage.".into(),
                )
            })?;
            ("albums".to_string(), album)
        }
        _ => {
            return Err(AppError::BadRequest(
                "Choose artists, albums or tracks.".into(),
            ));
        }
    };
    let found = target(&mut conn, &target_kind, &target_id)
        .await?
        .ok_or(AppError::NotFound)?;
    let current_credit = credit_in(&mut conn, &target_kind, &target_id)
        .await
        .ok()
        .flatten();
    let current_source: Option<String> = sqlx::query_scalar(
        "SELECT source FROM artwork WHERE kind=? AND entity_id=? AND bytes IS NOT NULL ORDER BY CASE source WHEN 'custom' THEN 0 ELSE 1 END LIMIT 1",
    )
    .bind(&target_kind)
    .bind(&target_id)
    .fetch_optional(&mut *conn)
    .await
    .ok()
    .flatten();
    let settings = artwork_settings::read(&mut conn).await?;
    drop(conn);
    let default_query = match found.artists.first() {
        Some(artist) => format!("{} {artist}", normalize_album_title(&found.name)),
        None => found.name.clone(),
    };
    let query = params
        .q
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(200).collect::<String>())
        .unwrap_or_else(|| default_query.clone());

    let enabled: Vec<ImageProvider> = settings.enabled(&target_kind).collect();
    let mut warnings = Vec::new();
    if enabled.is_empty() {
        warnings.push("All image providers are disabled in Settings → Image providers.".into());
    }
    // Search every provider at once; each keeps its own pace.
    let results = futures_util::future::join_all(
        enabled
            .iter()
            .map(|provider| search_candidates(*provider, &target_kind, &query)),
    )
    .await;
    let mut seen = std::collections::BTreeSet::new();
    let mut candidates = Vec::new();
    for (provider, result) in enabled.iter().zip(results) {
        match result {
            Ok(list) => candidates.extend(
                list.into_iter()
                    .filter(|candidate| seen.insert(candidate.image_url.clone())),
            ),
            Err(_) => warnings.push(format!("{} is temporarily unavailable.", provider.label())),
        }
    }
    Ok(axum::Json(ArtworkCandidatesResponse {
        target_kind,
        target_id,
        target_name: found.name,
        default_query,
        query,
        current_image_url: current_credit.as_ref().map(|c| c.image_url.clone()),
        current_provider: current_source.or_else(|| current_credit.map(|c| c.provider)),
        candidates,
        warnings,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn album(name: &str, artists: &[&str]) -> Target {
        Target {
            kind: "albums".into(),
            name: name.into(),
            artists: artists.iter().map(|a| a.to_string()).collect(),
            mbid: None,
        }
    }

    #[test]
    fn edition_suffixes_and_spacing_do_not_prevent_a_match() {
        assert_eq!(
            normalize_album_title("Map of the Soul : 7 (Deluxe Edition) [Remastered]"),
            "Map of the Soul : 7"
        );
        assert!(album_title_matches(
            "MAP OF THE SOUL : 7",
            "Map of the Soul: 7"
        ));
        assert!(album_title_matches("Kyōgen", "Kyogen"));
        assert!(album_title_matches("狂言", "狂言 (Deluxe)"));
        assert!(!album_title_matches("Ado's Best Adobum", "Kyōgen"));
        assert!(!album_title_matches("", ""));
    }

    #[test]
    fn credits_with_several_artists_match_each_of_them() {
        assert!(artist_matches("BTS & Halsey", "BTS"));
        assert!(artist_matches("Ado, Vaundy", "Vaundy"));
        assert!(artist_matches("Beyoncé", "Beyonce"));
        assert!(!artist_matches("BTS", "Halsey"));
    }

    #[test]
    fn deezer_album_needs_title_and_album_artist() {
        let data = json!({"data":[
            {"title":"Map of the Soul : 7","artist":{"name":"Someone Else"},"cover_xl":"https://e-cdns-images.dzcdn.net/a.jpg"},
            {"title":"MAP OF THE SOUL : 7","artist":{"name":"BTS"},"cover_xl":"https://e-cdns-images.dzcdn.net/b.jpg"}
        ]});
        let picked = pick_deezer_album(&data, &album("MAP OF THE SOUL : 7", &["BTS"])).unwrap();
        assert_eq!(picked["cover_xl"], "https://e-cdns-images.dzcdn.net/b.jpg");
        assert!(pick_deezer_album(&data, &album("Other", &["BTS"])).is_none());
        let compilation = json!({"data":[{"title":"Now 100","artist":{"name":"Various Artists"},"cover_xl":"https://x.test/c.jpg"}]});
        assert!(pick_deezer_album(&compilation, &album("Now 100", &["Ado", "BTS"])).is_some());
    }

    #[test]
    fn deezer_artist_prefers_the_most_followed_homonym_and_skips_placeholders() {
        let data = json!({"data":[
            {"name":"Ado","nb_fan":120,"picture_xl":"https://e-cdns-images.dzcdn.net/images/artist/aaa/1000x1000.jpg"},
            {"name":"Ado","nb_fan":900000,"picture_xl":"https://e-cdns-images.dzcdn.net/images/artist/bbb/1000x1000.jpg"},
            {"name":"Ado","nb_fan":9000000,"picture_xl":"https://e-cdns-images.dzcdn.net/images/artist//1000x1000.jpg"},
            {"name":"Adore","nb_fan":99999999,"picture_xl":"https://e-cdns-images.dzcdn.net/images/artist/ccc/1000x1000.jpg"}
        ]});
        let picked = pick_deezer_artist(&data, "ado").unwrap();
        assert_eq!(picked["nb_fan"], 900000);
        assert!(pick_deezer_artist(&json!({"data":[]}), "Ado").is_none());
    }

    #[test]
    fn itunes_upgrades_resolution_and_matches_romaji_editions() {
        assert_eq!(
            upgrade_itunes_artwork_url("https://is1-ssl.mzstatic.com/x/100x100bb.jpg"),
            "https://is1-ssl.mzstatic.com/x/1000x1000bb.jpg"
        );
        let data = json!({"results":[{"collectionName":"Kyougen (Deluxe Edition)","artistName":"Ado","artworkUrl100":"https://is1-ssl.mzstatic.com/x/100x100bb.jpg"}]});
        assert!(pick_itunes_album(&data, &album("Kyougen", &["Ado"])).is_some());
        assert!(pick_itunes_album(&data, &album("Kyougen", &["Vaundy"])).is_none());
    }

    #[test]
    fn musicbrainz_requires_a_confident_unique_answer() {
        let groups = json!({"release-groups":[
            {"id":"b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d","score":100,"title":"Abbey Road","artist-credit":[{"name":"The Beatles"}]}
        ]});
        assert!(pick_release_group(&groups, &album("Abbey Road", &["The Beatles"])).is_some());
        assert!(pick_release_group(&groups, &album("Abbey Road", &["Someone"])).is_none());
        let homonyms = json!({"artists":[
            {"id":"b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d","score":100,"name":"Nina"},
            {"id":"c10bbbfc-cf9e-42e0-be17-e2c3e1d2600d","score":100,"name":"Nina"}
        ]});
        assert!(pick_mb_artist(&homonyms, "Nina").is_none());
        let clear = json!({"artists":[
            {"id":"b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d","score":100,"name":"Björk"},
            {"id":"c10bbbfc-cf9e-42e0-be17-e2c3e1d2600d","score":40,"name":"Bjork"}
        ]});
        assert!(pick_mb_artist(&clear, "Björk").is_some());
    }

    #[test]
    fn secure_urls_upgrade_archive_links_and_reject_others() {
        assert_eq!(
            secure_url("http://coverartarchive.org/release/x/front.jpg").as_deref(),
            Some("https://coverartarchive.org/release/x/front.jpg")
        );
        assert!(secure_url("http://example.com/a.jpg").is_none());
        assert!(secure_url("https://user:pw@example.com/a.jpg").is_none());
    }

    #[test]
    fn strip_html_tags_decodes_entities_once_without_double_unescaping() {
        assert_eq!(
            strip_html_tags(
                "<span>Photo &amp;lt;b&amp;gt; by &quot;Alex&quot; &amp;amp; Co</span>"
            ),
            "Photo &lt;b&gt; by \"Alex\" &amp; Co"
        );
        assert_eq!(
            strip_html_tags("CC&#039;s &apos;test&apos;&nbsp;&copy;"),
            "CC's 'test' ©"
        );
    }

    #[test]
    fn fullwidth_ascii_spaces_and_cjk_brackets_normalize_for_matching() {
        assert!(album_title_matches("ＧＲＡＰＨＩＸ", "GRAPHIX"));
        assert!(album_title_matches(
            "ＧＲＡＰＨＩＸ（Deluxe　Edition）",
            "GRAPHIX"
        ));
        assert!(album_title_matches("狂言【初回限定盤】", "狂言"));
        assert_eq!(
            normalize_album_title("GRAPHIX（Deluxe Edition）【Bonus Track】"),
            "GRAPHIX"
        );
        assert_eq!(
            normalize_album_title("GRAPHIX (feat. Hatsune Miku)"),
            "GRAPHIX"
        );
        assert_eq!(normalize_album_title("EP Title (Reissue)"), "EP Title");
        assert_eq!(normalize_album_title("Album (Repackage)"), "Album");
        assert_eq!(normalize_album_title("Album (Complete Edition)"), "Album");
        assert_eq!(
            normalize_album_title("Album (Collector's Edition)"),
            "Album"
        );
        assert_eq!(normalize_album_title("Album (Platinum Edition)"), "Album");
        assert_eq!(normalize_album_title("Title (Mini Album)"), "Title");
        assert_eq!(normalize_album_title("Title [Mini-Album]"), "Title");
        assert_eq!(normalize_album_title("Title (ver. 2)"), "Title");
        assert!(artist_matches("八王子Ｐ", "八王子P"));
        assert!(artist_matches("Ｈａｃｈｉｏｊｉ　Ｐ", "Hachioji P"));
    }

    #[test]
    fn album_title_normalization_preserves_distinct_release_types() {
        for title in [
            "Abbey Road (Live)",
            "Abbey Road (Live Version)",
            "MTV Unplugged (Acoustic Edition)",
            "Album (Remix)",
            "Album (Instrumental Version)",
        ] {
            assert_eq!(normalize_album_title(title), title);
        }
        assert!(!album_title_matches("Abbey Road (Live)", "Abbey Road"));
        assert!(!album_title_matches("Album (Acoustic)", "Album"));
        assert!(!album_title_matches("Album (Remix)", "Album"));
        assert!(!album_title_matches("Album (Instrumental)", "Album"));
    }

    #[test]
    fn artist_credits_handle_case_insensitive_featuring_and_preserve_punctuation_names() {
        assert!(artist_matches("AC/DC", "AC/DC"));
        assert!(artist_matches(
            "Florence + The Machine",
            "Florence + The Machine"
        ));
        assert!(!artist_matches("AC", "AC/DC"));
        assert!(!artist_matches("Florence", "Florence + The Machine"));
        assert!(artist_matches("BTS Feat. Halsey", "BTS"));
        assert!(artist_matches("BTS FEAT. Halsey", "BTS"));
        assert!(artist_matches("BTS ft. Halsey", "BTS"));
        assert!(artist_matches("BTS featuring Halsey", "BTS"));
        assert!(artist_matches("BTS with Halsey", "BTS"));
        assert!(artist_matches("BTS AND Halsey", "BTS"));
        assert!(artist_matches("Ado x Vaundy", "Ado"));
        assert!(artist_matches("Ado (feat. Vaundy)", "Ado"));
        assert!(artist_matches("Ado [ft. Vaundy]", "Ado"));
        assert!(artist_matches("Ado（feat. Vaundy）", "Ado"));
        assert!(artist_matches("Ado【featuring Vaundy】", "Ado"));
        assert!(!artist_matches("Ado", "Adore"));
    }

    #[test]
    fn itunes_matches_cross_script_artist_slug_and_rejects_mismatches() {
        let data = json!({"results":[
            {
                "collectionName": "Graphix",
                "artistName": "八王子P",
                "artistViewUrl": "https://music.apple.com/us/artist/hachioji-p/366756589?uo=4",
                "artworkUrl100": "https://is1-ssl.mzstatic.com/x/100x100bb.jpg"
            }
        ]});
        assert!(pick_itunes_album(&data, &album("GRAPHIX", &["Hachioji P"])).is_some());
        assert!(pick_itunes_album(&data, &album("GRAPHIX", &["Wrong Artist"])).is_none());
        assert!(pick_itunes_album(&data, &album("Other Album", &["Hachioji P"])).is_none());

        let untrusted_host = json!({"results":[
            {
                "collectionName": "Graphix",
                "artistName": "八王子P",
                "artistViewUrl": "https://evil.example/us/artist/hachioji-p/366756589",
                "artworkUrl100": "https://is1-ssl.mzstatic.com/x/100x100bb.jpg"
            }
        ]});
        assert!(pick_itunes_album(&untrusted_host, &album("GRAPHIX", &["Hachioji P"])).is_none());

        let non_artist_url = json!({"results":[
            {
                "collectionName": "Graphix",
                "artistName": "八王子P",
                "artistViewUrl": "https://music.apple.com/us/album/hachioji-p/366756589",
                "artworkUrl100": "https://is1-ssl.mzstatic.com/x/100x100bb.jpg"
            }
        ]});
        assert!(pick_itunes_album(&non_artist_url, &album("GRAPHIX", &["Hachioji P"])).is_none());
    }

    #[test]
    fn musicbrainz_matches_sort_name_and_aliases_while_rejecting_homonyms() {
        let groups = json!({"release-groups":[
            {
                "id": "b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d",
                "score": 100,
                "title": "GRAPHIX",
                "artist-credit": [{
                    "name": "八王子P",
                    "artist": {
                        "name": "八王子P",
                        "sort-name": "Hachioji P",
                        "aliases": [{"name": "Hachioji-P", "sort-name": "Hachioji-P"}]
                    }
                }]
            }
        ]});
        assert!(pick_release_group(&groups, &album("GRAPHIX", &["Hachioji P"])).is_some());
        assert!(pick_release_group(&groups, &album("GRAPHIX", &["Hachioji-P"])).is_some());
        assert!(pick_release_group(&groups, &album("GRAPHIX", &["Unrelated"])).is_none());

        let low_score = json!({"release-groups":[
            {
                "id": "b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d",
                "score": 89,
                "title": "GRAPHIX",
                "artist-credit": [{
                    "name": "八王子P",
                    "artist": {"name": "八王子P", "sort-name": "Hachioji P"}
                }]
            }
        ]});
        assert!(pick_release_group(&low_score, &album("GRAPHIX", &["Hachioji P"])).is_none());

        let artist_by_alias = json!({"artists":[
            {
                "id": "b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d",
                "score": 100,
                "name": "八王子P",
                "sort-name": "Hachioji P",
                "aliases": [{"name": "Hachioji-P", "sort-name": "Hachioji-P"}]
            }
        ]});
        assert_eq!(
            pick_mb_artist(&artist_by_alias, "Hachioji P"),
            Some("b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d")
        );
        assert_eq!(
            pick_mb_artist(&artist_by_alias, "Hachioji-P"),
            Some("b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d")
        );

        let ambiguous_alias = json!({"artists":[
            {
                "id": "b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d",
                "score": 100,
                "name": "八王子P",
                "aliases": [{"name": "Hachioji P"}]
            },
            {
                "id": "c10bbbfc-cf9e-42e0-be17-e2c3e1d2600d",
                "score": 95,
                "name": "Hachioji P"
            }
        ]});
        assert!(pick_mb_artist(&ambiguous_alias, "Hachioji P").is_none());
    }

    #[test]
    fn multi_album_artist_queries_fall_back_across_primary_artists() {
        let collab = album("Watch the Throne", &["JAY-Z", "Kanye West"]);
        assert_eq!(
            deezer_album_queries(&collab),
            vec![
                "artist:\"JAY-Z\" album:\"Watch the Throne\"",
                "Watch the Throne JAY-Z",
                "artist:\"Kanye West\" album:\"Watch the Throne\"",
                "Watch the Throne Kanye West",
                "Watch the Throne",
            ]
        );
        assert_eq!(
            itunes_album_terms(&collab),
            vec!["Watch the Throne JAY-Z", "Watch the Throne Kanye West"]
        );
        assert_eq!(
            mb_release_group_queries(&collab),
            vec![
                "releasegroup:\"Watch the Throne\" AND artist:\"JAY\\-Z\"",
                "releasegroup:\"Watch the Throne\" AND artist:\"Kanye West\"",
            ]
        );
    }

    #[test]
    fn with_featuring_clauses_and_fullwidth_dash_editions_are_stripped() {
        assert_eq!(normalize_album_title("Album (with Guest)"), "Album");
        assert_eq!(normalize_album_title("Album [with Guest]"), "Album");
        assert_eq!(normalize_album_title("Album（with Guest）"), "Album");
        assert_eq!(normalize_album_title("Album【with Guest】"), "Album");
        assert!(artist_matches("Primary (with Guest)", "Primary"));
        assert!(artist_matches("Primary [with Guest]", "Primary"));
        assert!(artist_matches("Primary（with Guest）", "Primary"));
        assert!(artist_matches("Primary【with Guest】", "Primary"));
        assert_eq!(normalize_album_title("Album － Deluxe Edition"), "Album");
        assert_eq!(normalize_album_title("Album － 初回限定盤"), "Album");
        assert!(album_title_matches("Album － Remastered", "Album"));
    }

    #[test]
    fn multi_album_artist_fallback_queries_deduplicate_and_cap() {
        let many = album(
            "Collab LP",
            &[
                "Ado",
                "ado",
                "BTS",
                "Vaundy",
                "Fourth Artist",
                "Fifth Artist",
            ],
        );
        assert_eq!(
            itunes_album_terms(&many),
            vec!["Collab LP Ado", "Collab LP BTS", "Collab LP Vaundy"]
        );
        assert_eq!(
            deezer_album_queries(&many),
            vec![
                "artist:\"Ado\" album:\"Collab LP\"",
                "Collab LP Ado",
                "artist:\"BTS\" album:\"Collab LP\"",
                "Collab LP BTS",
                "artist:\"Vaundy\" album:\"Collab LP\"",
                "Collab LP Vaundy",
                "Collab LP",
            ]
        );
        assert_eq!(
            mb_release_group_queries(&many),
            vec![
                "releasegroup:\"Collab LP\" AND artist:\"Ado\"",
                "releasegroup:\"Collab LP\" AND artist:\"BTS\"",
                "releasegroup:\"Collab LP\" AND artist:\"Vaundy\"",
            ]
        );
    }
}
