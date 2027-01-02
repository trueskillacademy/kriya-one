# What's new in Kriya One

The short, plain-words version of [CHANGELOG.md](../CHANGELOG.md): per version, what you can now do, grouped as
Voice, Workers & engines, Browser & devices, Security and Install. It is the one source for the website's
[Releases page](https://getkriya.in/releases/), the README's "What's new" section, the top of each GitHub Release
and the notes in the release manifest, `latest.json`, that Settings → Updates shows (docs/RELEASING.md, "Release
notes").

Format (read by `scripts/release-notes.mjs` and the portal's build): `## X.Y.Z (YYYY-MM-DD)` as in CHANGELOG.md, then
one `> ` line (the summary: at most 300 characters, used in `latest.json` and on the home page), then `### Group`
headings from the five above (only those that apply) with one-line bullets. No issue ids, no internal names, no
hostnames. Only what shipped: no roadmap and no planned items (`scripts/release-notes.mjs --check` refuses them).

## 0.5.16 (2027-01-02)

> Add to a request while Kriya works: one reply covers it all. On Windows, the chat with Claude Code works now. Add New App makes native apps on Linux and Windows too, and apps for the Mac you look from. Your phone looks like a phone in the OS view. New: usage widgets, desktop shortcuts.

### Voice

- **Voice on a new Windows PC**: voice may need a free component from Microsoft, the Visual C++ Redistributable. Kriya now says so first and links to Microsoft's download. Until then voice runs in Kriya's window.

### Workers & engines

- **Claude Code works in the chat on Windows**: up to 0.5.14 it could not run there. Now it does, also on a PC without Git for Windows.
- **Antigravity can be installed on Windows**: Kriya takes Google's own program and checks it first.
- **Add to a request while Kriya works**: what you type or say goes into the running work, in Classic, in the OS view, on the phone and from Telegram. One reply covers all of it, and under each message you see whether it was taken in. Stop ends all of it. With Codex and Antigravity it waits as before.
- **See how much of your plan is used (in the OS view)**: two desktop widgets, Gemini usage and Codex usage, show what is used and when it is new again. Reading the numbers doesn't use your plan.
- **Google Cloud CLI on demand**: Settings → Sign-ins → Google Cloud CLI (Advanced) installs Google's tool and signs you in with a link and a code. Your assistant can look things up; every command that isn't a common read command waits for your approval.

### Browser & devices

- **Native apps on Linux and Windows**: where Kriya runs, Add New App also makes a normal program from web pages, with its own window and menu entry. It works offline and without Kriya. Right-click its icon → Remove app takes it away again.
- **Apps for your MacBook from a Kriya on another computer**: Add New App asks where the app should run. On this MacBook makes a Mac app that works offline and without Kriya. It needs Kriya's Mac program and Kriya Host from this version.
- **The phone looks like a phone (in the OS view on a computer)**: a thin edge with the live picture, and its buttons in a strip beside it. The edge is amber while Kriya uses the phone, with Take over beside it.
- **A shortcut to your app on your computer**: tick Also put a shortcut on my computer when you make an app, or right-click its icon later. Kriya's desktop program asks you first.
- **Changes reach the finished native app, also on a Mac**: ask Kriya to change a native app made from web pages, and the program is made again with the change. Before, the program stayed as it was.
- **Workers on your other computers**: when Kriya restarts, a finished worker is no longer reported as stalled because its computer needs a few seconds to connect again.
- **Clicks at the edge of the screen**: the web browser tool scrolls a link or button that is cut off into view before it clicks. Before, such a click could do nothing or press the wrong button.
- **Small repairs in the OS view**: a message sent while the page loads no longer goes missing, app titles on a phone stay clear of the status bar, and a click on the icon in a title bar opens its menu.

### Security

- **Blocked addresses stay blocked**: a command your assistant runs can no longer reach the local network by writing a blocked address in another way.

### Install

- **The one-line installer on Windows ends**: it never gave the prompt back. It now shows that it is working, and ends when Kriya is installed.
- **A drive that doesn't answer no longer freezes Kriya on Windows**: before, the OS view stayed empty.
- **Updates on Windows after using the web browser**: such an update could fail and leave Kriya unable to start. Fixed.
- **Update and roll back on Windows**: an update works while the PowerShell window of an older installer is still open; it closes that window. The same line repairs an installation that was cut off. Roll back no longer stops half way at a file in use.
- **New app, Firebase settings and "Run as administrator" on Windows**: making an app is no longer refused, the Firebase settings open, and Claude Code can run its commands when Kriya was started as administrator.
- **Networks where IPv6 doesn't work**: commands your assistant runs reach sites over IPv4 there instead of waiting until they fail.
- **Known limits**: most testing was on Linux. On one Windows 11 PC an earlier build was tried: the one-line installer, updates with it, the chat, a worker and the web browser, but not the Update button, the Antigravity sign-in, a microphone or voice after installing Microsoft's component; the newest Windows fixes (update and roll back, New app, Firebase settings) were not tried on a real PC; on a Mac, scripts tested an earlier build. Native apps on Linux and Windows were tried by scripts only, without a real screen on Linux, and recording sound in them has not been tried. Nobody has gone through apps for your MacBook or the desktop shortcuts by hand there yet, and the shortcuts have not been tried on a Windows PC, the phone's new look not with a real phone, and the Google Cloud sign-in not with a real Google account.

## 0.5.14 (2026-12-31)

> Two fixes: Kriya's built-in tools, such as the web browser and file search, connect again in new Claude Code conversations, and they keep working after an update. If you come from 0.5.11, you also get everything new in 0.5.12.

### Workers & engines

- **Built-in tools connect again**: with a current Claude Code, the web browser, file search, file downloader and music player could fail to connect in a new conversation, above all after an update or a new install.
- **New conversations use the updated Kriya (Linux and Mac)**: after an update they could still load parts from the older version's folder, and tools broke once that folder was removed. Open conversations are not ended.

## 0.5.12 (2026-12-30)

> Add New App also makes real Mac apps, and puts your apps on your own computer or phone. The OS view has all of Classic's voice. Settings is shorter, every approval has a plain Deny, and each new conversation starts with less to read.

### Voice

- **Hear it again (in the OS view)**: a reply that Kriya spoke has a small speaker button. Press it to hear it again, press it once more to stop.
- **What Kriya said by itself waits for you (in the OS view)**: for example that a worker finished. "2 updates" stands above the message box: play them, or take them away on all your devices.
- **All of Classic's voice in the OS view**: results, questions and errors are read when they come. Say "approve" or "request changes", or use the clicker. Beeps, TV mode and voice-only mode are behind the gear.
- **The screen stays awake while Kriya works on what you typed**, for up to 10 minutes per request. Settings → Voice → Keep screen awake says whether it works on your device, and if not, why.

### Workers & engines

- **A lighter start**: your assistant starts each new conversation with about a quarter fewer tokens (measured on a fresh test Kriya), so more room is left for your work.
- **See what a worker is doing**: click a worker above the message box for a small preview. Open details opens the full view.
- **Your own tools work in workers**: a worker can now use a tool you added yourself.
- **Reports always arrive**: a finished worker's report comes once, also when Kriya restarts meanwhile, and a worker no longer gets stuck after its conversation was compacted.
- **A limit for the memory index**: when it gets long, your assistant is told what to shorten or archive. Kriya never cuts your memory by itself.

### Browser & devices

- **Native Mac apps**: when Kriya runs on a Mac, Add New App can make a normal Mac program with its own window and Dock icon. Choose Swift, which needs Xcode or Apple's Command Line Tools, or web pages in a Mac window, on Apple silicon.
- **Your apps on your own computer or phone**: right-click an app's icon and choose Put on this computer's desktop, or Put on your home screen. Web apps have to be online first; Kriya desktop apps work while Kriya runs.
- **Several Gmail accounts**: the Gmail tool is now called Mail. Add accounts in Settings → Sign-ins → Email. Every request to send says which account it goes out from.
- **Shorter Settings**: skills, automations, keys, saved logins and vocabulary each have a page of their own with search.
- **Open apps are up to date when you come back**, after your phone slept or the connection was lost. Apps no longer flicker between two views after quick clicks.
- **Recently closed**: the list of canvases has the last 20 closed items. One click opens an item again.
- **Your brand's design**: add a DESIGN.md with your colours, fonts and spacing under Name & logo (Advanced), and pages and slides match it.

### Security

- **A plain Deny**: every approval has a Deny button. You can add a reason, but you don't have to.

### Install

- **Clean up other computers**: Settings → System & diagnostics → Disk (Advanced) shows what finished workers left there. You choose what goes, and it stays in a trash folder for 7 days.
- **Easier installs**: if a company firewall blocks getkriya.in, Kriya One's installers try a second address with the same checks. On a Mac, a failed download is tried once more.
- **Quieter when idle**: tools start when they are first needed, and the page rests when nothing happens.
- **Known limits**: native apps can't be made on Windows or Linux. Nobody has tried this version on a real Windows PC, and what is new for phones was tested only in a browser at phone size.

## 0.5.11 (2026-12-29)

> Kriya now opens in the OS view, in one window. Comment on any app, or change your own apps while you watch. Choose the AI for a new app and speak what it should do. Your own apps can use Kriya's hearing, voice and AI.

### Voice

- **Say what a new app should do**: in Add New App, press Speak and talk as long as you like, with pauses, until you press Stop.
- **An app you installed can use the microphone in the desktop app**: Kriya asks you once for each app. While it listens, a sign at the top names the app and has Stop. Kriya and an app never listen at the same time.

### Workers & engines

- **See what Kriya is doing (in the OS view)**: press "Ready" or "Working" in Kriya's window. You see its last steps and its screen.
- **Choose the AI for a new app**: Add New App shows which AI builds it, and Change offers every AI that is ready. It keeps your choice for later changes.
- **Companion on more engines**: also Codex 0.166.0, and Antigravity 1.6.4 or a later 1.6, both on Linux only. Meetings run on that Antigravity too.
- **Changed: meetings on Codex** now need Codex 0.166.0 on Linux. On a Mac or Windows, use Claude Code or a local model for meetings.
- **Guarded workers on a Mac**: commands that worked are no longer shown as failed, and workers can open pages in a test browser.

### Browser & devices

- **Kriya opens in the OS view, for everyone**, also after an update. Prefer Classic? Press Switch to Classic at the top; Kriya remembers it. In the desktop app both share one window.
- **Comment on any app (in the OS view)**: press the target button in an app's title bar, tap what should change, and write or say it. Kriya gets it all as one message with a screenshot.
- **Live review (in the OS view)**: change an app you made while you watch, in a copy. Press Freeze when you like it; your entries stay, and you can go back.
- **Kriya's chat in full screen (in the OS view)**: press the button with the four corners at the top of Kriya's window.
- **App icons**: let Kriya make one, or right-click an app you made with Add New App and choose Change icon.
- **Your own apps can use Kriya**: make a key in Settings → Sign-ins → Connected apps. An app can listen, speak or have an AI worker that uses only the app's own actions. The sample app Live Captions turns spoken English into Hindi text.

### Install

- **The backup before an update keeps what matters first**: memory, settings, sign-ins, chats and app data. It stops at 1 GB; drafts and other big folders are then left out, and the log names them.
- **Known limits**: Live review doesn't run on Windows, and works only with Claude or a local model. Nobody has tried this version on a real Windows PC yet. The sample app Live Captions does not start if Kriya's folder is reached through a link; use the real folder.

## 0.5.10 (2026-12-28)

> Hands-free sends sooner after your last word. In the OS view, Send and Mute finish what you are saying, the row of workers is back, and Kriya installs as a real app on your phone. Kriya Host updates say the real reason when they stop.

### Voice

- **Hands-free sends sooner**: Kriya waits 1 second after your last word instead of 1.2. Change it in Settings → Voice → Silence before sending, from 0.5 to 3 seconds. A value you saved stays.
- **Hands-free opens in the gear (in the OS view)**: see how far Kriya is with measuring the room's noise, and set the silence right there.
- **Go on talking (in the OS view and Companion)**: what you say while Kriya writes down your last sentence is no longer lost.
- **Send and Mute finish what you are saying (in the OS view)**: press Send while Kriya records and it goes at once, together with what you typed. Mute sends what you said, then turns the microphone off.
- **Throw a recording away (in the OS view)** with the small ✕ beside "Recording", or Esc.
- **The phone's screen stays on while you use the OS view**: change it in Settings → Voice → Keep screen awake.
- **Files go along with what you say (in the OS view)**: on a computer, files in the message box are now sent with your spoken message too.

### Workers & engines

- **The row of workers is back (in the OS view)**: above the message box on a phone, and when Kriya's window is at a side. Press one to open it; on a phone, hold it for details.

### Browser & devices

- **Install Kriya from the OS view**: on a phone it now opens as an app, without the browser's bar, in the view you used last. If you have an icon that shows the bar, remove it and install again.
- **A page Kriya shows comes to the front (in the OS view)**: the Whiteboard opens with it. It waits while you type or talk. Background jobs only show a note.
- **Two quick taps go home (in the OS view)**: on a phone, tap twice on a bar or an empty place to go to the home screen. Your apps stay open.
- **Settings opens faster** when Antigravity is installed but slow to answer.

### Install

- **Kriya Host updates pick the right one**: an update always updates the Kriya Host that is connected, also when a computer has several. If it stops, Settings → Devices → Machines shows the real reason.
- **Joining can't replace another Kriya's connection by mistake**: Kriya Host stops and tells you how to do it on purpose.
- **Known limits**: on Windows and on Macs with an Intel processor this version was built and checked automatically, but nobody has tried it on a real Windows PC or Intel Mac. Kriya Host's new install and update script for Windows was not tried on a real Windows computer. Installing from the OS view and keeping the screen on were not tried on a real phone. If the room gets louder after Kriya measured it, a recording may not end by itself: press Send, then Re-calibrate.

## 0.5.9 (2026-12-27)

> Try the OS view, Kriya as a desktop (Experimental). The Meeting Coach shows cards you decide, Kriya designs 3D parts, a tiny voice is built in, Update now works on Linux, and Companion is here as a Beta. On Linux with 0.5.8, run the installer command once more to get this version.

### Voice

- **Meeting Coach: cards you decide**: three or four cards show what to ask next, terms explained, what to be careful about, or anything you describe. A card can use your context pack, a file or a folder, or ask Kriya. Meetings can use their own AI model (Claude Code, Codex or a local model), and names you hide are hidden in your files too.
- **Meeting Coach: hide from screen sharing**: in the desktop app Kriya asks the system to keep the coach window out of what you share. Windows leaves it out. On macOS 15 and later others may still see it when you share the whole screen: check with a test call, or share only one window or a browser tab. Not possible on Linux.
- **A tiny voice, built in**: Paradee's Heart speaks English at once, offline, on any computer. Nine more small voices download when you choose them. Your default voice does not change.
- **Changing the voice doesn't interrupt you**: a new voice model downloads first while the one before keeps working, and switching or restarting the voice engine no longer breaks what you are saying.

### Workers & engines

- **3D Studio**: say "design me a cable clip for a 22 mm desk edge" and get a 3D model on the canvas with size sliders, physics, estimated loads, build steps, and STL, STEP and 3MF files to download.
- **Kriya makes Office files**: ask for a presentation, a document or a spreadsheet and get a .pptx, .docx or .xlsx file. Kriya checks each file before it gives it to you. They have not been tried in Microsoft Office yet.

### Browser & devices

- **Companion (Beta)**: a small window that listens while it is open and works on your computer. It is in the ⋯ menu and in the tray or menu bar. Say what you want, add to it while it works, or say stop; it answers in short text. To let it use your apps, press Set it up once. It asks before it sends, pays or deletes, and never types passwords. You can switch it off in Settings → Devices → Machines.
- **OS view (Experimental)**: Kriya as a desktop with your apps, widgets and wallpapers, and as a home screen on the phone. Kriya works in the open app while you watch, and one Undo takes back a whole request. New installations choose it at the end of setup. If you have Kriya already, you stay in Classic and can turn it on in Settings → Devices → Machines. Switch at any time: your work and your conversation are the same in both.
- **Your apps stay up to date (in the OS view)**: ask Kriya to add or change something, and the open app shows it at once. Kriya can also set a filter or open an entry in it for you.
- **Several windows at once (in the OS view)**: move them, pull any edge to change the size, put them away and bring them back. Each app opens at a size that suits it, and Kriya remembers yours. The Whiteboard has everything Classic has: tabs, versions, Point & say and Review.
- **Kriya's chat and your voice (in the OS view)**: model, effort, Compact and Clear are right in the window. Attach files, see the steps, and press Stop at any time. Green while Kriya listens, red while it records you, grey when muted. A recording that could not be sent can be sent again.
- **Sheets, Document and Presentation (in the OS view)**: open Excel, Word and PowerPoint files to look at them, and tell Kriya what to change. You see it at once, and it is saved by itself. The files have not been tried in Microsoft Office yet, so keep a copy of important ones.
- **Add New App (in the OS view)**: right-click the desktop (on a phone press +), choose the kind of app, say what it should do, pick a name and an icon. Kriya builds it, the icon shows how far it is, and the app opens from your desktop. Kriya checks that a new app shows changes by itself before you get it.
- **Desktop control is now a part of Companion**: if you had it on, it keeps working. If you had switched it off, Companion asks first.
- **The browser check really starts the browser**: when something is missing on Debian or Ubuntu, Setup shows the command to install it.
- **Known limits in some older apps (in the OS view and on the canvas)**: a change Kriya makes within about a quarter of a second of your own save shows only with the next change, or when you open the app again. Nothing is lost. Letters you type in the instant such an app refreshes can be lost.
- **Known limit in Safari**: in a few older apps, the cursor can leave an empty field when Kriya refreshes the app. Click the field again before you type.

### Install

- **Update now on Linux**: from this version on, the button in Settings → Updates works for installs made with the one-line installer. From 0.5.8, run the installer command once more to get here.
- **Kriya Host updates don't stop half-way**: after sleep or a lost network the update finishes, or the previous version is kept, and Kriya tells you which.

## 0.5.8 (2026-12-22)

> Hands-free hears your first word again, the model menus always show Claude's newest models (Opus 5.6 and Sonnet 5.6 now), and the default model is the newest Opus.

### Voice

- **Hands-free keeps your first word**: a short first word such as "Hey" or "So" is no longer cut off when recordings are compressed (the default).

### Workers & engines

- **Claude's newest models show by themselves**: the model menus list what your Claude Code offers, so Opus 5.6, Sonnet 5.6 and later ones appear without a Kriya update. Codex's own models are in the header's menu and in setup too.
- **The default model is now the newest Opus**: if you never picked a model, or if you picked Opus 5.5 in Settings on 0.5.7 (0.5.7 saved that pick as the default), you move to the newest Opus. To stay on Opus 5.5, pick it under Older models. Other models you picked stay.
- **Joined machines too**: each machine joined with Kriya Host reports the models its own Claude Code offers.
- **Works at once on a new Linux computer**: when Kriya installs Claude Code itself, the assistant now starts on it.

### Install

- **Blocked by IT? Install offline**: on the download page each OS (Mac, Windows, Linux) has an offline installer: save it, the app file and SHA256SUMS with your browser, then run it; it checks the SHA-256 and never connects to the internet.

## 0.5.7 (2026-12-18)

> The Meeting Coach and dictation in any app are built into Kriya One, hands-free voice works in every voice mode, Settings can roll back to the previous version with your data, and the live view plays sound from any page.

### Voice

- **Hands-free in every voice mode**: Kriya sends what you said when you stop talking, with the built-in voice, this browser's voice or speech servers; it measures the room's noise first, you choose the pause, and it doesn't listen while Kriya speaks. Voice-only mode has Hands-free and Tap to talk tabs.
- **Dictation in any app**: in the Kriya One app, press Ctrl+Shift+Space (⌘⇧Space on a Mac), speak, and press it again (or just stop talking, if you turn that on): your words are typed where the cursor is, in any app, and your clipboard comes back. Off until you turn it on in Settings → Voice.
- **The Meeting Coach is built in**: open it from the tray menu or Settings → Meeting Coach. No pairing and no separate app; it uses Kriya's own speech-to-text, hides the names you list, and can ask Kriya a question, shown with its answer.

### Browser & devices

- **Live view sound from any page**: the assistant's browser streams the page's sound on every install, including music players like YouTube Music; sound is still off until you turn it on.
- **Clicker: full-screen chat and canvas**: two new clicker actions; put them on any button with Learn a button.
- **Long folder paths on a Mac**: the assistant's browser starts even when the Kriya folder's path is long.

### Install

- **Roll back to the previous version**: Kriya backs up your memory, skills, settings, automations and chats before every update; Settings → Updates → Roll back puts back the previous version with that data, and a new version that doesn't start is rolled back by itself.
- **Clearer update steps on Linux**: an install made with the one-line installer is told to run it again to update.
- **Stop and uninstall are complete**: they also end a Kriya that restarted itself.
- **Installs where .sh or .ps1 files are blocked**: use the `.txt` copies of the installers from getkriya.in.
- **Blocked by IT? Install offline**: on the download page each OS (Mac, Windows, Linux) has an offline installer: save it, the app file and SHA256SUMS with your browser, then run it; it checks the SHA-256 and never connects to the internet.

### Security

- **git works in the macOS sandbox**: a guarded `git` can read your git config (read-only); your git credentials stay blocked.

## 0.5.6 (2026-12-17)

> Fixes Windows installs and startup when your Windows username contains spaces (such as `C:\Users\First Last`), and fixes fresh-PC PowerShell 5.1 one-line installs.

### Install

- **Windows usernames with spaces work cleanly**: fixed Windows PowerShell 5.1 argument quoting in the native launcher, logon Scheduled Task registration, system tray helper, and Windows `.cmd` CLI wrappers so folders with spaces in your Windows profile path start and run reliably.
- **Fresh-PC Windows one-line installer fix**: guarded missing uninstall registry entries, empty build files, and manifest reads under PowerShell 5.1 strict mode so fresh Windows installs no longer fail before downloading Setup.

## 0.5.5 (2026-12-17)

> Node.js, Python and Git bundled in every installer (using yours when already installed), slim "Shell + image + web" worker toolsets with `kriya-tool`, full-screen Chat and Canvas with clicker scrolling, and a speech language picker.

### Install

- **Node.js, Python and Git bundled in every installer**: macOS, Windows and Linux installers now include checksum-verified Node.js, Python (with `uv`) and portable Git, so coding tasks work out of the box with zero first-start downloads and no 1 GB Apple Command Line Tools prompt.
- **Your tools stay untouched (presence decides)**: if your computer already has a real `node`, `python3` or `git`, Kriya uses yours and never puts its bundled copy on `PATH`; workers keep packages inside project virtual environments and Kriya's own cache so system Python and `~/.npm` stay clean.
- **Programming tools card**: Settings → System → **Programming tools** and Setup show which runtime is active and link official installers for non-bundled toolchains (Swift/Xcode, Java, C/C++ compilers).

### Workers & engines

- **Worker toolset presets (Full, Shell + image + web, Custom…)**: pick a slim shell-first toolset per engine or per worker on Claude Code, Pi and Qwen Code (including joined machines) with automatic model vision detection; applies to workers only while the assistant keeps all its tools.
- **`kriya-tool` shell helper**: slim-toolset workers can call Kriya's relayed tools and report progress or finish straight from the shell, backed by scoped per-worker tokens.
- **Pi context and vision probing**: Pi open-source engines automatically read the model endpoint's context window and vision support.
- **Soft shell-first steering for Codex, Antigravity and OpenCode**: opt-in per-engine tick-box and per-worker option for engines without hard tool restriction, shown separately on the worker card.

### Voice

- **Speech service language picker**: pick a language per speech-to-text and text-to-speech service in Models & services and Setup/Settings → Voice.

### Browser & devices

- **Chat and Canvas full-screen toggles**: expand Chat or Canvas to fill the screen from the toolbar, `⋯` menu, `Esc` or voice phrases, remembered for the browser tab and separate from Review mode (whose shortcut is labelled `R`).
- **Presentation clicker scrolling in full-screen chat**: Left and Right scroll long replies up and down while full-screen chat is on, leaving Up and Down for their usual action.

## 0.5.3 (2026-12-15)

> The assistant's web browser just works: Kriya uses the Chrome, Edge, Brave or Chromium you have, and when there is none it installs its own Chromium once, with progress and a Retry.

### Browser & devices

- **If no browser is found, Kriya installs one**: the assistant's web browser uses the Chrome, Edge, Brave or Chromium on your computer; with none, the install and the upgrade download Kriya's own Chromium once, with a progress line.
- **A clear Setup step for the browser**: Setup and Settings → System say which browser the assistant uses; a failed download shows why and Retry, and never stops the install.
- **Sign-ins kept**: the assistant's browser profile stays on the browser that made it, so the sites you signed in to stay signed in after the upgrade.

## 0.5.2 (2026-12-14)

> Kriya One for Intel Macs (macOS 12+), Kriya brings its own tmux, live download progress with clear reasons when a download fails, a worker strip above the message box, and engines that follow the vendor's latest version.

### Install

- **Intel Mac (macOS 12+)**: a Kriya One app for Intel Macs from macOS 12 Monterey; the installer and the in-app Update pick the right app for your Mac by themselves.
- **Kriya brings its own tmux**: the Mac and Linux apps include tmux, so a Mac without Homebrew runs the assistant as it should; even with no tmux at all, Claude Code no longer quits as it starts.
- **Apple-chip Macs need macOS 13.5 or newer**, and the installer says so before downloading anything.
- **Linux polish**: clearer sandbox steps on Ubuntu, a safer sudo command from an AppImage, Settings → Updates explains the `.deb` and AppImage downloads, and `kriya-host stop` stops a Kriya Host started without systemd.

### Workers & engines

- **Download progress you can follow**: engines, the GitHub and Firebase tools, voice models and VS Code show MB, %, speed and time left; a failed download says why (offline, a company proxy, disk full) with Try again.
- **The worker strip**: your workers at work show above the message box with their engine, state and machine; hover or tap for details. The message box grows as you type.
- **Engines follow the vendor's latest version**: Claude Code, Codex and Antigravity update to the vendor's latest, checked and tested first, and go back to the previous version if the new one doesn't work.
- **A plain message when your Claude plan can't run Claude Code or the model**, with other models and engines to pick instead.
- **Works behind company networks**: Kriya and its engines trust the certificates installed on your computer.
- **Antigravity on a Mac**: use the sign-in already on your Mac, or sign in with Google inside the sandbox.

### Voice

- **On-device voice on Intel Macs**, with a clear fallback to in-browser voice on a computer the voice engine doesn't support.

### Security

- **The guard hides the 0.5 folders of other Kriya One installs on the same computer**, including their VS Code data, from workers.
- **On macOS, Claude Code's commands run inside the guard again.**
- **Host workers keep their Kriya Host's folder to themselves**, and each Kriya Host on a computer has its own tmux server.
- **Allow sudo per machine**: Settings → Machines → Actions, off by default, and it asks before turning on.

## 0.5.1 (2026-12-14)

> Update Kriya One from inside the app, a Linux desktop app (AppImage and .deb), VS Code on the canvas, voice models picked for your computer, and Add machine that works on native installs, Windows included.

### Install

- **Update from inside the app**: Settings → System shows when a newer Kriya One is out, with what changed, and an **Update** button that runs the same checked installer; after an update the assistant moves to the new version by itself, never mid-reply.
- **Kriya One for Linux as a desktop app**: an AppImage for any distribution and a `.deb` for Debian and Ubuntu, x86-64 and Arm, with its own window and menu entry; removing the `.deb` stops its background service cleanly and keeps your data.
- **Your 0.4 services come along**: speech, voice and model servers set up in 0.4 are imported into 0.5 at start or from a backup.
- **Windows restarts reliably**: a frozen Kriya One is really stopped and started again, and stopping it never touches other programs.

### Workers & engines

- **A clear message when no AI engine is ready**, with a link to Settings → Sign-ins, instead of a technical error.
- **Host workers start on Linux computers whose programs are linked from your home folder** (for example `~/.local/bin/node`), also inside the sandbox.

### Browser & devices

- **Add machine works on a native Kriya One, Windows included**: the join command downloads the official Kriya Host and runs it only if its checksum matches the published list.
- **A computer already joined to another Kriya keeps that join**: the new one gets a folder and a background service of its own, and the command says which.
- **VS Code on the canvas** on Mac, Windows and Linux: downloaded and checked the first time you or the assistant open it, and it stops by itself when not in use.

### Voice

- **Voice models that suit your computer**: "Auto" looks at your memory, processor and graphics card, runs a short speed test once, and Settings → Voice says what it picked and why.

### Security

- **Ubuntu 24.04+: the `.deb` does the sandbox step itself**, so the assistant is protected from the first start.
- **Every release is checked as people get it**: installed with the public one-liner, fresh and over the previous version, then Add machine is tried for real.

## 0.5.0 (2026-12-12)

> Kriya One now runs natively on your Mac, Windows PC or Linux computer with no Docker: install or update it in one checked line, sign-in status you can trust, engine switching with a verbose console, and the Linux sandbox set up on Ubuntu 24.04.

### Install

- **Native only, no Docker**: a desktop app on macOS and Windows and a background service on Linux, running on the computer itself; Docker, Colima, Podman and WSL are no longer used.
- **One line to install or update**: `curl -fsSL https://getkriya.in/install-app.sh | bash` (macOS), `irm https://getkriya.in/install-app.ps1 | iex` (Windows), `curl -fsSL https://getkriya.in/install.sh | sh` (Linux). HTTPS from Kriya's release hosts only, checked against the release's `SHA256SUMS` before anything changes; run it again any time.
- **Safe updates over a running Kriya**: a reply in progress is waited for, Kriya restarts on the new version, and if it doesn't answer the previous version comes back by itself; your data is never touched.
- **Plain downloads with their checksums** and the one-time steps past the unsigned-app warning (macOS Open Anyway, Windows Run anyway), also shown by the app the first time.
- **Windows starts reliably**, also on slow PCs, with a clear "Starting Kriya…" note, and at sign-in also when your user folder has a non-English letter (for example `C:\Users\José`).
- **An older Kriya One 0.4 on the same computer is left alone**: the installers and the app say how to move over instead of reusing its folder or port.
- **Known limitations**: no automatic move from the Docker version (0.4.x): remove it, move its folder aside and sign in again; the apps are not yet signed by Apple or Microsoft; the in-app Update button comes in 0.5.1 (run the one line again to update); no VS Code in the native app yet.

### Workers & engines

- **Sign-in status you can trust**: an engine shows as signed in only when an assistant can really use it, checked the way a chat runs; otherwise Settings says why and how to fix it.
- **Switch engines mid-conversation**: Claude Code, Codex and Antigravity hand the conversation over, the console marks the switch and the chat says "Now on …".
- **A verbose console for every engine**: the engine, model and effort, each tool call and its result, and a clear end of every turn.
- **Antigravity on Windows**: it starts in Kriya's sandbox, "Sign in with Google" opens the real sign-in page, and **Use the Antigravity sign-in on this PC** reuses the sign-in you already have, confirmed with a short test reply.
- **Antigravity's tool calls show their real names** in the chat's activity, and a failed one is marked as failed.

### Browser & devices

- **The web browser and Kriya's other tools work with every engine**: Kriya runs its own tools outside the engine's sandbox, which still can't read their data.
- **After an update the web browser runs the new version**: Kriya stops the previous version's browser helper, and your tabs come back.

### Voice

- **Voice on older processors**: without AVX, or after the voice engine crashes twice, voice runs in the window itself and Settings says why.

### Security

- **Linux sandbox on Ubuntu 24.04 and later**: setup and Settings → Protection give the one command that fixes Ubuntu's AppArmor block for Kriya's own copy of bubblewrap only, with **Check again**; Kriya still never runs an assistant unprotected.
- **Release apps can't be turned into a debugger**: Electron's run-as-Node, `NODE_OPTIONS` and `--inspect` switches are fused off and the app refuses `--remote-debugging-port`.

## 0.4.19 (2026-12-10)

> macOS installs now recover automatically from a stale or wedged Colima VM and keep the default Colima VM within half of the Mac's memory, and remote x86-64 release builds attach image release labels automatically.

### Install

- **Automatic macOS Colima VM recovery**: if Colima says it is already running after a hard shutdown while Docker is unresponsive, `install.sh` automatically forces a clean Colima restart and clears any stale socket instead of stopping with an error.
- **Safer default macOS memory sizing**: Kriya One's own Colima setup now keeps the container plus its 2 GB VM overhead within half of your Mac's memory by default (for example, a 6 GB container and 8 GB VM on a 16 GB Mac instead of 10 GB).
- **Reliable x86-64 release image labels**: the remote `linux/amd64` release build script now bundles the licence module needed to compute per-release OCI image labels automatically.

### Security

- **Known security advisories not fixed yet**: the image's own `npm` stays on `tar` 7.5.24 (CVE-2026-140118, CVE-2026-140119, and CVE-2026-140229 to CVE-2026-140252) because npm still requires `tar` 7; it unpacks only checksum-verified registry packages as the non-root assistant user, while VS Code in the browser and `firebase-tools` both use `tar` 8.1.5. `firebase-tools` 15.38.1 also carries four transitive Medium advisories awaiting upstream major updates (`CHANGELOG.md` has the details).

## 0.4.18 (2026-12-10)

> Provision Firebase projects, Firestore, Auth and Hosting from the New App Wizard, let trusted workers preview and deploy via owner approval, tag canvas tabs and render Markdown inline, isolate Linux host workers with health chips, and install Kriya Host on Windows without admin rights.

### Voice

- **Reliable Voice setup & settings saving**: hidden Voice server URL fields (`tts-url`, `asr-url`) are now disabled and shielded from password-manager autofill when using Browser or Off mode, and invalid server URLs show a clear inline message instead of silently blocking Save.

### Workers & engines

- **End-to-end Firebase provisioning & upgraded New App Wizard**: create new Google Cloud/Firebase projects and provision Hosting sites, Web App configs, Firestore databases, and Authentication behind one owner approval card. The New App Wizard lists your connected projects and sites, creates the workspace and `app.json` immediately on accept, fixes Hosting preview release payloads and missing site creation (with free-suffix suggestions), and shows actionable preview error hints in **Publish / Status**.
- **Container workers can publish through owner approval**: trusted container workers can now plan, preview, and request live Firebase deploys through the same owner approval card without ever seeing Firebase tokens (untrusted workers stay blocked).
- **Automatic canvas lifecycle tagging & Markdown rendering**: canvas tabs are tagged **Temporary**, **Permanent**, or **Undecided** with a one-click picker, a **Canvases** switcher drawer with filter chips, and non-destructive **Close all temporary** (keeps files and versions). Markdown files (`.md` / `.markdown`) now render inline in light/dark mode instead of downloading, and broken app `start.sh` pages show secret-scrubbed log tails with writable-path hints (`$APP_DATA`, `/shared/<app>/`, `/tmp`).
- **Host worker scope isolation & machine health**: Linux host workers run inside per-job `systemd --user` transient scopes with liberal defaults (`TasksMax=4096`, no memory cap), clean process-tree reaping, lightweight machine health telemetry (load, conntrack, per-worker processes/memory) with warning chips, and optional **Advanced limits** under **Settings → Devices → Machines**.
- **Worker startup recovery & clearer image-quota notices**: workers that exit immediately on startup or post-restart resume with zero output automatically retry once, and `/usage` and error messages clearly separate Gemini text quota from Nano Banana image-generation rate limits.

### Browser & devices

- **Web browser xterm.js & heavy-app fixes**: typing, multi-line paste, and live-view `Ctrl+V` / `Cmd+V` paste now work inside xterm.js terminals, and bounded DOM/popup scans with low-RAM flags keep 30,000+ node web apps responsive without timing out.
- **Clearer phone action guidance**: phone actions now explain clearly when no Kriya Android companion app is connected, avoiding confusion with the desktop control panel.

### Security

- **Release notes security-advisory guard**: the release pipeline preserves and verifies open security notices in GitHub Release notes automatically so none are dropped.
- **Known security advisories not fixed yet**: the image's own `npm` stays on `tar` 7.5.24 (CVE-2026-140118, CVE-2026-140119, and CVE-2026-140229 to CVE-2026-140252) because npm still requires `tar` 7; it unpacks only checksum-verified registry packages as the non-root assistant user, while VS Code in the browser and `firebase-tools` both use `tar` 8.1.5. `firebase-tools` 15.38.1 also carries four transitive Medium advisories awaiting upstream major updates (`CHANGELOG.md` has the details).

### Install

- **Non-admin Windows Kriya Host & smoother setup**: when Task Scheduler denies access, Kriya Host falls back to a hidden per-user Startup-folder launcher with PID tracking; `install.ps1` skips re-joining when already joined to the same URL; and `kriya-host status` resolves custom homes relative to the executable.

## 0.4.17 (2026-12-10)

> Put apps online per app with Firebase Hosting, sign in to GitHub for git and gh without exposing tokens, get real-time Meeting Coach nudges for any meeting, open a Developer terminal with full key capture, and let container commands reach any website.

### Workers & engines

- **Put apps online, per app**: describe what you want and the **New App Wizard** opens on the canvas, picks the right
  data layer (browser storage, serverless Firestore, or Postgres), and gives each app its own **Publish / Status** panel
  (plan, local preview, approval card, live Firebase Hosting deploy, and rollback). Sign in to Firebase / Google Cloud
  once under **Settings → Accounts** (the image now ships `firebase-tools` out of the box).
- **Sign in to GitHub for `git` and `gh`** (Settings → Accounts): link-and-code sign-in with a QR code, or import your
  Developer terminal `gh auth login`. The assistant, workers, and host workers on joined machines use GitHub through
  Kriya's credential broker without ever seeing the token; host workers use a machine's own GitHub login read-only when
  present, or Kriya's sign-in per push.
- **Meeting Coach for any meeting**: pair a Mac app with a 6-digit code (Settings → Meeting Coach) to get live nudges
  during sales calls, interviews, negotiations, client meetings, or therapy. Draft and freeze Markdown context packs in
  chat, ask for advice on demand with **Suggest now**, and pause sessions for up to 60 minutes.
- **Developer terminal & full key capture**: **⋯ → Agent console** keeps the assistant's console, and **⋯ → Terminal**
  opens an owner developer shell whose `apt` installs persist across updates. Enter, Tab completion, Esc, F8, and the
  clicker stay inside Terminal, Agent console, and VS Code until you click **Exit terminal keys** or press
  `Ctrl+Shift+Esc`.
- **Native Antigravity and remote engine sign-in on joined machines**: install Antigravity natively on joined machines
  and sign in to Claude Code, Codex, and Antigravity remotely with a link and a code from **Settings → Accounts** or
  **Devices → Machines**.

### Browser & devices

- **One-click phone access** (Settings → Devices → Open Kriya from other devices): enable Tailscale HTTPS with a QR
  code through Kriya Host on this computer without opening a terminal; Windows adds `kriya-one https on|off|status`.

### Security

- **Hardened PATH isolation**: the container image, start script, and server resolve binaries strictly from system
  folders (never from assistant-writable folders), and git operations in assistant repositories run as the assistant.
- **Commands in Kriya One can reach any website**: curl, git, npm, pip, and API calls connect to any host without an
  allow-list while cloud metadata, link-local addresses, Kriya's own ports, and other sessions' test servers remain
  blocked and logged. The master's commands can now read and write Claude Code memory/session files while credentials,
  settings, hooks, and plugins stay protected (workers keep `~/.claude` hidden).
- **Host guard simplified to files only**: on joined machines, the guard protects named key files (SSH/GPG, credentials,
  browsers, cloud configs, password stores; `~/.config/gh` read-only) while leaving Docker open and `~` grantable.
- **Known security advisories not fixed yet**: the image's own `npm` stays on `tar` 7.5.24 (CVE-2026-140118,
  CVE-2026-140119, and CVE-2026-140229 to CVE-2026-140252) because npm still requires `tar` 7; it unpacks only
  checksum-verified registry packages as the non-root assistant user, while VS Code in the browser and `firebase-tools`
  both use `tar` 8.1.5. `firebase-tools` 15.38.1 also carries four transitive Medium advisories awaiting upstream major
  updates (`CHANGELOG.md` has the details).

### Install

- **Safer multi-instance installs**: `install.sh` asks before creating a second Kriya One under an unknown name
  (defaulting to no) and names any existing instance already using a requested port.

## 0.4.16 (2026-12-08)

> Canvas apps with a Python or Node backend work on the first try: they save where you ask, the assistant checks the canvas itself before saying it's done, and a failure shows its error on the canvas instead of a blank page.

### Workers & engines

- **Canvas apps with a backend work on the first try**: the assistant builds a folder with a web page and a small
  server, checks it, and shows it; the app saves its data where you ask (for example a shared folder). An app you'll
  keep using becomes a tool in Tools; a one-off view stays a canvas page (it asks you when it isn't clear).
- **The assistant sees its own canvas**: it checks an item as you see it (text, errors, a screenshot) before telling
  you it is done.
- **No more blank canvas**: an app that fails to start shows its error and its last log lines on the canvas, and the
  assistant gets the same.

### Security

- **Commands may work anywhere in the container except a protected set** (sign-ins, Kriya's secrets and settings,
  the vault, browser cookies, the assistant's instructions), and a refused file is now explained in plain words in
  the chat.
- **VS Code in the browser uses tar 8**, which fixes two new High advisories (CVE-2026-140118, CVE-2026-140119: a
  crafted archive could crash it) and the others that only tar 8 fixes. The image's own npm stays on tar 7.5.24 until
  npm supports tar 8; it unpacks only checksum-checked packages from the npm registry (CHANGELOG.md has the details).

## 0.4.15 (2026-12-08)

> See how each worker did its job ("How it was done" and the Transcript, for every engine), where every worker runs (the Fleet map), workers that learn from earlier workers, deletes only with your approval, and Kriya Host that updates itself.

### Workers & engines

- **How it was done**: ⋯ → Workers → a worker opens a timeline of the steps it took (files read and written,
  commands, servers started, screenshots, commits), with denied and failed steps marked, the time and the cost. Copy
  as text copies it. The **Transcript** shows its whole session read-only, with secrets redacted.
- **For every engine and on your machines**: both work for workers on Claude Code, Codex, Antigravity, OpenCode, Pi,
  Qwen Code and local models, and for host workers on the machines you joined with Kriya Host.
- **The Fleet map** (⋯ → Workers → Fleet map): where every live worker runs, on Kriya One and on your machines, with
  its engine, model and running time.
- **Workers learn from earlier workers**: a worker can leave short notes (gotchas, tool tips) and a new worker gets
  up to 5 that fit its task. ⋯ → Memory → Learnings lists them with Pin, Hide and Delete; Settings → Assistant →
  Workers sets how many (1 to 5) or turns them off.
- **A worker's task, checks and result are shown formatted**, a finished worker has no Stop, and its result is
  redacted like its transcript.
- **Each worker has its own localhost ports** (`$PORT`), so two workers' test servers no longer collide, and a
  worker can stop the servers it started; what it leaves running is ended when it finishes.
- **Workers get only the tools their kind of job needs** (Settings → Assistant → Engines → Workers use by default),
  their browser screenshots come back inline, and coding workers check their pages in Web DevTools when it is on.
- **The code graph keeps answering while it builds search vectors**, and leaves copied-in libraries (three.js,
  jQuery, bundles) out; a worker in a worktree sees its own branch.

### Browser & devices

- **Delete with your approval**: the assistant can delete a canvas item and its files, or files in your workspace,
  only after you approve a card that says what goes. ⋯ → Recently deleted keeps them for 7 days.
- **Kriya Host updates itself** along with Kriya One (Settings → Devices → Machines: on by default), one idle machine
  at a time, checked against its checksum, with the previous version back if it doesn't reconnect. Each machine
  shows its version and Update now.

### Security

- **cross-spawn 7.1.1** in VS Code in the browser (CVE-2026-137197, Windows only, can't be reached in the Linux image).
  tar stays on 7.5.24: 19 High advisories are fixed only in tar 8, which neither VS Code in the browser nor npm
  supports yet (CHANGELOG.md has the details).
- A Kriya Host older than 0.4.13 shows a warning, and its guarded host workers on bubblewrap machines are refused with
  a clear message until it is updated.

### Install

- **Mac: the installer finds Colima's Docker wherever Colima puts it (Colima 0.10+).** A Mac without Docker stopped
  with "Colima is running but docker can't reach it"; the installer now asks Colima where its Docker is, and a Mac
  where 0.4.14 stopped there keeps the Colima it already started (run the install command again).
- **Windows: the installer finds your WSL Linux, and Kriya One's own Docker starts there (it needs iptables, now part
  of the admin step).** A Windows PC without Docker Desktop kept hearing "no Linux distro yet" with Ubuntu installed,
  and inside Ubuntu Kriya One's Docker didn't start without iptables. A Docker Desktop set to Windows containers is
  now named as such, with how to switch to Linux containers (or `--wsl`).
- **Mac: removing Kriya One's engine also deletes its Colima VM, and `kriya-one status` only reports.** After an
  upgrade from 0.4.14, removing the engine left Colima's VM (several GB) in `~/.colima`; now it is deleted with the
  engine, and you see how much space that freed. `kriya-one status` with the engine stopped now says so (and that
  `kriya-one start` starts it) instead of starting it.

## 0.4.14 (2026-12-07)

> An assistant that stays responsive, File search and the code graph on only what you pick, themes that follow your computer, Web DevTools for workers, Memory → Changes with Undo, VS Code's terminal in the command jail, and security fixes.

### Workers & engines

- **The assistant stays responsive**: heavy work (File search's indexing and cleanup, the memory index) runs in a
  background process, nothing heavy starts in the first minutes after a restart, and every action has a time limit
  and ends with a clear message instead of hanging. Settings opens at once, even with a very big file index.
- **File search indexes only the folders you pick**, and only documents. After the update its old index is cleared
  and Settings → Code & files → File search asks you to pick the folders.
- **gortex (the code graph) indexes only the repos you pick**, keeps to a memory limit, and never makes the assistant
  wait. Settings → Assistant shows what it saved; workers on your other machines get it too (with Kriya Host 0.4.14).
- **Web DevTools for workers** (Settings → Code & files → Code tools, off by default): workers that build a web app
  get Chrome DevTools on a clean test browser of their own, with no logins and no access to your browser or vault.
- **Memory → Changes**: every change to the assistant's memory, who made it and what changed, with Undo.
- **No fixed limit on host workers**: set one in Settings → Devices → Machines → "Most host workers at once" if you
  want; over it, new workers wait instead of being refused. A busy worker no longer raises a false "stalled".
- **An effort per kind of task**: Settings → Assistant → Engines → Workers use by default picks an effort next to the
  model for coding, research, images and mechanical jobs.
- Audio files made with "Make this an audio file" land in the Outputs folder again when that folder was made by
  someone else.

### Browser & devices

- **Themes**: Kriya One follows your computer's light or dark setting, or pick Light, Dark, High-contrast light or
  High-contrast dark in Settings → Appearance. Your pick is kept for you on every device, and the chat's small labels
  are easier to read.
- **Pop-ups as canvas tabs** (optional): the web browser's ⚙ menu has "Each pop-up in its own canvas tab".

### Security

- **Commands reach the services you saved** (speech, local models, any kind) at exactly their address and port, with
  no restart. Settings → Security & logins → Command jail shows the allow-list and has "Extra hosts commands may
  reach" for anything else; the assistant asks you before it changes that list.
- **VS Code's terminal runs in the command jail**: it can't read your sign-ins, keys or the vault.
- **Patched dependencies** in VS Code in the browser and the image's npm: cross-spawn 7.1.0, undici 7.30.1, ws 8.23.0
  and tar 7.5.24. tar still has 19 High advisories that only tar 8 fixes (CVE-2026-140229 among them); neither VS Code
  in the browser nor npm supports tar 8 yet (CHANGELOG.md has the details).
- The engines can't add MCP servers to the config Kriya writes for them, and Antigravity's config holds no sign-in
  token any more.

### Install

- **Windows without Docker Desktop**: install.ps1 runs the Linux installer inside WSL as your own user with rootless
  Docker; nothing runs as root in WSL. Installs made the old way keep working.
- **The installers remember the command jail's network settings**: `KRIYA_JAIL_HOSTS`, `KRIYA_JAIL_NET` and
  `KRIYA_JAIL_PASS_ENV`, given when you run `install.sh` or `install.ps1` (or `kriya-one config` / `update`), are
  saved in `kriya-one.env`, so an update, config or rollback keeps them.

## 0.4.13 (2026-12-05)

> Hotfix: Kriya Host guard on bubblewrap. Jobs start again on Linux machines that use bubblewrap (Debian, Fedora, Arch, and Ubuntu with bubblewrap allowed), with or without Docker.

### Security

- **Kriya Host's guard works again on bubblewrap machines**: in 0.4.12 every job there stopped before it ran (with
  Docker installed, with Allow everything and the "model" network, or in guarded mode). Docker's socket stays hidden
  from a job unless you approved Docker for it.

## 0.4.12 (2026-12-05)

> A secrets guard (commands jailed, the browser isolated, approvals that can't be forged), an assistant that searches its past conversations, auto-compaction that keeps up, pop-ups and payment frames in the browser, and Rumble-2-Flash from Hugging Face.

### Security

- **The command jail**: every command the assistant and its workers run can't see your sign-ins, keys, vault or
  browser profile, can't change the assistant's settings, memory or approvals, and reaches only model APIs and
  package registries. Settings → Security & logins → **Command jail** shows it is on.
- **The web browser runs as its own user**, with no debugging port: commands can't read its cookies or take it over.
  Your existing sign-ins move over by themselves.
- **Approvals can't be forged**: the assistant's engines can no longer read or change Kriya's own state; their session
  keys are replaced once after the update.
- Settings → Secrets: each secret has **Commands may use this**, off until you tick it (for example `GH_TOKEN` for
  `git push`).
- A canary file raises an alert in the chat if any command tries to read it.
- `install.sh --vault-key-dir` keeps the vault's key outside the data folder.

### Workers & engines

- **The assistant remembers past conversations**: chats are kept before a compaction, and the assistant searches them
  together with its memory, by words and by meaning. Your existing memory is indexed in the background, unchanged.
- Memory facts can say when they were true, every memory change is logged, and one can be undone.
- **Auto-compaction keeps up while the assistant is busy**, even with an approval waiting; the context % in the top bar
  says when it compacts and turns amber from that level.
- File search finds exact names, ids and codes better.
- OpenCode 2.4.5.

### Browser & devices

- **Pop-ups and new tabs** show in the browser's live view as they open, with a small tab strip; the view goes back
  to the page when a pop-up closes.
- The assistant works inside **embedded frames** from other sites, such as card payment and sign-in forms, and can
  click a point from a screenshot.
- ⋯ → Keyboard shortcuts: change a clicker button from its row; the shortcut tip also counts sending with the mouse.

### Voice

- **Rumble-2-Flash for everyone who turns it on**: it downloads from
  [Hugging Face](https://huggingface.co/trueskillacademy/rumble-2-flash-web), with no model folder needed on the server.

### Install

- The **Windows PowerShell installer** works like `install.cmd`: it lists what your PC needs first (`--check`), and the
  one administrator step is a file you or your IT run, or that Windows asks for once.
- Every release has its own source code as a download.

## 0.4.11 (2026-12-04)

> Run workers on your own models with five open-source engines, a guard that keeps workers on your other machines to their own folder, each machine in its own settings dialog, an installer that sets up Docker as you, and a round of security hardening.

### Workers & engines

- **Open-source engines**: run a worker on any model you added (a local model or any compatible endpoint) with Claude
  Code, Codex, OpenCode, Pi or Qwen Code.
- Install, update and remove those five on any machine you joined with Kriya Host, from Settings.
- Choose which engine each kind of worker uses by default; each engine has a Test button.

### Browser & devices

- **Settings → Devices in one column**: each machine is a compact row that opens its own dialog (overview, engines,
  guard, actions); on a phone it is a full-screen sheet.
- "Other devices (HTTPS)" is now **Open Kriya from other devices**, with four plain choices.
- ⋯ → Keyboard shortcuts is in every panel.
- In review mode the clicker scrolls images too, not only pages.
- VS Code says why when it can't open, and reconnects after Kriya restarts.

### Security

- **The guard**: workers on your joined machines run in a sandbox that keeps them to their own folder, hides your keys,
  passwords and browser profiles, and limits the network. New machines start with the full network; you can narrow it.
- A worker that needs Docker or the full network asks you once, for that worker only.
- On a Mac, the guard is tested in unit tests; a guarded Claude Code signs in with its Keychain login while the
  Keychains stay out of the worker's reach.
- A round of security hardening from a red-team review: approvals can't be clicked through a framing page, Kriya's own
  keys are never served, images can't run scripts, and sign-in slows down guessing.
- Every release now ships its software bills of materials (SBOMs) and is scanned for known vulnerabilities.

### Install

- **The installer checks first, then sets up Docker that runs as you**: it lists what your computer needs before
  changing anything. Without Docker, a Mac gets Colima with no Homebrew and no password (macOS 13 or newer), Linux gets
  rootless Docker with any step only an admin can do written to a script you see first, and on Windows `install.cmd`
  picks Docker Desktop or Docker in WSL.
- Installs, updates and join commands download from **getkriya.in**.
- **Macs need macOS 12 or newer** for Kriya Host and the control app.

## 0.4.10 (2026-12-03)

> VS Code on the canvas that the assistant can drive, chat from Telegram, every shortcut in one table with Tab to talk, and a voice-only mode for phones.

### Voice

- On a phone, **voice-only mode**: one big button, tap to talk and tap again to send, and the reply is spoken.
- The screen stays awake while you talk and while the assistant answers.
- While you record, the Send button sends the recording too.
- Better GPU detection picks the right speech model for your computer and says why in plain words.
- **Rumble-2-Flash**, the most accurate model for Indian English, as an opt-in on a computer with a strong GPU.

### Workers & engines

- **VS Code on the canvas**: open any folder the assistant can see, in the panel's own colours.
- Ask "show me the diff of what you did": the assistant opens VS Code's diff view, sets breakpoints and steps through
  the debugger with you.
- Work done by workers on a joined machine is copied back reliably, with a per-file note on anything skipped.

### Browser & devices

- **Talk from Telegram** with your own bot: messages, files and voice notes, with replies sent back to the chat.
- **Keyboard shortcuts**: every shortcut in one table you can change; **Tab** talks and sends (F8 too).
- A presenter clicker drives the Kriya One window on its own machine.
- The browser hand-off's live view no longer freezes, and the hand-off is in one place instead of six.

### Security

- VS Code can't install extensions, sign in, push code or open other folders, and typing into its terminal is off
  until you allow it; every command the assistant runs there is logged.
- Telegram hears only the one chat you paired; approvals can't be given from Telegram, and files sent there are
  treated as untrusted.
- Download links refuse Kriya One's own settings folder (passwords, keys, the vault).

### Install

- On Windows, the `kriya-one` command has the same setup commands as on macOS and Linux (vocabulary, name and brand,
  join codes, ports).

## 0.4.9 (2026-12-02)

> Presenter buttons do more, set up Kriya One from the command line, one approval for a whole vocabulary list, and a lighter, more accurate speech model on PCs with a capable GPU.

### Voice

- **Parakeet 110M** is picked automatically on a PC with a capable GPU: lighter and more accurate, and numbers are
  written as digits.
- A voice message that wasn't sent says why in plain words, with Resend.
- On a presenter, **hold Talk to speak**, hold ▼ for review mode and hold ▲ to repeat the last reply.

### Workers & engines

- Workers on a machine with a second Kriya Host report back when they finish.
- Auto-compaction of long conversations is a setting, for the assistant and for its workers.
- Antigravity's sign-in is seen at once after an update.
- Services that answer on their own health path (for example `/ready`) no longer show as down.

### Browser & devices

- A presenter clicker's presses reach the panel on screen after a restart.

### Security

- **One approval for a whole vocabulary list**, with a tick box per word; right after reading untrusted content each
  word still asks on its own.
- Kriya One's settings opened in the assistant's own browser are read-only, and say so.

### Install

- Set up vocabulary, name and brand, host ports and Kriya Host join codes with the `kriya-one` command, without
  clicking.
- The installer no longer refuses a port that another address of the machine uses, and says who holds a taken port.
- The "Kriya One Server" control app shows the setup code until setup is done.

## 0.4.8 (2026-12-02)

> The first public release, open source under Apache 2.0: works on a Mac from the first run, a "Kriya One Server" control app, better speech-to-text in the browser, and images on ghcr.io/trueskillacademy/kriya-one.

### Voice

- Four English speech-to-text models in the browser, lightest first, with **Automatic** picking the right one for your
  computer.
- Heavy speech models go easier on the page, with a hint when one is too slow here.
- OpenAI-compatible speech-to-text servers work (faster-whisper-server, speaches, vLLM and similar).

### Workers & engines

- The assistant's instructions are less than half as long and contain only what applies to your setup.
- Claude Code and Antigravity are installed the first time you need them, with progress and Retry.

### Browser & devices

- The assistant's web browser declines cookie banners, closes pop-ups in the way and follows sign-in and payment
  windows.
- Holding ▼ / ▲ on a presenter cancels or repeats, also on presenters that repeat a key while held.

### Security

- Open source under the Apache License 2.0, with the licences of everything in the image documented.
- No setup code on the machine Kriya One runs on; another device on the network still needs it.
- Two Kriya Ones on one machine no longer sign each other out.

### Install

- On a Mac the setup survives the restart, and an install stuck on 0.4.7 heals by running the install command again.
- **The same install command updates in place** and keeps your settings, with a cheat sheet of commands at the end.
- **"Kriya One Server"**, a control app on the desktop: status, open, start, stop, update, logs, roll back.
- Images come from ghcr.io/trueskillacademy/kriya-one; existing installs move there by themselves.

## 0.4.7 (2026-12-01)

> One Engines card, a desktop shortcut and "install as an app", Computer control per machine, and Codex and Antigravity workers on joined machines.

### Voice

- Voice servers can be listed, added and tested from the `kriya-one` command.
- When a voice server is down, the browser's own voice stands in.
- The browser voice loads faster.

### Workers & engines

- Settings → Engines is one card: every engine with its model, sign-in and usage.
- Codex and Antigravity workers can run on machines joined with Kriya Host; Settings shows what each machine can run.
- Modern Web Guidance comes pre-installed, so the web pages the assistant builds follow current best practice.

### Browser & devices

- A **Computer control** switch per machine lets the assistant use that machine's desktop.
- An air mouse's click is Talk on macOS and Windows too; a clicker-only computer joins without Node.js.

### Security

- Computer control is off by default on every machine.

### Install

- A shortcut on the desktop and in the app list, and "Install Kriya One as an app" offered once after setup.

## 0.4.6 (2026-11-30)

> A new Settings layout, a calmer panel without jitter, and steadier pages on a changing network.

### Browser & devices

- **A new Settings layout**: sections on the left (chips on a phone), cards in a grid, and every result shown next to
  the button you pressed.
- A save state in the header: saved, saving, unsaved or error.
- Workers as a list with filters (running, waiting, done, failed) and a detail view.
- A page that loads during a network change still draws; screen readers hear each result once.

### Security

- Settings is back under the panel's strict security policy.

## 0.4.5 (2026-11-30)

> Choose which engine does what, the assistant hands long jobs to workers and stays free for you, and every destructive action asks first.

### Workers & engines

- Settings → Engines lists every engine in Kriya One and on each joined machine.
- **Workers use by default**: an engine and a model per kind of task (coding, research, images, routine jobs).
- Coding, research and long jobs go to a worker, so the assistant stays free to talk to you.

### Voice

- **Esc cancels a recording** from anywhere.
- The title bar says plainly when speech recognition or a voice server is down.

### Browser & devices

- An air mouse's click is Talk on Linux.

### Security

- Every destructive action (removing a service, a machine, a phone, a secret, a skill) asks first.

## 0.4.4 (2026-11-30)

> A calmer top bar, Talk as the mic in the message box, and voice models that are ready by the end of setup.

### Voice

- The voice models download and warm up during setup, with their progress.
- **Talk is the mic in the message box**, next to Send.
- "Stop when I stop talking" is off by default for new installs.

### Workers & engines

- The engine chip shows the engine's logo and a short name.

### Browser & devices

- The live view of the assistant's web browser says why when there is no sound.

### Security

- A show-password eye on every password field.

## 0.4.3 (2026-11-30)

> Several Kriya Ones on one Windows machine, Help inside the app, spoken replies that start sooner, and "make this an audio file".

### Voice

- Spoken replies start from the first phrase instead of the whole first sentence.
- "Make this an audio file": the assistant turns a text into a spoken audio file.

### Browser & devices

- **Help inside the app**: a Help button with ten Getting started steps and the full guide, offline.

### Install

- Windows catches up: several Kriya Ones on one machine, each with its own name, port and colour, and HTTPS through
  Tailscale.

## 0.4.2 (2026-11-29)

> Several Kriya Ones on one machine, each a separate person's private assistant, and a local model with no cloud account.

### Workers & engines

- **A local model is an engine at first run**, with no sign-in and no cloud account.

### Security

- Each Kriya One on a machine keeps its own files and settings; no business details in the defaults.

### Install

- **Several Kriya Ones on one machine**, each with its own ports, name and colour; `kriya-one list` shows them all.
- A container made by hand can be adopted, and a local model can be set up by the installer.

## 0.4.1 (2026-11-29)

> Kriya One as an installed app, Kriya Host joins a machine with one command, and the kriya-one command.

### Workers & engines

- The engine and its usage quota are shown in the header.

### Browser & devices

- As an installed app: full screen, an optional hidden title bar, and settings that save after a restart.
- **Join a machine with one command** through npx, and a clicker bridge for presenters.

### Install

- **The `kriya-one` command** (open, status, update, logs and more), and Settings → System with Check for updates.

## 0.4.0 (2026-11-29)

> Public downloads with a one-line installer for Linux, macOS and Windows, voice in your own browser, models and services in one place, and skills.

### Voice

- **Speech-to-text and speech run in your own browser** (WebGPU), with a vocabulary of words to recognise and a
  minimum mic level for hands-free.

### Workers & engines

- Settings → Models & services: local models and voice servers in one list.
- **Skills**: Kriya keeps how it does a recurring job as a skill you can see, switch off and edit.
- File search across your shared files; Antigravity's models and usage limits are shown.

### Browser & devices

- Settings in categories with search; Kriya One can reach the devices on your home network.

### Install

- **A one-line installer** for Linux, macOS, Windows (PowerShell) and WSL2, with checksums.
