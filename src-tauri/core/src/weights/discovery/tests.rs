use super::*;
use tempfile::tempdir;

fn sample() -> Vec<u8> {
    let header = br#"{"test":{"dtype":"U8","shape":[2],"data_offsets":[0,2]}}"#;
    let mut bytes = (header.len() as u64).to_le_bytes().to_vec();
    bytes.extend(header);
    bytes.extend([1, 2]);
    bytes
}

fn folder(root: &Path) -> Drives {
    Drives {
        roots: vec![root.into()],
        ..Default::default()
    }
}

fn scan_folder(
    drives: Drives,
    targets: Targets,
    cancel: &AtomicBool,
    progress: impl FnMut(&Scan),
) -> Scan {
    walk(drives, vec![], targets, cancel, progress, |_| {})
}

#[test]
fn finds_decoded_names_cache_and_shared_sources_only_under_local_roots() {
    let root = tempdir().unwrap();
    let dir = root.path().join("nested");
    fs::create_dir(&dir).unwrap();
    let local = dir.join("MY model.SAFETENSOR");
    fs::write(&local, sample()).unwrap();
    let urls = [
        "https://example.org/my%20model.safetensors?download=1",
        "https://other.com/my%20model.safetensors",
        "https://a.com/model.safetensors",
        "https://b.com/model.safetensors",
        "https://c.com/broken.safetensors",
        "https://d.com/tokenizer.json",
    ];
    let cache = dir.join(destination_name(&download_url(urls[2]).unwrap()));
    fs::write(&cache, sample()).unwrap();
    fs::write(dir.join("model.safetensors"), sample()).unwrap();
    fs::write(
        dir.join("broken.safetensors"),
        &sample()[..sample().len() - 1],
    )
    .unwrap();
    fs::write(dir.join("broken.safetensors.part"), sample()).unwrap();
    fs::write(dir.join("tokenizer.json"), sample()).unwrap();
    let mount = dir.join("share");
    fs::create_dir(&mount).unwrap();
    fs::write(mount.join("broken.safetensors"), sample()).unwrap();
    let mut drives = folder(root.path());
    drives.mounts.insert(mount);
    let targets = Targets::new(urls.map(str::to_owned).into(), &[]);
    let scan = scan_folder(drives, targets, &AtomicBool::new(false), |_| {});
    assert_eq!(scan.folders, 2);
    assert_eq!(scan.matches.len(), 3);
    assert_eq!(Path::new(&scan.matches[urls[0]]), local);
    assert_eq!(Path::new(&scan.matches[urls[1]]), local);
    assert_eq!(Path::new(&scan.matches[urls[2]]), cache);
}

#[test]
fn configured_and_model_folders_win_before_index_or_full_scan() {
    let root = tempdir().unwrap();
    let drives = folder(root.path());
    let cancel = AtomicBool::new(false);
    let custom = root.path().join("custom");
    let comfy = root.path().join("ComfyUI/models");
    let hub = root.path().join("huggingface/hub");
    let slopfab = root.path().join("slopfab/weights");
    let mut urls = Vec::new();
    for (i, dir) in [&custom, &comfy, &hub, &slopfab].iter().enumerate() {
        fs::create_dir_all(dir).unwrap();
        let name = format!("encoder-{i}.safetensors");
        fs::write(dir.join(&name), sample()).unwrap();
        fs::write(root.path().join(&name), sample()).unwrap();
        urls.push(format!("https://example.org/{name}"));
    }
    let preferred = drives.preferred(vec![custom.clone(), custom], &cancel);
    assert_eq!(preferred.len(), 4);
    let scan = walk(
        drives,
        preferred,
        Targets::new(urls, &[]),
        &cancel,
        |_| {},
        |_| panic!("all names were available in priority folders"),
    );
    assert_eq!(scan.folders, 4);
    assert_eq!(scan.matches.len(), 4);
    assert!(scan
        .matches
        .values()
        .all(|p| Path::new(p).parent() != Some(root.path())));
}

