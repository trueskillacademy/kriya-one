//! Recording: the microphone and what the computer plays, each into a WAV file of its own (two clocks never have to agree).
//! The computer's sound: Core Audio taps on a Mac (macOS 14.6 or later), WASAPI loopback on Windows: both by opening the
//! speaker as an input. On Linux there is none.

use cpal::{
    traits::{DeviceTrait, HostTrait, StreamTrait},
    FromSample, Sample, SampleFormat, SizedSample, StreamConfig,
};
use std::{
    fs::File,
    io::{BufWriter, Seek, SeekFrom, Write},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU32, Ordering},
        mpsc, Arc, Mutex,
    },
};

/// Core Audio's taps, from macOS 14.6 on ("14.6.1", as the system says it).
#[cfg(any(target_os = "macos", test))]
fn new_enough(version: &str) -> bool {
    let mut n = version.split('.').map(|x| x.parse::<u32>().unwrap_or(0));
    (n.next().unwrap_or(0), n.next().unwrap_or(0)) >= (14, 6)
}
#[cfg(target_os = "macos")]
fn mac_version() -> String {
    extern "C" {
        fn sysctlbyname(name: *const std::ffi::c_char, old: *mut u8, len: *mut usize, new: *const u8, new_len: usize) -> i32;
    }
    let mut b = [0u8; 32];
    let mut n = b.len();
    // SAFETY: the system writes at most `n` bytes into `b` and says in `n` how many.
    let r = unsafe { sysctlbyname(c"kern.osproductversion".as_ptr(), b.as_mut_ptr(), &mut n, std::ptr::null(), 0) };
    if r != 0 { String::new() } else { String::from_utf8_lossy(&b[..n.min(b.len())]).trim_end_matches('\0').to_string() }
}
/// Why the computer's sound can't be recorded here; None: it can.
pub fn no_computer_sound() -> Option<&'static str> {
    #[cfg(target_os = "macos")]
    return if new_enough(&mac_version()) { None } else { Some("Recording what this computer plays needs macOS 14.6 or newer.") };
    #[cfg(target_os = "windows")]
    return None;
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    Some("The computer's sound can't be recorded on this system.")
}
/// About three hours of stereo at 48 kHz: a WAV file can't grow past 4 GB, and a forgotten recording must end.
const MAX_BYTES: u32 = 2_000_000_000;

struct Wav {
    f: BufWriter<File>,
    bytes: u32,
    rate: u32,
}
impl Wav {
    fn new(path: &PathBuf, channels: u16, rate: u32) -> std::io::Result<Wav> {
        let mut f = BufWriter::new(File::create(path)?);
        let align = channels * 2;
        f.write_all(b"RIFF\0\0\0\0WAVEfmt ")?;
        f.write_all(&16u32.to_le_bytes())?;
        f.write_all(&1u16.to_le_bytes())?;
        f.write_all(&channels.to_le_bytes())?;
        f.write_all(&rate.to_le_bytes())?;
        f.write_all(&(rate * align as u32).to_le_bytes())?;
        f.write_all(&align.to_le_bytes())?;
        f.write_all(&16u16.to_le_bytes())?;
        f.write_all(b"data\0\0\0\0")?;
        Ok(Wav { f, bytes: 0, rate: rate * align as u32 })
    }
    fn close(mut self) -> std::io::Result<f32> {
        self.f.seek(SeekFrom::Start(4))?;
        self.f.write_all(&(36 + self.bytes).to_le_bytes())?;
        self.f.seek(SeekFrom::Start(40))?;
        self.f.write_all(&self.bytes.to_le_bytes())?;
        self.f.flush()?;
        Ok(self.bytes as f32 / self.rate as f32)
    }
}

#[derive(serde::Serialize)]
pub struct Track {
    pub kind: &'static str,
    pub file: String,
    pub seconds: f32,
    /// Nothing but silence came: on a Mac that is also what a refused permission looks like.
    pub silent: bool,
}

/// One running recording. The streams live on a thread of their own (they can't be sent between threads).
pub struct Recording {
    stop: mpsc::Sender<()>,
    done: mpsc::Receiver<Result<Vec<Track>, String>>,
    /// The loudest sample since it was last asked for, 0 to 1.
    pub level: Arc<AtomicU32>,
    pub broken: Arc<AtomicBool>,
}

fn write<T: SizedSample>(data: &[T], wav: &Mutex<Option<Wav>>, level: &AtomicU32, heard: &AtomicBool)
where
    i16: FromSample<T>,
{
    let mut peak = 0i32;
    if let Some(w) = wav.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        for s in data {
            let v = i16::from_sample(*s);
            peak = peak.max((v as i32).abs());
            if w.bytes < MAX_BYTES && w.f.write_all(&v.to_le_bytes()).is_ok() {
                w.bytes += 2;
            }
        }
    }
    if peak > 0 {
        heard.store(true, Ordering::Relaxed);
    }
    level.fetch_max((peak as f32 / 32768.0).to_bits(), Ordering::Relaxed);
}

struct Open {
    stream: cpal::Stream,
    wav: Arc<Mutex<Option<Wav>>>,
    kind: &'static str,
    file: String,
    heard: Arc<AtomicBool>,
}

