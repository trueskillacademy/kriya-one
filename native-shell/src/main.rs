#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! One program, many apps: which app this copy is stands in the files beside it (app.rs). The app's page can do what
//! its list names and the person agreed to, and nothing else. No page is ever loaded from the internet.

mod app;
mod autostart;
mod sound;

use app::AppFile;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{atomic::Ordering, Mutex},
};
use tauri::{
    menu::{MenuBuilder, MenuItemBuilder},
    tray::TrayIconBuilder,
    webview::NewWindowResponse,
    AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tauri_plugin_notification::NotificationExt;

type Res<T> = Result<T, String>;
const READ_MAX: u64 = 64 * 1024 * 1024;

struct Shell {
    file: AppFile,
    /// The app's own folder on this computer (what it saves, what was agreed to).
    data: PathBuf,
    agreed: Mutex<HashMap<String, bool>>,
    asking: tauri::async_runtime::Mutex<()>,
    recording: Mutex<Option<sound::Recording>>,
    /// Files and folders the person picked, since the start. The page only ever has the number.
    picked: Mutex<Vec<PathBuf>>,
}

fn question(what: &str) -> &'static str {
    match what {
        "microphone" => "use the microphone",
        "computer-sound" => "record what this computer plays",
        "shortcut" => "react to a key combination, also while you are in another program",
        "tray" => "stay in the bar at the edge of the screen when its window is closed",
        "autostart" => "start together with this computer",
        "files" => "open and save the files and folders you pick",
        _ => "show notifications",
    }
}

/// Why this computer can't do it, whatever was agreed to; None: it can.
fn not_here(what: &str) -> Option<&'static str> {
    match what {
        "computer-sound" => sound::no_computer_sound(),
        "tray" => no_tray(),
        _ => None,
    }
}
/// The icon in the bar needs a library that not every Linux has. Asking for the icon without it would end the program.
#[cfg(target_os = "linux")]
fn no_tray() -> Option<&'static str> {
    extern "C" {
        fn dlopen(name: *const std::ffi::c_char, flags: i32) -> *mut std::ffi::c_void;
    }
    const RTLD_LAZY: i32 = 1;
    // The two names the program itself looks for (libappindicator-sys).
    // SAFETY: both are C strings. The library stays loaded, as it does when the icon is made.
    let there = [c"libayatana-appindicator3.so.1", c"libappindicator3.so.1"].iter().any(|n| unsafe { !dlopen(n.as_ptr(), RTLD_LAZY).is_null() });
    if there { None } else { Some("An icon in the bar needs the package libayatana-appindicator3 on this computer.") }
}
#[cfg(not(target_os = "linux"))]
fn no_tray() -> Option<&'static str> {
    None
}

