//! Offline updates use the same archives as manual installs. Only a signed
//! release manifest can authorize a specific archive on a specific OS.
use base64::{engine::general_purpose::STANDARD, Engine};
use minisign_verify::{PublicKey, Signature};
use semver::Version;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Read},
    path::Path,
    process::{Child, Command, Stdio},
    thread,
    time::Duration,
};

pub const MAX_BYTES: usize = 128 * 1024 * 1024;
#[cfg(windows)]
pub const TARGET: &str = "windows-x64";
#[cfg(not(windows))]
pub const TARGET: &str = "linux-x64";

pub fn archive_name(target: &str) -> Option<&'static str> {
    match target {
        "windows-x64" => Some("windows-x64.zip"),
        "linux-x64" => Some("linux-x64.tar.gz"),
        _ => None,
    }
}

pub fn newer(version: &str, current: &str) -> bool {
    match (Version::parse(version), Version::parse(current)) {
        (Ok(new), Ok(old)) => new.cmp_precedence(&old).is_gt(),
        _ => false,
    }
}

#[derive(serde::Deserialize)]
pub struct Manifest {
    pub version: String,
    #[serde(rename = "slopus-worker-v1")]
    hashes: std::collections::BTreeMap<String, String>,
}

fn message(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn decode(encoded: &str) -> Result<String, String> {
    String::from_utf8(STANDARD.decode(encoded.trim()).map_err(message)?).map_err(message)
}

impl Manifest {
    pub fn verify(encoded: &str, signature: &str) -> Result<Self, String> {
        let data = decode(encoded)?;
        let key = PublicKey::decode(&decode(env!("SLOPUS_UPDATE_KEY"))?).map_err(message)?;
        let signature = Signature::decode(&decode(signature)?).map_err(message)?;
        key.verify(data.as_bytes(), &signature, true)
            .map_err(|_| "Invalid worker update signature.")?;
        serde_json::from_str(&data).map_err(message)
    }

    pub fn check(&self, target: &str, bytes: &[u8]) -> Result<(), String> {
        if archive_name(target).is_none()
            || bytes.is_empty()
            || bytes.len() > MAX_BYTES
            || self.hashes.get(target) != Some(&format!("{:x}", Sha256::digest(bytes)))
        {
            return Err(format!("Invalid or incomplete {target} worker package."));
        }
        Ok(())
    }
}

#[cfg(windows)]
const FILES: &[&str] = &[
    "slopus-worker.exe",
    "slopfab.dll",
    "dstorage.dll",
    "dstoragecore.dll",
    "licenses/DirectStorage-LICENSE.txt",
    "licenses/DirectStorage-NOTICES.txt",
    "README.txt",
];
#[cfg(not(windows))]
const FILES: &[&str] = &["slopus-worker", "libslopfab.so", "README.txt"];

fn write_entry(path: &Path, entry: impl Read) -> Result<(), String> {
    let mut file = fs::File::create_new(path).map_err(message)?;
    let size = io::copy(&mut entry.take(MAX_BYTES as u64 + 1), &mut file).map_err(message)?;
    if size == 0 || size > MAX_BYTES as u64 {
        return Err("Invalid worker file size.".into());
    }
    file.sync_all().map_err(message)
}

// Never use archive paths as destinations or unpack links.
#[cfg(windows)]
fn extract(bytes: &[u8], dir: &Path, _version: &str) -> Result<(), String> {
    let mut archive = zip::ZipArchive::new(io::Cursor::new(bytes)).map_err(message)?;
    fs::create_dir(dir.join("licenses")).map_err(message)?;
    for name in FILES {
        // Windows PowerShell Compress-Archive can use backslashes in ZIP names.
        let index = archive.index_for_name(name)
            .or_else(|| archive.index_for_name(&name.replace('/', "\\")))
            .ok_or_else(|| format!("Missing {name}."))?;
        let entry = archive.by_index(index).map_err(message)?;
        if !entry.is_file() || entry.is_symlink() {
            return Err("Invalid ZIP entry.".into());
        }
        write_entry(&dir.join(name), entry)?;
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn extract(bytes: &[u8], dir: &Path, version: &str) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    let prefix = format!("Slopus-{version}-linux-x64-worker");
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(bytes));
    for entry in archive.entries().map_err(message)? {
        let entry = entry.map_err(message)?;
        let path = entry.path().map_err(message)?;
        if let Some(name) = FILES
            .iter()
            .find(|name| path == Path::new(&prefix).join(name))
        {
            if !entry.header().entry_type().is_file() {
                return Err("Invalid tar entry.".into());
            }
            write_entry(&dir.join(name), entry)?;
        }
    }
    for name in FILES {
        if !dir.join(name).is_file() {
            return Err(format!("Missing {name}."));
        }
    }
    fs::set_permissions(dir.join(FILES[0]), fs::Permissions::from_mode(0o755)).map_err(message)
}

const HELPER: &str = "SLOPUS_WORKER_APPLY";
const READY: &str = "SLOPUS_WORKER_READY";
const PREFIX: &str = ".slopus-update-";

/// Launch a private copy of the running worker. Windows locks the live exe and
/// runtime DLLs until the server exits. EOF on the pipe signals that handoff.
pub(super) fn stage(manifest: &Manifest, bytes: &[u8]) -> Result<Child, String> {
    manifest.check(TARGET, bytes)?;
    let exe = std::env::current_exe().map_err(message)?;
    if exe.file_name() != Some(FILES[0].as_ref()) {
        return Err(format!(
            "Restore the original worker filename {} before updating.",
            FILES[0]
        ));
    }
    let dir = exe.parent().ok_or("Missing worker directory.")?;
    let stage = tempfile::Builder::new()
        .prefix(PREFIX)
        .tempdir_in(dir)
        .map_err(|error| format!("Cannot write to the worker folder: {error}"))?;
    extract(bytes, stage.path(), &manifest.version)?;
    let helper = stage.path().join(helper_name());
    fs::copy(&exe, &helper).map_err(message)?;
    let child = Command::new(helper)
        .env(HELPER, "1")
        .env_remove(READY)
        .args(std::env::args_os().skip(1))
        .stdin(Stdio::piped())
        .spawn()
        .map_err(message)?;
    let _ = stage.keep();
    Ok(child)
}

fn helper_name() -> &'static str {
    if cfg!(windows) {
        "apply.exe"
    } else {
        "apply"
    }
}

