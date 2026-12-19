use std::{
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};
use tauri::{AppHandle, Emitter, Listener, Manager};

#[cfg(windows)]
pub(super) const LIBRARY: &str = "slopus_audio.dll";
#[cfg(not(windows))]
pub(super) const LIBRARY: &str = "libslopus_audio.so";

pub(super) async fn run_audio_job(
    app: AppHandle,
    id: String,
    run: impl FnOnce(&Path, &str, &dyn Fn(f64) -> bool) -> Result<serde_json::Value, String>
        + Send
        + 'static,
) -> Result<serde_json::Value, String> {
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
        let progress = |fraction| {
            let _ = handle.emit(&format!("progress-{id}"), fraction);
            !cancelled.load(Ordering::Acquire)
        };
        if !progress(0.) {
            return Err("Audio processing cancelled.".into());
        }
        run(&library, &id, &progress)
    })
    .await;
    app.unlisten(listener);
    result.map_err(|e| e.to_string())?
}
