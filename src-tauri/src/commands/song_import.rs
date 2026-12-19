use crate::{media::artifacts::generated_file_stem, project::paths::ProjectRoot};
use std::{
    ffi::{c_char, c_void, CStr, CString},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};
use tauri::{
    ipc::{InvokeBody, Request},
    AppHandle, Emitter, Listener, Manager,
};

#[cfg(windows)]
const LIBRARY: &str = "slopus_sheetsage.dll";
#[cfg(not(windows))]
const LIBRARY: &str = "libslopus_sheetsage.so";

#[derive(serde::Deserialize)]
struct Weights {
    model: PathBuf,
    beat: PathBuf,
    melody: PathBuf,
    multi: PathBuf,
    chord: PathBuf,
}

// Downloaded weights have URL prefixes and manually chosen files may live
// on different drives. Slopfab needs the four heads together by exact name.
fn prepare_heads(weights: &Weights) -> Result<tempfile::TempDir, String> {
    let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
    for (name, source) in [
        ("beat-v7u", &weights.beat),
        ("melody-m4", &weights.melody),
        ("multi-v2", &weights.multi),
        ("chord-detail-c3", &weights.chord),
    ] {
        let destination = dir.path().join(format!("{name}.safetensors"));
        if !source.is_file() || !source.is_absolute() {
            return Err(format!("Missing SheetSage2 file: {}", source.display()));
        }
        std::fs::copy(source, destination)
            .map_err(|e| format!("Could not prepare SheetSage2 {name}: {e}"))?;
    }
    Ok(dir)
}

struct Call<'a> {
    progress: &'a dyn Fn(f64) -> bool,
    result: Result<String, String>,
}

type Transcribe = unsafe extern "C" fn(
    *const u8,
    usize,
    i32,
    *const c_char,
    *const c_char,
    *mut c_void,
    extern "C" fn(*mut c_void, f64) -> bool,
    extern "C" fn(*mut c_void, bool, *const c_char),
);

fn transcribe(
    library: &Path,
    weights: &Weights,
    samples: &[u8],
    channels: u32,
    progress: &dyn Fn(f64) -> bool,
) -> Result<String, String> {
    extern "C" fn report(ptr: *mut c_void, fraction: f64) -> bool {
        let call = unsafe { &*ptr.cast::<Call>() };
        (call.progress)(fraction)
    }
    extern "C" fn finish(ptr: *mut c_void, ok: bool, value: *const c_char) {
        let call = unsafe { &mut *ptr.cast::<Call>() };
        let text = unsafe { CStr::from_ptr(value) }
            .to_string_lossy()
            .into_owned();
        call.result = if ok { Ok(text) } else { Err(text) };
    }
    if !weights.model.is_file() || !weights.model.is_absolute() {
        return Err("Missing SheetSage2 encoder. Check Other weights in Settings.".into());
    }
    let heads = prepare_heads(weights)?;
    let path = |p: &Path| CString::new(p.to_string_lossy().as_bytes()).map_err(|e| e.to_string());
    let model = path(&weights.model)?;
    let directory = path(heads.path())?;
    let mut call = Call {
        progress,
        result: Err("SheetSage2 returned no result.".into()),
    };
    // The library is a fixed app resource. Its synchronous ABI (native/sheetsage)
    // borrows the buffers and Call for the duration of this invocation only.
    unsafe {
        let lib = libloading::Library::new(library)
            .map_err(|e| format!("Cannot load SheetSage2: {e}"))?;
        let run = lib
            .get::<Transcribe>(b"slopus_transcribe_v1\0")
            .map_err(|e| e.to_string())?;
        run(
            samples.as_ptr(),
            samples.len(),
            channels as i32,
            model.as_ptr(),
            directory.as_ptr(),
            (&mut call as *mut Call).cast(),
            report,
            finish,
        );
    }
    let abc = call.result?;
    if abc.trim().is_empty() || abc.contains('\0') || abc.len() > 30_000 {
        return Err("SheetSage2 returned an empty or oversized score. Try a shorter song.".into());
    }
    Ok(abc)
}

