use std::{env, fs, path::PathBuf};

fn main() {
    // Stage the installer's runtime files for the standalone worker and tests too.
    let os = env::var("CARGO_CFG_TARGET_OS").unwrap();
    let magic: &[u8] = match os.as_str() {
        "windows" => b"MZ",
        "linux" => b"\x7fELF",
        _ => return,
    };
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
    let app = root.join("tauri.conf.json");
    println!("cargo:rerun-if-changed={}", app.display());
    let app: serde_json::Value = serde_json::from_slice(&fs::read(app).unwrap()).unwrap();
    println!("cargo:rustc-env=SLOPUS_UPDATE_KEY={}", app["plugins"]["updater"]["pubkey"].as_str().unwrap());
    let config = root.join(format!("tauri.{os}.conf.json"));
    println!("cargo:rerun-if-changed={}", config.display());
    let config: serde_json::Value = serde_json::from_slice(&fs::read(config).unwrap()).unwrap();
    let resources = config["bundle"]["resources"]
        .as_object()
        .expect("SlopFab resource map");

    // OUT_DIR is target/<profile>/build/<crate>-<hash>/out.
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let profile = out.ancestors().nth(3).unwrap();
    for (path, name) in resources {
        if !path.starts_with("../lib/slopfab/") {
            continue;
        }
        let name = name.as_str().expect("SlopFab resource filename");
        let source = root.join(path);
        println!("cargo:rerun-if-changed={}", source.display());
        let bytes = fs::read(&source)
            .unwrap_or_else(|e| panic!("Cannot read {name}: {e}. Run git lfs pull."));
        if name.ends_with(".dll") || name.ends_with(".so") {
            assert!(
                bytes.starts_with(magic),
                "Invalid {name}. Run git lfs pull."
            );
        }
        let destination = profile.join(name);
        // Same-size releases can differ. Avoid rewriting an unchanged DLL in use.
        if fs::read(&destination).ok().as_ref() != Some(&bytes) {
            fs::create_dir_all(destination.parent().unwrap()).expect("Cannot create runtime resource directory");
            fs::copy(&source, &destination).unwrap_or_else(|e| panic!("Cannot stage {name}: {e}"));
        }
    }
}