#[test]
fn wan2gp_comfyui_and_standalone_weights_are_found_before_indexing() {
    let root = tempdir().unwrap();
    let drives = folder(root.path());
    let cancel = AtomicBool::new(false);
    let mut urls = Vec::new();
    let mut expected = HashMap::new();
    for (i, location) in [
        "Wan2GP/ckpts",
        "AI/Wan2GP/ckpts/subfolder",
        "Projects/ComfyUI/models/latent_upscale_models",
        "ckpts",
        "checkpoints",
        "diffusion_models",
        "text_encoders",
        "vae",
        "loras",
        "upscale_models",
        "latent_upscale_models",
    ]
    .iter()
    .enumerate()
    {
        let dir = root.path().join(location);
        fs::create_dir_all(&dir).unwrap();
        let name = format!("weight-{i}.safetensors");
        let file = dir.join(&name);
        fs::write(&file, sample()).unwrap();
        let url = format!("https://example.org/{name}");
        expected.insert(url.clone(), file);
        urls.push(url);
    }
    let preferred = drives.preferred(vec![], &cancel);
    let scan = walk(
        drives,
        preferred,
        Targets::new(urls, &[]),
        &cancel,
        |_| {},
        |_| panic!("all weights should be found in priority folders"),
    );
    for (url, file) in expected {
        assert_eq!(Path::new(&scan.matches[&url]), file);
    }
}

#[test]
fn nested_model_folders_get_priority_regardless_of_case() {
    for name in [
        "Wan2GP",
        "CKPTS",
        "ComfyUI",
        "Models",
        "Checkpoints",
        "Diffusion_Models",
        "Text_Encoders",
        "VAE",
        "LoRAs",
        "Upscale_Models",
        "Latent_Upscale_Models",
    ] {
        assert!(locations::model_dir(name.as_ref()), "{name}");
    }
    assert!(!locations::model_dir("ckpts-old".as_ref()));
}

#[test]
fn indexed_match_skips_folder_walk_and_can_be_cancelled() {
    let root = tempdir().unwrap();
    let file = root.path().join("indexed.safetensors");
    fs::write(&file, sample()).unwrap();
    let url = "https://example.org/indexed.safetensors";
    for cancel_index in [false, true] {
        let cancel = AtomicBool::new(false);
        let scan = walk(
            folder(root.path()),
            vec![],
            Targets::new(vec![url.into()], &[]),
            &cancel,
            |scan| {
                if scan.indexing && cancel_index {
                    cancel.store(true, Ordering::Relaxed);
                }
            },
            |visit| assert!(!visit(&file)),
        );
        assert_eq!(scan.folders, 0);
        assert_eq!(scan.cancelled, cancel_index);
        assert_eq!(scan.matches.contains_key(url), !cancel_index);
    }
}

#[test]
fn partial_index_skips_stale_duplicate_and_nonlocal_files_then_walks_unvisited_folders() {
    let root = tempdir().unwrap();
    let outside = tempdir().unwrap();
    let mut drives = folder(root.path());
    let priority = root.path().join("models");
    let mount = root.path().join("mount");
    let nested = root.path().join("other/subfolder");
    for dir in [&priority, &mount, &nested] {
        fs::create_dir_all(dir).unwrap();
    }
    drives.mounts.insert(mount.clone());
    let first = priority.join("first.safetensors");
    let indexed = root.path().join("second.safetensors");
    let fallback = nested.join("third.safetensors");
    let excluded = mount.join("third.safetensors");
    let remote = outside.path().join("third.safetensors");
    for file in [&first, &indexed, &fallback, &excluded, &remote] {
        fs::write(file, sample()).unwrap();
    }
    let urls = ["first", "second", "third", "missing"]
        .map(|s| format!("https://example.org/{s}.safetensors"));
    let scan = walk(
        drives,
        vec![priority],
        Targets::new(urls.clone().into(), &[]),
        &AtomicBool::new(false),
        |_| {},
        |visit| {
            for path in [
                &first,
                &indexed,
                &indexed,
                &remote,
                &excluded,
                &root.path().join("missing.safetensors"),
            ] {
                assert!(visit(path));
            }
        },
    );
    assert_eq!((scan.folders, scan.files, scan.matches.len()), (4, 3, 3));
    assert_eq!(Path::new(&scan.matches[&urls[2]]), fallback);
}

