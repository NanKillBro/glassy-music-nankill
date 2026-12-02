use napi_derive::napi;
use std::cmp::Ordering;

fn js_less_than(left: f64, right: f64) -> bool {
    left.partial_cmp(&right) == Some(Ordering::Less)
}

#[napi]
pub fn sort_sponsor_segments(mut segments: Vec<Vec<f64>>) -> Vec<Vec<f64>> {
    segments.sort_by(|left, right| {
        if left[0].is_nan() || right[0].is_nan() {
            Ordering::Equal
        } else {
            left[0]
                .partial_cmp(&right[0])
                .unwrap_or(Ordering::Equal)
                .then_with(|| left[1].partial_cmp(&right[1]).unwrap_or(Ordering::Equal))
        }
    });

    let mut compiled: Vec<Vec<f64>> = Vec::with_capacity(segments.len());
    for segment in segments {
        if let Some(current) = compiled.last_mut()
            && !js_less_than(current[1], segment[0])
        {
            current[1] = if current[1].is_nan() || segment[1].is_nan() {
                f64::NAN
            } else if current[1] > segment[1] {
                current[1]
            } else {
                segment[1]
            };
            continue;
        }
        compiled.push(segment);
    }
    compiled
}