fn rename(from: &Path, to: &Path) -> io::Result<()> {
    for attempt in 0.. {
        match fs::rename(from, to) {
            Err(e) if attempt < 50 && e.kind() == io::ErrorKind::PermissionDenied => {
                thread::sleep(Duration::from_millis(100))
            }
            result => return result,
        }
    }
    unreachable!()
}

#[cfg(windows)]
fn ensure_licenses(dir: &Path) -> io::Result<()> {
    use std::os::windows::fs::MetadataExt;
    let path = dir.join("licenses");
    match fs::create_dir(&path) {
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
            let meta = path.symlink_metadata()?;
            if !meta.is_dir() || meta.file_attributes() & 0x400 != 0 {
                return Err(io::Error::other("Expected a regular licenses directory."));
            }
            Ok(())
        }
        result => result,
    }
}

fn install(dir: &Path, stage: &Path, start: impl FnOnce() -> io::Result<()>) -> io::Result<()> {
    let backup = stage.join("backup");
    fs::create_dir(&backup)?;
    #[cfg(windows)]
    {
        ensure_licenses(dir)?;
        fs::create_dir(backup.join("licenses"))?;
    }
    let mut changed = Vec::new();
    let result = (|| {
        for name in FILES {
            let path = dir.join(name);
            if path.try_exists()? {
                if !path.symlink_metadata()?.is_file() {
                    return Err(io::Error::other(format!(
                        "Cannot replace {}",
                        path.display()
                    )));
                }
                rename(&path, &backup.join(name))?;
            }
            changed.push(*name);
            rename(&stage.join(name), &path)?;
        }
        start()
    })();
    if result.is_err() {
        for name in changed.into_iter().rev() {
            let path = dir.join(name);
            if path.try_exists()? {
                rename(&path, &stage.join(name))?;
            }
            if backup.join(name).try_exists()? {
                rename(&backup.join(name), &path)?;
            }
        }
    }
    result
}

