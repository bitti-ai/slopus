//! H3 speech using the normal H3 sampler and in-memory WAV delivery.
use super::{
    config::Configuration, ffi, h3, planning::RequestPurpose, platform::detect_platform,
    references::ReferenceVideos, GenerationRequest, MODEL_ACCESS,
};
use crate::settings::ProviderSetting;
use std::{
    path::Path,
    sync::{
        atomic::{AtomicU32, Ordering},
        Arc,
    },
};

pub const RATE: u32 = 32_000;
pub const DURATION_SECONDS: std::ops::RangeInclusive<f64> = 2.0..=180.0;

#[derive(serde::Deserialize)]
pub struct H3Speech {
    provider: ProviderSetting,
    prompt: String,
    seed: i64,
    duration: f64,
    steps: i32,
    voices: Vec<usize>,
}

pub fn generate(
    library: &Path,
    input: H3Speech,
    mut pcm: &[u8],
    progress: &dyn Fn(f64) -> bool,
) -> Result<Vec<f32>, String> {
    let _models = MODEL_ACCESS
        .try_read()
        .map_err(|_| "Model files are in use.")?;
    let mut config = Configuration::from_settings(&[("slopfab".into(), input.provider)].into());
    config.dll_path = library.to_owned();
    if config.model_type != "minimax-h3"
        || !matches!(config.mode.as_str(), "prompt" | "pi-h3" | "h3-hybrid")
        || !DURATION_SECONDS.contains(&input.duration)
        || !(2..=100).contains(&input.steps)
        || input.seed < 0
        || input.prompt.len() > 1024 * 1024
        || input.voices.len() > 3
    {
        return Err("Invalid MiniMax H3 speech settings.".into());
    }
    let references = ReferenceVideos::default();
    let mut request = GenerationRequest {
        prompt: input.prompt,
        // H3 aligns up to 5 + 17n. Choose the closest duration so that
        // 4.5 seconds maps to the 107-frame dialogue preset.
        frames: 5 + 17 * ((input.duration * 24. - 5.) / 17.).round() as i32,
        seed: input.seed,
        steps: input.steps,
        canvas_width: 64,
        canvas_height: 64,
        ..Default::default()
    };
    // H3 requires visual context alongside standalone sound references.
    // Keep the neutral frame alive through generation. No video is decoded.
    let blank = if input.voices.is_empty() {
        config.models[3].2 = None;
        None
    } else {
        if config.is_pi_h3() {
            return Err("Use a MiniMax H3 Ref2VA generator for voice references.".into());
        }
        let blank = h3::blank_reference_image()?;
        request
            .reference_paths
            .push(blank.to_string_lossy().into_owned());
        Some(blank)
    };
    if pcm.len() > 15 * RATE as usize * 4 {
        return Err("MiniMax H3 voice references can total up to 15 seconds.".into());
    }
    for count in input.voices {
        if !(2 * RATE as usize..=15 * RATE as usize).contains(&count) {
            return Err("Use a voice clip between 2 and 15 seconds.".into());
        }
        let (samples, rest) = pcm
            .split_at_checked(count * 4)
            .ok_or("Incomplete voice recording.")?;
        pcm = rest;
        if !samples
            .chunks_exact(4)
            .any(|s| f32::from_le_bytes(s.try_into().unwrap()).abs() > 1e-6)
        {
            return Err("The voice reference is silent.".into());
        }
        request
            .reference_audio_ids
            .push(references.create_reference_audio(samples, 1, RATE as i32)?);
    }
    if !pcm.is_empty() {
        return Err("Unexpected voice data.".into());
    }
    for (id, name, path) in &config.models {
        if (*id == 2 || *id == 3 && blank.is_none()) && path.is_none() {
            continue;
        }
        if !path
            .as_ref()
            .is_some_and(|p| p.is_absolute() && p.is_file())
        {
            return Err(format!(
                "Missing MiniMax H3 {name} weights. Check Settings > Generators."
            ));
        }
    }
    let api = ffi::Api::load(library)?;
    let handle = ffi::RequestHandle::new(&api)?;
    api.set_h3_speech(&handle)?;
    let platform = config.platform(detect_platform(&api));
    h3::configure_request(
        &api,
        &handle,
        &request,
        &config,
        platform,
        RequestPurpose::Generate,
        &references,
    )?;
    api.resolve(&handle)?;
    if !progress(0.) {
        return Err("Speech generation cancelled.".into());
    }
    let percent = Arc::new(AtomicU32::new(0));
    let current = percent.clone();
    let mut generation = handle.start(Some(Box::new(move |event| {
        let value = match event.stage {
            // The UI animates loading until the first completed denoising step.
            4 if event.step >= 0 => 25 + 64 * event.step / event.total_steps.max(1),
            6 => 90,
            7 | 8 => 98,
            _ => 0,
        };
        current.fetch_max(value.min(98) as u32, Ordering::Relaxed);
    })))?;
    while !generation.wait(150)? {
        if !progress(f64::from(percent.load(Ordering::Relaxed)) / 100.) {
            return Err("Speech generation cancelled.".into());
        }
    }
    let output = generation.finish()?.output()?;
    if output.video_float_count != 0
        || output.audio_channels != 2
        || output.audio_sample_rate != RATE as i32
        || output.audio.is_empty()
        || output.audio.len() % 2 != 0
    {
        return Err("MiniMax H3 did not return a stereo speech track.".into());
    }
    Ok(output.audio)
}
