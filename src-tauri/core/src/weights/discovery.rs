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

mod index;
mod locations;
mod parallel;
use locations::{drives, Drives};

#[cfg(test)]
mod tests;

#[derive(Default, Serialize, Clone)]
pub struct Scan {
    pub folders: usize,
    pub files: usize,
    pub matches: HashMap<String, String>,
    pub indexing: bool,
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

struct Search<'a> {
    scan: Scan,
    targets: Targets,
    cancel: &'a AtomicBool,
    seen: HashSet<PathBuf>,
    candidates: Vec<(bool, PathBuf, u64)>,
}

impl Search<'_> {
    fn done(&self) -> bool {
        self.cancel.load(Ordering::Relaxed) || self.scan.matches.len() == self.targets.count
    }

    fn consider(&mut self, path: PathBuf, name: String, size: u64) {
        let Some(value) = path.to_str() else { return };
        if !self.seen.insert(path.clone()) {
            return;
        }
        self.scan.files += 1;
        if let Some(urls) = self.targets.names.get(&name) {
            if urls.iter().any(|url| !self.scan.matches.contains_key(url))
                && complete(&path, size).is_some()
            {
                for url in urls {
                    self.scan
                        .matches
                        .entry(url.clone())
                        .or_insert_with(|| value.to_owned());
                }
            }
        }
        if self.targets.hashes.contains_key(&size) {
            self.candidates
                .push((!self.targets.aliases.contains(&name), path, size));
        }
    }

    fn indexed(&mut self, drives: &Drives, path: &Path) -> bool {
        if self.done() {
            return false;
        }
        if let Some(name) = path.file_name().and_then(|n| n.to_str()).and_then(stem) {
            // Avoid probing every unrelated index result. The filesystem
            // fallback collects size matches if any names remain unresolved.
            if self.targets.names.contains_key(&name) && !self.seen.contains(path) {
                if let Some(meta) = drives.local(path).filter(|m| m.is_file()) {
                    self.consider(path.to_owned(), name, meta.len());
                }
            }
        }
        !self.done()
    }

    fn verify(&mut self, progress: &mut impl FnMut(&Scan)) {
        // Exhaust filename matches (including unindexed folders) before
        // reading any multi-GB payload. Try published aliases first.
        self.candidates.sort_by_key(|item| item.0);
        for (_, path, size) in &self.candidates {
            if self.done() {
                break;
            }
            let hashes = &self.targets.hashes[size];
            if hashes
                .iter()
                .all(|(_, url)| self.scan.matches.contains_key(url))
            {
                continue;
            }
            self.scan.verifying = true;
            progress(&self.scan);
            let Some(hash) = digest(path, self.cancel) else {
                continue;
            };
            for (expected, url) in hashes {
                if hash == *expected {
                    self.scan
                        .matches
                        .entry(url.clone())
                        .or_insert_with(|| path.to_string_lossy().into_owned());
                }
            }
        }
        self.scan.verifying = false;
    }
}

pub fn discover(
    urls: Vec<String>,
    folders: Vec<PathBuf>,
    cancel: &AtomicBool,
    progress: impl FnMut(&Scan),
) -> Scan {
    let fingerprints: Vec<Fingerprint> =
        serde_json::from_str(include_str!("fingerprints.json")).expect("weight fingerprints");
    let targets = Targets::new(urls, &fingerprints);
    if targets.count == 0 || cancel.load(Ordering::Relaxed) {
        return Scan {
            cancelled: cancel.load(Ordering::Relaxed),
            ..Scan::default()
        };
    }
    let drives = drives();
    let preferred = drives.preferred(folders, cancel);
    walk(drives, preferred, targets, cancel, progress, |visit| {
        index::search(cancel, visit)
    })
}

fn walk(
    drives: Drives,
    preferred: Vec<PathBuf>,
    targets: Targets,
    cancel: &AtomicBool,
    mut progress: impl FnMut(&Scan),
    index: impl FnOnce(&mut dyn FnMut(&Path) -> bool),
) -> Scan {
    let mut search = Search {
        scan: Scan::default(),
        targets,
        cancel,
        seen: HashSet::new(),
        candidates: Vec::new(),
    };
    let mut boundaries = drives.mounts.clone();
    boundaries.extend(preferred.iter().cloned());
    parallel::walk(&preferred, &boundaries, &mut search, &mut progress);
    if !search.done() {
        search.scan.indexing = true;
        progress(&search.scan);
        index(&mut |path| search.indexed(&drives, path));
        search.scan.indexing = false;
        progress(&search.scan);
    }
    parallel::walk(&drives.roots, &boundaries, &mut search, &mut progress);
    search.verify(&mut progress);
    search.scan.cancelled = cancel.load(Ordering::Relaxed);
    search.scan
}