#[tauri::command]
pub(crate) async fn import_song(
    app: AppHandle,
    request: Request<'_>,
) -> Result<serde_json::Value, String> {
    let header = |key| super::binary::decoded_header(&request, key);
    let folder = header("x-generated-folder")?;
    let id = generated_file_stem(&header("x-generated-job")?)?;
    let weights: Weights =
        serde_json::from_str(&header("x-sheetsage-weights")?).map_err(|e| e.to_string())?;
    let channels = header("x-channels")?
        .parse::<u32>()
        .map_err(|e| e.to_string())?;
    let InvokeBody::Raw(samples) = request.body() else {
        return Err("Missing song samples.".into());
    };
    let samples = samples.clone();
    let library = app
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?
        .join(LIBRARY);
    let cancelled = Arc::new(AtomicBool::new(false));
    let flag = cancelled.clone();
    let listener = app.listen(format!("cancel-{id}"), move |_| {
        flag.store(true, Ordering::Release)
    });
    let handle = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let root = ProjectRoot::open(&folder)?;
        let wav = super::artifacts::music_wav(&samples, channels, 48_000)?;
        let progress = |fraction| {
            let _ = handle.emit(&format!("progress-{id}"), fraction);
            !cancelled.load(Ordering::Acquire)
        };
        if !progress(0.) { return Err("Song import cancelled.".to_string()); }
        let abc = transcribe(&library, &weights, &samples, channels, &progress)?;
        if cancelled.load(Ordering::Acquire) { return Err("Song import cancelled.".into()); }
        let destination = root.directory("media/generated")?.join(format!("{id}.wav"));
        crate::storage::atomic::write_atomically(&destination, &wav)?;
        let duration = (samples.len() as f64 / (4. * channels as f64 * 48.)).round() as u64;
        Ok(serde_json::json!({ "relativePath": format!("media/generated/{id}.wav"), "durationMs": duration, "abc": abc }))
    }).await;
    app.unlisten(listener);
    result.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stages_renamed_heads_without_touching_originals() {
        let dir = tempfile::tempdir().unwrap();
        let make = |name: &str| {
            let path = dir.path().join(format!("cache-{name}.safetensors"));
            std::fs::write(&path, name).unwrap();
            path
        };
        let weights = Weights {
            model: make("encoder"),
            beat: make("beat"),
            melody: make("melody"),
            multi: make("key"),
            chord: make("chord"),
        };
        let heads = prepare_heads(&weights).unwrap();
        for (file, value) in [
            ("beat-v7u", "beat"),
            ("melody-m4", "melody"),
            ("multi-v2", "key"),
            ("chord-detail-c3", "chord"),
        ] {
            assert_eq!(
                std::fs::read_to_string(heads.path().join(format!("{file}.safetensors"))).unwrap(),
                value
            );
        }
        drop(heads);
        assert!(weights.melody.exists());
        std::fs::remove_file(&weights.chord).unwrap();
        assert!(prepare_heads(&weights).is_err());
    }

    #[test]
    #[ignore = "requires SLOPUS_SHEETSAGE_WEIGHTS pointing at the Slopfab weights directory"]
    fn transcribes_a_scale_and_supports_cancellation() {
        let root = PathBuf::from(std::env::var_os("SLOPUS_SHEETSAGE_WEIGHTS").unwrap());
        let heads = root.join("SheetSage2-Refined/heads");
        let weights = Weights {
            model: root.join("sheetsage2_bf16.safetensors"),
            beat: heads.join("beat-v7u.safetensors"),
            melody: heads.join("melody-m4.safetensors"),
            multi: heads.join("multi-v2.safetensors"),
            chord: heads.join("chord-detail-c3.safetensors"),
        };
        let library = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../lib/slopfab")
            .join(LIBRARY);
        let mut pcm = Vec::new();
        for note in [
            60, 62, 64, 65, 67, 69, 71, 72, 72, 71, 69, 67, 65, 64, 62, 60,
        ] {
            let hz = 440.0 * 2f32.powf((note - 69) as f32 / 12.);
            for t in 0..24_000 {
                let gain = (t as f32 / 480.).min((24_000 - t) as f32 / 1440.).min(1.);
                pcm.extend(
                    (0.7 * gain * (std::f32::consts::TAU * hz * t as f32 / 48_000.).sin())
                        .to_le_bytes(),
                );
            }
        }
        let abc = transcribe(&library, &weights, &pcm, 1, &|_| true).unwrap();
        assert!(
            abc.starts_with("X:1") && abc.contains("K:") && abc.contains("|]"),
            "{abc}"
        );
        let error = transcribe(&library, &weights, &pcm, 1, &|_| false).unwrap_err();
        assert!(error.contains("cancelled"), "{error}");
    }
}
