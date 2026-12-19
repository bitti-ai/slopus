use crate::{
    media::artifacts::generated_file_stem,
    project::{paths::ProjectRoot, LipsyncCue, LipsyncTranscript},
};
use std::{
    ffi::{c_char, c_void, CStr, CString},
    path::Path,
};
use tauri::{
    ipc::{InvokeBody, Request},
    AppHandle,
};

const RATE: u32 = 44_100;
const CHANNELS: u32 = 2;

type Generate = unsafe extern "C" fn(
    *const u8,
    usize,
    *const c_char,
    *const c_char,
    *mut c_void,
    extern "C" fn(*mut c_void, f64) -> bool,
    extern "C" fn(*mut c_void, f64, f64, *const c_char),
    extern "C" fn(*mut c_void, *const f32, usize, *const c_char, *const c_char),
);

struct Call<'a> {
    progress: &'a dyn Fn(f64) -> bool,
    transcript: LipsyncTranscript,
    wav: Result<Vec<u8>, String>,
}

fn generate(
    library: &Path,
    demucs: &str,
    whisper: &str,
    samples: &[u8],
    progress: &dyn Fn(f64) -> bool,
) -> Result<(Vec<u8>, LipsyncTranscript), String> {
    extern "C" fn report(ptr: *mut c_void, fraction: f64) -> bool {
        let call = unsafe { &*ptr.cast::<Call>() };
        (call.progress)(fraction)
    }
    extern "C" fn cue(ptr: *mut c_void, start: f64, end: f64, text: *const c_char) {
        let data = &mut unsafe { &mut *ptr.cast::<Call>() }.transcript;
        let text = unsafe { CStr::from_ptr(text) }.to_string_lossy();
        if !text.trim().is_empty() && start.is_finite() && end.is_finite() {
            // Whisper can round the last word past the end of the clip.
            let start_seconds = start.clamp(0., data.duration_seconds);
            data.cues.push(LipsyncCue {
                start_seconds,
                end_seconds: end.clamp(start_seconds, data.duration_seconds),
                text: text.trim().into(),
            });
        }
    }
    extern "C" fn finish(
        ptr: *mut c_void,
        vocals: *const f32,
        count: usize,
        language: *const c_char,
        text: *const c_char,
    ) {
        let call = unsafe { &mut *ptr.cast::<Call>() };
        let text = unsafe { CStr::from_ptr(text) }
            .to_string_lossy()
            .trim()
            .to_owned();
        if vocals.is_null() {
            call.wav = Err(text);
        } else if text.is_empty() || call.transcript.cues.is_empty() {
            call.wav = Err("Whisper found no speech in the selected clip.".into());
        } else {
            call.transcript.text = text;
            call.transcript.language = unsafe { CStr::from_ptr(language) }
                .to_string_lossy()
                .into_owned();
            let bytes = unsafe { std::slice::from_raw_parts(vocals.cast::<u8>(), count * 4) };
            call.wav = super::artifacts::music_wav(bytes, CHANNELS, RATE);
        }
    }
    let model = |path: &str, name: &str| {
        if !Path::new(path).is_absolute() || !Path::new(path).is_file() {
            return Err(format!("Missing {name}. Check Other weights in Settings."));
        }
        CString::new(path).map_err(|e| e.to_string())
    };
    let demucs = model(demucs, "HTDemucs")?;
    let whisper = model(whisper, "Whisper Small")?;
    let mut call = Call {
        progress,
        transcript: LipsyncTranscript {
            duration_seconds: samples.len() as f64 / (4 * CHANNELS * RATE) as f64,
            text: String::new(),
            language: String::new(),
            cues: vec![],
        },
        wav: Err("Lipsync returned no result.".into()),
    };
    // The packaged library borrows the input and Call synchronously. Each
    // callback copies its result before the bridge releases the C++ buffers.
    unsafe {
        let lib =
            libloading::Library::new(library).map_err(|e| format!("Cannot load Lipsync: {e}"))?;
        let run = lib
            .get::<Generate>(b"slopus_lipsync_v1\0")
            .map_err(|e| e.to_string())?;
        run(
            samples.as_ptr(),
            samples.len(),
            demucs.as_ptr(),
            whisper.as_ptr(),
            (&mut call as *mut Call).cast(),
            report,
            cue,
            finish,
        );
    }
    Ok((call.wav?, call.transcript))
}

#[tauri::command]
pub(crate) async fn generate_lipsync(
    app: AppHandle,
    request: Request<'_>,
) -> Result<serde_json::Value, String> {
    let header = |key| super::binary::decoded_header(&request, key);
    let folder = header("x-generated-folder")?;
    let id = generated_file_stem(&header("x-generated-job")?)?;
    if !id.starts_with("lipsync-") {
        return Err("Invalid Lipsync job id.".into());
    }
    let demucs = header("x-demucs")?;
    let whisper = header("x-whisper")?;
    let InvokeBody::Raw(samples) = request.body() else {
        return Err("Missing Lipsync audio.".into());
    };
    let samples = samples.clone();
    super::audio::run_audio_job(app, id, move |library, id, progress| {
        let root = ProjectRoot::open(&folder)?;
        let filename = format!("{id}.wav");
        let path = root.directory("references")?.join(&filename);
        if path.exists() {
            return Err("This Lipsync vocal track already exists.".into());
        }
        let (wav, transcript) = generate(library, &demucs, &whisper, &samples, progress)?;
        if !progress(1.) {
            return Err("Lipsync cancelled.".into());
        }
        crate::storage::atomic::write_atomically(&path, &wav)?;
        Ok(serde_json::json!({ "relativePath": format!("references/{filename}"), "lipsync": transcript }))
    }).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires SLOPUS_DEMUCS, SLOPUS_WHISPER and SLOPUS_SPEECH (44.1 kHz stereo float PCM)"]
    fn separates_vocals_and_times_speech() {
        let library = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../lib/slopfab")
            .join(crate::commands::audio::LIBRARY);
        let samples = std::fs::read(std::env::var("SLOPUS_SPEECH").unwrap()).unwrap();
        let demucs = std::env::var("SLOPUS_DEMUCS").unwrap();
        let whisper = std::env::var("SLOPUS_WHISPER").unwrap();
        let (wav, data) = generate(&library, &demucs, &whisper, &samples, &|_| true).unwrap();
        assert_eq!(&wav[..4], b"RIFF");
        assert_eq!(wav.len(), 44 + samples.len() / 4 * 3);
        assert!(!data.text.is_empty() && !data.cues.is_empty());
        assert!(data.cues.iter().all(|c| c.start_seconds >= 0.
            && c.end_seconds >= c.start_seconds
            && c.end_seconds <= data.duration_seconds));
        assert!(generate(&library, &demucs, &whisper, &samples, &|_| false).is_err());
    }
}
