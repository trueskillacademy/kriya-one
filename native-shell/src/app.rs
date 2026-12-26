//! Which app this copy of the program is: `app.json` and the web files beside it. Read at every start, checked again here
//! (Kriya checked it when it made the app; the files may have been changed since).

use serde::Deserialize;
use std::{
    borrow::Cow,
    collections::HashMap,
    path::{Component, Path, PathBuf},
};
use tauri::{
    utils::assets::{AssetKey, AssetsIter, CspHash},
    Assets, Runtime,
};

/// Everything an app can be given. A name that is not here is refused at the start.
pub const KNOWN: [&str; 7] = ["microphone", "computer-sound", "shortcut", "tray", "autostart", "files", "notifications"];

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AppFile {
    pub format: u32,
    pub id: String,
    pub name: String,
    pub version: String,
    pub permissions: Vec<String>,
    /// Why the app wants each: shown in the question.
    #[serde(default)]
    pub why: HashMap<String, String>,
    #[serde(default)]
    pub window: Window,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Window {
    pub width: f64,
    pub height: f64,
}
impl Default for Window {
    fn default() -> Self {
        Window { width: 1000.0, height: 700.0 }
    }
}

fn plain(s: &str, max: usize) -> bool {
    !s.trim().is_empty() && s.chars().count() <= max && !s.chars().any(|c| c.is_control() || ('\u{202a}'..='\u{202e}').contains(&c) || ('\u{2066}'..='\u{2069}').contains(&c))
}

/// `one.kriya.app.<name>`: lower-case letters, digits and dashes in the last part.
fn good_id(id: &str) -> bool {
    match id.strip_prefix("one.kriya.app.") {
        Some(r) => r.len() <= 60 && r.starts_with(|c: char| c.is_ascii_lowercase()) && r.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') && !r.ends_with('-'),
        None => false,
    }
}

impl AppFile {
    pub fn parse(text: &str) -> Result<AppFile, String> {
        let a: AppFile = serde_json::from_str(text).map_err(|e| format!("app.json can't be read: {e}"))?;
        if a.format != 1 {
            return Err("app.json is for another version of this program".into());
        }
        if !good_id(&a.id) {
            return Err("app.json has no proper id".into());
        }
        if !plain(&a.name, 40) || !plain(&a.version, 20) {
            return Err("app.json has no proper name or version".into());
        }
        for (i, p) in a.permissions.iter().enumerate() {
            if !KNOWN.contains(&p.as_str()) || a.permissions[..i].contains(p) {
                return Err(format!("app.json asks for something this program does not have: {}", p.chars().take(40).collect::<String>()));
            }
        }
        if a.why.iter().any(|(k, v)| !a.permissions.contains(k) || !plain(v, 160)) {
            return Err("app.json gives a reason that can't be shown".into());
        }
        if !(320.0..=4000.0).contains(&a.window.width) || !(240.0..=3000.0).contains(&a.window.height) {
            return Err("app.json has no proper window size".into());
        }
        Ok(a)
    }
}

/// Where the app's files are: Contents/Resources/app in a Mac bundle, the folder `app` beside the program elsewhere.
pub fn root() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().and_then(|p| p.canonicalize()).map_err(|e| e.to_string())?;
    let dir = exe.parent().ok_or("no folder")?;
    let app = if cfg!(target_os = "macos") { dir.join("../Resources/app") } else { dir.join("app") };
    app.canonicalize().map_err(|_| "The app's files are missing. Make the app again in Kriya.".to_string())
}

/// A file inside `root`, never above it and never through a link that leaves it.
pub fn inside(root: &Path, rel: &str) -> Option<PathBuf> {
    let rel = Path::new(rel.trim_start_matches('/'));
    if rel.components().any(|c| !matches!(c, Component::Normal(_))) {
        return None;
    }
    let p = root.join(rel).canonicalize().ok()?;
    (p.starts_with(root) && p.is_file()).then_some(p)
}

/// The page's files, from the folder beside the program. Recordings the app made are under `_recordings/`.
pub struct Folder {
    pub web: PathBuf,
    pub recordings: PathBuf,
}
impl<R: Runtime> Assets<R> for Folder {
    fn get(&self, key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        let k = key.as_ref();
        let k = k.trim_start_matches('/');
        let file = match k.strip_prefix("_recordings/") {
            Some(r) => inside(&self.recordings.canonicalize().ok()?, r)?,
            None => inside(&self.web, k)?,
        };
        std::fs::read(file).ok().map(Cow::Owned)
    }
    fn iter(&self) -> Box<AssetsIter<'_>> {
        Box::new(std::iter::empty())
    }
    fn csp_hashes(&self, _: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        Box::new(std::iter::empty())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn file(id: &str, name: &str, perms: &str) -> String {
        format!(r#"{{"format":1,"id":"{id}","name":"{name}","version":"1.0.0","permissions":{perms}}}"#)
    }
    #[test]
    fn a_good_one() {
        let a = AppFile::parse(&file("one.kriya.app.voice-notes", "Voice notes", r#"["microphone","files"]"#)).unwrap();
        assert_eq!(a.permissions.len(), 2);
        assert_eq!(a.window.width, 1000.0);
    }
    #[test]
    fn refused() {
        for (id, name, perms) in [
            ("one.kriya.app.x", "X", r#"["camera"]"#),
            ("one.kriya.app.x", "X", r#"["files","files"]"#),
            ("one.kriya.app.../x", "X", "[]"),
            ("one.kriya.app.X", "X", "[]"),
            ("com.apple.finder", "X", "[]"),
            ("one.kriya.app.x", "", "[]"),
            ("one.kriya.app.x", "a\\u202Egpj", "[]"),
        ] {
            assert!(AppFile::parse(&file(id, name, perms)).is_err(), "{id} {name} {perms}");
        }
        assert!(AppFile::parse(r#"{"format":1,"id":"one.kriya.app.x","name":"X","version":"1","permissions":[],"shell":true}"#).is_err());
        assert!(AppFile::parse(r#"{"format":1,"id":"one.kriya.app.x","name":"X","version":"1","permissions":[],"why":{"files":"x"}}"#).is_err());
    }
    #[test]
    fn stays_inside() {
        let d = std::env::temp_dir().join(format!("kriya-shell-{}", std::process::id()));
        std::fs::create_dir_all(d.join("web/sub")).unwrap();
        std::fs::write(d.join("web/sub/a.js"), "1").unwrap();
        std::fs::write(d.join("secret"), "1").unwrap();
        let web = d.join("web").canonicalize().unwrap();
        assert!(inside(&web, "/sub/a.js").is_some());
        assert!(inside(&web, "../secret").is_none());
        assert!(inside(&web, "sub/../../secret").is_none());
        assert!(inside(&web, "sub").is_none());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(d.join("secret"), d.join("web/link")).unwrap();
            assert!(inside(&web, "link").is_none());
        }
        std::fs::remove_dir_all(d).unwrap();
    }
}
