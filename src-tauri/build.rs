fn main() {
    println!("cargo:rerun-if-changed=worker-bundles");
    if !tauri_build::is_dev() && std::env::var("PROFILE").as_deref() == Ok("release") {
        for name in ["windows-x64.zip", "linux-x64.tar.gz", "manifest.json"] {
            assert!(std::path::Path::new("worker-bundles").join(name).is_file(),
                "Missing {name}. Build both worker archives and run node scripts/stage-workers.mjs before packaging.");
        }
    }
    // Recompile the executable's Windows resource when packaged icons change.
    println!("cargo:rerun-if-changed=icons");
    // slopus-core validates and stages the runtime from the platform resource map.
    if matches!(
        std::env::var("CARGO_CFG_TARGET_OS").as_deref(),
        Ok("windows" | "linux")
    ) {
        assert_eq!(
            std::env::var("CARGO_CFG_TARGET_ARCH").unwrap(),
            "x86_64",
            "The vendored SlopFab runtime currently supports x86_64 only."
        );
    }
    tauri_build::build()
}
