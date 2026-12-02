use napi::bindgen_prelude::{
    Array, Either4, FromNapiValue, Function, JsObjectValue, Object, Unknown,
};
use napi::{Env, Result, ValueType};
use napi_derive::napi;

type Argument<'env> = Either4<Unknown<'env>, f64, bool, &'static str>;

#[napi(object, object_from_js = false)]
pub struct PlaybackControlEffect<'env> {
    pub channel: Option<&'static str>,
    pub args: Vec<Argument<'env>>,
    pub fullscreen: Option<bool>,
    pub open_search_box: Option<bool>,
    pub reply_channel: Option<&'static str>,
}

impl<'env> PlaybackControlEffect<'env> {
    fn send(channel: &'static str, args: Vec<Argument<'env>>) -> Self {
        Self {
            channel: Some(channel),
            args,
            fullscreen: None,
            open_search_box: None,
            reply_channel: None,
        }
    }
}

fn protocol_array_head<'env>(env: &Env, argument: Unknown<'env>) -> Result<Option<Unknown<'env>>> {
    // Array.isArray recognizes proxies for arrays and index access observes normal JS getters.
    let array: Object = env.get_global()?.get_named_property_unchecked("Array")?;
    let is_array: Function<Unknown<'env>, bool> = array.get_named_property("isArray")?;
    if !is_array.call(argument)? {
        return Ok(None);
    }
    let array = Object::from_unknown(argument)?;
    Ok(Some(array.get_element(0)?))
}

fn number_argument(env: &Env, argument: Unknown<'_>) -> Result<Option<f64>> {
    if argument.get_type()? == ValueType::Number {
        return f64::from_unknown(argument).map(Some);
    }
    match protocol_array_head(env, argument)? {
        Some(value) => {
            // Use the ECMAScript Number conversion for protocol arguments (including NaN).
            let number: Function<Unknown, f64> = env.get_global()?.get_named_property("Number")?;
            number.call(value).map(Some)
        }
        None => Ok(None),
    }
}

fn boolean_argument(env: &Env, argument: Unknown<'_>) -> Result<Option<bool>> {
    if argument.get_type()? == ValueType::Boolean {
        return bool::from_unknown(argument).map(Some);
    }
    match protocol_array_head(env, argument)? {
        Some(value) => env
            .strict_equals(value, env.create_string("true")?)
            .map(Some),
        None => Ok(None),
    }
}

fn string_argument<'env>(env: &Env, argument: Unknown<'env>) -> Result<Option<Unknown<'env>>> {
    if argument.get_type()? == ValueType::String {
        return Ok(Some(argument));
    }
    match protocol_array_head(env, argument)? {
        // Upstream suppresses an explicit null head, but forwards undefined from an empty array.
        Some(value) if value.get_type()? != ValueType::Null => Ok(Some(value)),
        _ => Ok(None),
    }
}

fn forward_number_argument<'env>(
    env: &Env,
    channel: &'static str,
    argument: Unknown<'env>,
) -> Result<Option<PlaybackControlEffect<'env>>> {
    // These channels use the conversion as a guard but forward the original JS argument.
    Ok(number_argument(env, argument)?
        .map(|_| PlaybackControlEffect::send(channel, vec![Either4::A(argument)])))
}

#[napi]
pub fn plan_playback_control<'env>(
    env: &Env,
    command: String,
    args: Array<'env>,
) -> Result<Option<PlaybackControlEffect<'env>>> {
    use PlaybackControlEffect as Effect;

    let first: Unknown<'env> = args.get_element(0)?;
    let plan = match command.as_str() {
        "previous" => Effect::send("peard:previous-video", vec![]),
        "next" => Effect::send("peard:next-video", vec![]),
        "play" => Effect::send("peard:play", vec![]),
        "pause" => Effect::send("peard:pause", vec![]),
        "playPause" => Effect::send("peard:toggle-play", vec![]),
        "like" => Effect::send("peard:update-like", vec![Either4::D("LIKE")]),
        "dislike" => Effect::send("peard:update-like", vec![Either4::D("DISLIKE")]),
        "seekTo" => return forward_number_argument(env, "peard:seek-to", first),
        "goBack" => {
            return Ok(number_argument(env, first)?
                .map(|seconds| Effect::send("peard:seek-by", vec![Either4::B(-seconds)])));
        }
        "goForward" => return forward_number_argument(env, "peard:seek-by", first),
        "requestShuffleInformation" => Effect::send("peard:get-shuffle", vec![]),
        "shuffle" => Effect::send("peard:shuffle", vec![Either4::A(first)]),
        "switchRepeat" if first.get_type()? == ValueType::Undefined => {
            Effect::send("peard:switch-repeat", vec![Either4::B(1.)])
        }
        "switchRepeat" => return forward_number_argument(env, "peard:switch-repeat", first),
        "setVolume" => return forward_number_argument(env, "peard:update-volume", first),
        "setFullscreen" => {
            let Some(fullscreen) = boolean_argument(env, first)? else {
                return Ok(None);
            };
            Effect {
                fullscreen: Some(fullscreen),
                ..Effect::send(
                    "peard:click-fullscreen-button",
                    vec![Either4::C(fullscreen)],
                )
            }
        }
        "requestFullscreenInformation" => Effect::send("peard:get-fullscreen", vec![]),
        "requestQueueInformation" => Effect::send("peard:get-queue", vec![]),
        "muteUnmute" => Effect::send("peard:toggle-mute", vec![]),
        "openSearchBox" => Effect {
            channel: None,
            args: vec![],
            fullscreen: None,
            open_search_box: Some(true),
            reply_channel: None,
        },
        "addSongToQueue" => {
            let Some(video_id) = string_argument(env, first)? else {
                return Ok(None);
            };
            let position = args.get_element(1)?;
            Effect::send(
                "peard:add-to-queue",
                vec![Either4::A(video_id), Either4::A(position)],
            )
        }
        "moveSongInQueue" => {
            let from = number_argument(env, first)?;
            let to = number_argument(env, args.get_element(1)?)?;
            let (Some(from), Some(to)) = (from, to) else {
                return Ok(None);
            };
            Effect::send(
                "peard:move-in-queue",
                vec![Either4::B(from), Either4::B(to)],
            )
        }
        "removeSongFromQueue" | "setQueueIndex" => {
            let Some(index) = number_argument(env, first)? else {
                return Ok(None);
            };
            let channel = if command == "removeSongFromQueue" {
                "peard:remove-from-queue"
            } else {
                "peard:set-queue-index"
            };
            Effect::send(channel, vec![Either4::B(index)])
        }
        "clearQueue" => Effect::send("peard:clear-queue", vec![]),
        "search" => Effect {
            reply_channel: Some("peard:search-results"),
            ..Effect::send(
                "peard:search",
                vec![
                    Either4::A(first),
                    Either4::A(args.get_element(1)?),
                    Either4::A(args.get_element(2)?),
                ],
            )
        },
        _ => return Ok(None),
    };
    Ok(Some(plan))
}
