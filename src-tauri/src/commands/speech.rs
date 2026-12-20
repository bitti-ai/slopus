use crate::{media::artifacts::generated_file_stem, project::paths::ProjectRoot};
use serde::Deserialize;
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
    *const Voice,
    usize,
    *mut c_void,
    extern "C" fn(*mut c_void, f64) -> bool,
    extern "C" fn(*mut c_void, *const f32, usize, bool, *const c_char),
);

struct Call<'a> {
    progress: &'a dyn Fn(f64) -> bool,
    result: Result<(Vec<u8>, usize, bool), String>,
}

// A length-prefixed UTF-8 request followed by mono 44.1 kHz PCM for each
// reference. Large scripts and voice recordings stay out of HTTP headers.
fn generate(
    library: &Path,
    body: &[u8],
    progress: &dyn Fn(f64) -> bool,
) -> Result<(Vec<u8>, usize, bool), String> {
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
            super::artifacts::music_wav(bytes, 1, RATE).map(|wav| (wav, count, truncated))
        };
    }

    let (length, data) = body
        .split_first_chunk::<4>()
        .ok_or("Missing speech request.")?;
    let (json, mut pcm) = data
        .split_at_checked(u32::from_le_bytes(*length) as usize)
        .ok_or("Incomplete speech request.")?;
    let o: Options = serde_json::from_slice(json).map_err(|e| e.to_string())?;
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
            .get::<Generate>(b"slopus_speech_v1\0")
            .map_err(|_| "This Slopfab runtime lacks Drama 3 speech support.")?;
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
            voices.as_ptr(),
            voices.len(),
            (&mut call as *mut Call).cast(),
            report,
            finish,
        );
    }
    call.result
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
        if path.exists() { return Err("This speech file already exists.".into()); }
        let (wav, count, truncated) = generate(&crate::default_dll_path(), &body, progress)?;
        if !progress(1.) { return Err("Speech generation cancelled.".into()); }
        crate::storage::atomic::write_atomically(&path, &wav)?;
        Ok(serde_json::json!({"relativePath": format!("media/generated/{filename}"),
            "durationMs": (count as f64 * 1000.0 / RATE as f64).round() as u64, "truncated": truncated}))
    }).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn rejects_incomplete_requests_before_loading_cuda() {
        for bytes in [&[][..], &[42, 0, 0, 0, 1], &[2, 0, 0, 0, 123, 125]] {
            assert!(generate(Path::new(""), bytes, &|_| true).is_err());
        }
    }

    #[test]
    #[ignore = "requires CUDA and SLOPUS_DRAMA3_WEIGHTS"]
    fn synthesizes_speech_and_a_reference_guided_take() {
        let root = std::path::PathBuf::from(std::env::var("SLOPUS_DRAMA3_WEIGHTS").unwrap());
        let library = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../lib/slopfab")
            .join(if cfg!(windows) {
                "slopfab.dll"
            } else {
                "libslopfab.so"
            });
        let mut reference = Vec::new();
        for text in ["Hello there.", "Good morning."] {
            let options = json!({
                "text": text, "seed": 42, "temperature": 1.0, "topP": 0.9, "topK": 30, "maxFrames": 48,
                "model": root.join("drama3_fp8experts_bf16.safetensors"),
                "codec": root.join("drama3_codec.safetensors"),
                "tokenizer": root.join("drama3_tokenizer.json"),
                "voices": if reference.is_empty() { json!([]) } else { json!([{"transcript":"Hello there.", "count":reference.len()/4}]) }
            }).to_string();
            let mut body = (options.len() as u32).to_le_bytes().to_vec();
            body.extend_from_slice(options.as_bytes());
            body.extend_from_slice(&reference);
            let (wav, samples, _) = generate(&library, &body, &|_| true).unwrap();
            assert!(samples > 0);
            assert_eq!(wav.len(), 44 + 3 * samples);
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
