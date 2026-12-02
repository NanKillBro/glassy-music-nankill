use napi::bindgen_prelude::Utf16String;
use napi_derive::napi;

#[napi(object)]
pub struct DiscordActivityInput {
    pub title: Utf16String,
    pub artist: Utf16String,
    pub album: Option<Utf16String>,
    pub alternative_title: Option<Utf16String>,
    pub first_tag: Option<Utf16String>,
    pub url: Option<Utf16String>,
    pub is_paused: bool,
    pub include_play_button: bool,
    pub hide_git_hub_button: bool,
    pub hide_duration_left: bool,
    pub song_duration: f64,
    pub elapsed_seconds: Option<f64>,
    pub now_ms: f64,
}

#[napi(object)]
pub struct DiscordButton {
    pub label: String,
    pub url: Utf16String,
}

#[napi(object)]
pub struct DiscordActivity {
    pub title: Utf16String,
    pub artist: Utf16String,
    pub album: Option<Utf16String>,
    pub details: Utf16String,
    pub state: Utf16String,
    pub large_image_text: Option<Utf16String>,
    pub buttons: Option<Vec<DiscordButton>>,
    pub start_timestamp: Option<f64>,
    pub end_timestamp: Option<f64>,
}

// JavaScript measures and truncates strings in UTF-16 code units. Keep that
// representation across the bridge, even if a truncation splits a surrogate pair.
fn is_js_whitespace(unit: &u16) -> bool {
    matches!(
        unit,
        0x0009..=0x000d | 0x0020 | 0x00a0 | 0x1680 | 0x2000..=0x200a | 0x2028 | 0x2029
            | 0x202f | 0x205f | 0x3000 | 0xfeff
    )
}

fn sanitize_activity_text(text: &[u16]) -> Utf16String {
    let Some(first) = text.iter().position(|unit| !is_js_whitespace(unit)) else {
        return String::from("undefined").into();
    };
    let end = text
        .iter()
        .rposition(|unit| !is_js_whitespace(unit))
        .unwrap_or(first)
        + 1;
    let text = &text[first..end];
    match text.len() {
        1 => vec![text[0], 0x2800].into(),
        length if length > 128 => {
            let mut truncated = text[..125].to_vec();
            truncated.extend([u16::from(b'.'); 3]);
            truncated.into()
        }
        _ => text.to_vec().into(),
    }
}

fn pad_hangul_field(text: Utf16String) -> Utf16String {
    if text.len() == 1 {
        vec![text[0], 0x3164].into()
    } else {
        text
    }
}

#[napi]
pub fn discord_activity(input: DiscordActivityInput) -> DiscordActivity {
    let title = pad_hangul_field(input.title);
    let artist = pad_hangul_field(input.artist);
    let album = input.album.map(pad_hangul_field);

    let mut buttons = Vec::new();
    if let Some(url) = input
        .url
        .filter(|url| input.include_play_button && !url.is_empty())
    {
        buttons.push(DiscordButton {
            label: "Play on YouTube Music".into(),
            url,
        });
    }
    if !input.hide_git_hub_button {
        buttons.push(DiscordButton {
            label: "View App On GitHub".into(),
            url: String::from("https://github.com/NanKillBro/glassy-music-nankill").into(),
        });
    }

    let mut start_timestamp = None;
    let mut end_timestamp = None;
    let large_image_text = if input.is_paused {
        Some(String::from("⏸︎").into())
    } else {
        if let Some(elapsed_seconds) = input
            .elapsed_seconds
            .filter(|_| !input.hide_duration_left && input.song_duration > 0.0)
        {
            let song_start_time = input.now_ms - (elapsed_seconds * 1000.0);
            start_timestamp = Some((song_start_time / 1000.0).floor());
            end_timestamp =
                Some(((song_start_time + input.song_duration * 1000.0) / 1000.0).floor());
        }
        album
            .as_deref()
            .filter(|text| !text.is_empty())
            .map(sanitize_activity_text)
    };

    DiscordActivity {
        details: sanitize_activity_text(input.alternative_title.as_deref().unwrap_or(&title)),
        state: sanitize_activity_text(input.first_tag.as_deref().unwrap_or(&artist)),
        title,
        artist,
        album,
        large_image_text,
        buttons: (!buttons.is_empty()).then_some(buttons),
        start_timestamp,
        end_timestamp,
    }
}

#[napi(object)]
pub struct DiscordUpdateInput {
    pub has_previous: bool,
    pub song_changed: bool,
    pub pause_changed: bool,
    pub old_elapsed_seconds: f64,
    pub elapsed_seconds: f64,
    pub now_ms: f64,
    pub last_progress_update: f64,
    pub throttle_ms: f64,
}

#[napi(object)]
pub struct DiscordUpdate {
    pub mode: String,
    pub delay_ms: f64,
}

#[napi]
pub fn discord_update(input: DiscordUpdateInput) -> DiscordUpdate {
    let seeked =
        !input.song_changed && (input.elapsed_seconds - input.old_elapsed_seconds).abs() > 2.0;
    let since_update = input.now_ms - input.last_progress_update;
    let (mode, delay_ms) =
        if input.has_previous && (input.song_changed || input.pause_changed || seeked) {
            ("immediate", 0.0)
        } else if since_update > input.throttle_ms {
            ("throttled", 0.0)
        } else {
            ("scheduled", input.throttle_ms - since_update)
        };

    DiscordUpdate {
        mode: mode.into(),
        delay_ms,
    }
}

#[napi]
pub fn discord_clear_delay(is_paused: bool, enabled: bool, timeout_ms: f64) -> Option<f64> {
    (is_paused && enabled && timeout_ms > 0.0).then_some(timeout_ms)
}

#[napi(object)]
pub struct ScrobblePlanInput {
    pub is_time_changed: bool,
    pub is_paused: bool,
    pub scrobble_other_media: bool,
    pub media_type: String,
    pub duration: f64,
    pub elapsed_seconds: f64,
}

#[napi(object)]
pub struct ScrobblePlan {
    pub clear_timer: bool,
    pub now_playing: bool,
    pub delay_ms: Option<f64>,
}

#[napi]
pub fn scrobble_plan(input: ScrobblePlanInput) -> ScrobblePlan {
    let now_playing = !input.is_time_changed
        && !input.is_paused
        && (input.scrobble_other_media
            || matches!(input.media_type.as_str(), "AUDIO" | "ORIGINAL_MUSIC_VIDEO"));
    let delay_ms = if now_playing {
        let halfway = (input.duration / 2.0).ceil();
        // JavaScript's Math.min propagates NaN. A NaN duration schedules no timer.
        let scrobble_time = if halfway > 240.0 { 240.0 } else { halfway };
        (scrobble_time > input.elapsed_seconds)
            .then_some((scrobble_time - input.elapsed_seconds) * 1000.0)
    } else {
        None
    };

    ScrobblePlan {
        clear_timer: !input.is_time_changed,
        now_playing,
        delay_ms,
    }
}
