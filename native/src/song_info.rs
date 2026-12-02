use std::sync::LazyLock;

use napi::{Error, Result, Status, bindgen_prelude::Utf16String};
use napi_derive::napi;
use regex::Regex;

// ECMAScript's non-Unicode regexes use these whitespace and case-folding rules.
const JS_SPACE: &str = r"[\x09-\x0d\x20\u{00a0}\u{1680}\u{2000}-\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}\u{feff}]";

static NAME_SUFFIXES: LazyLock<[Regex; 10]> = LazyLock::new(|| {
    [
        r"(?i-u:- topic)$",
        r"(?i-u:vevo)$",
        r"[(|\[](?i-u:official)[^\r\n\u{2028}\u{2029}]*?[)|\]]",
        r"[(|\[](?i-u:lyrics?|visualizer|audio)@SPACE@*(?i-u:video)?[)|\]]",
        r"[(|\[](?i-u:performance video)[)|\]]",
        r"[(|\[](?i-u:clip official)[)|\]]",
        r"[(|\[](?i-u:video version)[)|\]]",
        r"[(|\[](?i-u:HD|HQ)@SPACE@*?(?i-u:audio)?[)|\]]$",
        r"[(|\[](?i-u:live)[)|\]]$",
        r"[(|\[](?i-u:4K)@SPACE@*?(?i-u:upgrade)?[)|\]]$",
    ]
    .map(|suffix| {
        // Fold only the ASCII words in the expression. The explicit space
        // class and line terminators still match their Unicode characters.
        let pattern = suffix.replace("@SPACE@", JS_SPACE);
        Regex::new(&format!("{JS_SPACE}*{pattern}")).expect("static song-name pattern")
    })
});

static ARTWORK_SIZE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"=w[0-9]+-h[0-9]+(-[a-zA-Z_0-9]+)?").expect("static artwork-size pattern")
});

static ARTWORK_JPG: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"/(hq720|maxresdefault|hqdefault|sddefault|default)\.jpg")
        .expect("static artwork-filename pattern")
});

// Use one valid Rust scalar for each JS code unit, including lone surrogates.
// Every supplementary code point in the input already arrives as a pair.
const SURROGATE_OFFSET: u32 = 0xf0000;

fn regex_text(value: &[u16]) -> String {
    value
        .iter()
        .map(|&unit| {
            let scalar = u32::from(unit);
            char::from_u32(scalar).unwrap_or_else(|| {
                char::from_u32(SURROGATE_OFFSET + scalar).expect("mapped surrogate")
            })
        })
        .collect()
}

fn into_utf16(value: &str) -> Utf16String {
    value
        .chars()
        .map(|scalar| {
            let mut unit = u32::from(scalar);
            if unit >= SURROGATE_OFFSET {
                unit -= SURROGATE_OFFSET;
            }
            u16::try_from(unit).expect("mapped UTF-16 code unit")
        })
        .collect::<Vec<_>>()
        .into()
}

#[napi]
pub fn cleanup_song_name(name: Utf16String) -> Utf16String {
    if name.is_empty() {
        return name;
    }

    let mut name = regex_text(&name);
    for suffix in NAME_SUFFIXES.iter() {
        if let Some(matched) = suffix.find(&name) {
            name.replace_range(matched.range(), "");
        }
    }
    into_utf16(&name)
}

#[napi(object)]
pub struct TrackMicroformatInput {
    pub canonical_url: Option<Utf16String>,
    pub owner_channel_id: Option<Utf16String>,
    pub alternate_titles: Vec<Utf16String>,
}

#[napi(object)]
pub struct TrackMicroformat {
    pub url: Option<Utf16String>,
    pub artist_url: Option<Utf16String>,
    pub alternative_title: Option<Utf16String>,
}

#[napi]
pub fn normalize_track_microformat(input: TrackMicroformatInput) -> TrackMicroformat {
    TrackMicroformat {
        url: input
            .canonical_url
            .map(|url| before_delimiter(&url, b'&').to_vec().into()),
        artist_url: input
            .owner_channel_id
            .filter(|channel_id| !channel_id.is_empty())
            .map(|channel_id| {
                let mut url: Vec<_> = "https://music.youtube.com/channel/"
                    .encode_utf16()
                    .collect();
                url.extend_from_slice(&channel_id);
                url.into()
            }),
        alternative_title: input
            .alternate_titles
            .into_iter()
            .find(|title| !title.is_empty()),
    }
}

#[napi(object)]
pub struct TrackMetadataInput {
    pub title: Option<Utf16String>,
    pub artist: Option<Utf16String>,
    pub owner_name: Option<Utf16String>,
    pub music_video_type: Option<String>,
    pub podcast_participant_as_artist: bool,
    pub podcast_tracking_code: Option<String>,
    pub thumbnail_url: Option<Utf16String>,
    pub artwork_resolution: Option<String>,
}

#[napi(object, object_from_js = false)]
pub struct TrackMetadata {
    pub title: Option<Utf16String>,
    pub artist: Option<Utf16String>,
    pub use_owner_name: bool,
    pub media_type: &'static str,
    pub image_src: Option<Utf16String>,
}

#[napi]
pub fn normalize_track_metadata(input: TrackMetadataInput) -> Result<TrackMetadata> {
    let (media_type, select_owner) = match input.music_video_type.as_deref() {
        Some("MUSIC_VIDEO_TYPE_ATV") => ("AUDIO", false),
        Some("MUSIC_VIDEO_TYPE_OMV") => ("ORIGINAL_MUSIC_VIDEO", false),
        Some("MUSIC_VIDEO_TYPE_UGC") => ("USER_GENERATED_CONTENT", false),
        Some("MUSIC_VIDEO_TYPE_PODCAST_EPISODE") => ("PODCAST_EPISODE", true),
        _ => (
            "OTHER_VIDEO",
            input.podcast_tracking_code.as_deref() != Some("0"),
        ),
    };
    let use_owner_name = select_owner && !input.podcast_participant_as_artist;
    let artist = if use_owner_name {
        input.owner_name
    } else {
        input.artist
    };

    Ok(TrackMetadata {
        title: input.title.map(cleanup_song_name),
        artist: artist.map(cleanup_song_name),
        use_owner_name,
        media_type,
        image_src: input
            .thumbnail_url
            .map(|url| artwork_url(url, input.artwork_resolution.as_deref()))
            .transpose()?,
    })
}

fn before_delimiter(value: &[u16], delimiter: u8) -> &[u16] {
    value
        .split(|&unit| unit == u16::from(delimiter))
        .next()
        .expect("split always produces a first segment")
}

fn artwork_url(url: Utf16String, resolution: Option<&str>) -> Result<Utf16String> {
    let url = before_delimiter(&url, b'?');
    if url.is_empty() {
        return Ok(Vec::new().into());
    }

    let (dimensions, filename) = match resolution.unwrap_or("medium") {
        "low" => ("=w320-h320$1", "/hqdefault.jpg"),
        "medium" => ("=w544-h544$1", "/sddefault.jpg"),
        "high" => ("=w1024-h1024$1", "/maxresdefault.jpg"),
        unrecognized => {
            return Err(Error::new(
                Status::InvalidArg,
                format!("Unknown artwork resolution: {unrecognized}"),
            ));
        }
    };
    let url = regex_text(url);
    let url = ARTWORK_SIZE.replace(&url, dimensions);
    Ok(into_utf16(&ARTWORK_JPG.replace(&url, filename)))
}
