use crate::{media::artifacts::generated_file_stem, project::paths::ProjectRoot};
use serde::Deserialize;
use slopus_core::slopfab::speech as h3;
use std::{
    ffi::{c_char, c_void, CStr, CString},
    path::Path,
};
use tauri::{
    ipc::{InvokeBody, Request},
    AppHandle,
};

const RATE: u32 = 44_100;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Options {
    #[serde(default)]
    vulkan: bool,
    model: String,
    codec: String,
    tokenizer: String,
    text: String,
    seed: u64,
    max_frames: i32,
    temperature: f32,
    top_k: i32,
    top_p: f32,
    voices: Vec<InputVoice>,
}

#[derive(Deserialize)]
struct InputVoice {
    transcript: String,
    count: usize,
}

#[repr(C)]
struct Voice {
    transcript: *const c_char,
    samples: *const u8,
    count: usize,
}

type Generate = unsafe extern "C" fn(
    *const c_char,
    *const c_char,
    *const c_char,
    *const c_char,
    u64,
    i32,
    f32,
    i32,
    f32,
    bool,
    *const Voice,
    usize,
    *mut c_void,
    extern "C" fn(*mut c_void, f64) -> bool,
    extern "C" fn(*mut c_void, *const f32, usize, bool, *const c_char),
);

#[derive(Deserialize)]
#[serde(tag = "engine")]
enum SpeechRequest {
    #[serde(rename = "h3")]
    H3(h3::H3Speech),
    #[serde(rename = "drama3")]
    Drama3(Options),
}

struct Call<'a> {
    progress: &'a dyn Fn(f64) -> bool,
    result: Result<(Vec<u8>, u64, bool), String>,
}

