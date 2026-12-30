# The ready-made program for native apps

One small program per system, compiled once by us. Kriya copies it and puts a person's web files, name, icon and list of
permissions beside it. The finished app runs without Kriya and without a browser.

**State.**

| System | Built | Tried |
|---|---|---|
| Mac, Apple silicon | yes, macOS 15.6.1 | made, signed and checked as files, with the real program. **Never started yet:** the list below is open |
| Mac, Intel | yes, on the same Mac | not at all: its line in `PINS` stays `null` until somebody runs it on an Intel Mac |
| Linux, arm64 | yes | yes, without a screen (`try/linux.mjs`). Not published |
| Windows | no | no |

While a system's line in `PINS` (`server/osshellparts.ts`) is `null`, Kriya does not offer native apps there. A line whose
file is not at its address yet: the card is there, and the download says calmly that the parts are not available yet.

## Mac

Needs: a Mac, Apple's Command Line Tools (`xcode-select --install`), Rust (https://rustup.rs), Node 24, this repository.
People who only make apps with Kriya need none of these.

1. `native-shell/build-mac.sh` makes `native-shell/out/kriya-app-shell-darwin-arm64` and `-x64` and prints their lines for
   `PINS`. It stops if a file names a folder of this Mac, is for the wrong kind of Mac, needs a library that is not part of
   macOS, or would not start on macOS 11. A second build may have another SHA-256: publish the file the pin was made from.
2. `KRIYA_SHELL_DIST=<folder with the file> node --test test/osnewapp-mac.test.ts` makes apps from it with the Mac's own
   signing, and starts nothing.
3. `node native-shell/try/pack-sample.mjs native-shell/out/kriya-app-shell-darwin-arm64` puts "Voice notes" into the
   person's own Applications folder and prints where. Open it with a double click.
4. Go through the list below. The computer's sound needs macOS 14.6 or newer; on an older one the app says so.

**Signing without Apple's tools.** Kriya signs a finished app with `/usr/bin/codesign`, which is part of macOS. Does it need the
Command Line Tools (`codesign_allocate`)? On macOS 15.6.1: no. With Xcode, `/Library/Developer` and `codesign_allocate`
hidden and every start of another program forbidden (`sandbox-exec`), it signs and checks a whole app all the same. Not
tried: macOS 11 to 14, and a Mac that never had these tools. If it does fail there, the app is not made and Kriya says
that the Command Line Tools are missing.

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
| Close the window while the app has an icon in the menu bar, then click it in the Dock (Mac) | The window comes back |
| Make it again with `pack-sample.mjs`, open it | It opens. Mac: note whether the system asks for the microphone again |
| Turn off the network | Everything works as before |
| Change one file in the finished Mac app, then `codesign --verify --strict` | It is refused |
| Make a second app with another name, open both | Two programs, each with its own data |
| Page tests: the page in `try/linux.mjs` (`PAGE`, `code`) in place of the sample's | Nothing reaches the counting server: fetch, script, picture, style, frame, new window, leaving the page |

## Linux

`cargo build --release --locked` with GTK 3, WebKitGTK 4.1 and ALSA development packages. Then
`node native-shell/try/linux.mjs <shell>` (needs Xvfb, xdotool, dbus-daemon) tries it without a screen. There is no recording of the computer's sound on Linux.

## Publishing (only after an explicit yes)

Upload the file the pin names to the address in `PARTS_URL` + version, and beside it the notices of its crates:
`node native-shell/notices.mjs aarch64-apple-darwin <file>` (needs `cargo install cargo-license`). It stops at a crate that is
GPL only; today there is none, and five are MPL-2.0, used unchanged. A new build is a new `SHELL_VERSION`: files at an
address never change.