#[cfg(unix)]
#[test]
fn follows_only_local_hugging_face_snapshot_files() {
    use std::os::unix::fs::symlink;
    let root = tempdir().unwrap();
    let repo = root.path().join("hub/models--test--repo");
    let snapshot = repo.join("snapshots/revision/text_encoders");
    let blobs = repo.join("blobs");
    fs::create_dir_all(&snapshot).unwrap();
    fs::create_dir_all(&blobs).unwrap();
    let hash = "a".repeat(64);
    fs::write(blobs.join(&hash), sample()).unwrap();
    let local = snapshot.join("encoder.safetensors");
    symlink(format!("../../../blobs/{hash}"), &local).unwrap();
    symlink(blobs.join(hash), snapshot.join("other.safetensors")).unwrap();
    symlink(&repo, snapshot.join("cycle")).unwrap();
    let urls = ["encoder", "other"].map(|s| format!("https://example.org/{s}.safetensors"));
    let scan = scan_folder(
        folder(root.path()),
        Targets::new(urls.clone().into(), &[]),
        &AtomicBool::new(false),
        |_| {},
    );
    assert_eq!(scan.files, 1);
    assert_eq!(Path::new(&scan.matches[&urls[0]]), local);
}

#[test]
fn renamed_weights_require_exact_digest_and_support_cancellation() {
    let root = tempdir().unwrap();
    let file = root.path().join("renamed.safetensors");
    let bytes = sample();
    let mut wrong = bytes.clone();
    *wrong.last_mut().unwrap() = 0;
    fs::write(root.path().join("alias.safetensors"), wrong).unwrap();
    fs::write(&file, &bytes).unwrap();
    let url = "https://huggingface.co/test/repo/blob/main/encoder.safetensors";
    let targets = || {
        Targets::new(
            vec![url.to_string()],
            &[Fingerprint {
                bytes: bytes.len() as u64,
                sha256: format!("{:x}", Sha256::digest(&bytes)),
                sources: vec!["test/repo/resolve/main/encoder.safetensors".into()],
                aliases: vec!["other/repo/resolve/main/alias.safetensors".into()],
            }],
        )
    };
    let cancel = AtomicBool::new(false);
    let scan = scan_folder(folder(root.path()), targets(), &cancel, |_| {});
    assert_eq!(Path::new(&scan.matches[url]), file);
    let scan = scan_folder(folder(root.path()), targets(), &cancel, |status| {
        if status.verifying {
            cancel.store(true, Ordering::Relaxed)
        }
    });
    assert!(scan.cancelled && scan.matches.is_empty());
    assert_eq!(
        scan_folder(folder(root.path()), targets(), &cancel, |_| {}).folders,
        0
    );

    // A name match in an unindexed folder must beat even a verified alias.
    let dir = root.path().join("unindexed");
    fs::create_dir(&dir).unwrap();
    let exact = dir.join("encoder.safetensors");
    fs::write(&exact, &bytes).unwrap();
    let scan = walk(
        folder(root.path()),
        vec![],
        targets(),
        &AtomicBool::new(false),
        |scan| assert!(!scan.verifying),
        |visit| {
            visit(&file);
        },
    );
    assert_eq!(Path::new(&scan.matches[url]), exact);
}

#[test]
fn published_encoder_names_resolve_to_one_digest() {
    let list: Vec<Fingerprint> =
        serde_json::from_str(include_str!("../fingerprints.json")).unwrap();
    let urls = ["Krea-2", "Fibo-2.0"].map(|repo| format!("https://huggingface.co/Comfy-Org/{repo}/resolve/main/text_encoders/qwen3vl_4b_int8_convrot.safetensors"));
    let targets = Targets::new(urls.into(), &list);
    let entries = &targets.hashes[&4858559240];
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0].0, entries[1].0);
    for fp in list {
        assert_eq!(fp.sha256.len(), 64);
        assert!(fp.sha256.bytes().all(|b| b.is_ascii_hexdigit()));
    }
}
