use napi_derive::napi;

const CURVE_POINTS: usize = 64;

fn equal_power(peak: f64, direction: &str) -> Vec<f32> {
    (0..CURVE_POINTS)
        .map(|index| {
            let x = index as f64 / 63.0;
            let angle = x * std::f64::consts::FRAC_PI_2;
            (peak
                * if direction == "in" {
                    angle.sin()
                } else {
                    angle.cos()
                }) as f32
        })
        .collect()
}

#[napi]
pub fn crossfade_equal_power_curve(peak: f64, direction: String) -> Vec<f32> {
    equal_power(peak, &direction)
}

#[napi]
pub fn crossfade_linear_curve(from: f64, to: f64) -> Vec<f32> {
    let step = (to - from) / 63.0;
    let mut value = from;
    (0..CURVE_POINTS)
        .map(|_| {
            let result = value as f32;
            value += step;
            result
        })
        .collect()
}

#[napi]
pub fn crossfade_musical_curve(
    peak: f64,
    direction: String,
    fade_scaling: napi::bindgen_prelude::Either<String, f64>,
) -> Vec<f32> {
    let dynamic_range = match fade_scaling {
        napi::bindgen_prelude::Either::A(value) if value == "linear" => {
            return linear_scale_curve(peak, &direction);
        }
        napi::bindgen_prelude::Either::A(value) if value == "equalPower" => {
            return equal_power(peak, &direction);
        }
        napi::bindgen_prelude::Either::A(value) if value == "logarithmic" => 3.0,
        napi::bindgen_prelude::Either::B(value) if value.is_finite() && value > 0.0 => value / 20.0,
        // The TypeScript implementation falls back to equal-power for an
        // unsupported preference passed to musicalCurve.
        _ => return equal_power(peak, &direction),
    };

    (0..CURVE_POINTS)
        .map(|index| {
            let x = index as f64 / 63.0;
            let input = if direction == "in" { x } else { 1.0 - x };
            let volume = if input == 0.0 {
                0.0
            } else {
                10.0_f64.powf((input - 1.0) * dynamic_range)
            };
            (peak * volume) as f32
        })
        .collect()
}

fn linear_scale_curve(peak: f64, direction: &str) -> Vec<f32> {
    (0..CURVE_POINTS)
        .map(|index| {
            let x = index as f64 / 63.0;
            (peak * if direction == "in" { x } else { 1.0 - x }) as f32
        })
        .collect()
}