impl Shell {
    fn agreed_file(&self) -> PathBuf {
        self.data.join("agreed.json")
    }
    /// Listed, and agreed to: asks the first time. "No" counts until the app is started again.
    async fn may(&self, app: &AppHandle, what: &str) -> Res<()> {
        if !self.file.permissions.iter().any(|p| p == what) {
            return Err(format!("not_listed: {} did not say it needs this: {what}", self.file.name));
        }
        if let Some(no) = not_here(what) {
            return Err(format!("not_here: {no}"));
        }
        let _one = self.asking.lock().await;
        let known = self.agreed.lock().unwrap().get(what).copied();
        let yes = match known {
            Some(y) => y,
            None => {
                let why = self.file.why.get(what).map(|w| format!("\n\n{w}")).unwrap_or_default();
                let mut d = rfd::AsyncMessageDialog::new()
                    .set_title(&self.file.name)
                    .set_description(format!("May {} {}?{why}", self.file.name, question(what)))
                    .set_buttons(rfd::MessageButtons::YesNo);
                if let Some(w) = app.get_webview_window("main") {
                    d = d.set_parent(&w);
                }
                let y = d.show().await == rfd::MessageDialogResult::Yes;
                let mut a = self.agreed.lock().unwrap();
                a.insert(what.into(), y);
                let keep: HashMap<&String, &bool> = a.iter().filter(|(_, y)| **y).collect();
                let _ = std::fs::write(self.agreed_file(), serde_json::to_string(&keep).unwrap());
                y
            }
        };
        if yes { Ok(()) } else { Err("refused: You did not allow this. Start the app again to be asked once more.".into()) }
    }
    fn recordings(&self) -> PathBuf {
        self.data.join("recordings")
    }
    fn pick(&self, p: PathBuf) -> usize {
        let mut l = self.picked.lock().unwrap();
        l.push(p);
        l.len() - 1
    }
    fn at(&self, handle: usize, name: Option<&str>) -> Res<PathBuf> {
        let base = self.picked.lock().unwrap().get(handle).cloned().ok_or("Pick the file or folder first.")?;
        match name {
            None => Ok(base),
            Some(n) if file_name(n) && base.is_dir() => {
                let p = base.join(n);
                // a link in the folder does not lead out of it
                let real = if p.exists() || p.is_symlink() { p.canonicalize().map_err(|e| e.to_string())? } else { p.clone() };
                let root = base.canonicalize().map_err(|e| e.to_string())?;
                if real != p && !real.starts_with(&root) { Err("That file is not in the folder you picked.".into()) } else { Ok(p) }
            }
            Some(_) => Err("That is not the name of a file in the folder you picked.".into()),
        }
    }
}

fn file_name(n: &str) -> bool {
    !n.is_empty() && n.len() <= 200 && n != "." && n != ".." && !n.chars().any(|c| c.is_control() || "/\\:*?\"<>|".contains(c))
}

#[derive(serde::Serialize)]
struct Picked {
    handle: usize,
    name: String,
    size: u64,
}

