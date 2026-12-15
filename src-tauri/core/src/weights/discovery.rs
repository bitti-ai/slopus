//! Read-only discovery. Only matching paths leave the scanner. No network lookups.
use super::{destination_name, download_url};
use percent_encoding::percent_decode_str;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

#[cfg(test)]
mod tests;

#[derive(Default, Serialize, Clone)]
pub struct Scan {
    pub folders: usize,
    pub files: usize,
    pub matches: HashMap<String, String>,
    pub verifying: bool,
    pub cancelled: bool,
}

// Hugging Face /api/models/{owner}/{repo}?blobs=true, siblings[].lfs.
// Scope hashes to the actual repo and revision, never just a common basename.
#[derive(Deserialize)]
struct Fingerprint {
    bytes: u64,
    sha256: String,
    sources: Vec<String>,
    #[serde(default)]
    aliases: Vec<String>,
}

#[derive(Default)]
struct Targets {
    names: HashMap<String, Vec<String>>,
    hashes: HashMap<u64, Vec<(String, String)>>,
    aliases: HashSet<String>,
    count: usize,
}

fn stem(name: &str) -> Option<String> {
    let (base, ext) = name.rsplit_once('.')?;
    (!base.is_empty()
        && (ext.eq_ignore_ascii_case("safetensors") || ext.eq_ignore_ascii_case("safetensor")))
    .then(|| base.to_lowercase())
}

impl Targets {
    fn new(urls: Vec<String>, fingerprints: &[Fingerprint]) -> Self {
        let mut targets = Self::default();
        for original in urls.into_iter().collect::<HashSet<_>>() {
            let Ok(url) = download_url(&original) else {
                continue;
            };
            let Some(name) = url
                .path_segments()
                .and_then(|mut parts| parts.next_back())
                .and_then(|name| stem(&percent_decode_str(name).decode_utf8_lossy()))
            else {
                continue;
            };
            // A plain model.safetensors or a numbered shard could be any model.
            // A Slopus cache name, however, includes the hash of the full URL.
            let generic = matches!(
                name.as_str(),
                "model"
                    | "diffusion_pytorch_model"
                    | "pytorch_model"
                    | "adapter_model"
                    | "vae"
                    | "text_encoder"
                    | "unet"
            ) || name.starts_with("model-") && name.contains("-of-");
            if !generic {
                targets
                    .names
                    .entry(name)
                    .or_default()
                    .push(original.clone());
            }
            if let Some(cache) = stem(&destination_name(&url)) {
                targets
                    .names
                    .entry(cache)
                    .or_default()
                    .push(original.clone());
            }
            targets.count += 1;
            if url.host_str() != Some("huggingface.co") {
                continue;
            }
            let source = url.path().trim_start_matches('/');
            if let Some(fp) = fingerprints
                .iter()
                .find(|fp| fp.sources.iter().any(|s| s == source))
            {
                // Both published aliases and arbitrary user renames require an
                // exact digest. Sizes are just a cheap way to shortlist files.
                targets.aliases.extend(
                    fp.aliases
                        .iter()
                        .filter_map(|s| stem(s.rsplit('/').next()?)),
                );
                targets
                    .hashes
                    .entry(fp.bytes)
                    .or_default()
                    .push((fp.sha256.clone(), original));
            }
        }
        targets
    }
}

// Read only a bounded header for an exact name. Reject LFS pointers, empty
// downloads and truncated tensors, including ones copied under a final name.
fn complete(path: &Path, bytes: u64) -> Option<()> {
    let mut file = File::open(path).ok()?;
    let mut size = [0; 8];
    file.read_exact(&mut size).ok()?;
    let length = u64::from_le_bytes(size);
    if length == 0 || length > 16 * 1024 * 1024 || length + 8 >= bytes {
        return None;
    }
    let mut header = vec![0; length as usize];
    file.read_exact(&mut header).ok()?;
    let json: serde_json::Value = serde_json::from_slice(&header).ok()?;
    let mut end = 0;
    for (key, tensor) in json.as_object()? {
        if key == "__metadata__" {
            continue;
        }
        let [first, last] = tensor["data_offsets"].as_array()?.as_slice() else {
            return None;
        };
        let last = last.as_u64()?;
        if first.as_u64()? > last {
            return None;
        }
        end = end.max(last);
    }
    (end == bytes - 8 - length).then_some(())
}

fn digest(path: &Path, cancel: &AtomicBool) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 1024 * 1024];
    while !cancel.load(Ordering::Relaxed) {
        let n = file.read(&mut buffer).ok()?;
        if n == 0 {
            return Some(format!("{:x}", hasher.finalize()));
        }
        hasher.update(&buffer[..n]);
    }
    None
}

#[derive(Default)]
struct Drives {
    roots: Vec<PathBuf>,
    mounts: HashSet<PathBuf>,
}

#[cfg(windows)]
fn drives() -> Drives {
    use windows_sys::Win32::Storage::FileSystem::{GetDriveTypeW, GetLogicalDrives};
    let mask = unsafe { GetLogicalDrives() };
    let mut drives = Drives::default();
    for index in 0..26 {
        if mask & (1 << index) == 0 {
            continue;
        }
        let root = format!("{}:\\", (b'A' + index) as char);
        let wide: Vec<_> = root.encode_utf16().chain([0]).collect();
        if unsafe { GetDriveTypeW(wide.as_ptr()) } == 3 {
            // DRIVE_FIXED
            drives.roots.push(root.into());
        }
    }
    drives
}

