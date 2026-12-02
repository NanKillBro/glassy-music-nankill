use napi_derive::napi;
use regex::{Regex, RegexBuilder};
use std::collections::HashSet;
use std::sync::OnceLock;

#[napi(object)]
pub struct SkipAiSongInput {
    pub artist: String,
    pub title: String,
    pub allowed_artists: Vec<String>,
    pub blocked_artists: Vec<String>,
    pub blocked_keywords: Vec<SkipAiKeyword>,
    pub blocked_songs: Vec<SkipAiBlockedSong>,
    pub community_artists: Vec<String>,
    pub use_community_list: bool,
    pub skip_common_keywords: bool,
}

#[napi(object)]
pub struct SkipAiKeyword {
    pub value: String,
    pub matched: String,
}

#[napi(object)]
pub struct SkipAiBlockedSong {
    pub artist: String,
    pub title: String,
    pub original_artist: String,
    pub original_title: String,
}

#[napi(object)]
pub struct SkipAiDecision {
    pub skip: bool,
    pub matched: Option<String>,
    pub reason: Option<String>,
}

const COMMON_AI_KEYWORDS: [&str; 8] = [
    "ai cover",
    "ai generated",
    "ai remix",
    "ai version",
    "nightcore",
    "sped up",
    "suno",
    "udio",
];

fn artist_splitter() -> &'static Regex {
    static REGEX: OnceLock<Regex> = OnceLock::new();
    REGEX.get_or_init(|| {
        RegexBuilder::new(r"\s*(?:,|&|/| x | feat\.? | ft\.? | featuring | vs\.? | versus )\s*")
            .case_insensitive(true)
            .build()
            .expect("artist separator expression is valid")
    })
}

fn punctuation() -> &'static Regex {
    static REGEX: OnceLock<Regex> = OnceLock::new();
    REGEX.get_or_init(|| {
        Regex::new(r"[^\p{L}\p{N}\s]+").expect("Unicode punctuation expression is valid")
    })
}

fn is_js_whitespace(character: char) -> bool {
    matches!(
        character,
        '\u{0009}'..='\u{000d}'
            | '\u{0020}'
            | '\u{00a0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200a}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202f}'
            | '\u{205f}'
            | '\u{3000}'
            | '\u{feff}'
    )
}

fn collapse_js_whitespace(value: &str) -> String {
    let mut result = String::with_capacity(value.len());
    let mut pending_space = false;
    for character in value.chars() {
        if is_js_whitespace(character) {
            pending_space = !result.is_empty();
        } else {
            if pending_space {
                result.push(' ');
                pending_space = false;
            }
            result.push(character);
        }
    }
    result
}

fn normalize_name(value: &str) -> String {
    collapse_js_whitespace(&value.to_lowercase())
}

fn fold_name(value: &str) -> String {
    let normalized = normalize_name(value);
    let unpunctuated = punctuation().replace_all(&normalized, " ");
    collapse_js_whitespace(&unpunctuated)
}

fn split_artists(artist: &str) -> Vec<String> {
    let normalized = normalize_name(artist);
    if normalized.is_empty() {
        return Vec::new();
    }

    let without_meta = normalized
        .split('•')
        .next()
        .unwrap_or(&normalized)
        .trim()
        .to_string();
    let mut seen = HashSet::new();
    let mut tokens = Vec::new();
    for value in
        std::iter::once(without_meta.as_str()).chain(artist_splitter().split(&without_meta))
    {
        let value = value.trim();
        if !value.is_empty() && seen.insert(value.to_string()) {
            tokens.push(value.to_string());
        }
    }
    tokens
}

fn artist_set(artists: &[String]) -> HashSet<String> {
    artists
        .iter()
        .map(|artist| fold_name(artist))
        .filter(|artist| !artist.is_empty())
        .collect()
}

fn whole_phrase(haystack: &str, needle: &str) -> bool {
    let needle = normalize_name(needle);
    if needle.is_empty() {
        return false;
    }
    let haystack = normalize_name(haystack);
    haystack.match_indices(&needle).any(|(start, phrase)| {
        let end = start + phrase.len();
        let before_is_boundary = haystack[..start]
            .chars()
            .next_back()
            .is_none_or(|character| !is_phrase_character(character));
        let after_is_boundary = haystack[end..]
            .chars()
            .next()
            .is_none_or(|character| !is_phrase_character(character));
        before_is_boundary && after_is_boundary
    })
}

fn is_phrase_character(character: char) -> bool {
    character.is_alphanumeric() || character == '_'
}

fn decision(skip: bool, matched: Option<String>, reason: Option<&str>) -> SkipAiDecision {
    SkipAiDecision {
        skip,
        matched,
        reason: reason.map(str::to_string),
    }
}

#[napi]
pub fn should_skip_ai_track(input: SkipAiSongInput) -> SkipAiDecision {
    if input.title.is_empty() && input.artist.is_empty() {
        return decision(false, None, None);
    }

    let artist_tokens = split_artists(&input.artist);
    let folded_tokens = artist_tokens
        .iter()
        .map(|token| fold_name(token))
        .collect::<Vec<_>>();
    let allowed = artist_set(&input.allowed_artists);
    for token in &folded_tokens {
        if !token.is_empty() && allowed.contains(token) {
            return decision(false, Some(token.clone()), Some("allowed-artist"));
        }
    }

    let title_folded = fold_name(&input.title);
    let mut title_keys = folded_tokens
        .iter()
        .map(|artist| (title_folded.clone(), artist.clone()))
        .collect::<HashSet<_>>();
    title_keys.insert((title_folded.clone(), fold_name(&input.artist)));
    for song in &input.blocked_songs {
        if song.title.is_empty() {
            continue;
        }
        if !song.artist.is_empty()
            && title_keys.contains(&(fold_name(&song.title), fold_name(&song.artist)))
        {
            return decision(
                true,
                Some(format!(
                    "{} - {}",
                    song.original_artist, song.original_title
                )),
                Some("blocked-song"),
            );
        }
        if song.artist.is_empty() && fold_name(&song.title) == title_folded {
            return decision(
                true,
                Some(song.original_title.clone()),
                Some("blocked-song"),
            );
        }
    }

    let blocked = artist_set(&input.blocked_artists);
    for (index, token) in folded_tokens.iter().enumerate() {
        if !token.is_empty() && blocked.contains(token) {
            return decision(
                true,
                Some(artist_tokens[index].clone()),
                Some("blocked-artist"),
            );
        }
    }

    if input.use_community_list {
        let community = artist_set(&input.community_artists);
        for (index, token) in folded_tokens.iter().enumerate() {
            if !token.is_empty() && community.contains(token) {
                return decision(
                    true,
                    Some(artist_tokens[index].clone()),
                    Some("community-artist"),
                );
            }
        }
    }

    for keyword in &input.blocked_keywords {
        if whole_phrase(&input.title, &keyword.value) || whole_phrase(&input.artist, &keyword.value)
        {
            return decision(true, Some(keyword.matched.clone()), Some("keyword"));
        }
    }
    if input.skip_common_keywords {
        for keyword in COMMON_AI_KEYWORDS {
            if whole_phrase(&input.title, keyword) || whole_phrase(&input.artist, keyword) {
                return decision(true, Some(keyword.to_string()), Some("keyword"));
            }
        }
    }

    decision(false, None, None)
}
