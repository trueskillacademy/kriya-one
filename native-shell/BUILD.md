# The ready-made program for native apps

One small program per system, compiled once by us. Kriya copies it and puts a person's web files, name, icon and list of
permissions beside it. The finished app runs without Kriya and without a browser.

**State: compiled and tried on Linux (arm64) only. The Mac and Windows builds have never been made or run.** Until all
steps below are done for a system, its line in `PINS` (`server/osshellparts.ts`) stays `null` and Kriya says "not available yet".

## Mac

Needs: a Mac, Apple's Command Line Tools (`xcode-select --install`), Rust (https://rustup.rs), Node 24, this repository.

1. **First, on a Mac WITHOUT the Command Line Tools** (a new user's Mac): does Apple's `codesign` work there? Copy any
   compiled shell to it, run step 3 there. If it says `codesign_allocate` is missing, stop: Kriya then has to sign in another way.
2. `native-shell/build-mac.sh` makes `native-shell/out/kriya-app-shell-darwin-arm64` and `-x64` and prints their lines for `PINS`.
3. `node native-shell/try/pack-sample.mjs native-shell/out/kriya-app-shell-darwin-arm64` puts "Voice notes" into the
   person's own Applications folder and prints where. Open it with a double click.
4. Go through the list below. The computer's sound needs macOS 14.6 or newer; on an older one the app must say so.

## Windows

Needs: Windows 10 or 11, the Microsoft C++ Build Tools ("Desktop development with C++", with the ARM64 tools for the
second build), Rust, Node 24, this repository.

1. `powershell -ExecutionPolicy Bypass -File native-shell\build-windows.ps1` makes `native-shell\out\kriya-app-shell-win32-x64.exe`
   and `-arm64.exe` and prints their lines for `PINS`.
2. `node native-shell\try\pack-sample.mjs native-shell\out\kriya-app-shell-win32-x64.exe` makes "Voice notes" and its
   Start menu entry. Open it from the Start menu.
3. Go through the list below. Then once more on a new Windows without any of these tools, and look at what SmartScreen says.

## The list, on each system

| Do | Must happen |
|---|---|
| Open it | Its own name and icon in the window, the Dock or taskbar, and the task list |
| Record "My voice", answer No | Plain words, nothing recorded, no recording file |
| Open again, record "My voice", answer Yes | The system's own question (Mac) names Voice notes. Speak: the loudness moves, the file plays |
| Play music, record "The computer's sound" only | The file has the music, not the room |
| Record both | Two files, both with sound, equally long |
| Ctrl+Alt+R from another program; the entry in the tray or menu bar | Recording starts and stops |
| Stop a recording | A notification with the app's name |
| Close and open again | The recordings are there; it does not ask again |
| Make it again with `pack-sample.mjs`, open it | It opens. Mac: note whether the system asks for the microphone again |
| Turn off the network | Everything works as before |
| Change one file in the finished Mac app, then `codesign --verify --strict` | It is refused |
| Make a second app with another name, open both | Two programs, each with its own data |
| Page tests: the page in `try/linux.mjs` (`PAGE`, `code`) in place of the sample's | Nothing reaches the counting server: fetch, script, picture, style, frame, new window, leaving the page |

## Linux

`cargo build --release --locked` with GTK 3, WebKitGTK 4.1 and ALSA development packages. Then
`node native-shell/try/linux.mjs <shell>` (needs Xvfb, xdotool, dbus-daemon) tries it without a screen. There is no recording of the computer's sound on Linux.

## Publishing (only after an explicit yes)

Upload the files of `out/` to the address in `PARTS_URL` + version, put the printed lines into `PINS`, and add
the notices of the crates (`cargo about` or `cargo license`; licences are MIT, Apache-2.0, BSD, ISC, Zlib, Unicode-3.0, MPL-2.0 and
similar, no GPL). A new build is a new `SHELL_VERSION`: files at an address never change.