// A length-prefixed UTF-8 request followed by mono PCM for each
// reference. Large scripts and voice recordings stay out of HTTP headers.
fn generate(
    library: &Path,
    body: &[u8],
    progress: &dyn Fn(f64) -> bool,
) -> Result<(Vec<u8>, u64, bool), String> {
    extern "C" fn report(ptr: *mut c_void, value: f64) -> bool {
        let call = unsafe { &*ptr.cast::<Call>() };
        (call.progress)(value)
    }
    extern "C" fn finish(
        ptr: *mut c_void,
        samples: *const f32,
        count: usize,
        truncated: bool,
        error: *const c_char,
    ) {
        let call = unsafe { &mut *ptr.cast::<Call>() };
        call.result = if samples.is_null() {
            Err(unsafe { CStr::from_ptr(error) }
                .to_string_lossy()
                .into_owned())
        } else {
            let bytes = unsafe { std::slice::from_raw_parts(samples.cast(), count * 4) };
            super::artifacts::music_wav(bytes, 1, RATE).map(|wav| {
                (
                    wav,
                    (count as u64 * 1000 + u64::from(RATE / 2)) / u64::from(RATE),
                    truncated,
                )
            })
        };
    }

    let (length, data) = body
        .split_first_chunk::<4>()
        .ok_or("Missing speech request.")?;
    let (json, mut pcm) = data
        .split_at_checked(u32::from_le_bytes(*length) as usize)
        .ok_or("Incomplete speech request.")?;
    let o = match serde_json::from_slice(json).map_err(|e| e.to_string())? {
        SpeechRequest::Drama3(options) => options,
        SpeechRequest::H3(options) => {
            let audio = h3::generate(library, options, pcm, progress)?;
            let duration =
                (audio.len() as u64 * 500 + u64::from(h3::RATE / 2)) / u64::from(h3::RATE);
            let bytes: Vec<_> = audio.into_iter().flat_map(f32::to_le_bytes).collect();
            return super::artifacts::music_wav(&bytes, 2, h3::RATE)
                .map(|wav| (wav, duration, false));
        }
    };
    if o.text.trim().is_empty()
        || o.text.len() > 1024 * 1024
        || o.voices.len() > 16
        || !(1..=8192).contains(&o.max_frames)
        || !(0.0..=10.0).contains(&o.temperature)
        || !(1..=4096).contains(&o.top_k)
        || !(0.000001..=1.0).contains(&o.top_p)
    {
        return Err("Invalid Drama 3 speech settings.".into());
    }
    let string = |s: &str| CString::new(s).map_err(|e| e.to_string());
    let weight = |s: &str| {
        if !Path::new(s).is_absolute() || !Path::new(s).is_file() {
            return Err("Missing Drama 3 weights. Check Settings > Generators.".to_string());
        }
        string(s)
    };
    let model = weight(&o.model)?;
    let codec = weight(&o.codec)?;
    let tokenizer = weight(&o.tokenizer)?;
    let text = string(&o.text)?;
    let mut transcripts = Vec::new();
    let mut voices = Vec::new();
    for voice in &o.voices {
        if voice.transcript.trim().is_empty() || !(1..=30 * RATE as usize).contains(&voice.count) {
            return Err("Each voice needs a transcript and up to 30 seconds of audio.".into());
        }
        let (samples, rest) = pcm
            .split_at_checked(voice.count * 4)
            .ok_or("Incomplete voice recording.")?;
        pcm = rest;
        let transcript = string(&voice.transcript)?;
        voices.push(Voice {
            transcript: transcript.as_ptr(),
            samples: samples.as_ptr(),
            count: voice.count,
        });
        transcripts.push(transcript);
    }
    if !pcm.is_empty() {
        return Err("Unexpected voice data.".into());
    }
    let mut call = Call {
        progress,
        result: Err("No speech generated.".into()),
    };
    // Only the packaged Slopfab library is loaded. It borrows all strings and
    // sample buffers synchronously, and finish copies the audio before return.
    unsafe {
        let lib =
            libloading::Library::new(library).map_err(|e| format!("Cannot load Slopfab: {e}"))?;
        let run = lib
            .get::<Generate>(b"slopus_speech_v2\0")
            .map_err(|_| "Update the SlopFab runtime to use Drama 3 speech.")?;
        let vulkan = o.vulkan || slopus_core::slopfab::requires_vulkan(library)?;
        run(
            model.as_ptr(),
            codec.as_ptr(),
            tokenizer.as_ptr(),
            text.as_ptr(),
            o.seed,
            o.max_frames,
            o.temperature,
            o.top_k,
            o.top_p,
            vulkan,
            voices.as_ptr(),
            voices.len(),
            (&mut call as *mut Call).cast(),
            report,
            finish,
        );
    }
    call.result
}

fn speech_error(detail: String) -> String {
    // CUDA 719 leaves this process unable to run more kernels. Retrying in
    // the same Slopus instance will just report the original fault again.
    if detail.contains("cudaErrorLaunchFailure") {
        return format!(
            "CUDA stopped during speech generation. Restart Slopus before retrying. \
             If another render is using the GPU, let it finish first.\n\n{detail}"
        );
    }
    detail
}