/// Called by the headless executable before parsing its usual arguments.
pub fn apply_if_requested() -> Result<bool, String> {
    if std::env::var_os(HELPER).is_none() {
        return Ok(false);
    }
    let exe = std::env::current_exe().map_err(message)?;
    let stage = exe.parent().ok_or("Missing staging folder.")?;
    if exe.file_name() != Some(helper_name().as_ref())
        || !stage
            .file_name()
            .is_some_and(|s| s.to_string_lossy().starts_with(PREFIX))
    {
        return Err("Invalid update helper location.".into());
    }
    let dir = stage.parent().ok_or("Missing worker folder.")?;
    io::copy(&mut io::stdin().lock(), &mut io::sink()).map_err(message)?;
    // The parent closes the pipe just before its process handles are released.
    thread::sleep(Duration::from_millis(300));
    let ready = stage.join("ready");
    let launch = || {
        let mut command = Command::new(dir.join(FILES[0]));
        command.env_remove(HELPER).args(std::env::args_os().skip(1));
        command
    };
    let result = install(dir, stage, || {
        let mut child = launch().env(READY, &ready).spawn()?;
        for _ in 0..300 {
            if child.try_wait()?.is_some() {
                return Err(io::Error::other("New worker exited."));
            }
            if ready.is_file() {
                return Ok(());
            }
            thread::sleep(Duration::from_millis(100));
        }
        child.kill()?;
        child.wait()?;
        Err(io::Error::other("New worker did not report ready."))
    });
    if let Err(error) = result {
        eprintln!("Worker update failed: {error}. Restarting the previous worker.");
        launch().spawn().map_err(message)?;
        // Preserve the backup if rollback itself failed.
        #[cfg(windows)]
        let _ = fs::remove_dir(stage.join("backup/licenses"));
        if stage.join("backup").read_dir().is_ok_and(|mut entries| entries.next().is_some()) {
            return Err(format!("Check worker backups in {}", stage.display()));
        }
    }
    let _ = fs::remove_dir_all(stage.join("backup"));
    for file in FILES {
        let _ = fs::remove_file(stage.join(file));
    }
    #[cfg(windows)]
    let _ = fs::remove_dir(stage.join("licenses"));
    let _ = fs::remove_file(ready);
    let _ = fs::remove_file(&exe);
    let _ = fs::remove_dir(stage);
    Ok(true)
}

// Older update helpers install these two files at the root. Relocate them
// before reporting a successful restart to the helper.
#[cfg(windows)]
fn migrate_notices(dir: &Path) -> io::Result<()> {
    for name in FILES {
        let Some(old) = name.strip_prefix("licenses/") else { continue };
        let source = dir.join(old);
        if source.try_exists()? && source.symlink_metadata()?.is_file() && !dir.join(name).try_exists()? {
            ensure_licenses(dir)?;
            rename(&source, &dir.join(name))?;
        }
    }
    Ok(())
}