fn open(kind: &'static str, dir: &PathBuf, id: &str, level: &Arc<AtomicU32>, broken: &Arc<AtomicBool>) -> Result<Open, String> {
    let host = cpal::default_host();
    let mic = kind == "microphone";
    let none = if mic { "No microphone was found." } else { "No speaker was found, so there is no sound to record." };
    let dev = if mic { host.default_input_device() } else { host.default_output_device() }.ok_or(none)?;
    let cfg = if mic { dev.default_input_config() } else { dev.default_output_config() }.map_err(|e| format!("{none} ({e})"))?;
    let format = cfg.sample_format();
    let sc: StreamConfig = cfg.into();
    let file = format!("{id}-{kind}.wav");
    let wav = Arc::new(Mutex::new(Some(Wav::new(&dir.join(&file), sc.channels, sc.sample_rate).map_err(|e| format!("The recording can't be saved: {e}"))?)));
    let heard = Arc::new(AtomicBool::new(false));
    macro_rules! build {
        ($t:ty) => {{
            let (w, l, h, b) = (wav.clone(), level.clone(), heard.clone(), broken.clone());
            dev.build_input_stream(sc, move |d: &[$t], _: &cpal::InputCallbackInfo| write(d, &w, &l, &h), move |_| b.store(true, Ordering::Relaxed), None)
        }};
    }
    let stream = match format {
        SampleFormat::F32 => build!(f32),
        SampleFormat::I16 => build!(i16),
        SampleFormat::I32 => build!(i32),
        SampleFormat::U8 => build!(u8),
        other => return Err(format!("This sound device speaks a form ({other}) that can't be recorded.")),
    }
    .map_err(|e| format!("Recording did not start: {e}"))?;
    stream.play().map_err(|e| format!("Recording did not start: {e}"))?;
    Ok(Open { stream, wav, kind, file, heard })
}

impl Recording {
    pub fn start(dir: PathBuf, id: String, microphone: bool, computer: bool) -> Result<Recording, String> {
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let level = Arc::new(AtomicU32::new(0));
        let broken = Arc::new(AtomicBool::new(false));
        let (stop, stopped) = mpsc::channel::<()>();
        let (tell, done) = mpsc::channel();
        let (ready, began) = mpsc::channel();
        let (l, b) = (level.clone(), broken.clone());
        std::thread::spawn(move || {
            let mut on: Vec<Open> = vec![];
            for kind in [microphone.then_some("microphone"), computer.then_some("computer")].into_iter().flatten() {
                match open(kind, &dir, &id, &l, &b) {
                    Ok(o) => on.push(o),
                    Err(e) => {
                        for o in on {
                            drop(o.stream);
                            let _ = std::fs::remove_file(dir.join(o.file));
                        }
                        let _ = ready.send(Err(e));
                        return;
                    }
                }
            }
            let _ = ready.send(Ok(()));
            let _ = stopped.recv();
            let mut out = vec![];
            for o in on {
                drop(o.stream);
                let w = o.wav.lock().unwrap_or_else(|e| e.into_inner()).take();
                match w.map(Wav::close) {
                    Some(Ok(seconds)) => out.push(Track { kind: o.kind, file: o.file, seconds, silent: !o.heard.load(Ordering::Relaxed) }),
                    _ => {
                        let _ = tell.send(Err("The recording can't be saved.".into()));
                        return;
                    }
                }
            }
            let _ = tell.send(Ok(out));
        });
        began.recv().map_err(|_| "Recording did not start.".to_string())??;
        Ok(Recording { stop, done, level, broken })
    }
    pub fn stop(self) -> Result<Vec<Track>, String> {
        let _ = self.stop.send(());
        self.done.recv().map_err(|_| "The recording broke off.".to_string())?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn the_computers_sound_needs_a_new_enough_mac() {
        for v in ["14.6", "14.6.1", "14.10", "15.0", "15.6.1", "26.2"] {
            assert!(new_enough(v), "{v}");
        }
        for v in ["11.0", "13.7.8", "14.0", "14.5", "14", "", "x.9"] {
            assert!(!new_enough(v), "{v}");
        }
    }
    #[cfg(target_os = "macos")]
    #[test]
    fn this_macs_version_can_be_read() {
        let v = mac_version();
        assert!(v.split('.').next().unwrap().parse::<u32>().unwrap() >= 11, "{v}");
        assert_eq!(no_computer_sound().is_none(), new_enough(&v));
    }
    #[test]
    fn a_wav_file_other_programs_can_read() {
        let p = std::env::temp_dir().join(format!("kriya-shell-{}.wav", std::process::id()));
        let wav = Mutex::new(Some(Wav::new(&p, 1, 8000).unwrap()));
        let (level, heard) = (AtomicU32::new(0), AtomicBool::new(false));
        write(&[0.0f32; 4000], &wav, &level, &heard);
        assert!(!heard.load(Ordering::Relaxed), "silence is noticed");
        write(&[0.5f32; 4000], &wav, &level, &heard);
        assert!(heard.load(Ordering::Relaxed));
        assert!((f32::from_bits(level.load(Ordering::Relaxed)) - 0.5).abs() < 0.01);
        assert_eq!(wav.lock().unwrap().take().unwrap().close().unwrap(), 1.0);
        let b = std::fs::read(&p).unwrap();
        assert_eq!(b.len(), 44 + 16000);
        assert_eq!(u32::from_le_bytes(b[40..44].try_into().unwrap()), 16000);
        assert_eq!(u32::from_le_bytes(b[4..8].try_into().unwrap()), 16036);
        std::fs::remove_file(p).unwrap();
    }
}
