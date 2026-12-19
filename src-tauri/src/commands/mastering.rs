use crate::media::artifacts::generated_file_stem;
use std::{
    ffi::{c_char, c_void, CStr, CString},
    path::Path,
};
use tauri::{
    ipc::{InvokeBody, Request, Response},
    AppHandle, Manager,
};

const RATE: u32 = 48_000;

#[derive(serde::Serialize)]
pub(crate) struct Template {
    name: String,
    description: String,
}

type List = unsafe extern "C" fn(
    *mut c_void,
    extern "C" fn(*mut c_void, *const c_char, *const c_char),
) -> bool;

fn templates(library: &Path) -> Result<Vec<Template>, String> {
    extern "C" fn item(ptr: *mut c_void, name: *const c_char, description: *const c_char) {
        let items = unsafe { &mut *ptr.cast::<Vec<Template>>() };
        items.push(Template {
            name: unsafe { CStr::from_ptr(name) }
                .to_string_lossy()
                .into_owned(),
            description: unsafe { CStr::from_ptr(description) }
                .to_string_lossy()
                .into_owned(),
        });
    }
    let mut items = Vec::new();
    // The bridge calls item synchronously while its template strings are valid.
    unsafe {
        let lib = libloading::Library::new(library).map_err(|e| e.to_string())?;
        let list = lib
            .get::<List>(b"slopus_mastering_templates_v1\0")
            .map_err(|e| e.to_string())?;
        if !list((&mut items as *mut Vec<Template>).cast(), item) || items.is_empty() {
            return Err("No mastering templates available.".into());
        }
    }
    Ok(items)
}

#[tauri::command(async)]
pub(crate) fn mastering_templates(app: AppHandle) -> Result<Vec<Template>, String> {
    templates(
        &app.path()
            .resource_dir()
            .map_err(|e| e.to_string())?
            .join(super::audio::LIBRARY),
    )
}

type Master = unsafe extern "C" fn(
    *mut u8,
    usize,
    i32,
    i32,
    *const c_char,
    *mut c_void,
    extern "C" fn(*mut c_void, f64) -> bool,
    *mut c_char,
    usize,
) -> bool;

fn master(
    library: &Path,
    samples: &mut [u8],
    channels: u32,
    template: &str,
    progress: &dyn Fn(f64) -> bool,
) -> Result<Vec<u8>, String> {
    extern "C" fn report(ptr: *mut c_void, fraction: f64) -> bool {
        let progress = unsafe { &*ptr.cast::<&dyn Fn(f64) -> bool>() };
        progress(fraction)
    }
    let name = CString::new(template).map_err(|e| e.to_string())?;
    let mut error = [0 as c_char; 512];
    // All buffers and the progress callback are borrowed for this call only.
    unsafe {
        let lib = libloading::Library::new(library).map_err(|e| e.to_string())?;
        let run = lib
            .get::<Master>(b"slopus_master_song_v1\0")
            .map_err(|e| e.to_string())?;
        if !run(
            samples.as_mut_ptr(),
            samples.len(),
            channels as i32,
            RATE as i32,
            name.as_ptr(),
            std::ptr::from_ref(&progress).cast_mut().cast(),
            report,
            error.as_mut_ptr(),
            error.len(),
        ) {
            return Err(CStr::from_ptr(error.as_ptr())
                .to_string_lossy()
                .into_owned());
        }
    }
    if !progress(1.) {
        return Err("Mastering cancelled.".into());
    }
    super::artifacts::music_wav(samples, channels, RATE)
}

#[tauri::command]
pub(crate) async fn master_song(app: AppHandle, request: Request<'_>) -> Result<Response, String> {
    let header = |key| super::binary::decoded_header(&request, key);
    let id = generated_file_stem(&header("x-generated-job")?)?;
    if !id.starts_with("master-") {
        return Err("Invalid mastering job id.".into());
    }
    let template = header("x-mastering")?;
    let channels = header("x-channels")?
        .parse()
        .map_err(|_| "Invalid channel count.")?;
    let InvokeBody::Raw(samples) = request.body() else {
        return Err("Missing song audio.".into());
    };
    let mut samples = samples.clone();
    super::audio::run_audio_job(app, id, move |library, _, progress| {
        master(library, &mut samples, channels, &template, progress)
    })
    .await
    .map(Response::new)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires the packaged Slopfab audio library"]
    fn masters_every_template_without_changing_song_length() {
        let library = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../lib/slopfab")
            .join(crate::commands::audio::LIBRARY);
        let presets = templates(&library).unwrap();
        assert!(presets.iter().any(|t| t.name == "universal"));
        for channels in [1, 2] {
            let pcm: Vec<u8> = (0..RATE * channels)
                .flat_map(|i| (0.12 * ((i / channels) as f32 * 0.0576).sin()).to_le_bytes())
                .collect();
            for template in &presets {
                let mut samples = pcm.clone();
                let wav =
                    master(&library, &mut samples, channels, &template.name, &|_| true).unwrap();
                assert!(samples != pcm, "{}", template.name);
                assert_eq!(&wav[..4], b"RIFF");
                assert_eq!(wav.len(), 44 + pcm.len() / 4 * 3);
            }
            assert!(master(&library, &mut pcm.clone(), channels, "missing", &|_| true).is_err());
            assert!(
                master(&library, &mut pcm.clone(), channels, "universal", &|_| {
                    false
                })
                .is_err()
            );
        }
    }
}
