//! Start with the computer: one entry of the person's own, no administrator needed.
use std::path::Path;
#[cfg(target_os = "windows")]
use std::process::Command;

#[cfg(target_os = "macos")]
pub fn set(id: &str, _name: &str, exe: &Path, on: bool) -> Result<(), String> {
    let dir = Path::new(&std::env::var("HOME").map_err(|e| e.to_string())?).join("Library/LaunchAgents");
    let file = dir.join(format!("{id}.plist"));
    if !on {
        return if file.exists() { std::fs::remove_file(file).map_err(|e| e.to_string()) } else { Ok(()) };
    }
    let esc = |s: &str| s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::write(file, format!("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\"><dict><key>Label</key><string>{id}</string><key>ProgramArguments</key><array><string>{}</string></array><key>RunAtLoad</key><true/></dict></plist>\n", esc(&exe.to_string_lossy()))).map_err(|e| e.to_string())
}

#[cfg(target_os = "windows")]
pub fn set(id: &str, _name: &str, exe: &Path, on: bool) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
    let mut c = Command::new("reg.exe");
    c.creation_flags(0x0800_0000); // no console window
    if on {
        c.args(["add", key, "/v", id, "/t", "REG_SZ", "/d", &format!("\"{}\"", exe.display()), "/f"]);
    } else {
        c.args(["delete", key, "/v", id, "/f"]);
    }
    let r = c.output().map_err(|e| e.to_string())?;
    if on && !r.status.success() { Err("Windows did not accept it.".into()) } else { Ok(()) }
}

#[cfg(target_os = "linux")]
pub fn set(id: &str, name: &str, exe: &Path, on: bool) -> Result<(), String> {
    let base = std::env::var("XDG_CONFIG_HOME").ok().filter(|s| !s.is_empty()).or_else(|| std::env::var("HOME").ok().map(|h| format!("{h}/.config"))).ok_or("no home folder")?;
    let dir = Path::new(&base).join("autostart");
    let file = dir.join(format!("{id}.desktop"));
    if !on {
        return if file.exists() { std::fs::remove_file(file).map_err(|e| e.to_string()) } else { Ok(()) };
    }
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let exec = exe.to_string_lossy().replace('\\', "\\\\").replace('"', "\\\"").replace('`', "\\`").replace('$', "\\$").replace('%', "%%");
    std::fs::write(file, format!("[Desktop Entry]\nType=Application\nName={name}\nExec=\"{exec}\"\n")).map_err(|e| e.to_string())
}
