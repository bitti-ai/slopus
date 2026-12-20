use super::*;
use std::{env, path::Component};

// Probe these directly in common locations and prioritize them at any depth.
const WEIGHT_FOLDERS: &[&str] = &[
    "weights",
    "models",
    "ckpts",
    "checkpoints",
    "diffusion_models",
    "text_encoders",
    "vae",
    "loras",
    "upscaler",
    "upscale_models",
    "latent_upscale_models",
];

#[derive(Default)]
pub(super) struct Drives {
    pub(super) roots: Vec<PathBuf>,
    pub(super) mounts: HashSet<PathBuf>,
}

#[cfg(windows)]
pub(super) fn drives() -> Drives {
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
pub(super) fn drives() -> Drives {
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
pub(super) fn drives() -> Drives {
    Drives {
        roots: vec!["/".into()],
        mounts: ["/Volumes".into(), "/dev".into(), "/net".into()].into(),
    }
}

fn ordinary(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_ATTRIBUTE_OFFLINE, FILE_ATTRIBUTE_REPARSE_POINT,
        };
        if meta.file_attributes() & (FILE_ATTRIBUTE_OFFLINE | FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            return false;
        }
    }
    !meta.is_symlink()
}

pub(super) fn recycle_bin(name: &std::ffi::OsStr) -> bool {
    name.eq_ignore_ascii_case(std::ffi::OsStr::new("$Recycle.Bin"))
}

impl Drives {
    // Indexes and environment variables can point outside the local drives or
    // through a junction. Check each component before opening the next one.
    pub(super) fn local(&self, path: &Path) -> Option<fs::Metadata> {
        let root = self
            .roots
            .iter()
            .filter(|root| path.starts_with(root))
            .max_by_key(|root| root.as_os_str().len())?;
        let mut current = root.clone();
        let mut meta = None;
        for part in path.strip_prefix(root).ok()?.components() {
            let Component::Normal(name) = part else {
                return None;
            };
            current.push(name);
            if self.mounts.contains(&current) || recycle_bin(name) {
                return None;
            }
            meta = Some(fs::symlink_metadata(&current).ok().filter(ordinary)?);
        }
        meta
    }

    pub(super) fn preferred(&self, mut folders: Vec<PathBuf>, cancel: &AtomicBool) -> Vec<PathBuf> {
        let home =
            env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from);
        for var in [
            "HF_HUB_CACHE",
            "HUGGINGFACE_HUB_CACHE",
            "TRANSFORMERS_CACHE",
            "HF_HOME",
        ] {
            if let Some(path) = env::var_os(var) {
                folders.push(path.into());
            }
        }
        if let Some(cache) = env::var_os("XDG_CACHE_HOME") {
            folders.push(PathBuf::from(cache).join("huggingface"));
        }
        if let Some(comfy) = env::var_os("COMFYUI_PATH") {
            folders.push(PathBuf::from(comfy).join("models"));
        }
        if let Some(home) = &home {
            folders.push(home.join(".cache/huggingface"));
            folders.push(home.join("Documents/ComfyUI/models"));
            folders.push(home.join("Documents/Wan2GP/ckpts"));
        }
        for base in self.roots.iter().chain(home.iter()) {
            for location in [base.clone(), base.join("AI"), base.join("Projects")] {
                folders.extend(WEIGHT_FOLDERS.iter().map(|dir| location.join(dir)));
                for dir in [
                    "Slopus/weights",
                    "slopfab/weights",
                    "Wan2GP/ckpts",
                    "ComfyUI/models",
                    "ComfyUI_windows_portable/ComfyUI/models",
                    "StabilityMatrix/Models",
                    "stable-diffusion-webui/models",
                    "Fooocus/models",
                    "huggingface/hub",
                ] {
                    folders.push(location.join(dir));
                }
            }
        }
        let mut seen = HashSet::new();
        folders
            .into_iter()
            .take_while(|_| !cancel.load(Ordering::Relaxed))
            .filter(|path| {
                seen.insert(path.clone()) && self.local(path).is_some_and(|m| m.is_dir())
            })
            .collect()
    }
}

pub(super) fn model_dir(name: &std::ffi::OsStr) -> bool {
    let name = name.as_encoded_bytes();
    WEIGHT_FOLDERS
        .iter()
        .copied()
        .chain([
            "wan2gp",
            "comfyui",
            "comfyui_windows_portable",
            "slopus",
            "slopfab",
            ".cache",
            "huggingface",
            "stabilitymatrix",
            "stable-diffusion-webui",
            "fooocus",
        ])
        .any(|key| name.eq_ignore_ascii_case(key.as_bytes()))
}

pub(super) fn skip_dir(entry: &fs::DirEntry) -> bool {
    #[cfg(windows)]
    if entry.metadata().map_or(true, |m| !ordinary(&m)) {
        return true;
    }
    recycle_bin(&entry.file_name())
}

pub(super) fn file_size(entry: &fs::DirEntry, boundaries: &HashSet<PathBuf>) -> Option<u64> {
    let mut meta = entry.metadata().ok()?;
    // Hugging Face snapshots use relative file links to the repo's blobs/<sha256>.
    // Accept only this layout inside the same repository, never directory links.
    if meta.is_symlink() {
        let path = entry.path();
        let repo = path
            .ancestors()
            .find(|p| p.ends_with("snapshots"))?
            .parent()?;
        let link = fs::read_link(&path).ok()?;
        let mut parts = link.components();
        let mut parent = path.parent()?;
        while parent != repo {
            if parts.next()? != Component::ParentDir {
                return None;
            }
            parent = parent.parent()?;
        }
        let blob = link.file_name()?.to_str()?;
        if blob.len() != 64
            || !blob.bytes().all(|b| b.is_ascii_hexdigit())
            || parts.as_path() != Path::new("blobs").join(blob)
        {
            return None;
        }
        let blobs = repo.join("blobs");
        if boundaries.contains(&blobs) || !ordinary(&fs::symlink_metadata(&blobs).ok()?) {
            return None;
        }
        let file = blobs.join(blob);
        if boundaries.contains(&file) {
            return None;
        }
        meta = fs::symlink_metadata(file).ok()?;
    }
    (meta.is_file() && ordinary(&meta)).then_some(meta.len())
}