pub(super) fn ready() -> Result<(), String> {
    if let Some(path) = std::env::var_os(READY) {
        #[cfg(windows)]
        migrate_notices(std::env::current_exe().map_err(message)?.parent().ok_or("Missing worker folder.")?).map_err(message)?;
        let path = std::path::PathBuf::from(path);
        fs::File::create_new(&path).map_err(message)?;
        // A running Windows helper cannot delete itself.
        #[cfg(windows)]
        thread::spawn(move || {
            let Some(stage) = path.parent() else { return };
            for _ in 0..100 {
                thread::sleep(Duration::from_millis(200));
                if fs::remove_file(stage.join(helper_name())).is_ok() {
                    let _ = fs::remove_dir(stage);
                    break;
                }
            }
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn windows_worker_updates_keep_directstorage_beside_slopfab() {
        use libloading::os::windows::{
            Library, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR, LOAD_LIBRARY_SEARCH_SYSTEM32,
        };
        use std::io::Write;

        // The app and standalone worker share this staged runtime. Exercise
        // the update extractor too, since its file allowlist is separate.
        let runtime = crate::slopfab::default_dll_path();
        let dir = runtime.parent().unwrap();
        let mut zip = zip::ZipWriter::new(io::Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        for &name in FILES {
            zip.start_file(name, options).unwrap();
            if name.ends_with(".dll") {
                io::copy(&mut fs::File::open(dir.join(name)).unwrap(), &mut zip).unwrap();
            } else {
                zip.write_all(b"fixture").unwrap();
            }
        }
        let package = zip.finish().unwrap().into_inner();
        let worker = tempfile::tempdir().unwrap();
        extract(&package, worker.path(), env!("CARGO_PKG_VERSION")).unwrap();
        assert!(worker.path().join("slopfab.dll").is_file());
        assert!(worker.path().join("licenses/DirectStorage-LICENSE.txt").is_file());
        assert!(worker.path().join("licenses/DirectStorage-NOTICES.txt").is_file());
        assert!(!worker.path().join("DirectStorage-NOTICES.txt").exists());

        // Mirror SlopFab's DLL search flags without requiring a GPU or weights.
        let flags = LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32;
        unsafe {
            let storage =
                Library::load_with_flags(worker.path().join("dstorage.dll"), flags).unwrap();
            let _core =
                Library::load_with_flags(worker.path().join("dstoragecore.dll"), flags).unwrap();
            storage.get::<*const ()>(b"DStorageGetFactory\0").unwrap();
        }
    }

    #[test]
    fn only_a_newer_release_can_update_a_worker() {
        assert!(newer("0.4.10", "0.4.9"));
        assert!(!newer("0.4.4", "0.4.4"));
        assert!(!newer("0.4.4+local", "0.4.4"));
        assert!(!newer("0.4.3", "0.4.4"));
        assert!(!newer("bad", "0.4.3"));
        assert!(archive_name("../windows-x64").is_none());
    }

    #[test]
    fn rejects_tampering_and_cross_platform_packages() {
        let bytes = b"worker";
        let manifest = Manifest {
            version: "1.0.0".into(),
            hashes: [(TARGET.into(), format!("{:x}", Sha256::digest(bytes)))].into(),
        };
        assert!(manifest.check(TARGET, bytes).is_ok());
        assert!(manifest.check(TARGET, b"wrong").is_err());
        assert!(manifest.check("other", bytes).is_err());
        assert!(Manifest::verify("e30=", "ZmFrZQ==").is_err());
    }

    #[test]
    fn partial_install_and_startup_failure_both_restore_previous_files() {
        for missing in [true, false] {
            let dir = tempfile::tempdir().unwrap();
            let stage = tempfile::tempdir_in(dir.path()).unwrap();
            #[cfg(windows)]
            for root in [dir.path(), stage.path()] {
                ensure_licenses(root).unwrap();
            }
            for name in FILES {
                fs::write(dir.path().join(name), "old").unwrap();
                if !missing || *name != FILES[1] {
                    fs::write(stage.path().join(name), "new").unwrap();
                }
            }
            assert!(install(dir.path(), stage.path(), || {
                assert!(!missing);
                assert_eq!(fs::read(dir.path().join(FILES[0])).unwrap(), b"new");
                Err(io::Error::other("startup failed"))
            })
            .is_err());
            for name in FILES {
                assert_eq!(fs::read(dir.path().join(name)).unwrap(), b"old");
            }
        }
    }

    #[test]
    fn install_keeps_unrelated_files() {
        let dir = tempfile::tempdir().unwrap();
        let stage = tempfile::tempdir_in(dir.path()).unwrap();
        #[cfg(windows)]
        ensure_licenses(stage.path()).unwrap();
        fs::write(dir.path().join("model"), "mine").unwrap();
        for name in FILES {
            fs::write(stage.path().join(name), "new").unwrap();
        }
        install(dir.path(), stage.path(), || Ok(())).unwrap();
        for name in FILES {
            assert_eq!(fs::read(dir.path().join(name)).unwrap(), b"new");
        }
        assert_eq!(fs::read(dir.path().join("model")).unwrap(), b"mine");
    }

    #[cfg(windows)]
    #[test]
    fn legacy_update_moves_only_the_bundled_notices() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["DirectStorage-LICENSE.txt", "DirectStorage-NOTICES.txt", "README.txt"] {
            fs::write(dir.path().join(name), name).unwrap();
        }
        migrate_notices(dir.path()).unwrap();
        for name in ["DirectStorage-LICENSE.txt", "DirectStorage-NOTICES.txt"] {
            assert!(!dir.path().join(name).exists());
            assert_eq!(fs::read_to_string(dir.path().join("licenses").join(name)).unwrap(), name);
        }
        assert!(dir.path().join("README.txt").is_file());
    }
}
