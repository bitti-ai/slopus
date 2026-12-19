//! Local CUDA diagnostics. Slopfab expects positive whole MiB in the process
//! environment. Never change that environment while the application is running.
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::{fs, num::NonZeroU32, path::Path};

#[derive(Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MemoryLimits {
    vram_mib: Option<NonZeroU32>,
    ram_mib: Option<NonZeroU32>,
}

fn settings(path: &Path) -> Result<Map<String, Value>, String> {
    let bytes = fs::read(path).map_err(|e| format!("Cannot read settings.json: {e}"))?;
    serde_json::from_slice(&bytes).map_err(|e| format!("Invalid settings.json: {e}"))
}

fn read(path: &Path) -> Result<MemoryLimits, String> {
    match settings(path)?.remove("memoryLimits") {
        None => Ok(MemoryLimits::default()),
        Some(value) => {
            serde_json::from_value(value).map_err(|e| format!("Invalid memory limits: {e}"))
        }
    }
}

fn save(path: &Path, limits: MemoryLimits) -> Result<(), String> {
    // settings.json also contains hand-edited weight folders and may contain
    // other settings unknown to this version of Slopus.
    let mut data = settings(path)?;
    if limits == MemoryLimits::default() {
        data.remove("memoryLimits");
    } else {
        data.insert("memoryLimits".into(), serde_json::json!(limits));
    }
    let bytes = serde_json::to_vec_pretty(&data).map_err(|e| e.to_string())?;
    crate::storage::atomic::write_atomically(path, &bytes)
}

#[tauri::command]
pub(crate) fn get_memory_limits(app: tauri::AppHandle) -> Result<MemoryLimits, String> {
    read(&crate::app_paths::data_directory(&app).join("settings.json"))
}

#[tauri::command]
pub(crate) fn save_memory_limits(
    app: tauri::AppHandle,
    limits: MemoryLimits,
) -> Result<(), String> {
    save(
        &crate::app_paths::data_directory(&app).join("settings.json"),
        limits,
    )
}

impl MemoryLimits {
    fn overrides(&self) -> impl Iterator<Item = (&'static str, String)> {
        [
            ("SLOPFAB_DEBUG_VRAM_MIB", self.vram_mib),
            ("SLOPFAB_DEBUG_RAM_MIB", self.ram_mib),
        ]
        .into_iter()
        .filter_map(|(name, limit)| limit.map(|value| (name, value.to_string())))
    }
}

pub(crate) fn apply_at_startup() {
    // Same local data path as Tauri, before an AppHandle exists. A missing
    // or malformed settings file must never prevent opening the app.
    let dir = crate::app_paths::in_local_data(dirs::data_local_dir());
    let Ok(limits) = read(&dir.join("settings.json")) else {
        return;
    };
    for (name, value) in limits.overrides() {
        #[cfg(windows)]
        {
            // Slopfab calls std::getenv. Update the Windows CRT's copy as well
            // as the native environment, which Rust's set_var alone would update.
            use std::ffi::{c_char, CString};
            extern "C" {
                fn _putenv_s(name: *const c_char, value: *const c_char) -> i32;
            }
            let key = CString::new(name).unwrap();
            let text = CString::new(value).unwrap();
            if unsafe { _putenv_s(key.as_ptr(), text.as_ptr()) } != 0 {
                eprintln!("Could not set {name}");
            }
        }
        #[cfg(not(windows))]
        // SAFETY: called at process entry before any other threads are started.
        unsafe {
            std::env::set_var(name, value)
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn memory_limits_are_independent_and_preserve_other_settings() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let original = json!({"weightFolders": ["models"], "unrelated": true});
        fs::write(&path, original.to_string()).unwrap();
        assert_eq!(read(&path).unwrap().overrides().count(), 0);
        for (vram, ram) in [
            (Some(6144), Some(16384)),
            (None, Some(8192)),
            (Some(4096), None),
            (None, None),
        ] {
            let limits = MemoryLimits {
                vram_mib: vram.and_then(NonZeroU32::new),
                ram_mib: ram.and_then(NonZeroU32::new),
            };
            save(&path, limits).unwrap();
            let vars: std::collections::HashMap<_, _> = read(&path).unwrap().overrides().collect();
            assert_eq!(
                vars.get("SLOPFAB_DEBUG_VRAM_MIB").cloned(),
                vram.map(|n| n.to_string())
            );
            assert_eq!(
                vars.get("SLOPFAB_DEBUG_RAM_MIB").cloned(),
                ram.map(|n| n.to_string())
            );
        }
        assert_eq!(Value::Object(settings(&path).unwrap()), original);
    }

    #[test]
    fn rejects_invalid_limits_and_preserves_a_broken_settings_file() {
        for value in [json!(0), json!(-1), json!(1.5), json!("6")] {
            assert!(serde_json::from_value::<MemoryLimits>(json!({"vramMib": value})).is_err());
        }
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        fs::write(&path, "{").unwrap();
        assert!(save(&path, MemoryLimits::default()).is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), "{");
    }
}