#[tauri::command]
fn about(st: State<'_, Shell>) -> serde_json::Value {
    let a = st.agreed.lock().unwrap();
    serde_json::json!({
        "name": st.file.name, "version": st.file.version, "system": std::env::consts::OS,
        "may": st.file.permissions.iter().map(|p| (p.clone(), serde_json::json!({
            "agreed": a.get(p), "here": not_here(p).is_none(),
        }))).collect::<serde_json::Map<_, _>>(),
    })
}
#[tauri::command]
async fn ask(app: AppHandle, st: State<'_, Shell>, what: String) -> Res<bool> {
    match st.may(&app, &what).await {
        Ok(()) => Ok(true),
        Err(e) if e.starts_with("refused") => Ok(false),
        Err(e) => Err(e),
    }
}
#[tauri::command]
async fn record_start(app: AppHandle, st: State<'_, Shell>, microphone: bool, computer: bool) -> Res<()> {
    if !microphone && !computer {
        return Err("Say what to record: the microphone, the computer's sound, or both.".into());
    }
    if microphone {
        st.may(&app, "microphone").await?;
    }
    if computer {
        st.may(&app, "computer-sound").await?;
    }
    let mut r = st.recording.lock().unwrap();
    if r.is_some() {
        return Err("It is recording already.".into());
    }
    let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    *r = Some(sound::Recording::start(st.recordings(), at.to_string(), microphone, computer)?);
    Ok(())
}
#[tauri::command]
async fn record_stop(st: State<'_, Shell>) -> Res<Vec<sound::Track>> {
    let r = st.recording.lock().unwrap().take().ok_or("Nothing is being recorded.")?;
    r.stop()
}
#[tauri::command]
fn record_level(st: State<'_, Shell>) -> Res<f32> {
    let r = st.recording.lock().unwrap();
    let r = r.as_ref().ok_or("Nothing is being recorded.")?;
    if r.broken.load(Ordering::Relaxed) {
        return Err("The sound device went away. Stop, and what was recorded is kept.".into());
    }
    Ok(f32::from_bits(r.level.swap(0, Ordering::Relaxed)))
}
#[tauri::command]
fn record_list(st: State<'_, Shell>) -> Vec<String> {
    let mut l: Vec<String> = std::fs::read_dir(st.recordings()).map(|d| d.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| n.ends_with(".wav")).collect()).unwrap_or_default();
    l.sort();
    l
}
#[tauri::command]
fn record_remove(st: State<'_, Shell>, file: String) -> Res<()> {
    if !file_name(&file) || !file.ends_with(".wav") {
        return Err("There is no such recording.".into());
    }
    std::fs::remove_file(st.recordings().join(file)).map_err(|_| "There is no such recording.".into())
}
#[tauri::command]
async fn notify(app: AppHandle, st: State<'_, Shell>, title: String, text: String) -> Res<()> {
    st.may(&app, "notifications").await?;
    let cut = |s: String, n: usize| s.chars().take(n).collect::<String>();
    app.notification().builder().title(cut(title, 100)).body(cut(text, 300)).show().map_err(|e| e.to_string())
}
#[tauri::command]
async fn shortcut_set(app: AppHandle, st: State<'_, Shell>, keys: String) -> Res<()> {
    st.may(&app, "shortcut").await?;
    // A key alone would be taken from every other program.
    if !keys.contains('+') {
        return Err("Use a combination, for example Ctrl+Alt+R.".into());
    }
    let _ = app.global_shortcut().unregister_all();
    let k = keys.clone();
    app.global_shortcut()
        .on_shortcut(keys.as_str(), move |app, _, e| {
            if e.state == ShortcutState::Pressed {
                let _ = app.emit("shortcut", k.clone());
            }
        })
        .map_err(|_| "This combination can't be used. Another program may have it already.".into())
}
#[derive(serde::Deserialize)]
struct Item {
    id: String,
    text: String,
}
#[tauri::command]
async fn tray_set(app: AppHandle, st: State<'_, Shell>, items: Vec<Item>) -> Res<()> {
    st.may(&app, "tray").await?;
    if items.len() > 12 {
        return Err("At most 12 lines.".into());
    }
    let go = || -> tauri::Result<()> {
        let mut m = MenuBuilder::new(&app);
        for i in &items {
            m = m.item(&MenuItemBuilder::with_id(format!("app:{}", i.id), i.text.chars().take(60).collect::<String>()).build(&app)?);
        }
        let menu = m.separator().text("shell:open", format!("Open {}", st.file.name)).text("shell:quit", "Quit").build()?;
        if let Some(t) = app.tray_by_id("main") {
            return t.set_menu(Some(menu));
        }
        let mut b = TrayIconBuilder::with_id("main").menu(&menu).tooltip(&st.file.name).on_menu_event(|app, e| match e.id().as_ref() {
            "shell:quit" => app.exit(0),
            "shell:open" => front(app),
            id => {
                if let Some(i) = id.strip_prefix("app:") {
                    let _ = app.emit("tray", i);
                }
            }
        });
        if let Some(i) = app.default_window_icon() {
            b = b.icon(i.clone());
        }
        b.build(&app).map(|_| ())
    };
    go().map_err(|e| e.to_string())
}
#[tauri::command]
async fn autostart_set(app: AppHandle, st: State<'_, Shell>, yes: bool) -> Res<()> {
    if yes {
        st.may(&app, "autostart").await?;
    } else if !st.file.permissions.iter().any(|p| p == "autostart") {
        return Err("not_listed: autostart".into());
    }
    autostart::set(&st.file.id, &st.file.name, &std::env::current_exe().map_err(|e| e.to_string())?, yes)
}
fn picked(st: &Shell, p: PathBuf) -> Picked {
    let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let size = p.metadata().map(|m| if m.is_file() { m.len() } else { 0 }).unwrap_or(0);
    Picked { handle: st.pick(p), name, size }
}
#[tauri::command]
async fn file_open(app: AppHandle, st: State<'_, Shell>) -> Res<Option<Picked>> {
    st.may(&app, "files").await?;
    Ok(rfd::AsyncFileDialog::new().pick_file().await.map(|f| picked(&st, f.path().into())))
}
#[tauri::command]
async fn folder_open(app: AppHandle, st: State<'_, Shell>) -> Res<Option<Picked>> {
    st.may(&app, "files").await?;
    Ok(rfd::AsyncFileDialog::new().pick_folder().await.map(|f| picked(&st, f.path().into())))
}
#[tauri::command]
async fn file_save(app: AppHandle, st: State<'_, Shell>, name: String, data: String) -> Res<Option<Picked>> {
    st.may(&app, "files").await?;
    let bytes = from64(&data)?;
    let name = if file_name(&name) { name } else { "file".into() };
    match rfd::AsyncFileDialog::new().set_file_name(name).save_file().await {
        None => Ok(None),
        Some(f) => {
            std::fs::write(f.path(), bytes).map_err(|e| format!("It can't be saved there: {e}"))?;
            Ok(Some(picked(&st, f.path().into())))
        }
    }
}
#[tauri::command]
async fn folder_list(app: AppHandle, st: State<'_, Shell>, handle: usize) -> Res<Vec<serde_json::Value>> {
    st.may(&app, "files").await?;
    let d = std::fs::read_dir(st.at(handle, None)?).map_err(|_| "That is not a folder you picked.".to_string())?;
    Ok(d.flatten()
        .take(5000)
        .filter_map(|e| {
            let m = e.metadata().ok()?;
            Some(serde_json::json!({ "name": e.file_name().to_string_lossy(), "folder": m.is_dir(), "size": m.len() }))
        })
        .collect())
}
#[tauri::command]
async fn file_read(app: AppHandle, st: State<'_, Shell>, handle: usize, name: Option<String>) -> Res<String> {
    st.may(&app, "files").await?;
    let p = st.at(handle, name.as_deref())?;
    if p.metadata().map_err(|_| "That file is not there any more.")?.len() > READ_MAX {
        return Err("This file is too large for the app (64 MB at most).".into());
    }
    std::fs::read(p).map(|b| to64(&b)).map_err(|e| format!("It can't be read: {e}"))
}
#[tauri::command]
async fn file_write(app: AppHandle, st: State<'_, Shell>, handle: usize, name: Option<String>, data: String) -> Res<()> {
    st.may(&app, "files").await?;
    std::fs::write(st.at(handle, name.as_deref())?, from64(&data)?).map_err(|e| format!("It can't be saved: {e}"))
}