#[tauri::command]
pub(crate) async fn generate_speech(
    app: AppHandle,
    request: Request<'_>,
) -> Result<serde_json::Value, String> {
    let header = |key| super::binary::decoded_header(&request, key);
    let folder = header("x-generated-folder")?;
    let id = generated_file_stem(&header("x-generated-job")?)?;
    if !id.starts_with("speech-") {
        return Err("Invalid speech job id.".into());
    }
    let InvokeBody::Raw(body) = request.body() else {
        return Err("Missing speech request.".into());
    };
    let body = body.clone();
    super::audio::run_audio_job(app, id, move |_, id, progress| {
        let root = ProjectRoot::open(&folder)?;
        let filename = format!("{id}.wav");
        let path = root.directory("media/generated")?.join(&filename);
        if path.exists() {
            return Err("This speech file already exists.".into());
        }
        let (wav, duration_ms, truncated) =
            generate(&crate::default_dll_path(), &body, progress).map_err(speech_error)?;
        if !progress(1.) {
            return Err("Speech generation cancelled.".into());
        }
        crate::storage::atomic::write_atomically(&path, &wav)?;
        Ok(
            serde_json::json!({"relativePath": format!("media/generated/{filename}"),
            "durationMs": duration_ms, "truncated": truncated}),
        )
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn launch_failure_explains_recovery_and_preserves_native_diagnostics() {
        let detail = "transformer loading: cuda: cudaErrorLaunchFailure: unspecified launch failure\n  at weight_uploader.h:59";
        let message = speech_error(detail.into());
        assert!(message.contains("Restart Slopus"));
        assert!(message.ends_with(detail));
        for other in ["Speech generation cancelled.", "cudaErrorMemoryAllocation"] {
            assert_eq!(speech_error(other.into()), other);
        }
    }

    fn speech_library() -> std::path::PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../lib/slopfab")
            .join(if cfg!(windows) {
                "slopfab.dll"
            } else {
                "libslopfab.so"
            })
    }

    #[test]
    #[ignore = "requires local H3 weights and SLOPUS_H3_WEIGHTS"]
    fn h3_speech_three_minutes() {
        let root = std::path::PathBuf::from(std::env::var("SLOPUS_H3_WEIGHTS").unwrap());
        let script = "The train leaves the station at seven tonight. Please remember to bring your umbrella. ".repeat(24);
        let options = json!({
            "engine":"h3", "duration":180, "steps":3, "seed":42, "voices":[],
            "provider":{"enabled":true, "options":{
                "modelType":"minimax-h3", "attention":"sage2",
                "transformer":root.join("transformer/MiniMax_H3_FL2VA_pruned_nvfp4.safetensors"),
                "textEncoder":root.join("text_encoder/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors"),
                "audioVae":root.join("vae/minimax_h3_audio_vae_fp32.safetensors")
            }},
            "prompt":format!("integrated_multimodal_description: [Shot 1] A speaker (S1) recording a podcast. (S1) says <d>[English] {script}</d>\n\noverall_soundscape: Clear speech.\n\nnon_diegetic_music: N/A")
        }).to_string();
        let mut body = (options.len() as u32).to_le_bytes().to_vec();
        body.extend_from_slice(options.as_bytes());
        let (wav, ms, _) = generate(&speech_library(), &body, &|_| true).unwrap();
        // The H3 frame grid rounds a 180-second request to 4323 frames.
        assert!(ms.abs_diff(180_000) < 400, "generated {ms} ms");
        assert!(wav[44..].iter().any(|&b| b != 0));
    }

    #[test]
    #[ignore = "requires local H3 weights and SLOPUS_H3_WEIGHTS"]
    fn h3_speech_with_and_without_voice() {
        let root = std::path::PathBuf::from(std::env::var("SLOPUS_H3_WEIGHTS").unwrap());
        let library = speech_library();
        let mut reference = Vec::new();
        for (transformer, dialogue) in [
            (
                "MiniMax_H3_FL2VA_pruned_nvfp4",
                "A speaker (S1) says <d>[English] Please remember to bring your umbrella tomorrow morning.</d>",
            ),
            (
                "minimax_h3_ref2va_pruned_nvfp4",
                "Two speakers. Speaker (S2) has the voice characteristics of <Audio 1>. (S1) says <d>[English] When does the train leave?</d> (S2) says <d>[English] At seven tonight.</d>",
            ),
        ] {
            let mut provider = json!({"enabled":true, "options":{
                "modelType":"minimax-h3", "attention":"sage2",
                "transformer":root.join(format!("transformer/{transformer}.safetensors")),
                "textEncoder":root.join("text_encoder/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors"),
                "audioVae":root.join("vae/minimax_h3_audio_vae_fp32.safetensors")
            }});
            if !reference.is_empty() {
                provider["options"]["videoVae"] =
                    json!(root.join("vae/minimax_h3_video_vae_fp16.safetensors"));
            }
            let options = json!({
                "engine":"h3", "provider":provider, "duration":4.5, "steps":9, "seed":42,
                "prompt":format!("integrated_multimodal_description: [Shot 1] A podcast in a quiet studio. Clear, natural speech at an easy conversational pace. {dialogue}\n\noverall_soundscape: Pristine close-miked speech, dry and intimate. No background voices, music, or sound effects.\n\nnon_diegetic_music: N/A"),
                "voices":if reference.is_empty() { vec![] } else { vec![reference.len()/4] }
            }).to_string();
            let mut body = (options.len() as u32).to_le_bytes().to_vec();
            body.extend_from_slice(options.as_bytes());
            body.extend_from_slice(&reference);
            let (wav, ms, _) = generate(&library, &body, &|_| true).unwrap();
            assert!((4000..=5000).contains(&ms));
            assert_eq!(&wav[22..24], &2u16.to_le_bytes());
            assert_eq!(&wav[24..28], &h3::RATE.to_le_bytes());
            if let Some(directory) = std::env::var_os("SLOPUS_H3_TEST_OUTPUT") {
                std::fs::write(
                    Path::new(&directory).join(format!("{transformer}.wav")),
                    &wav,
                )
                .unwrap();
            }
            reference = wav[44..]
                .chunks_exact(6)
                .flat_map(|b| {
                    (i32::from_le_bytes([0, b[0], b[1], b[2]]) as f32 / 2147483648.).to_le_bytes()
                })
                .collect::<Vec<u8>>();
            assert!(reference.iter().any(|&b| b != 0));
        }
    }

    #[test]
    fn rejects_incomplete_requests_before_loading_runtime() {
        for bytes in [&[][..], &[42, 0, 0, 0, 1], &[2, 0, 0, 0, 123, 125]] {
            assert!(generate(Path::new(""), bytes, &|_| true).is_err());
        }
    }

    #[test]
    #[ignore = "requires a local GPU and SLOPUS_DRAMA3_WEIGHTS"]
    fn synthesizes_speech_and_a_reference_guided_take() {
        drama3_speech(false);
    }

    #[test]
    #[ignore = "requires Vulkan and SLOPUS_DRAMA3_WEIGHTS"]
    fn synthesizes_speech_and_a_reference_guided_take_on_vulkan() {
        drama3_speech(true);
    }

    fn drama3_speech(vulkan: bool) {
        let root = std::path::PathBuf::from(std::env::var("SLOPUS_DRAMA3_WEIGHTS").unwrap());
        let library = speech_library();
        let mut reference = Vec::new();
        for text in ["Hello there.", "<|speaker:0|> Hi!\n<|speaker:1|> Good morning."] {
            let options = json!({
                "engine": "drama3", "vulkan": vulkan, "text": text, "seed": 42, "temperature": 1.0, "topP": 0.9, "topK": 30, "maxFrames": 48,
                "model": root.join("drama3_fp8experts_bf16.safetensors"),
                "codec": root.join("drama3_codec.safetensors"),
                "tokenizer": root.join("drama3_tokenizer.json"),
                "voices": if reference.is_empty() { json!([]) } else { json!([{"transcript":"<|speaker:1|> Hello there.", "count":reference.len()/4}]) }
            }).to_string();
            let mut body = (options.len() as u32).to_le_bytes().to_vec();
            body.extend_from_slice(options.as_bytes());
            body.extend_from_slice(&reference);
            let (wav, duration_ms, _) = generate(&library, &body, &|_| true).unwrap();
            assert!(duration_ms > 0);
            assert_eq!(
                duration_ms,
                (((wav.len() - 44) / 3) as f64 * 1000. / RATE as f64).round() as u64
            );
            assert_eq!(&wav[..4], b"RIFF");
            reference = wav[44..]
                .chunks_exact(3)
                .flat_map(|b| {
                    (i32::from_le_bytes([0, b[0], b[1], b[2]]) as f32 / 2147483648.).to_le_bytes()
                })
                .collect::<Vec<u8>>();
            assert!(reference.iter().any(|&b| b != 0));
        }
    }
}
