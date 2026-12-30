fn main() {
    // Core Audio's taps came with macOS 14.2. Linked weakly, so that an older Mac starts the program all the same;
    // sound.rs asks for the version before it uses them.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rustc-link-arg-bins=-Wl,-weak_framework,CoreAudio");
    }
    tauri_build::build();
}
