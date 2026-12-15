fn main() {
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
