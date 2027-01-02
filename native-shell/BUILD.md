# The ready-made program for native apps

One small program per system, compiled once by us. Kriya copies it and puts a person's web files, name, icon and list of
permissions beside it. The finished app runs without Kriya and without a browser.

**State.**

| System | Built | Tried |
|---|---|---|
| Mac, Apple silicon | yes, macOS 15.6.1 | made, signed and checked as files, with the real program. **Never started yet:** the list below is open |
| Mac, Intel | yes, on the same Mac | not at all: its line in `PINS` stays `null` until somebody runs it on an Intel Mac |
| Linux, x64 | yes, in the Ubuntu 22.04 container | yes, on an invisible screen, on Ubuntu 22.04 and 26.04: `try/linux.mjs`, `try/more.mjs`, and made, changed and removed by Kriya (`test/osnewapp-linux.test.ts`) |
| Linux, arm64 | yes, in the same container on an arm64 computer | yes, on an invisible screen, on Ubuntu 22.04: the same three |
| Windows, x64 and arm64 | yes, by the workflow on GitHub's own Windows computers | yes, there (`try/windows.mjs`): the Start menu entry, also for a name with other letters, the window, the page, permissions kept, changed, removed. In the arm64 pictures Windows' own first-start page covers the app: its window was found, but nobody has seen it |

Not tried anywhere: a person's own Windows PC, recording sound, a notification that somebody saw, what SmartScreen says, a real
Linux screen.

Every system but the Intel Mac has its line in `PINS`. While a system's line in `PINS` (`server/osshellparts.ts`) is `null`, Kriya does not offer native apps there. A line whose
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

On GitHub (this is how the published files were made): Actions → **Native app shell (Windows)** → Run workflow (`.github/workflows/native-shell-windows.yml`). It builds x64
and arm64 and keeps the files with their SHA-256. On fresh computers it then runs `try/windows.mjs`: "Voice notes" is made with
Kriya's own code, started, its window and page looked for, its questions answered, changed while it is open and after, removed.
Look at its pictures too. It was never tried on a person's own PC: the list below is open there.

On a PC. Needs: Windows 10 or 11, the Microsoft C++ Build Tools ("Desktop development with C++", with the ARM64 tools for the
second build), Rust, Node 24, this repository.

1. `powershell -ExecutionPolicy Bypass -File native-shell\build-windows.ps1` makes `native-shell\out\kriya-app-shell-win32-x64.exe`
   and `-arm64.exe` and prints their lines for `PINS`. It stops if a file names a folder of this PC, is for the wrong processor, or
   needs a C++ runtime that not every Windows has.
2. `node native-shell\try\windows.mjs native-shell\out\kriya-app-shell-win32-x64.exe shots` tries it. Windows open and close.
3. `node native-shell\try\pack-sample.mjs native-shell\out\kriya-app-shell-win32-x64.exe` makes "Voice notes" and its
   Start menu entry. Open it from the Start menu.
4. Go through the list below. Then once more on a new Windows without any of these tools. Copy a made app to another PC by
   download or mail, and look at what SmartScreen says: the apps are not signed.

An app without WebView2 (Windows 10 may lack it) says so and ends; Kriya says it before it makes an app.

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

Needs: Docker, Node 24, and `npm ci` in this repository for the tries. x64 on an x64 computer, arm64 on an arm64 one.

`native-shell/build-linux.sh --try` builds in a container with Ubuntu 22.04, so that the program also starts on that and anything
newer, and prints the line for `PINS`. It stops if the file names a folder, needs a newer glibc than 2.35, or a library Kriya
does not look for. Then `try/linux.mjs` and `try/more.mjs` try it in the container without a screen, and
`test/osnewapp-linux.test.ts` goes the whole way through Kriya.

To try it on the computer itself (needs Xvfb, xdotool, dbus-daemon): `node native-shell/try/linux.mjs <shell>`, and
`KRIYA_SHELL_DIST=<folder with the file> node --test test/osnewapp-linux.test.ts`.

People need WebKitGTK 4.1, GTK 3 and ALSA; most desktops have them. Kriya looks for them before it makes an app
(`server/osshellneeds.ts`) and names the package. The icon in the bar also needs libayatana-appindicator3: without it the app works
and says so. What the computer plays can't be recorded on Linux.

## Publishing (only after an explicit yes)

Upload the file the pin names to the address in `PARTS_URL` + version, and beside it the notices of its crates:
`node native-shell/notices.mjs aarch64-apple-darwin <file>` (needs `cargo install cargo-license` and `cargo fetch --locked` in
`native-shell/`; the first word is the system: `x86_64-unknown-linux-gnu`, `aarch64-unknown-linux-gnu`, `x86_64-pc-windows-msvc`,
`aarch64-pc-windows-msvc`). It stops at a crate that is GPL only; today there is none, and five are MPL-2.0, used unchanged. A new build is a new `SHELL_VERSION`: files at an
address never change.