#[cfg(target_os = "linux")]
fn drives() -> Drives {
    // Treat every mount as a boundary, and enter local disks separately.
    // This also avoids procfs, network shares, container binds and FUSE portals.
    let mut drives = Drives {
        roots: vec!["/".into()],
        ..Default::default()
    };
    for line in fs::read_to_string("/proc/self/mountinfo")
        .unwrap_or_default()
        .lines()
    {
        let Some((info, fs)) = line.split_once(" - ") else {
            continue;
        };
        let Some(path) = info.split_whitespace().nth(4) else {
            continue;
        };
        let path = PathBuf::from(
            path.replace("\\040", " ")
                .replace("\\011", "\t")
                .replace("\\134", "\\"),
        );
        if drives.mounts.insert(path.clone())
            && path != Path::new("/")
            && fs
                .split_whitespace()
                .nth(1)
                .is_some_and(|s| s.starts_with("/dev/") && !s.starts_with("/dev/loop"))
        {
            drives.roots.push(path);
        }
    }
    drives
}

#[cfg(not(any(windows, target_os = "linux")))]
fn drives() -> Drives {
    Drives {
        roots: vec!["/".into()],
        mounts: ["/Volumes".into(), "/dev".into(), "/net".into()].into(),
    }
}

#[cfg(windows)]
fn skip(entry: &fs::DirEntry) -> bool {
    use std::os::windows::fs::MetadataExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_OFFLINE, FILE_ATTRIBUTE_REPARSE_POINT,
    };
    entry.metadata().map_or(true, |m| {
        m.file_attributes() & (FILE_ATTRIBUTE_OFFLINE | FILE_ATTRIBUTE_REPARSE_POINT) != 0
    })
}
#[cfg(not(windows))]
fn skip(entry: &fs::DirEntry) -> bool {
    entry.file_type().map_or(true, |t| t.is_symlink())
}

pub fn discover(urls: Vec<String>, cancel: &AtomicBool, progress: impl FnMut(&Scan)) -> Scan {
    let fingerprints: Vec<Fingerprint> =
        serde_json::from_str(include_str!("fingerprints.json")).expect("weight fingerprints");
    walk(
        drives(),
        Targets::new(urls, &fingerprints),
        cancel,
        progress,
    )
}

fn walk(
    mut drives: Drives,
    targets: Targets,
    cancel: &AtomicBool,
    mut progress: impl FnMut(&Scan),
) -> Scan {
    let mut scan = Scan::default();
    let mut reported = Instant::now();
    let mut candidates = Vec::new();
    'walk: while let Some(dir) = drives.roots.pop() {
        if cancel.load(Ordering::Relaxed) || scan.matches.len() == targets.count {
            break;
        }
        let Ok(entries) = fs::read_dir(dir) else {
            continue;
        };
        scan.folders += 1;
        for entry in entries.flatten() {
            if cancel.load(Ordering::Relaxed) || scan.matches.len() == targets.count {
                break 'walk;
            }
            if reported.elapsed() >= Duration::from_millis(500) {
                progress(&scan);
                reported = Instant::now();
            }
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                if !skip(&entry)
                    && !drives.mounts.contains(&entry.path())
                    && !entry
                        .file_name()
                        .eq_ignore_ascii_case(std::ffi::OsStr::new("$Recycle.Bin"))
                {
                    drives.roots.push(entry.path());
                }
                continue;
            }
            if !kind.is_file() {
                continue;
            }
            let Some(name) = entry.file_name().to_str().and_then(stem) else {
                continue;
            };
            if skip(&entry) {
                continue;
            }
            scan.files += 1;
            let Ok(meta) = entry.metadata() else { continue };
            let path = entry.path();
            let Some(value) = path.to_str() else { continue };
            if let Some(urls) = targets.names.get(&name) {
                if urls.iter().any(|url| !scan.matches.contains_key(url))
                    && complete(&path, meta.len()).is_some()
                {
                    for url in urls {
                        scan.matches
                            .entry(url.clone())
                            .or_insert_with(|| value.to_owned());
                    }
                }
            }
            if targets.hashes.contains_key(&meta.len()) {
                candidates.push((!targets.aliases.contains(&name), path, meta.len()));
            }
        }
    }
    // Prefer name matches anywhere on disk over hashing multi-GB weights.
    candidates.sort_by_key(|item| item.0);
    for (_, path, size) in candidates {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        let hashes = &targets.hashes[&size];
        if hashes.iter().all(|(_, url)| scan.matches.contains_key(url)) {
            continue;
        }
        scan.verifying = true;
        progress(&scan);
        let Some(hash) = digest(&path, cancel) else {
            continue;
        };
        for (expected, url) in hashes {
            if hash == *expected {
                scan.matches
                    .entry(url.clone())
                    .or_insert_with(|| path.to_string_lossy().into_owned());
            }
        }
    }
    scan.verifying = false;
    scan.cancelled = cancel.load(Ordering::Relaxed);
    scan
}
