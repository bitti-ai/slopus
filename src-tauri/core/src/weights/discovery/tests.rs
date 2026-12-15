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
    let scan = walk(drives, targets, &AtomicBool::new(false), |_| {});
    assert_eq!(scan.folders, 2);
    assert_eq!(scan.matches.len(), 3);
    assert_eq!(Path::new(&scan.matches[urls[0]]), local);
    assert_eq!(Path::new(&scan.matches[urls[1]]), local);
    assert_eq!(Path::new(&scan.matches[urls[2]]), cache);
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
    let scan = walk(folder(root.path()), targets(), &cancel, |_| {});
    assert_eq!(Path::new(&scan.matches[url]), file);
    let scan = walk(folder(root.path()), targets(), &cancel, |status| {
        if status.verifying {
            cancel.store(true, Ordering::Relaxed)
        }
    });
    assert!(scan.cancelled && scan.matches.is_empty());
    assert_eq!(
        walk(folder(root.path()), targets(), &cancel, |_| {}).folders,
        0
    );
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