const ABC: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
fn to64(b: &[u8]) -> String {
    let mut s = String::with_capacity(b.len().div_ceil(3) * 4);
    for c in b.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        for i in 0..4 {
            s.push(if i <= c.len() { ABC[(n >> (18 - 6 * i)) as usize & 63] as char } else { '=' });
        }
    }
    s
}
fn from64(s: &str) -> Res<Vec<u8>> {
    let mut out = Vec::with_capacity(s.len() / 4 * 3);
    let (mut n, mut bits) = (0u32, 0);
    for c in s.trim_end_matches('=').bytes() {
        let v = ABC.iter().position(|a| *a == c).ok_or("The app sent something unreadable.")? as u32;
        n = n << 6 | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((n >> bits) as u8);
            n &= (1 << bits) - 1;
        }
    }
    Ok(out)
}

fn front(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn fail(text: &str) -> ! {
    eprintln!("{text}");
    rfd::MessageDialog::new().set_level(rfd::MessageLevel::Error).set_title("This app can't start").set_description(text).show();
    std::process::exit(1)
}

fn main() {
    let read = app::root().and_then(|r| {
        let t = std::fs::read_to_string(r.join("app.json")).map_err(|_| "The app's files are missing. Make the app again in Kriya.".to_string())?;
        Ok((r, AppFile::parse(&t)?))
    });
    let (root, file) = match read {
        Ok(x) => x,
        Err(e) => {
            fail(&e)
        }
    };
    // Windows 11 brings it, and nearly every Windows 10 has it. Without it there is no window to say anything in.
    #[cfg(target_os = "windows")]
    if tauri::webview_version().is_err() {
        fail("This app needs Microsoft Edge WebView2, which is missing on this computer. It is free and comes from Microsoft: https://developer.microsoft.com/microsoft-edge/webview2/");
    }
    let web = root.join("web").canonicalize().unwrap_or_else(|_| root.join("web"));
    let mut ctx = tauri::generate_context!();
    // The id decides where the web view and the app keep their data: two apps never share any.
    ctx.config_mut().identifier = file.id.clone();
    ctx.config_mut().product_name = Some(file.name.clone());
    ctx.package_info_mut().name = file.name.clone();
    if let Ok(i) = tauri::image::Image::from_path(root.join("icon.png")) {
        ctx.set_default_window_icon(Some(i));
    }
    let data = match data_dir(&file.id) {
        Some(d) => d,
        None => fail("There is no folder for this app's data on this computer."),
    };
    ctx.set_assets(Box::new(app::Folder { web, recordings: data.join("recordings") }));

    let r = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| front(app)))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![
            about, ask, record_start, record_stop, record_level, record_list, record_remove, notify, shortcut_set, tray_set, autostart_set, file_open, folder_open, file_save,
            folder_list, file_read, file_write
        ])
        .setup(move |app| {
            std::fs::create_dir_all(&data)?;
            let agreed = std::fs::read_to_string(data.join("agreed.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
            app.manage(Shell { file: file.clone(), data: data.clone(), agreed: Mutex::new(agreed), asking: Default::default(), recording: Mutex::new(None), picked: Mutex::new(vec![]) });
            let mut w = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title(&file.name)
                .inner_size(file.window.width, file.window.height)
                .min_inner_size(320.0, 240.0)
                .data_directory(data.join("web"))
                .initialization_script_for_all_frames(include_str!("page.js"))
                // Only the app's own pages, in this window.
                .on_navigation(|u| u.scheme() == "tauri" || (matches!(u.scheme(), "http" | "https") && u.host_str() == Some("tauri.localhost")))
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .on_download(|_, _| false);
            if let Some(i) = app.default_window_icon() {
                w = w.icon(i.clone())?;
            }
            w.build()?;
            Ok(())
        })
        .on_window_event(|w, e| {
            // With an icon in the bar the app goes on when its window is closed; "Quit" there ends it.
            if let WindowEvent::CloseRequested { api, .. } = e {
                if w.app_handle().tray_by_id("main").is_some() {
                    api.prevent_close();
                    let _ = w.hide();
                }
            }
        })
        .build(ctx);
    match r {
        Err(e) => fail(&format!("The app could not start: {e}")),
        Ok(app) => app.run(|_app, _e| {
            // A Mac starts no second program: a click in the Dock, or Kriya's "Open", comes here. Its window may be hidden.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = _e {
                front(_app);
            }
        }),
    }
}

/// The person's own place for app data, with the app's id.
fn data_dir(id: &str) -> Option<PathBuf> {
    let env = |k: &str| std::env::var(k).ok().filter(|s| Path::new(s).is_absolute()).map(PathBuf::from);
    let base = if cfg!(target_os = "macos") {
        env("HOME")?.join("Library/Application Support")
    } else if cfg!(target_os = "windows") {
        env("LOCALAPPDATA")?
    } else {
        env("XDG_DATA_HOME").or_else(|| env("HOME").map(|h| h.join(".local/share")))?
    };
    Some(base.join(id))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn base64_both_ways() {
        for b in [&b""[..], b"a", b"ab", b"abc", b"abcd", &[0, 255, 128, 7, 9]] {
            assert_eq!(from64(&to64(b)).unwrap(), b);
        }
        assert_eq!(to64(b"abcd"), "YWJjZA==");
        assert!(from64("a*b").is_err());
    }
    #[test]
    fn names_of_files() {
        for ok in ["a.txt", "Ä ö.csv", "note (1).md"] {
            assert!(file_name(ok));
        }
        for no in ["", ".", "..", "../a", "a/b", "a\\b", "C:x", "a\0"] {
            assert!(!file_name(no), "{no}");
        }
    }
}
