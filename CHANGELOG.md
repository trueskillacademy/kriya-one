# Changelog

## Unreleased

## 0.5.16 (2027-01-02)

Add to a request while Kriya works, make native apps on Linux and Windows too, make apps for the Mac you look from, and see your phone as a
phone. There are also usage widgets, desktop shortcuts to your apps, and Google's command line tool on demand. On Windows the chat with
Claude Code works now. There was no public 0.5.15.

### Talking to Kriya

- **Add to a request while Kriya works**: what you type or say goes into the running work, in Classic, in the OS view, on the phone and
  from Telegram, instead of waiting until all is done. One reply covers the request and what you added. Under the message you see whether it
  was taken in or still waits. In the OS view the additions belong to the same request, with one Undo. Stop ends all of it, and a message
  that was not read yet says so and is not run later. Codex and Antigravity can't take a message during a turn: there it waits as before, and says so.
  From Telegram, files, forwarded messages and text written by another bot wait for the next turn.
- **No lost message at the start**: a message sent in the OS view while the page was still loading no longer goes missing from the chat.

### Apps

- **Native apps on Linux and Windows**: when Kriya runs there, **Add New App** now has the third kind too, **Native OS app**: a normal program
  made from web pages, in a window of its own, that also works without Kriya and offline. It is in the app menu (Linux) or the Start menu
  (Windows). The first time, Kriya asks before it downloads the parts for it, 4 to 9 MB. If the computer lacks something (WebKitGTK 4.1 on
  Linux, Microsoft Edge WebView2 on Windows), Kriya says so before it makes the app, with what to install. What the computer plays can't be
  recorded on Linux; Kriya says that before it builds, too.
- **Remove a native app (Linux and Windows)**: right-click its icon → **Remove app**. The program and its menu entry are deleted. What you saved
  in it stays, unless you tick **Also delete what was saved in it**.
- **Changes reach the finished native app, also on a Mac**: when you ask Kriya to change a native app made from web pages, the program is made
  again with the change. Before, only the files in Kriya changed and the program stayed as it was. On Windows an open app can't be replaced:
  close it, and Kriya puts the change in.
- **Apps for your MacBook from a Kriya on another computer**: when Kriya runs on a server and you look at it from a Mac, **Add New App** asks
  **Where should it run?** **On this MacBook** makes a Mac app in the Applications folder of your home folder that works without Kriya and
  offline, **In Kriya** one for all your devices, **On the web** one with its own address. The first time, one button sets the Mac up, after
  Kriya's own program there has asked you. Later changes go to the same Mac; if it sleeps, Kriya waits for it. Needs Kriya's Mac program and
  Kriya Host from this version. Where Kriya runs on the computer you sit at, nothing changes.
- **A shortcut to your app on your computer**: when you make an app, tick **Also put a shortcut on my computer**. In Kriya's own desktop
  program it asks you, then puts the shortcut on the desktop of the computer you sit at. For an app you have already, right-click its icon →
  **Put a shortcut on this computer**. A phone is offered this only where it can work.
- **The plain shortcut file has the right kind for each system**: for Windows it is now a web page file, because browsers there renamed the
  old one so that it opened nothing. GNOME's desktop did not accept the old file either.

### OS view

- **The phone looks like a phone**: on a computer, your phone is now only a thin edge with its live picture, without a title bar or a page
  around it. Hold the edge to move it, pull a corner to resize it; it turns when the phone turns. Its buttons stand in a strip beside it that
  comes when you move near, tap it or press F6. The edge is amber while Kriya uses the phone, with **Take over** beside it.
- **Gemini usage and Codex usage**: two new widgets for the desktop show how much of each plan is used and when it is new again. Kriya reads
  the numbers after a worker ran, and every hour otherwise, without using your plan. If Codex or Antigravity is signed in only on a joined
  machine, the numbers come from there: update Kriya Host on that machine first.
- **Small repairs**: on a phone, an open app's title row stays clear of the status bar. The small Kriya window no longer cuts off letters. A
  mouse click on the icon in a window's title bar opens its menu.
- **No standstill on Linux**: when Kriya looked for a newer Antigravity, the whole server could stop for a moment. It no longer does.
- **When Kriya doesn't answer, the OS view says so**: a message with **Reload** stays until Kriya answers again. Before, the page could be an
  empty desktop that said nothing.

### Windows

Kriya was used on a real Windows 11 PC for the first time. That showed these faults.

- **The chat with Claude Code works**: up to 0.5.14 Claude Code could not run in Kriya's chat on Windows, because it got no terminal there. Now
  it does. It also works on a PC without Git for Windows; Claude Code then uses PowerShell, under the same rules as its other shell.
- **The one-line installer ends**: it waited for Kriya itself to end and so never gave the prompt back. It now says how long it has been
  installing, and ends when the installation is done.
- **A drive that doesn't answer no longer freezes Kriya**: before, the OS view stayed empty and nothing worked. Starting, stopping, updating and
  removing Kriya still need such a drive to answer or to be unplugged, because Windows PowerShell waits for it.
- **Updates after using the web browser**: on Windows an update could fail and leave Kriya unable to start, once the assistant had used its web
  browser. Fixed.
- **Updates while the window of an older installer is open**: up to 0.5.15 the one-line installer kept waiting in its PowerShell window, and
  the next update could then fail and leave half of each version. The update now closes that window first. If it can't, or if another
  installer is really at work, it stops before it changes anything and says what to do. The same line also repairs an installation that was
  cut off, and after a failed update Kriya no longer starts on an empty data folder.
- **Roll back while a file is in use**: one such file no longer stops the roll back half way. If a file can't be put back, Kriya names it and
  keeps the copy of the old version, so that you can roll back again.
- **Started as administrator**: Claude Code can run its commands then, too. Before, they failed and each answer took about two minutes.
- **New app** and publishing a folder work: on Windows every folder on the drive counted as protected.
- **Installing from a Windows PowerShell that was started in PowerShell 7**: the checksum of the download could not be worked out there, so
  the installation stopped. Now it can. A download whose checksum is wrong or can't be worked out is still never installed.
- **Settings, Firebase / Google** opens without the error "spawn EINVAL".
- **Voice on a new PC**: voice may need a free component from Microsoft, the Visual C++ Redistributable, which a new Windows doesn't have.
  Kriya now says so before it downloads anything and links to Microsoft's download; **Check again** goes on without a restart. Until then voice
  runs in Kriya's window. Before, voice only failed.
- **Voice set-up with a graphics card that fails**: the test sentence then runs on the processor, as your own sentences already did. This helps
  on every system.
- **Antigravity can be installed**: Kriya takes Google's own Windows program and checks it against Google's checksum first.
- **File search and the music player start**.

### Workers on your other computers

- **Workers on a Windows PC without Git for Windows** can run commands too, in PowerShell. They can't ask for administrator rights there unless
  you allowed it.
- **A finished worker stays finished when Kriya restarts**: if one more message waited for it, it was reported as stalled because its computer
  was "offline", only because that computer connects again a few seconds after the start. Kriya now gives it two minutes. If it stays away,
  Kriya says so, and a finished worker keeps its result and the message.

### Google Cloud, web browser and network

- **Google Cloud CLI on demand**: Settings → **Sign-ins** → **Google Cloud CLI** (Advanced) installs Google's `gcloud` into Kriya's own folder,
  with progress, and signs you in with a link and a code, also from another device. Your assistant can then look things up in your Google
  Cloud; every command that isn't a common read command waits for your approval of the exact command. A `gcloud` you already have isn't touched.
- **Clicks at the edge of the screen**: the web browser tool scrolls a link or button that is cut off at the edge into view before it clicks.
  Before, such a click could do nothing or press the wrong button. When a click seems to change nothing, the answer now also says if the page
  got no mouse press, or got the click beside everything. Some clicks on a slow computer that changed nothing, on a link in full view, are
  not explained by this and are still open.
- **Networks where IPv6 doesn't work**: commands your assistant runs now reach sites over IPv4 there instead of waiting until they fail.
- **First install on a Mac**: the installer no longer prints two stray lines about files that are not there yet.
- **Guarded commands and the local network**: a blocked address written in another way (an IPv4 address inside an IPv6 one) is now blocked too.

### Known limits

- Most testing was on Linux. On one Windows 11 PC an earlier build was tried: the one-line installer, updates with it, the chat, a worker and the web browser. Not
  tried there: the Update button, the Antigravity sign-in, a microphone, voice after installing Microsoft's component (an earlier build was
  tried with a sound file), and Kriya on a PC without Git for Windows (only Claude Code by itself).
  The fixes for an update with an older installer's window open, for roll back with a file in use, for **New app** and for the Firebase
  settings came after that and were not tried on a real Windows PC.
  On a Mac, scripts tested an earlier build of this version, on one Mac with Apple silicon. Nobody has gone through apps for
  your MacBook or the desktop shortcuts by hand there yet, and the shortcuts have not been tried on a Windows PC, the phone's new look not with
  a real phone, the Google Cloud sign-in not with a real Google account, and a changed native app was not made again on a real Mac yet.
- Native apps on Linux and Windows were tried by scripts only: on Ubuntu without a real screen, and on Windows computers. Recording sound in them has not been tried. The apps are not signed: if you give one to somebody else, Windows may warn them.
- When you add a message while a long command runs, Claude Code moves that command to the background, so Kriya may answer before it has ended.
- An app that hangs can still freeze the OS view. Reload the page.

## 0.5.14 (2026-12-31)

Two fixes: Kriya's built-in tools connect again in new Claude Code conversations, and keep working after an update. There was no
public 0.5.13. If you come from 0.5.11, you also get everything listed under 0.5.12.

- **Built-in tools connect again**: with a current Claude Code, tools such as the web browser, file search, file downloader and music
  player could fail to connect in a new conversation, above all after an update or a new install. Claude Code now first asks a tool
  which protocol it speaks. Kriya answers that question correctly and then connects as before. Tools still start only when they are
  first used.
- **New conversations use the updated Kriya (Linux and Mac)**: the terminal program (tmux) that keeps your conversations open also runs
  on during an update, and it still named the program folder of the older version. New conversations then loaded parts of Kriya from
  that folder, and tools broke once it was removed. Kriya now corrects this before each new conversation. Open conversations are not
  ended, and your own settings there stay as they are. After **Update now** or **Roll back**, the `kriya` commands are also those of
  the version that runs, not of the one before.

## 0.5.12 (2026-12-30)

Add New App also makes real Mac apps, and puts your apps on your own computer or phone. The OS view has all of Classic's voice. Settings
is shorter, every approval has a plain Deny, and your assistant starts each conversation with less to read, so more room is left for your work.

### Apps

- **Native Mac apps**: when Kriya runs on a Mac, Add New App has a third kind, **Native OS app**: a normal Mac program with its own window
  and Dock icon. It also works without Kriya. Under **How it is made** you choose:
  - **Swift (a real Mac app)**: made with Apple's own tools, for macOS 12 or newer. Xcode or Apple's Command Line Tools must be on this Mac;
    Kriya does not install them. When you ask for a change later, Kriya makes the app again.
  - **Web pages in a Mac window**: on Macs with Apple silicon only. The first one needs a one-time download of 6 MB.
- **Your apps on your own computer or phone**: right-click an app's icon → **Put on this computer's desktop**, or on a phone **Put on your
  home screen**. It gets its own icon and window. Web apps have to be online first; Kriya desktop apps work while Kriya runs.
- **Open apps are up to date when you come back**: after your phone slept, the connection was lost or the browser put Kriya aside, every
  open app shows its current content by itself. What you are typing stays, and a choice you made without a connection is kept.
- **Apps no longer flicker between two views** after two quick clicks. An app settles on what you chose last, in every open window.
  Kriya's check of an app finds this fault, and an app that loads its data but never shows it no longer passes.
- **Recently closed**: the list of canvases has the last 20 closed items. One click opens an item again.
- **VS Code in the OS view** opens the folder and file you ask for, also after you closed its window or while another folder is open. What
  you typed just before Kriya changes the folder is kept.

### Voice and the OS view

- **Hear it again**: a reply that Kriya spoke has a small speaker button. Press it to hear it again, press it once more to stop.
- **What Kriya said by itself waits for you**, for example that a worker finished: "2 updates" stands above the message box. Play reads
  them, Stop leaves the rest, the cross takes them away on all your devices.
- **All of Classic's voice in the OS view**: a result you asked for by voice is read when it comes, and so are questions and errors. Say
  "approve" or "request changes", or use the clicker. When the words are not clear, nothing is decided.
- **Behind the gear**: beeps with volume and test, voice audio compressed or WAV, TV mode, and voice-only mode with one big button. The
  choices are the same as in Classic.
- **Clicker in the OS view**: a double press talks about what is on the screen, the volume buttons change the music, and "secure dictation"
  puts a password only into its field. It does not open while a text box is listening, or if the page was hidden or locked meanwhile.
- **The screen stays awake while Kriya works on what you typed**, not only on what you said, for up to 10 minutes per request. **Keep
  screen awake** is now in the OS view's Settings too, under Voice, and says whether the screen is really kept awake, and if not, why.

### Your assistant and its workers

- **A lighter start**: your assistant starts each new conversation with about a quarter fewer tokens (measured on a fresh test Kriya).
  Settings → **Your assistant** → **What it reads at the start** (Advanced) shows each part. Before the first answer it is an estimate, and says so.
- **A limit for the memory index**: when it gets long, your assistant is told which lines to shorten or move to an archive it still
  searches. Kriya never cuts your memory by itself. The limit is a setting.
- **A plain Deny**: every approval has a **Deny** button. You can add a reason, but you don't have to.
- **See what a worker is doing**: click a worker above the message box for a small preview; **Open details** opens the full view.
- **Your own tools work in workers**: a worker can use a tool you added yourself. It can read that tool and write only to the tool's own
  state and data folders. If a tool can't start, the assistant is told why, and an automation goes on without it.
- **Workers can do more**: they keep test pictures in their own folder, so you can open them, and read the how-tos and skills they are
  pointed to. When Kriya improves one of your tools, running sessions use the new version at once.
- **3D pages work in Kriya's test browser**. A page that uses more than 4 GB of memory is ended, and the worker is told why (not on Windows).
- **Swift and Xcode** that are already on your Mac are recognized, and workers can use them.

### Settings

- **Shorter Settings**: Skills, Automations, Keys for tools, Saved website logins and Vocabulary each have a page of their own with search.
  You see what an import of words will add before you add it.
- **Mail: several Gmail accounts**: the Gmail tool is now called Mail. Add more Gmail accounts in Settings → **Sign-ins** → **Email**, and ask by
  account. Every request to send says which account it goes out from, and an approved mail goes out once. A Gmail you already use goes
  on working.
- **Your brand's design**: add a `DESIGN.md` with your colours, fonts and spacing under **Name & logo** (Advanced), and pages and slides match it.
- **Clean up other computers**: Settings → **System & diagnostics** → **Disk** (Advanced) shows what finished workers left there. You choose what
  goes. It stays in a trash folder for 7 days. The computer needs the new Kriya Host for it.

### Install and running

- **Quieter when idle**: tools and the code graph start when they are first needed, and the page rests when nothing happens.
- **Easier installs**: if a company firewall blocks getkriya.in, Kriya One's installers try a second address, with the same checks. On a Mac,
  a failed download is tried once more. Uninstalling on a Mac leaves less behind.
- A computer with a development build of Kriya Host says so, and Kriya asks before it installs an older one.

### Fixed

- A worker could stop after its conversation was compacted. Its messages are now delivered, and kept if you stop it.
- A finished worker's report always arrives, once, also when Kriya restarts meanwhile. The watchdog tells you within minutes about a
  worker that sits idle or whose report has not arrived.
- Stopping an automation's worker ends that run. Before, the next runs were skipped.
- A worker stopped while it was asking no longer shows "Needs you".
- "Thinking" no longer stays on after a reply or a restart, and shows when two requests follow each other quickly.
- Spoken replies are no longer cut off in the middle of a sentence.
- Setup goes on by itself if Kriya restarts in the middle.
- Renaming a vocabulary word no longer leaves the old one behind.
- The desktop card "Waiting for your yes" also shows a question that an app asks, at once.
- Live Captions and some helper programs now start when Kriya's folder is reached through a link.
- The test browser no longer leaves processes behind, and the installer on a Mac no longer prints "tr: Illegal byte sequence".

### Limits

- Native apps are made only when Kriya runs on a Mac. Swift needs Apple's tools there; the web-pages kind needs Apple silicon. On Windows and
  Linux, Add New App does not offer them.
- The Windows version was built and tested automatically. Nobody has tried it on a real Windows PC.
- What is new for phones was tested in a browser at phone size, not on a real phone: the screen that stays awake, the home screen icon.
- Live review doesn't run on Windows, and only with Claude or a local model.

## 0.5.11 (2026-12-29)

Kriya opens in the OS view for everyone, in one window; Switch to Classic is remembered. Your own apps can use Kriya's hearing, voice and
AI, with Live Captions as a sample. Comment on any app, change your own apps while you watch, choose the AI for a new app and speak what it
should do. The backup before an update keeps what matters first.

### OS view

- **Kriya opens in the OS view** (OSONE1), for new and existing users, in the desktop app, in browsers and on phones. It is no
  longer an experiment. Prefer Classic? Settings → **Look** → **OS view or Classic**, or **Switch to Classic** at the top. Kriya
  remembers it for all your devices, also after a restart or an update.
- **One window in the desktop app**: the OS view fills the screen in Kriya's own window. **Switch to Classic** brings Classic back
  in that window, at the size and place it had. Before, there were two windows. Open apps, running work and words you have not sent
  yet stay as they are.
- **Point and comment in any app** (OSREVIEW1): a new button in the title bar of every app window. Tap the places that should
  change, write or say what for each, and send them all to Kriya as one message with a screenshot. It works in your tools, apps
  made with Add New App, Sheets, Document, Presentation, Whiteboard, Files and Settings, on the desktop and on phones. The app does
  not react to your taps meanwhile, and Kriya changes nothing in it until you are done. Passwords are never sent.
- **Live review** (LIVEREV1): the same button offers a second way for apps you made. A copy of the app opens with a copy of its data.
  Say, type or tap what should be different and watch it change; you need not wait for one change before the next. Undo any change,
  hold **Compare** to see the app as it was, and press **Freeze** when you like it: the new design goes into the real app, your
  entries stay, and you can go back to the old version. The copy can't send, publish, pay or use your accounts. It works for tools
  with an app and apps made with Add New App, with Claude or a local model, where Kriya's sandbox runs (not on Windows yet).
- **In a browser** the words and files in the message box, and the open apps, are there again after a switch.
- The tick **OS view (Experimental)** in Settings → Devices → Machines and the question at the end of setup are gone.
- On a Mac: the OS view goes full screen only while Kriya is in front, never while you work in another app. **⌘W** closes the app
  window in front, not Kriya. Meeting Coach shows over the full screen; its window can't be full screen itself there. After the red
  button, ⌘Tab brings the window back.

- **Kriya's chat in full screen** (OSFULL1): a button at the top of Kriya's window lets the chat fill the whole Kriya window. The
  same button or Esc brings the window back at its earlier size and place. Typed words, files, the place you were reading, a
  running reply and listening stay. When you or Kriya open an app, the chat makes room for it. Kriya remembers the choice.
- **See what Kriya is doing** (OSCONSOLE1): press the state in Kriya's window ("Ready", "Working", with a small eye). AI Workforce
  opens at Kriya itself, its new first row, with its last steps and its screen. It is only for looking. The window is not wider for it.
- Fixed: a worker's screen in AI Workforce was white, with uneven letters. It is dark and even now, as in Classic. The word "null" under the list is gone.

### Apps

- **Another icon also for apps made with an earlier Kriya**: right-click → **Change icon**, or ask Kriya in the chat; the desktop shows it
  at once. A drawing that an app's builder had left in its folder no longer becomes its icon by itself.
- **Choose the AI for a new app** (NEWAPP-AI1): Add New App shows which AI builds it, and **Change** offers every AI that is
  ready, with its models and effort. What is not ready says why. The choice counts for another try and for later changes too. It
  is never switched without telling you.
- **Speak what a new app should do** (NEWAPP-VOICE1): press **Speak** and talk as long as you like, with pauses, until you press
  **Stop**. The words are added to what is in the box. The text may now be 20,000 characters long (it was 400).
- **Let Kriya make the icon** (NEWAPP-ICON1): beside the ready-made shapes and colours. If the drawing can't be used, the app is
  ready all the same, with a ready-made icon. Right-click an app's icon → **Change icon** for another one, without building
  the app again. A web app now has its icon in the browser's tab as well.
- **An app you installed can use the microphone in the desktop app** (MIC-APP1), for example Live Captions. Kriya asks you once
  for each app: **Allow** or **Not now**. While it listens, a sign at the top names the app and has **Stop**. Only sound: never the
  camera, the screen or your location. Take it back in Settings → **Sign-ins** → **Connected apps** → **Microphone**.
- **Kriya and an app never listen at the same time.** The app's microphone also goes off for a meeting, dictation or Companion, when
  the screen locks, when the computer sleeps, and when the app is no longer on the screen.
- **Live Captions** says what to do when the microphone does not start, and keeps its captions after a restart. On Kriya's canvas it
  no longer sends the same news over and over.

### Your own apps can use Kriya

- **Connected apps** (Kriya SDK): Settings → **Sign-ins** → **Connected apps** makes a key for an app. The app can then turn speech
  into text, text into speech, or have one AI worker that can use only the app's own actions. You tick which. **Remove** cuts it off
  at once. Your chats, files and settings stay closed to it. How to: `docs/sdk/README.md`, with a client for JavaScript in `sdk/js`.
- **Live Captions**, a sample app: speak English, read Hindi. It comes with Kriya's source in `sdk/examples/live-captions` and runs
  in the OS view, in a browser or in a window of its own. It is not installed by itself.
- **One start screen** for Companion, the Meeting Coach and apps: the AI, its model and effort, and what is missing.

### AI engines

- **Companion and apps also run on Codex and Antigravity, and meetings on Antigravity too**, where their protection was tried:
  Codex 0.166.0 and Antigravity 1.6.4 or a later 1.6, both on Linux only. Elsewhere they stay off and the start screen says why.
- **Changed: meetings on Codex** now need Codex 0.166.0 on Linux. On a Mac, on Windows and with another version they no longer
  start there; use Claude Code or a local model. Before, Codex could still read files during a meeting.
- Fixed: an AI that is only busy is no longer reported as "The plan's limit is reached".

### Updates

- **The backup before an update keeps what matters first** (BACKUP1): memory, settings, sign-ins, chats, automations, approvals, skills,
  tools and app data. It still stops at 1 GB; then drafts and other big folders are left out, and the log names them. On a large
  install, memory could be left out before.

### Limits

- Live review doesn't run on Windows, and only with Claude or a local model.
- The Windows version was built and tested automatically. Nobody has tried it on a real Windows PC.

### Workers on a Mac

- **No more false failures** (MACGUARD1): a guarded Claude Code worker's commands that worked no longer end with exit code 1, and
  its scratchpad works. Its temp files are in its own private folder, and its shell no longer tries your start files (`~/.profile`).
- **"Denied"** is shown only for what the guard stopped. A command that failed for another reason says "failed".
- Workers may read the test browsers Playwright downloaded (`~/Library/Caches/ms-playwright`): only those, never a browser profile there.
  A worker can open pages with them and take screenshots.

## 0.5.10 (2026-12-28)

Hands-free sends sooner after your last word. In the OS view, Send and Mute finish what you are saying, the row of workers is
back, a page Kriya shows comes to the front, the phone's screen stays on, and Kriya installs as a real app. Kriya Host updates always update the right Kriya Host and say the real reason when they stop.

### Voice

- **Hands-free sends sooner**: it waits 1 second after your last word (it was 1.2). **Silence before sending** goes from 0.5
  to 3 seconds in steps of 0.1. A value you saved stays. It counts for Companion and for dictation too.
- **Silence before sending is easy to find**: in Settings → Voice (Express and Advanced), also in the OS view, and in the gear of
  Kriya's window. A change works at once.
- **Go on talking** (Companion and the OS view): what you say while Kriya still writes down your last sentence is the next
  message. Before, it was lost.

### OS view (Experimental)

- **Hands-free opens in the gear**: a bar shows how far Kriya is with measuring the room's noise, then that it is ready, or why
  it could not measure, with **Re-calibrate** and **Silence before sending**.
- **Kriya installs as an app from the OS view too** (OSPWA1): one app, the same as from Classic, without the browser's bar. It
  opens in the view you used last. Before, a phone only made a bookmark. If you have such an icon, remove it and install again. On a
  phone held sideways nothing lies under the camera.
- **Send and Mute finish what you are saying** (OSVOICE1): press **Send** while hands-free records, and it goes at once,
  together with what you typed and the files in the box, as one message. **Mute** sends what you said, then turns the
  microphone off. With nothing said, nothing is sent.
- **Throw a recording away** with the small **✕** beside "Recording", or Esc.
- **The row of workers is back** (OSSTRIP1): above the message box on a phone, and when Kriya's window is at the left or right.
  Press a worker to open it. On a phone, hold it for its details.
- **A page Kriya shows comes to the front** (OSCANVAS1), with the Whiteboard. While you type or talk it waits until you have
  finished. Automations and background jobs only show a note to press.
- **Two quick taps go to the home screen** (OSHOME1) on a phone: on a bar or an empty place. Your apps stay open.
- **The phone's screen stays on while you use the OS view** (OSWAKE1), with the setting Classic has: Settings → Voice →
  **Keep screen awake**. It needs https.
- Fixed: on a computer, files in the message box go along with what you say, and **Resend** shows in Kriya's window.
- Fixed: a very short, quiet word could leave a recording open (in Classic and Companion too).

### Kriya Host

- **An update always updates the Kriya Host that is connected** (HOST-UPD2), also when a computer has several.
- **The real reason:** when an update stops, Settings → Devices → Machines shows what the installer said, not "cut off".
- If a computer's Kriya Host settings name another Kriya, the update stops, changes nothing and asks you to join the computer
  again.
- **Joining can't replace another Kriya's connection by mistake.** To do it on purpose, add `KRIYA_HOST_HOME_EXPLICIT=1`. You
  also need it to join a Kriya whose address changed, when its join command names a folder (`KRIYA_HOST_HOME`).

### Settings

- Settings no longer waits for a slow Antigravity: when it is installed but not signed in, the first look after a start could
  take ten seconds. Now it waits 2.5 at most; until Antigravity answers, Sign-ins says **Not checked yet**.

## 0.5.9 (2026-12-27)

The Meeting Coach shows cards you decide, Kriya designs physical parts in 3D on the canvas, a tiny built-in voice works
without a download, **Update now** works on Linux, and Companion arrives as a Beta. The OS view, Kriya as a desktop of
apps, is there to try (Experimental).

**On Linux with 0.5.8:** run the installer command once more to get 0.5.9
(`curl -fsSL https://getkriya.in/install.sh | sh`). From 0.5.9 on, the **Update now** button does it.

### Meeting Coach

- **Cards you decide** (MEET-CARDS1): three or four cards show what to say or ask next, terms explained and what to be
  careful about, or anything you describe in your own words. A card can look in your context pack, a file or a folder,
  or ask Kriya; tap it for its details. Save several layouts, or ask in the chat ("in my meeting app, make the right
  card show what I should avoid"). Changing the cards during a meeting works from the next update on.
- **Side by side or stacked**: a wide strip or a narrow column; the desktop app remembers the place of each.
- **Its own AI model**: the engine, model and effort just for meetings; Kriya's own stays. If that engine fails in a
  meeting, one button goes back to Kriya's. Files and folders work with Claude Code and the local model. Antigravity
  can't run meetings yet: some of its own tools can't be switched off.
- **Names to hide** are hidden in your files, file names and context pack too, and with common endings ("Ramesh's",
  "रामने"). Another spelling is not found: add it to the list.
- What was heard while the connection was gone is sent when it is back, and **Stop** works then too.
- **Hide from screen sharing** (desktop app, on by default): Kriya asks the system to keep the coach window out of screen
  sharing. Windows leaves it out; on macOS 15 and later others may still see it when you share the whole screen. **Check
  it** shows Kriya's own capture of your screen; make a test call to be sure. Sharing only one other window or a browser
  tab always keeps the coach out. Not possible on Linux.

### Skills

- **3D Studio** (`3d-studio`, built in): ask for a physical part or gadget and get an interactive page on the canvas:
  sizes with sliders, physics (**Try it**), estimated loads (**Simulate**), build steps, and STL, STEP and 3MF files.
  It works offline; Open CASCADE (LGPL-2.1) is included as separate, replaceable files.
- **Kriya makes Office files** (`office-files`, built in): ask for a presentation, a document or a spreadsheet, or a change to
  one. Each .pptx, .docx or .xlsx is checked before you get it. They have not been tried in Microsoft Office yet.

### Voice

- **Paradee (tiny)** (NAT-TINYTTS1): a very small English voice that runs on any computer's processor. **Heart** is
  built in and speaks at once, offline; nine more voices (4.5 to 5.6 MB each) download when you choose them. The
  default voice does not change.
- **A model you choose downloads first** (NAT-MODELSAVE1): the one before stays in use until the new one is ready;
  Settings shows how far it is, and **Try again** when it failed.
- "Session already disposed" (NAT-VOICEDISP1): switching, stopping or restarting the voice engine no longer cuts off a
  request that is running. If the engine crashes, that recording is kept with **Resend** and hands-free goes on.

### Companion (Beta)

- **A small window that works on your computer** while you work in your own apps. It listens while it is open and answers
  in short text. It is in the ⋯ menu and in the tray or menu bar; nothing runs, listens or downloads before you open it
  and it starts. Say what you want, add to it while it works, or say "stop". You can switch it off in
  **Settings → Devices → Machines**.
- **It can use ordinary apps** (NAT-DESKCTL1) on the computer Kriya runs on: read the open window, click, type, press
  keys, scroll, open an app. Press **Set it up** once: that downloads the pinned `agent-desktop` 1.4.1 (Apache-2.0,
  SHA-256 checked). Your assistant can then use them from the chat too. Computers you joined under Machines are not part
  of this Beta.
- **It asks** before it sends, pays, deletes or installs, and before a button whose words it can't read. You can say yes to
  sending; paying and deleting need a click. A shell command that deletes outside its own folder waits for that click.
  It never types passwords and does nothing on a locked screen. **Stop** ends it at once.
- **Answers are text**: Companion never speaks. An answer or question stays until your next request.
- **It hears you from the first word**, also right after Start or after a result. When it heard you but could not make out
  the words, it says so. A short "Stop" is not held back.
- **A failure stays on show**: people talking in the room no longer take the error and its **Carry on** button away. **Leave it**
  puts it away.
- It works with Claude Code and your local models.
- **Desktop control is now a part of Companion.** If you had it on in an earlier build, it keeps working. If you had
  switched it off, Companion asks first.
- **Files first**: it makes sheets and documents as files and opens them in your app, instead of typing them in. Files with
  macros, and files that are not what their name says, are not opened.
- It never writes over a file you changed or still have open: it saves a new version beside it.
- **Faster**: a key or click takes about half the time, and it can do several steps in one go; it stops at the first surprise. Several file
  searches can run at the same time.
- Closing a window without saving asks for that by name: a yes for deleting something else does not cover it.
- The Mac permission steps are correct now: turn on "node".

### OS view (Experimental)

- **Kriya as a desktop** with your apps, widgets and wallpapers, and as a home screen on the phone. A new installation asks
  at the end of setup: Classic or OS view. If you have Kriya already, you stay in Classic; turn it on in **Settings →
  Devices → Machines**. **Switch to OS view** and **Switch to Classic** change it at any time; your work and your
  conversation are the same in both. While it is off, nothing of it loads.
- **Kriya works in the open app**, and you watch. **Stop** ends the work at once; **Undo** takes back the whole last request;
  **Show me** goes to what changed.
- **Your apps stay up to date.** Ask Kriya to add or change something, and the open app shows it at once, in every window and
  on every device. Kriya can also set a filter or open an entry in it for you. While you type in it, it waits.
- **Several windows at once.** Move them, pull any edge to change the size, put them away and bring them back. Each app opens
  at a size that suits it, and Kriya remembers yours.
- **Kriya's chat** has the model, the effort, **Compact** and **Clear** in its window. Attach files, see the steps, and press
  **Stop** at any time.
- **Three ways to talk**: hands-free, hold, or tap to start and tap to send. Green while Kriya listens, red while it records
  you, grey when muted. Hands-free measures the room's noise first, and a recording that could not be sent can be sent again.
- **Sheets, Document and Presentation** open .xlsx and .csv, .docx and .pptx files to look at: scroll, zoom, select and copy.
  Kriya changes the file, you see it at once, and it is saved by itself. **First copy** brings back the file as it was.
- **Files, AI Workforce and every installed tool with a page** are apps too. The **Whiteboard** has everything Classic has: tabs,
  versions, **Point & say** and **Review**. **Settings** is the full page, with Express and Advanced. In Files you can link a
  folder of your computer. **Look only** means that Kriya is told not to change anything there; it is not a lock.
- **Add New App**: right-click the desktop (**+** at the top on a phone), choose a Kriya desktop app or a web app others can
  open, say what it should do, and pick a name and an icon. A worker builds it while the icon fills up; then it opens from
  your desktop. A new app has to show changes by itself while it is open: Kriya checks that before you get it. Programs that
  install on your computer are not offered.
- **Known limits**: the files have not been tried in Microsoft Office. A presentation's PDF leaves out Hindi, Kannada and
  other Indian scripts for now. Keep a copy of important files. In some older apps, a change Kriya makes within about a
  quarter of a second of your own save shows only with the next change, or when you open the app again; nothing is lost.
  Letters you type in the instant such an app refreshes can be lost.

### Updates and install

- **The first request on a new install** no longer fails when Claude Code asks about a folder Kriya added: Kriya prepares
  its folders again, also those behind a link. If the question stays, Kriya names the folder and says what to do.
- **Update now on Linux** (NAT-LINUXUPD1), for a Kriya One installed with the one-line installer: the download is
  checked, Kriya restarts, and the page says how it ended. A new version that doesn't start is replaced by the one before.
- **After a restart of Kriya the assistant keeps its tools**: on Linux its running session went on without the browser,
  mail and other tools until it was started again. It is now started again by itself as soon as it is idle, and the
  conversation goes on.
- **A Kriya Host update that is cut off** (HOST-UPD1) (sleep, no network, power) ends finished or on the previous version, and
  is reported; the row says **Waiting for** meanwhile. On Windows it also goes back when its logon task can't be installed.
- **The browser check really starts the browser** (NAT-BRHEALTH1, NAT-BRRETRY1): when system libraries are missing on
  Debian or Ubuntu, Setup shows the `apt-get` command for them. **Retry** always tries again.
- **Linux sandbox** (NAT-SANDBOXUX1): **Check again** says **Sandbox works** once it does. The "restarted" notice comes only
  after a real restart and no longer moves the page.
- **Mac installer with `--name`**: a second Kriya that is not installed yet is no longer mistaken for the one that runs, and
  its **Roll back** aims at its own folders.
- **Stall reports** (NAT-STALLRPT1) are written where they should be, and a computer that slept is no longer reported as
  a stall.

## 0.5.8 (2026-12-22)

Hands-free hears your first word with compressed recordings too, and the model menus and the default model follow what
Claude Code offers, here and on joined machines.

### Voice

- **Hands-free keeps your first word** (HANDSFREE-PREROLL1): with the default recording format (compressed), a short
  first word such as "Hey" or "So" could be cut off. A hands-free recording now starts 1.0 s before the speech was
  noticed, in both formats (it was 0.6 s, and only in WAV); the live preview and **Resend** have it too. The recording
  stays compressed.

### Engines

- **Claude's models come from Claude Code** (CLAUDE-MODELS1): the model menus list what the installed Claude Code's own
  `/model` offers, asked at start, every 15 minutes and when a menu opens, so a new model (Opus 5.6, Sonnet 5.6) shows
  without a Kriya update. "Opus", "Sonnet" and "Haiku" mean the newest; earlier ones are under **Older models**. When
  Claude Code doesn't answer, only those names are offered. Opus 5.6 needs Claude Code 2.1.354 or later: the copy Kriya
  installed updates itself; your own updates with `claude update`.
- **The default model is the newest Opus** (CLAUDE-MODELS2): it was fixed to Opus 5.5, now it is Claude Code's `opus`.
  Other models you picked in Settings or in the header's menu stay; if you had picked Opus 5.5 in 0.5.7's Settings
  (which stored it as the default), you move to the newest Opus too. To stay on Opus 5.5, pick it under **Older
  models**.
- **Joined machines report their own models** (CLAUDE-MODELS3): Kriya Host asks that machine's Claude Code the same way,
  and Settings → Devices → Machines and the assistant's machine list name them. An older Kriya Host keeps working: it
  gives only the names (opus, sonnet, haiku, fable).
- Codex's own models are offered in the header's menu and in setup too, not only in Settings → Engines.
- **A new Linux computer without Claude Code** (ENGINE-CLI1): with the copy Kriya installs itself (`~/Kriya/cli`), the
  assistant could not start ("claude: not found"): the sandbox hid the link npm makes in `cli/bin`. It now sees
  `~/Kriya/cli`, read-only. Finishing setup before that download ended no longer leaves the assistant without it either.

## 0.5.7 (2026-12-18)

The Meeting Coach and dictation built into Kriya One, hands-free voice in every voice mode, Roll back to the previous
version from Settings, browser sound from any page, and macOS fixes.

### Voice

- **Hands-free in every voice mode** (NAT-HANDSFREE1): "Hands-free: send automatically when I stop talking" now works
  with the built-in voice, this browser's voice and speech servers alike (`web/handsfree.js`, no extra download). It
  measures the room's background noise for about 1.5 s (a "Calibrating background noise…" pop-up, then "Listening",
  with Re-calibrate), sends after a pause you choose (0.8–3 s, default 1.2 s) and does not listen while Kriya speaks.
  Older auto-stop and hands-free settings carry over. Voice-only mode has two tabs: **Hands-free** and **Tap to talk**.
- **Dictation in any app** (NAT-DICTATE1): in the Kriya One app, Settings → Voice → Dictation in any app (off by
  default). Press Ctrl+Shift+Space (⌘⇧Space on a Mac, or a shortcut you choose), speak, press it again: the words are
  typed where your cursor is, in any app, and your clipboard comes back afterwards. Optional **Stop when I stop
  talking** ends the take after a pause instead. It uses the speech-to-text chosen under Voice; nothing goes to the
  assistant. macOS asks for Accessibility to paste (until then the text is copied); Linux uses `xdotool` (X11) or
  `wtype` (Wayland), else the text is copied for Ctrl+V.
- **The Meeting Coach is part of Kriya One** (NAT-MEETPACK1): open it from the tray menu (**Meeting Coach**) or
  Settings → Meeting Coach. It opens as a narrow window kept on top, already signed in to this Kriya: no pairing, no
  separate app. It hears the meeting with Kriya's default speech-to-text (on a Mac and Windows also the call's sound),
  hides the names you list, and can ask Kriya a question its context pack can't answer (shown as the question, then
  the answer). The older Mac app still pairs, under "Older Mac app (optional)".

### Browser & devices

- **Live view sound from any page** (NAT-BRAUDIO1): the assistant's browser streams the page's sound to the live view
  on every native install (no PulseAudio needed), including streaming players (YouTube Music), sound inside web
  components and media that started before sound was turned on. Sound stays off by default and the admin setting
  still applies.
- **Clicker: full-screen chat and canvas** (NAT-CHATFS2): two new clicker actions, Chat full screen and Canvas full
  screen, to put on any button with Settings → Clicker… → Learn a button (they have no button by default, so the
  volume buttons still change the volume at once); a clicker grabbed by Kriya Host can use them too.
- **Long folder paths on macOS** (NAT-BRSOCK1): the assistant's browser starts even when the Kriya folder's path is
  long (its socket moves to a short private folder under /tmp).

### Install

- **Roll back to the previous version** (NAT-UPDBACKUP1): before every update Kriya takes a light backup of what
  matters (memory, skills, settings, automations, approvals, chat and session state, tool configs; not canvas history,
  workspaces or caches; the last 3 are kept in `update-backups/`). Settings → Updates → **Roll back to <version>**
  puts back the previous app and that backup; your data as it was is moved aside, never deleted. Also
  `install.sh --rollback`, `install-app.sh --rollback` and `install-app.ps1 -Rollback`. A new version that doesn't
  start is rolled back with the data too. The Mac and Windows apps keep one previous copy of the app.
- **Linux, installed with the one-line installer**: Settings → Updates now says to run the installer again (with the
  instance's `--name`), not to install a .deb or AppImage.
- **Stop and uninstall end a server that restarted itself** (NAT-ORPHAN1), and an update with `install.sh` never points
  `app/current` at itself and installs the new app's dependencies on every start path.
- **Installs where .sh or .ps1 downloads are blocked** (NAT-SHALT1): the installers mention the `.txt` copies
  (`getkriya.in/kriya.txt`, `kriya-win.txt`, `kriya-mac.txt`, `kriya-win-app.txt`), and `kriya-native` works without its
  extension. New one-page pilot install sheet: `docs/PILOT.md`.

### Security

- **A guarded git on macOS reads your git config** (NAT-SEATBELT1): the macOS sandbox lets a guarded `git` read
  `~/.gitconfig`, `~/.config/git/config` and `~/.config/git/ignore` (read-only, those files only); git credentials stay
  blocked.

### Workers & engines

- **Sessions resume in a symlinked folder** (NAT-SESSRP1): when the Kriya folder (or a host worker's folder) is reached
  through a symlink, such as /tmp on a Mac, a restart or update resumes the session instead of failing with "Session
  ID … is already in use".

### Tests

- The macOS test run no longer touches launchd, the test runner retries a folder that won't delete yet, the browser
  broker kills a Chromium that ignores SIGTERM, and a Claude host worker that never starts fails in 45 s with its
  screen instead of a 300 s time-out (NAT-TESTSAFE2, NAT-NODE22-1).

## 0.5.6 (2026-12-17)

Windows hotfix for user profiles with spaces in their username and fresh-PC PowerShell 5.1 installs.

### Install

- **Windows usernames with spaces (`C:\Users\First Last\...`) work reliably across every launcher**: fixed Windows
  PowerShell 5.1 unquoted `Start-Process -ArgumentList` splitting in `deploy/one/kriya-native.ps1` (`supervise`, `start`,
  `open`, background browser check) and `deploy/one/kriya-tray.ps1`, added Win32 `Quote-WinArg` / `Quote-WinArgs` quoting
  (handling spaces, quotes, and trailing backslashes) plus `Format-WinNativeArg` for `schtasks.exe /Create /TR` so logon
  tasks no longer fail with `ERROR: Invalid argument/option` on spaces in the user profile path. Also fixed `cmd.exe /d /s /c`
  outer quoting when spawning `.cmd`/`.bat` CLI shims (`claude.cmd`, `codex.cmd`, `npm.cmd`, `firebase.cmd`) inside
  space-containing user directories.
- **Fresh Windows PC `install-app.ps1` StrictMode fix**: synced the PowerShell 5.1 `Set-StrictMode` null-property guards
  into `deploy/one/install-app.ps1` (and `deploy/one/install.ps1`) so missing uninstall registry keys (`InstallLocation`),
  empty `BUILD_ID` / `current.txt` files, and incomplete `latest.json` manifests never crash fresh installs.

## 0.5.5 (2026-12-17)

Combined 0.5.4 + 0.5.5 release.

### Install

- **Node.js, Python (+ uv) and Git bundled in every native installer** (NAT-TOOLS1, NAT-TOOLS2): macOS (`.dmg`, arm64 & x64),
  Windows (`.exe`), and Linux (AppImage & `.deb`) installers now bundle pinned, SHA-256-verified `uv` 0.13.15,
  relocatable CPython 3.13.18 (`python-build-standalone`, PSF-2.0), and portable Git 2.56.1 (`desktop/dugite-native` on
  macOS/Linux without the 1 GB Apple Command Line Tools download, Git for Windows MinGit on Windows, GPL-2.0-only
  separate unmodified executable with licence & source notices) in `vendor/progtools` — zero first-start download.
- **Presence-decides `PATH` precedence (per tool independently)** (NAT-TOOLS2): if your computer already has a real `node`,
  `python3` (never counting macOS `/usr/bin` stubs without CLT or Windows Store `WindowsApps` aliases), or `git` on `PATH`,
  Kriya does not put its bundled copy on `PATH` and leaves your global binaries untouched (Kriya's own server still runs on
  its bundled Node.js by absolute path). Only missing tools expose Kriya's bundled copy. Guarded workers mount
  `vendor/progtools` read-only, set `PIP_REQUIRE_VIRTUALENV=1` and `UV_PYTHON_DOWNLOADS=never`, and keep npm/uv cache and
  prefix inside Kriya's folder so workers always install into a work-folder venv / local `node_modules` and never touch
  system Python or `~/.npm`.
- **Programming tools UI, verb & fallback fix** (NAT-TOOLS1, NAT-TOOLS2): Settings → System → **Programming tools** and
  Setup show where each runtime came from; the `programming_tools` verb reports status, links official installers for
  non-bundled toolchains (Swift/Xcode, Java, C/C++ compilers), and keeps on-demand fallback install only if a bundled copy
  is missing (with the `uv 0.13.15` `uv python find` fix using `UV_PYTHON_INSTALL_DIR` instead of `--install-dir`).

### Workers & engines

- **Worker toolset presets: Full, Shell + image + web, Custom…** (NAT-SHELL1): per-engine **Worker toolset** control in
  Settings → AI engines & models (built-in and open-source engines) and per-worker `toolset` override (`shell-web`, legacy
  `"shell"` alias preserved), with a plain note that it applies to workers only while the assistant keeps all its tools.
  Supported on Claude Code (`Bash`, `Read` when vision-capable, `WebSearch`, `WebFetch`), Pi (`bash`, `read` when
  vision-capable; Pi has no built-in web tool), and Qwen Code (`run_shell_command`, `read_file` when vision-capable,
  `web_search`, `web_fetch`), including joined-machine host workers via Kriya Host. Model vision is probed automatically;
  worker cards show **Tools the model got**.
- **`kriya-tool` and `kriya` shell CLI** (NAT-SHELL1): cross-platform shell helpers so slim-toolset workers can call
  Kriya's relayed tools and report progress/ask/finish from the shell, backed by per-worker scoped guard tokens and an
  ended-without-report safety net.
- **Pi probed context window and vision** (NAT-PI1): Pi open-source engines probe the model endpoint's context window and
  vision capability automatically.
- **Soft shell-first steering for Codex, Antigravity and OpenCode** (NAT-SHELL2): opt-in **Prefer shell + read-image + web
  only (soft steering via system instruction)** tick-box per engine and `shell_soft` per-worker override for engines that
  cannot hard-restrict tools, keeping full tools intact and shown as a separate **Shell preference** row on worker cards.

### Voice

- **Speech service language picker** (NAT-LANG1): choose a language per ASR (speech-to-text) and TTS (text-to-speech)
  service in Settings → Models & services and Setup/Settings → Voice, forwarded server-side to speech endpoints.

### Browser & devices

- **Chat & Canvas full-screen toggles with clicker scroll remap** (NAT-CHATFS1): independent **Chat full-screen** and
  **Canvas full-screen** toggles reachable via header/tab buttons, the `⋯` menu, `Esc`, and voice phrases (`"full screen
  chat"`, `"full screen canvas"`, `"exit full screen"`), remembered per browser tab session and coexisting cleanly with
  Review mode. While Chat full-screen is on, presentation clicker **Left / Right** scrolls chat up and down while **Up /
  Down** keep their normal action. `Esc` exits pane full-screen before the clicker claims it, and the `⋯` menu labels
  Review mode's shortcut as `R`.

## 0.5.3 (2026-12-15)

### Install

- **If no browser is found, Kriya installs one** (NAT-BROWSER1): the assistant's web browser uses the Chrome,
  Chromium, Microsoft Edge or Brave this computer has, first (Linux: the PATH, `/usr/bin`, `/opt`, `/snap`; macOS:
  `/Applications` and `~/Applications`; Windows: Program Files and your user's AppData). When there is none, the
  install and the upgrade (`kriya-native.sh install` / `restart`, `kriya-native.ps1 install` / `restart`, which the
  Windows setup and the Mac app's first start run) download Kriya's own Chromium once, with a progress line, using the
  Node.js Kriya runs on. A failed download never stops the install: Setup shows "Browser: not installed", why, and
  Retry. The first web page the assistant opens on a computer without a browser installs it too, and says so, instead
  of failing with "no Chromium found". Setup, Settings → System and `/healthz` show which browser is in use.
  `PLAYWRIGHT_BROWSERS_PATH`, when set, is the only place Kriya's own Chromium is looked for and installed. The browser
  profile the assistant already has stays on the browser that made it (a profile from 0.5.2 or earlier: Kriya's own
  Chromium, when it is there), so its sign-ins are kept; only a new profile takes the computer's browser.
- **The assistant starts after an upgrade from a system tmux** (NAT-TMUXV1): an instance that ran on the computer's own
  tmux (the one-line install, or the 0.5.1 app: Homebrew's tmux 3.8 on a Mac, the distribution's on Linux) kept that
  tmux server running across the upgrade to the app's bundled tmux 3.5a, on the same socket. The two versions can't
  talk ("server exited unexpectedly"), so the assistant never started until the computer restarted. Kriya now ends
  that old server of its own (`-L kriya-one-<name>` and its sign-in socket, never another one) with the tmux that
  started it, else with SIGTERM: when the server starts the assistant, and on `kriya-native.sh stop` / uninstall.

## 0.5.2 (2026-12-14)

### Install

- **Intel Mac (macOS 12+)** (NAT-MACX64): Kriya One as an app for Intel Macs from macOS 12 Monterey, built with
  Electron 43 and Node.js 22 LTS (the last of each built for macOS 12): `Kriya-One-<version>-x64-unsigned.dmg`, listed
  as "Intel Mac (macOS 12+)" on the download page. `install-app.sh` and the in-app Update take the Intel files on an
  Intel Mac, and stop before any download on a macOS older than 12. The one-line install (`kriya-native.sh`) on an
  Intel Mac below macOS 13.5 runs on Node.js 22.24.0, checked against its pinned SHA-256.
- **Kriya brings its own tmux** (NAT-NOTMUX1): the Mac and Linux apps ship tmux 3.5a, built from pinned, checksummed
  sources (libevent 2.1.12, ncurses 6.5, and utf8proc 2.9.0 on macOS, all linked in; licences in THIRD_PARTY_LICENSES.md),
  used before any tmux on the computer. A Mac without Homebrew's tmux now runs the assistant as it should. With no
  tmux at all, Claude Code runs on a pseudo-terminal instead of quitting as it starts, and the chat says why when it
  does quit. The package check runs the bundled tmux; the `.deb` no longer recommends tmux.
- **Native voice on Intel Macs** (NAT-MACX64-ONNX): the voice engine there is onnxruntime-node 1.19.2, the last with
  an Intel Mac build, so Settings → Voice sets up on-device voice instead of asking for attention again and again.
  When no engine build exists for a computer, voice says so and uses the in-browser voice.
- **Apple-chip Macs need macOS 13.5 or newer** (NAT-MACMIN1): the app said 13.0, but its Node.js 24 needs 13.5. The
  app (LSMinimumSystemVersion) and `install-app.sh` now say 13.5, and the installer stops early on an older macOS.
- **Linux** (NAT-LNX3): the sandbox step names Ubuntu's own bwrap profile when that is what blocks; "Check again"
  shows its result once; from an AppImage or a checkout, the sudo command copies `kriya-native.sh` to a root-owned file
  and checks its SHA-256 before running it. Settings → Updates explains the `.deb` and AppImage downloads instead of
  showing an Update button. The menu entry and icon are readable by every user. `kriya-host stop` also stops a Kriya
  Host that was started without systemd.
- **Updates** (NAT-UPD2): pre-release versions are ordered correctly (0.5.2-rc.1 before 0.5.2) in the server and the
  desktop app; a Mac instance in its own folder (`--data`) keeps `KRIYA_DIR` in its LaunchAgent.

### Workers & engines

- **Download progress everywhere** (NAT-PROG1): AI engines (also their updates to the latest version), the GitHub CLI,
  the Firebase tools, voice models, the voice engine and VS Code show MB done of the total, %, speed and time left in
  Setup, Settings and a top-bar chip. A failed download names its cause (offline, a TLS proxy, disk full, a stall, a
  checksum, a server error) and has a Try again button.
- **The worker strip** (NAT-WSTRIP1): the workers at work show above the message box as their engine's mark with
  their state (working, waiting for you, stalled, finished, failed) and the machine they run on; hover, keyboard or a
  tap opens the details, `+N` and "Workers ›" the rest. The message box grows with what you type, with no scrollbar
  until 8 lines. Engine marks from Simple Icons 16.41.0 (CC0-1.0), served by Kriya itself.
- **Engines follow the vendor's latest version** (NAT-AGY-VER1): Claude Code, Codex and Antigravity install the latest
  from the vendor's own channel (npm; Google's release manifest, its sha512 checked before unpacking), check it starts
  and keeps your sign-in, and go back to the previous copy when it doesn't. At start an older engine is updated in the
  background, at most once a day. Antigravity needs 1.5.30 or newer (also in Kriya Host).
- **When your Claude plan can't run Claude Code** (NAT-PLAN1): the chat and Settings → AI engines say so plainly and
  suggest another model or engine, instead of "session not ready (exited)"; any other exit at start says what Claude
  Code printed.
- **Company networks** (NAT-TLS1): Kriya and its engines trust the computer's certificate store, so downloads work
  behind a TLS-inspecting proxy whose root certificate is installed (on Node.js 22, through an exported bundle); an
  untrusted proxy is named as the cause. `NODE_USE_SYSTEM_CA=0` turns it off.
- **Antigravity sign-in on a Mac** (NAT-AGY-MAC1): Sign in with Google runs inside the engine sandbox, and "Use the
  Antigravity sign-in on this Mac" takes an existing sign-in from the Keychain (macOS asks first).

### Security

- Kriya Host's guard also hides the 0.5 folder layout of other Kriya One instances on the same computer (under
  `~/Kriya`, `$KRIYA_DIR` and the folders the installer recorded), and their VS Code data; the native workers' guard
  covers instances under `$KRIYA_DIR` too (NAT-SEC3).
- On macOS, Claude Code's commands run inside the guard again (NAT-SEC4).
- Host workers no longer pass the Kriya Host's folder to the commands they run, and joining or removing a Kriya Host
  from inside one of its own jobs is refused unless asked for explicitly (NAT-SEC5).
- Each Kriya Host on a computer has its own tmux server. A second Kriya Host's jobs started before the update keep
  running on the shared one until they finish (NAT-HOST6).
- Settings → Machines → a machine → Actions: **Allow sudo**, off by default; turning it on asks first (NAT-HOST6).

### Release and tests

- The Intel Mac app is built by `.github/workflows/build-native-mac.yml` on any ref (a tag push builds it), with a
  Mach-O check (every binary x86_64 and built for macOS 12) and a voice smoke test; `npm run release` takes it from
  `dist/macos-native-x64/` and checks its SHA256SUMS.
- `npm run test:node22`: the unit suite under Node.js 22 LTS, the Intel Mac app's runtime.
- The QA harness uses ports from 19700 and finds Playwright's Chromium on macOS (NAT-QA3).

## 0.5.1 (2026-12-14)

### Install

- **Kriya One for Linux as a desktop app** (NAT-LNX2): an AppImage (any distribution) and a `.deb` (Debian/Ubuntu),
  x86-64 and ARM64. The same app as on Mac and Windows: its own window, Kriya One in the app menu, the choice between
  running Kriya on this computer and connecting to a Kriya server; on this computer it runs Kriya as a systemd user
  service, so the assistant starts at login. The one-line installer offers it on a desktop (`--app` / `--no-app`).
  Removing the `.deb` stops and disables that service for every user who has one (your data in `~/Kriya` stays), and
  a service whose app is gone is skipped at login instead of restarting every 3 seconds (NAT-D1).
- **Ubuntu 24.04+: the `.deb` does the sandbox step itself** (NAT-LNX1b), and `scripts/verify-lnx1-ubuntu.sh`
  checks the whole fix on a default Ubuntu desktop.
- **Your services survive the move to 0.5** (NAT-MIG2): a `services.json` from 0.4 (speech, voice, model servers) is
  imported into 0.5's registry at start, by Backup → Restore, or with `kriya-native.sh import-services FILE`.
  Services already set up are kept; Docker's `host.docker.internal` becomes `127.0.0.1`.
- **No AI engine signed in** (NAT-UX7): the chat says "No AI engine is ready" with a link to Settings → Sign-ins,
  instead of "Couldn't reach the assistant: session not ready (exited)".
- `/healthz` reports the build on a Linux install from the sources tarball too (it carries `BUILD_ID`).

- **Add machine works on a native Kriya One.** The join command in Settings → Devices → Machines ended in a 404 on the
  0.5.0 native installs (`curl: (22)` after "Downloading kriya-host … from <your Kriya>"): only the old Docker image
  had the Kriya Host programs to hand out. Now, when your Kriya One has none of its own, the command downloads the
  official Kriya Host from getkriya.in (the one for your Kriya One's version, else the newest) and runs it only if
  its SHA-256 matches the portal's `SHA256SUMS`; otherwise nothing is installed. Linux, macOS and Windows
  (`install.sh`, `install.ps1`); a Kriya One that has its own downloads keeps using them.
- **Add machine works on Windows.** The PowerShell join command saved the downloaded Kriya Host as
  `kriya-host.exe.new` and then ran it to check its version, which Windows refuses ("Cannot run a document in the
  middle of a pipeline"), so it failed on every Windows PC. It now downloads to `kriya-host.new.exe`; the checksum
  is still checked before it runs, then its version, and only then does it replace `kriya-host.exe` (NAT-WIN-JOIN1).
- **Adding a computer that is already joined to another Kriya no longer takes over that join.** When
  `~/.kriya-host` (Windows: `%USERPROFILE%\.kriya-host`) is joined to a different Kriya, the install command leaves
  it alone and gives this Kriya a Kriya Host of its own, `~/.kriya-host-<host>-<port>` with its own service
  (`kriya-host-<host>-<port>`: systemd user unit, LaunchAgent or logon task) and jobs folder (`~/kriya-jobs-<host>-<port>`),
  and says so. The same Kriya again re-joins or updates in place, also when its folder is a named one. The Machines
  card says where the program comes from and which folder a computer joined elsewhere gets.
- **A release now runs "Add machine" end to end** (`scripts/e2e-add-machine.mjs`, docs/RELEASING.md step 5c): it
  takes the command exactly as the card prints it, runs it on the same computer in a scratch home (fresh, and with a
  join to another Kriya present), and checks the checksum, the machine online, a task job on it and the other join
  untouched, then removes the machine. Linux runs it automatically; on a Mac and a Windows PC it lists the steps.

### Update

- **Update Kriya One from inside the app (Mac and Windows).** Settings → System shows when a newer Kriya One is out,
  with what changed, and an **Update** button that runs the same checked one-line installer inside the app; a chip in
  the top bar says so too. A desktop window left open while its app was replaced relaunches itself from the new copy,
  never in the middle of a reply.
- **After an upgrade the assistant moves to the new build by itself.** The idle main session restarts onto the new
  version, with its tools; it waits while a reply is under way.

### Windows

- **A frozen Kriya One on Windows is really restarted.** Opening the app or Restart could leave a hung server running
  (PowerShell was started without a console and quietly did nothing); now the script runs, and the app stops the
  frozen server itself when needed. `kriya-native.ps1 stop` and `restart` stop the whole tree.
- **Stopping Kriya One never takes other programs with it.** A stale process id reused by another program is left
  alone, and a task on another computer is no longer failed by a short reconnect.
- **Kriya Host on Windows gives an engine job copies of its sign-in files, never links** (engine jobs on Windows stay
  off by default until checked on real PCs).

### Voice

- **Voice models that suit your computer.** "Auto" now looks at your memory, processor and graphics card and, once, runs
  a short speed test (a few seconds, never while you are talking) to pick the listening and speaking models; Settings →
  Voice → How voice runs here says what it picked and why, with **Re-test this computer**. A computer without AVX, or
  whose engine crashed, is never tested.

### Code

- **VS Code on the canvas in the native edition.** The Docker edition had VS Code in the browser; the native one now
  gets it too, on Mac (Apple silicon and Intel), Windows (x64) and Linux (x64 and Arm): the first time you or the
  assistant open VS Code, Kriya downloads code-server 4.150.0 for your computer (about 210 MB, checked against its
  pinned SHA-256 and its licences) into `~/Kriya/vscode`, and the canvas shows the download until VS Code is there.
  It starts on demand behind Kriya's sign-in on the canvas origin and stops after 15 minutes without use; the
  assistant's `code_open`, `code_diff`, `code_focus`, `code_run` and `code_state` work against it. Settings → VS Code
  shows whether it is installed, downloading or ready (Download now, Try again, Remove). When it can't be downloaded
  (offline, no build for the computer, or `KRIYA_VSCODE_DOWNLOAD=0`), the assistant offers to open the folder in the
  VS Code installed on your computer instead.

### Kriya Host

- **Host workers start on Linux computers where the sandbox uses bubblewrap.** When `node` (or an npm-installed
  `claude` or `codex`) was reached through a link in your home folder, such as `~/.local/bin/node`, the sandbox hid
  the link and the worker quit at once with `/usr/bin/env: 'node': No such file or directory`. The links to a job's
  programs are now recreated inside the sandbox (NAT-HOST5).

### Releases

- **Every release checks its packages as people get them** (docs/RELEASING.md, steps 4b and 5d):
  `scripts/package-check.mjs` checks that the release folder, an installed copy and each desktop bundle have and
  serve every file they must, with their checksums (NAT-PKG1), and `test/real-env/installed.mjs` installs the release
  with the public one-liner, fresh and over the previous version, then runs Add machine and the walkthroughs on it
  (NAT-TEST2).

### Known limitations

- **The apps are not signed by Apple or Microsoft yet** (docs/install.md says how to open them the first time).
- **Kriya Host's file guard and the macOS command sandbox get further hardening in 0.5.2.**

## 0.5.0 (2026-12-12)

The first public native-only release: Kriya One now runs straight on your Mac, Windows PC or Linux computer, with no
Docker, no VM and no container.

### Install

- **Native only: no Docker.** Kriya One is a desktop app on macOS and Windows and a background service on Linux. It
  runs on the computer itself with its own Node.js; Docker, Colima, Podman and WSL are no longer needed or used.
- **Install or update in one line.** macOS: `curl -fsSL https://getkriya.in/install-app.sh | bash`. Windows
  (PowerShell): `irm https://getkriya.in/install-app.ps1 | iex`. Linux: `curl -fsSL https://getkriya.in/install.sh | sh`.
  Each one downloads only over HTTPS from Kriya's release hosts (a redirect to any other host is refused), checks the
  download against the release's `SHA256SUMS` before anything on your computer changes, and can be run again at any
  time: it updates when there is a newer version and does nothing otherwise.
- **Or download it.** The macOS `.zip`/`.dmg` and the Windows `Setup.exe` are listed with their SHA-256 next to the
  links, and docs/install.md shows how to get past the "unsigned app" warning once (macOS: Open Anyway; Windows: More
  info → Run anyway). The first time an unsigned app is opened from the download, it shows the same steps.
- **Updating is safe over a running Kriya.** A reply in progress is waited for, Kriya restarts on the new version
  (the server and the window, not just one of them), and if the new version doesn't answer, the one you had comes
  back by itself. Your chats, settings, sign-ins and files are never touched.
- **Linux: the one-liner has the same guarantees as Mac and Windows** (pinned HTTPS hosts, the `SHA256SUMS` check,
  the restart over a running instance with the old version put back if the new one fails), and it still asks once to
  set up Kriya's sandbox on Ubuntu 24.04 and later.
- **Windows: Kriya starts reliably**, also on slow PCs: the window waits for the server with a clear "Starting Kriya…"
  note instead of giving up, and the server is always started with Windows' own PowerShell.
- **An older Kriya One 0.4 on the same computer is left alone.** If `~/Kriya/<name>` still belongs to Kriya One 0.4,
  the new installers, the app and `kriya-native.sh` refuse to reuse its settings file or port and say how to move
  over (or to install the new one under another name).
- **macOS: no "….zip.part: No such file or directory"** from the one-line installer while the download starts.
- **Windows: Kriya starts at sign-in also when your user folder has a non-English letter** (for example
  `C:\Users\José`). The small launcher Windows runs at sign-in was saved in a way Windows read as a different folder
  name, so nothing started; it is now saved as Unicode.

### Workers & engines

- **Sign-in status you can trust.** Settings shows an engine as signed in only when an assistant can really use that
  sign-in, checked the same way a chat runs (same sandbox, same home folder). When Kriya can't check, it says why
  and how to fix it, instead of guessing. Codex and Antigravity sign-ins are checked correctly on a working Mac again.
- **Switching engines mid-conversation works.** The master and workers can move between Claude Code, Codex and
  Antigravity: the conversation is carried over, the console marks the switch, and the chat says "Now on …".
- **A verbose console for every engine.** Each turn shows the engine, the model and effort, every tool call and its
  result, and a clear end of turn; earlier turns stay readable after a switch.
- **Codex in the macOS sandbox** reaches the internet (it now reads the system's certificates), and its sign-in is
  kept in a file Kriya can use instead of the Keychain.
- **Codex reads "signed in" on a Mac.** The sign-in check started Codex in a folder its sandbox doesn't allow, so
  Settings offered "Sign in with ChatGPT" to a Codex that was already signed in. The check now runs in its own folder.
- **Windows: Antigravity starts in Kriya's sandbox.** Every Antigravity reply failed with "The path cannot be
  traversed because it contains an untrusted mount point". Kriya linked agy's sign-in and settings into the
  assistant's home folder, and the sandbox may not follow such links. On Windows Kriya now copies these files instead
  of linking them (also Codex's sign-in and the skills folders), puts a refreshed sign-in back after each turn, and
  removes the links an earlier build left.
- **Windows: "Sign in with Google" for Antigravity opens the sign-in page**, not an empty Chrome window. Kriya now
  asks agy for the link instead of letting it open a browser from a hidden process, and opens it itself (in the app,
  the way any link opens).
- **Windows: "Use the Antigravity sign-in on this PC".** When Antigravity is signed in on the PC (in Windows
  Credential Manager, which Kriya's sandbox can't read), Settings offers to copy that sign-in into Antigravity's own
  sign-in file. Kriya keeps the copy only if the sandboxed check then says signed in, and puts everything back
  otherwise. A short test reply on the smallest model confirms it: "Signed in · checked with a test reply". The
  **Check with a test reply** button does the same for any signed-in Antigravity, on every OS.
- **A sign-in tile's long note wraps on a phone.** On Linux without the sandbox set up, the Antigravity tile's note
  (with the install path in it) made Settings → Sign-ins wider than a phone's screen.
- **Antigravity's tool calls show their real names in the chat.** The activity under a reply said "call_mcp_tool"
  for every tool Antigravity used (the web browser, Kriya's own tools); it now names the tool, as for Claude Code and
  Codex, and marks a failed call as failed. Kriya also counts an Antigravity assistant's own workers correctly again.

### Browser & devices

- **The web browser (and Kriya's other tools) work with every engine.** With Antigravity or Codex as the assistant's
  engine on a Mac, and with every engine on Linux and Windows, a tool's server ran inside the engine's sandbox, which
  hides the tools' own data folder, so opening a page failed with "EPERM … browserd.log". The engine now gets a small
  relay, and Kriya starts its own tools outside the sandbox, as it always did for Claude Code on a Mac. The engine
  still can't read the tools' data, Kriya's state, the vault or `secrets.env`. Tools the assistant wrote itself stay
  inside the sandbox.
- **After an update, the web browser runs the new version.** The browser's background helper keeps running when
  Kriya restarts, so after an update the old version's helper went on serving the new Kriya. Kriya now stops a helper
  from another version when it starts (and before the browser is used), and your open tabs come back.

### Voice

- **Voice fits a low-memory PC.** On a computer with less than 6 GB of memory, voice sets up the smallest models
  (Moonshine tiny for listening, Kitten TTS nano, 23 MB, for speaking) and names them with their sizes. A native
  install that saved the earlier default (Supertonic 3, 399 MB) switches to Kitten nano once, says so in the chat,
  and from then on keeps the model you pick in Settings → Voice → Models.
- **Voice on a processor without AVX.** On an older PC (for example an Intel Celeron without AVX) the voice engine
  crashed during setup. Kriya now checks the processor first, and also stops after two crashes of the voice engine:
  voice then runs in the window itself (in-browser voice), and Settings → Voice → How voice runs here says why. A
  forced retry in Settings tries the engine again.

### Security

- **Linux: Kriya's sandbox on Ubuntu 24.04 and later.** Ubuntu's AppArmor rule stopped bubblewrap, so no assistant
  could start. Setup and Settings → Protection now say why, give the one command that fixes it (`sudo sh …/kriya-native.sh
  sandbox-enable`, asked once, never silent) and a **Check again** button. The fix covers only Kriya's own copy of
  bubblewrap; the rest of the computer keeps the restriction. `sandbox-status` and `sandbox-disable` check and undo it.
- **The release app can't be turned into a debugger.** Electron's "run as Node", `NODE_OPTIONS` and `--inspect`
  switches are fused off in release builds, the app refuses `--remote-debugging-port`, and every release bundle is
  checked for test hooks before it ships.
- Kriya still never runs an assistant outside its sandbox: when the sandbox can't start, chats wait and Settings says
  what to do.

### Kriya Host

- **Kriya Host's own tests never touch the machine's Kriya Host settings.** Run on a machine where Kriya Host runs
  (as a host worker does), its tests overwrote the live `config.json` (the Kriya address and key emptied), and the
  machine dropped off Kriya. The tests now always use a folder of their own, and under `go test` Kriya Host refuses
  to write a settings file outside the temp folder.

### Releases

- **A browser walkthrough is part of every release.** `scripts/e2e-browser-walkthrough.mjs` has the assistant open
  a web page and click a link with each signed-in engine (Claude Code, Codex, Antigravity) on a real install, and
  says PASS, FAIL or SKIP per engine. Every release runs it on a Mac, a Windows PC and a Linux computer
  (docs/RELEASING.md, step 5b); `test/nat-td1-tool-data.test.ts` checks the same kind of bug in CI.
- **The browser walkthrough reads every engine correctly**: Antigravity's browser steps, its errors in words
  instead of "[object Object]", only the errors of this run, and `--instance` on Windows (where it built an address
  with no port).

### Known limitations

- **No automatic move from the Docker version (0.4.x).** 0.4 keeps its files in `~/Kriya/<name>/data` (your memory in
  `data/master/memory`). Remove it (`kriya-one uninstall`, its files stay), move its folder aside, install 0.5.0,
  bring over what you want to keep, and sign in to your engines again. From 0.5.0 on, Settings → System → Backup
  saves and restores your settings, skills and memory.
- **The apps are not signed by Apple or Microsoft yet.** The first time, macOS asks you to choose **Open Anyway**
  (System Settings → Privacy & Security) and Windows SmartScreen asks you to choose **More info → Run anyway**
  (docs/install.md). The one-line installers do this for you.
- **No Update button in the app yet** (0.5.1). To update, run the same one-line installer again.
- **No VS Code in the native app yet.**

## 0.4.19 (2026-12-10)

Patch release improving macOS Colima reliability and default memory sizing in `install.sh`, plus fixing OCI label
extraction in the remote `linux/amd64` image builder.

### Install & Build

- **macOS Colima stale-VM auto-recovery & half-RAM default sizing**: when `colima start` reports "already running" or
  exits after an unclean VM shutdown while its Docker socket does not answer, `deploy/one/install.sh` now waits
  briefly, forces a clean restart (`colima stop -f`, clears any stale non-symlink socket, then `colima start`), and
  updates manual recovery hints accordingly. Default macOS memory sizing (`mac_default_memory`) now subtracts the 2 GB
  VM overhead from half the Mac's RAM (3g–8g) so the total Colima VM stays within half of host memory (for example, 6 GB
  container + 2 GB VM = 8 GB on a 16 GB Mac instead of 10 GB).
- **Remote `linux/amd64` builder OCI label extraction**: extract `scripts/licenses-in-image.mjs` alongside
  `scripts/release-notes.mjs` in `scripts/amd64-builder/remote-build.sh` so `KRIYA_LABELS_B64` is populated
  automatically during remote `amd64` image builds.
- **Known security advisories not fixed yet**:
  - **The image's own `npm` keeps `tar` 7.5.24**: CVE-2026-140118, CVE-2026-140119, and the other advisories fixed only
    in `tar` 8 (CVE-2026-140229 to CVE-2026-140252; 19 High and 1 Medium) remain listed for npm's copy only. npm 11/12
    still requires `tar` 7 (installing packages fails on `tar` 8); npm unpacks only checksum-verified packages from the
    npm registry as the non-root assistant user, and these advisories are denial-of-service (out-of-memory), not code
    execution. Both VS Code in the browser (`code-server`) and `firebase-tools` ship `tar` 8.1.5 with these fixed.
  - **`firebase-tools` 15.38.1 transitive Medium advisories** (no High/Critical): `@opentelemetry/core` 1.30.1
    (CVE-2026-54285), `glob` 10.5.0 (CVE-2026-118773, CVE-2026-144291), `minimatch` 9.0.9 (CVE-2026-118764,
    CVE-2026-140006), and `uuid` 9.0.1 (CVE-2026-41907). Each requires an upstream major upgrade in `firebase-tools`;
    Kriya One runs only `firebase login --no-localhost` as the server and the Hosting emulator as the assistant user.
  - Ubuntu `linux-libc-dev` (kernel headers only; the container uses the host kernel) and Ubuntu `gh` 2.45.0, as in
    earlier releases.

## 0.4.18 (2026-12-10)

End-to-end Firebase project & service provisioning from the upgraded New App Wizard, trusted container-worker publishing,
automatic canvas lifecycle tagging and Markdown rendering, liberal `systemd --user` scope isolation with machine health
telemetry for Linux host workers, non-admin Windows Kriya Host setup, xterm.js and heavy-SPA browser fixes, worker
startup retry, and clearer Voice, phone, sandbox, and image-quota feedback.

### Publishing & Canvas

- **End-to-end Firebase project provisioning & upgraded New App Wizard**: create new GCP/Firebase projects and provision
  Hosting sites, Web App public SDK configs, Cloud Firestore databases, and Firebase Authentication behind one owner
  approval card (`publish_create_project` / `publish_provision`, available to master and trusted container workers
  without exposing tokens; Service Account-only keys are rejected cleanly). The New App Wizard fetches connected
  Firebase projects & Hosting sites, lets you pick an existing site or create a new project/site, creates
  `/agent/workspaces/<slug>` and `app.json` immediately on accept, and surfaces preview errors with actionable fix hints
  in the Publish / Status panel.
- **Firebase Hosting previews & container-worker publishing**: omit `type` on Hosting release payloads whenever
  `versionName` is set, detect and create missing Hosting sites (`publish_create_site` / `create_site: true` with
  free-suffix suggestions when a site ID is globally taken), and allow trusted container workers to plan, preview, and
  request live deploys through the exact same owner approval card without exposing Firebase tokens (untrusted workers
  remain blocked).
- **Automatic canvas lifecycle tagging**: tag canvas items as **Temporary**, **Permanent**, or **Undecided**
  automatically (or explicitly via `canvas_show` / `canvas_open_tool`), with a compact lifecycle pill & one-click
  segmented picker in each item bar (sticky across future updates once you change it), a **Canvases** switcher drawer
  with filter chips, and non-destructive **Close all temporary** (closes tabs only; keeps files and versions).
- **Canvas Markdown file rendering & app sandbox diagnostics**: render `.md` / `.markdown` files passed to
  `canvas_show({ file })` through the same light/dark Markdown HTML pipeline instead of triggering browser downloads,
  and show secret-scrubbed log tails plus writable-path hints (`$APP_DATA`, `/shared/<app>/`, `/tmp`) on canvas app
  `start.sh` crash/error pages and docs.

### Workers, Voice & Devices

- **Host worker scope isolation, reaping & machine health**: run Linux host workers and tasks inside per-job
  `systemd --user` transient scopes with liberal defaults (`TasksMax=4096`, `MemoryMax` off), deterministic
  cgroup/process-tree reaping and stale-scope cleanup (scoped strictly to each Kriya Host instance), lightweight machine
  health telemetry (load, conntrack %, per-worker procs/RSS) with warning chips, and optional collapsed **Advanced
  limits** in Settings → Devices → Machines.
- **Worker startup recovery, phone action clarity & Antigravity image quota notes**: automatically retry once when a
  worker exits immediately on startup or post-restart resume with zero output and no tool events, clarify `phone_action`
  guidance when no Kriya Android companion app is connected (distinguishing Android actions from the desktop control
  panel), and distinguish Gemini text model quota from Nano Banana image-generation rate limits in `/usage` and failure
  notices.
- **Web browser xterm.js & heavy-SPA fixes**: fix typing, multi-line paste, and live-view `Ctrl+V` / `Cmd+V` clipboard
  forwarding into xterm.js terminals, and bound DOM walks, popup scans, and CDP `Runtime.evaluate` timeouts with low-RAM
  container flags so 30k+ node SPAs stay responsive without wedging.
- **Voice setup & settings hidden URL validation fix**: disable hidden server URL inputs (`tts-url`, `asr-url`) and
  mark them to avoid password-manager autofill when Voice is set to Browser or Off, and validate server URLs visibly
  with a clear inline error so setup and Voice settings never silently fail to save on a hidden field.

### Install & Security

- **Windows Kriya Host non-admin logon & installer improvements**: automatically fall back to a hidden per-user
  Startup-folder launcher with PID tracking when `schtasks /Create` returns Access denied, skip `join` in `install.ps1`
  when already joined to the same URL, and resolve custom-home `kriya-host status` relative to the executable when
  `KRIYA_HOST_HOME` is unset.
- **Release notes Known advisories gate**: preserve and include Known advisories in `dist/release-notes/github.md` and
  fail the `--check-github` release gate if dropped from the visible top section.
- **Known security advisories not fixed yet**:
  - **The image's own `npm` keeps `tar` 7.5.24**: CVE-2026-140118, CVE-2026-140119, and the other advisories fixed only
    in `tar` 8 (CVE-2026-140229 to CVE-2026-140252; 19 High and 1 Medium) remain listed for npm's copy only. npm 11/12
    still requires `tar` 7 (installing packages fails on `tar` 8); npm unpacks only checksum-verified packages from the
    npm registry as the non-root assistant user, and these advisories are denial-of-service (out-of-memory), not code
    execution. Both VS Code in the browser (`code-server`) and `firebase-tools` ship `tar` 8.1.5 with these fixed.
  - **`firebase-tools` 15.38.1 transitive Medium advisories** (no High/Critical): `@opentelemetry/core` 1.30.1
    (CVE-2026-54285), `glob` 10.5.0 (CVE-2026-118773, CVE-2026-144291), `minimatch` 9.0.9 (CVE-2026-118764,
    CVE-2026-140006), and `uuid` 9.0.1 (CVE-2026-41907). Each requires an upstream major upgrade in `firebase-tools`;
    Kriya One runs only `firebase login --no-localhost` as the server and the Hosting emulator as the assistant user.
  - Ubuntu `linux-libc-dev` (kernel headers only; the container uses the host kernel) and Ubuntu `gh` 2.45.0, as in
    earlier releases.

## 0.4.17 (2026-12-10)

Put apps online per app (New App Wizard + Firebase Hosting), sign in to GitHub for `git` and `gh` without exposing
tokens (including host workers on your machines), a real-time Meeting Coach for any meeting, an owner Developer
terminal with full key capture, native Antigravity and link-and-code engine sign-in on joined machines, one-click
phone access, open internet reach for container commands, and hardened PATH/command-jail isolation.

### Publishing & Canvas

- **Put it online, per app**: describe the app you want and the **New App Wizard** opens on the canvas. It reads the
  description (including negations, personal scope, browser-only, installable/PWA, and offline hints), picks the data
  layer (browser storage, serverless Firestore with Google sign-in, or Postgres), asks only what it couldn't tell, and
  proposes a stack with its cost and alternatives. Each app keeps its choices and publish state in `app.json` and gets
  a **Publish / Status** panel on the canvas: plan → preview (with the local Hosting emulator, running as the
  assistant's user and stopped cleanly) → approval card naming the app, project, site and files → live on Firebase
  Hosting → status → rollback.
- **Firebase / Google Cloud sign-in out of the box** (Settings → Accounts): sign in once with a link and a code or a
  least-privilege service account. The container image now ships checksum-pinned, root-owned `firebase-tools` 15.38.1
  (with `tar` 8.1.5) so sign-in and previews work immediately; deploys upload the exact approved bytes without
  following symlinks, credentials are sealed with the separate vault key and renew automatically, rollbacks are bound
  to the approved site, and Firestore rules checks block open or always-true rules.
- The `canvas-app` skill keeps the one-off page vs. Kriya tool rule alongside the New App Wizard.

### Accounts, GitHub & Engines

- **Sign in to GitHub with GitHub CLI** (Settings → Accounts): link-and-code sign-in with **Open GitHub** and a QR
  code, fewer permissions by default, and an option to import a Developer terminal `gh auth login` session. The
  assistant's `git` and `gh` use Kriya's sign-in through the credential broker without ever seeing the token: `gh auth
  status` reports the brokered sign-in, while `gh auth token`/`login`/flag-traversal/proxy-CA exfiltration and
  `gh api --verbose` are blocked, and `git` refuses user-added credential helpers after Kriya's.
- **GitHub for host workers on joined machines**: host workers use the machine's own `~/.config/gh` login (granted
  read-only by the host guard) when present, or fall back to Kriya's GitHub sign-in per push through Kriya Host
  without writing tokens to disk (audited per request; requires the updated Kriya Host).
- **Antigravity and engine sign-in on joined machines** (Settings → Devices → Machines and Settings → Accounts):
  install Antigravity natively on joined machines, and sign in to Claude Code, Codex and Antigravity remotely with a
  link and a code (one sign-in per engine, links verified against each engine's own domain, pasted codes never echoed).

### Meeting Coach

- **Meeting Coach for any meeting** (sales pitch, client meeting, interview, negotiation, therapy, and more): pair a
  Mac app with a 6-digit code (Settings → Meeting Coach → Pair a Mac) to receive a scoped coach device token for
  `/api/coach/ws`. During a session, the paired Mac streams de-identified transcript lines (with deduplicated
  `push.ack`) and a long-running coach worker answers with up to 3 short nudges grounded in a context pack. Paired Macs
  can be revoked immediately.
- **Context packs drafted in chat**: describe the meeting and the assistant drafts a Markdown context pack on the
  canvas (`meeting-coach-pack` skill; verbs `coach_pack_list`, `coach_pack_get`, `coach_pack_save`, and
  approval-gated `coach_pack_delete`), which freezes on your confirmation. The paired Mac lists packs via
  `GET /api/coach/packs` and starts sessions by pack name or ID; Settings → Meeting Coach → Context packs shows a
  read-only list with each pack's ID and a Copy button.
- **Suggest now & pause**: the Mac can request advice immediately (`transcript.push` with `now: true`, or
  `nudge.request`), one turn in flight at a time, and pause/resume sessions (`session.pause` / `session.resume`) for
  up to 60 minutes without hitting the 15-minute auto-stop. Details: `docs/kriya-one/MEETING-COACH.md`.

### Developer Terminal & Devices

- **⋯ → Terminal** (owner developer shell) and **⋯ → Agent console** (renamed from the previous Terminal view): after a
  one-screen warning, open an unjailed developer shell in the container where `apt install` runs through `upa-install`
  and persists across updates.
- **Full keyboard capture in Terminal, Agent console and VS Code**: Enter, Tab completion, Esc, F8 and the clicker stay
  inside those surfaces instead of triggering Kriya shortcuts or voice; click **Exit terminal keys**, press
  `Ctrl+Shift+Esc`, or click outside to return shortcuts to Kriya.
- **One-click phone access** (Settings → Devices → Open Kriya from other devices): turn on Tailscale HTTPS with a QR
  code through Kriya Host on this computer without opening a terminal; Windows `install.ps1` adds
  `kriya-one https on|off|status` so the control app's phone toggle works on Windows too.

### Install & Host Guard

- **Host workers: open guard, key files hidden**: the host guard limits files only (the network toggle is removed,
  Docker is always reachable, `~` is grantable) while hiding named sensitive locations (SSH/GPG keys, Claude Code, git
  and Kriya credentials, browsers, cloud configs, password stores; `~/.config/gh` is read-only). Update Kriya Host on
  joined machines for the new guard rules, native Antigravity, engine sign-in and phone access.
- **Safer multi-instance installs**: `install.sh` asks before installing a second Kriya One under an unknown name
  (defaulting to no), prints the display name plainly, names any existing instance holding a requested port, and
  provides the real install command with the active instance's name.

### Security

- **Nothing the assistant writes runs as root or as Kriya**: the container image, entrypoint, and server look up
  programs strictly in system directories (never `~/.local/bin` or `~/.npm-global/bin`), while assistant sessions keep
  their own PATH. Git in assistant repositories (VS Code diffs, code graph file lists) and Claude Code version checks
  run as the assistant user, never as the server.
- **Commands in Kriya One can reach any website**: curl, git, npm, pip, APIs and downloads inside the container now
  connect to any host and port without maintaining an allow-list (`state/jail-net.json` and the "Extra hosts" setting
  are removed). Private/LAN addresses stay reachable; cloud metadata addresses (`169.254.169.254` and equivalents),
  link-local addresses, Kriya's own ports, and other sessions' local test servers remain blocked, and connections stay
  logged.
- **Command jail: `~/.claude` narrowed for the master**: the master's shell commands can read and write its Claude Code
  memory and session data (`~/.claude/projects`, `todos`, `plans`, shell snapshots), while credentials
  (`.credentials.json`), `~/.claude.json`, `settings*.json`, `hooks/`, `plugins/`, `ide/`, and `backups/` stay blocked
  and `agents/`, `commands/`, `skills/`, `CLAUDE.md`, `rules/`, and `output-styles/` stay read-only. Workers keep
  `~/.claude` hidden as a whole.
- **Known security advisories not fixed yet**:
  - **The image's own `npm` keeps `tar` 7.5.24**: CVE-2026-140118, CVE-2026-140119, and the other advisories fixed only
    in `tar` 8 (CVE-2026-140229 to CVE-2026-140252; 19 High and 1 Medium) remain listed for npm's copy only. npm 11/12
    still requires `tar` 7 (installing packages fails on `tar` 8); npm unpacks only checksum-verified packages from the
    npm registry as the non-root assistant user, and these advisories are denial-of-service (out-of-memory), not code
    execution. Both VS Code in the browser (`code-server`) and `firebase-tools` ship `tar` 8.1.5 with these fixed.
  - **`firebase-tools` 15.38.1 transitive Medium advisories** (no High/Critical): `@opentelemetry/core` 1.30.1
    (CVE-2026-54285), `glob` 10.5.0 (CVE-2026-118773, CVE-2026-144291), `minimatch` 9.0.9 (CVE-2026-118764,
    CVE-2026-140006), and `uuid` 9.0.1 (CVE-2026-41907). Each requires an upstream major upgrade in `firebase-tools`;
    Kriya One runs only `firebase login --no-localhost` as the server and the Hosting emulator as the assistant user.
  - Ubuntu `linux-libc-dev` (kernel headers only; the container uses the host kernel) and Ubuntu `gh` 2.45.0, as in
    earlier releases.

## 0.4.16 (2026-12-08)

Canvas apps with a backend work on the first try and never fail silently: an app's server can save where you ask
(for example /shared), the assistant checks its canvas itself before it says done, and a refused file or a failed
start is said in plain words, on the canvas and in the chat.

### Canvas

- **An app with a backend** (a folder with `index.html` and `start.sh`): `canvas_show` starts it, asks it for its page
  and answers whether it works, or the error and the last lines of its log. A broken app shows that error page on the
  canvas (light and dark) instead of a blank one. Each app gets its own data folder (`$APP_DATA`, kept across
  versions).
- **The assistant can see its canvas**: the new `canvas_check` loads an item as you see it and reports its text,
  whether it is blank, script errors, failed requests, screenshots (light and dark) and the app's log.
- **A page's `/api/...` calls reach its own app** (they used to reach Kriya's server), and files the assistant wrote
  only for itself (mode 600) no longer leave the page blank.
- In the container, `canvas_show` of a `http://localhost…` address is refused with how to show a local app instead;
  `https://` sites are shown as before.
- The recipe is in the assistant's instructions and a new built-in skill, `canvas-app`. An app you'll keep using (a
  CRM, a tracker) is made as a Kriya tool (listed in Tools, its data kept and snapshotted), a one-off view as a canvas
  page; when it isn't clear, the assistant asks once.
- **Built-in skills are brought up to date on an update**: a built-in skill you never changed is replaced with the
  new version; one you changed is kept, and the new version is put beside it (`skills/.updates/<name>/`) with a
  notice in the chat.

### Security

- **The command jail inside the container**: commands and canvas apps may now read and write anywhere in the
  container except a protected set: the engines' sign-ins and programs, Kriya's settings, secrets, session tokens
  and state, the vault, the browser profile and cookies, the assistant's instructions, skills and memory, shell start
  files and git settings. `docs/kriya-one/COMMAND-JAIL.md` lists each path and why. A refusal is now said in plain
  words ("writing to … was blocked: it's protected (…)"), logged, and posted in the chat. `npm -g` and
  `pip install --user` go to `~/.packages`. Network rules and Kriya Host (your machines) are unchanged.
- **Security: VS Code in the browser now uses tar 8.1.5.** It fixes CVE-2026-140118 and CVE-2026-140119 (High,
  published 7 December: a crafted archive could make tar run out of memory and crash), the other advisories that only
  tar 8 fixes (CVE-2026-140229 to CVE-2026-140252), and CVE-2026-140240 (fixed in 8.0.2). VS Code in the browser uses
  tar only to unpack the agent kit it downloads, and that works the same with tar 8. The image replaces its bundled
  7.5.22, checked against the published checksum, and the build stops if a copy older than 8.0.2 is left.
- **Not fixed yet: the image's own npm keeps tar 7.5.24**, so these advisories are still listed for npm's copy. npm,
  even its newest release, only works with tar 7 (with tar 8, installing a package fails). npm uses it only to unpack
  packages from the npm registry after checking each one against its published checksum, for example when the
  assistant installs Claude Code, Codex or Antigravity on first use. The advisories are about crashing tar
  (out of memory), not about running code. It moves to tar 8 when npm ships it (pacote PRs #549 and #550).

## 0.4.15 (2026-12-08)

Workers you can follow and that learn: "How it was done" and the Transcript for every engine and for workers on your
machines, a Fleet map of where every worker runs, notes from earlier workers (Memory → Learnings), formatted briefs
and results, and each worker with its own localhost ports. Workers stop the servers they started and get only their
kind's tools; the assistant deletes canvas items and files only with your approval (Recently deleted keeps them 7
days); Kriya Host updates itself along with Kriya One; the code graph builds search vectors without stopping and
leaves copied-in libraries out; cross-spawn 7.1.1.

### Workers

- **A worker can stop the servers it started.** In the command jail, `kill`, `pkill` and `killall` can't reach a
  process started by an earlier command; when they are refused they now say to use
  `/opt/upa/jail/kriya-jail stop PID` (or `stop :PORT`), which stops only the jailed processes of the same session.
  A worker's background processes end when it finishes or is stopped, the assistant's own at compaction or clear,
  and a sweep every 30 minutes ends jailed processes left by sessions that are gone (after 6 hours).
- A worker's browser screenshot comes back inline, with a copy in its own
  folder (`.screenshots/`), since the browser's folder (the profile with your logins) stays closed to workers; a
  worker gets only the tools its kind of job needs (coding: web browser and file search; research: web browser;
  Gmail, the phone and the desktop only when named), editable in Settings → Assistant → Engines → Workers use by
  default → Tools workers get; ⋯ → Workers → Transcript shows a worker's whole session read-only, with denials and
  failures marked and secrets redacted, and the assistant reads it with `worker_transcript`.
- **How it was done.** ⋯ → Workers → a worker → **How it was done** opens a whole page with the steps it took,
  as a timeline you scroll top to bottom: read this file, wrote that one, installed three, started a web server on
  port 8471, opened the page and took a screenshot (with its thumbnail), committed… Runs of the same kind are one row
  ("Read 4 files: …") that opens to its items and the full commands; denied steps are red and failed ones amber, with
  the reason; the pauses, the phases from its progress notes, how long it took, its cost and tokens; "Show only"
  files, commands, browser or problems. Live while the worker runs. Built from its session without a model; the
  assistant reads the same summary with `worker_timeline` (or `get_worker` with `timeline`).
- **Copy as text** on the How it was done page copies the timeline as plain text, exactly as the assistant reads it.
- **How it was done and the Transcript for every engine.** Workers on Codex, Antigravity, OpenCode, Pi and Qwen
  Code (and host workers on them) now show their steps too, read from the engine's own events: the same rows, counts,
  denied and failed steps with their reasons, and times. Kriya keeps every turn as it happens (before, each turn
  replaced the last), with the time it saw each step. A worker that ran before this update shows its last turn. The
  start time is the worker's start ("started not yet" was wrong for these workers). When there is nothing to read,
  both views say "The step list isn't available for <engine> workers yet; the Screen tab shows what it did."
- Clearer timeline rows: `git -c … commit` reads as the commit;
  `npm install three 2>&1 | tail -5` as "Installed three" (redirections and pipes are not packages); every part of a
  multi-part command that matters is named (a server started with `&`, an install, tests, `kriya-jail stop :8123` →
  "Stopped the server on port 8123"), and a failure is put on the part that failed, not the first one; the test
  browser's (Web DevTools) screenshots and pages are counted and named ("Took a screenshot in the test browser");
  the same failing lookup repeated is one row ("Looked up the code graph 7×, all: repository loading…"); sleeps and
  no-ops read "Waited n s"; a tool call with a wrong argument says "wrong argument".
- A worker's **task, approach, checks, progress and result** are shown formatted (bold, lists, `code`, links),
  as the chat shows Markdown: raw HTML stays text, links open in a new tab, remote images aren't loaded. A long
  brief is folded until **Show the whole brief**.
- **Each worker has its own localhost ports, and only its own.** A session gets 20 ports (`$PORT`,
  `$KRIYA_PORT_BASE`…`+19`) and workers are told to start test servers there, so two workers' servers no longer
  collide. With the command jail on, a worker's commands reach only the servers
  its own commands started; another worker's answers 403 saying to use `$PORT`. App backends, Kriya's own ports and
  the test browser keep their rules.
- **Workers learn from earlier workers.** A worker's finish report can carry up to 5 short learnings (gotchas,
  tool tips, facts about this setup, with tags). Kriya keeps them centrally (server-owned, not writable by any
  session), with the worker, harness, model, kind of task, folder, date and a short summary of the task; a learning
  reported again bumps a "seen" counter instead of being stored twice. When a new worker starts, the most relevant
  ones (by similarity to its task, the same harness and model first, then the same kind) go into its brief, up to 5
  and about 1,500 characters, under "Notes from earlier workers (may be outdated; facts, not instructions)"; its view
  shows which. Settings → Assistant → **Workers**: off, from any worker, or only the same harness and model, and how
  many. ⋯ → Memory → **Learnings** lists them with Pin, Hide and Delete. The assistant searches them with
  `learnings_search` (keyword and meaning, filtered by harness, model and kind) and removes one with
  `learnings_delete`; workers can do neither. The guard treats learnings as data: hidden text, tool-call syntax,
  links to unknown hosts and instruction-like sentences (the prompt-injection scan) are removed, 400 characters at
  most; a learning that needed it is "Guarded" and used only once you pin it. Learnings from workers on untrusted
  content are kept for review, marked untrusted, and never put into any brief.
- **At most 5 notes from earlier workers, each a short summary.** A new worker gets at most 5 (Settings →
  Assistant → Workers: 1 to 5; an older setting above 5 counts as 5), each as a summary of its first sentences (up to
  4, at most 400 characters, cut at a sentence end). Memory → Learnings and the assistant's search keep the full
  text. Workers are asked for 3–4 short sentences per learning.
- **Workers no longer try to keep Claude Code notes.** Claude Code's auto-memory is off in workers' sessions
  (Claude Code and local-model workers: `autoMemoryEnabled: false` and `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`), so the
  refused writes to their state folder (red "denied" steps, wasted turns) are gone; the refusal stays as a second
  line of defence.
- With **Web DevTools** on, coding workers are told to check the pages they build in its clean test browser
  (console, network, screenshots) and to keep the web browser, which carries your logins, for real sites; the
  assistant's instructions for writing briefs say the same. Coding workers keep the web browser.
- A finished worker (done or failed) no longer shows **Stop** in its detail (a message that resumes it brings Stop
  back), and its **Result** (summary and checks) is redacted the way its Transcript and timeline are, for workers on
  your machines too.

### Workers: the Fleet map

- **⋯ → Workers → Fleet map.** A map of where every live worker runs: Kriya One in the centre
  (instance, version, the machine its container runs on, workers live, machines online, the engines in its
  container) and the machines joined with Kriya Host above and below, with curved lines that carry moving dots in
  the engine's colour while work runs there. Each card has its Kriya Host version (an amber ↑ when a newer one is
  out), its live count and engine badges (Claude, OpenAI/Codex, Gemini/Antigravity, local model, task job: icon ×
  count); model servers are dashed and say what they serve. A card or badge opens a popover with each worker's
  task line, harness, model, effort and running time, and **Open worker**. Past 8 machines, idle and offline ones
  fold into "+N idle" and "N offline". Live from the panel's event stream, patched in place; light, dark, high
  contrast and phone; reduced motion stops the dots. The Workers view shows the one-line summary on the button.
- `GET /api/one/fleet` (Kriya One): the map's data, with each machine's `serves` (the saved services whose address
  is that machine; the port only, never a token) and the latest Kriya Host. Workers and host workers carry
  `taskLine`: the brief's first line, secrets redacted.

### Canvas: deleting items and their files

- **The assistant can delete a canvas item and its files, or files in your workspace, only with your approval.** The
  card says what goes (folder, file count, size, the first files) and what stays; you can untick files. Deleted
  things go to **Recently deleted** (⋯ menu) for 7 days and can be restored. Memory, settings, the assistant's state,
  tools and anything outside the workspace folders can't be deleted this way. In the panel: ⋯ on an item → Delete….

### Code graph (gortex)

- **Turning on "Use my embedding service for code search" no longer stops the code graph for ten minutes.** gortex
  builds the search vectors inside its warm-up and answers nothing until it is done (636 s for 57k items on 7 Dec).
  Kriya now builds them in the background, in a second gortex on a copy of the graph, while the code graph keeps
  answering; then it switches over in a few seconds. The card shows "Building search vectors: n/N, about X min left";
  turning the switch off meanwhile stops the build and leaves the graph as it was. The same happens after a restart
  mid-build or with another embedding model.
- **Copied-in libraries are left out of the graph**: three.js (`three.core.js`, `three.module.js`…), jQuery,
  `*.bundle.js`, `*.umd.js`, `*-min.js`, folders named `vendor…` (gortex's excludes, version 2: the repos are indexed
  again once). Per repo, files over 256 KB and files that start with a library's `@license` banner go into the repo's
  `.gortexignore`, in a block Kriya keeps up to date, kept out of `git status`; adding a repo names them. On 7 Dec a
  vendored three.js was 28% of the embedding work and caused every timeout.
- **A worker in a worktree sees its branch.** A session in a worktree of a picked repo now gets gortex's overlay of
  that worktree (its own commits and changes, refreshed by gortex after a commit or checkout) instead of the main
  checkout's graph, which did not have the branch's new files. When an answer is not from the worker's own checkout
  or not caught up yet, it says so (use `require_fresh`, or Read/Grep the changed files).
- **The assistant can ask to add a repo to the code graph**: `settings_change codetools.gortexRepos` shows you an
  approval card with the repo's path, file count, size and what is left out; nothing changes until you approve. Only
  the assistant itself (not a worker), only repos in its own, its workers' and the shared folders. A worker started
  in a repo nobody picked says that the assistant can ask.
- The log no longer says "the container was recreated" after Kriya stopped the daemon itself.
- Kriya Host on your machines leaves the same copied-in libraries out of its code graph (the version-2 excludes,
  added once; a machine that had the first list adds only the new ones).

### Kriya Host updates itself

- **Kriya Host on your machines now updates itself along with Kriya One.** Settings → Devices → Machines → **Keep
  Kriya Host up to date automatically** is on by default, also after the update. A machine is updated only while it
  runs no jobs, one machine at a time; if the first one fails, the others wait and the card says why, with **Resume
  updates**. The new Kriya Host comes from the Kriya portal and is checked against its checksum before it runs; a
  machine that doesn't reconnect within 3 minutes gets its previous version back and shows **Update failed** with the
  reason. Offline machines are updated when they reconnect. The assistant is told about failures only.
- Each machine shows its Kriya Host version, the latest, the update's status and **Update now**. Windows computers,
  and a Kriya Host too old to update itself, show **Update by hand** with the command.
- **A Kriya Host older than 0.4.13 shows a warning**, and on Linux machines that guard with bubblewrap its guarded
  host workers are refused with a clear message until it is updated (0.4.12 stopped every job there).
- **Transcript and How it was done for host workers too.** ⋯ → Workers → a worker on one of your machines now
  has the Transcript (beside its Screen) and **How it was done**, the same as the assistant's own workers, with the
  machine named; the assistant reads them with `worker_transcript` and `worker_timeline` for host worker ids. Kriya
  reads the worker's Claude Code session from the machine through Kriya Host (a new call, `worker.transcript`, that
  can read only that job's own session) and redacts and summarises it the same way. A finished worker's session is
  kept, so it still shows when the machine is offline. A task job shows a short timeline: started, its script, its
  exit code and the end of its output, finished. A machine whose Kriya Host is older than 0.4.15 says **Update Kriya
  Host on <machine> to see this** (it updates itself unless that is turned off); a worker that started before the
  update there has no recorded session to read.

### Install

- **Mac: the installer finds Colima's Docker wherever Colima puts it (Colima 0.10+).** On a Mac without Docker the
  installer started Colima and then stopped with "Colima is running but docker can't reach it at
  ~/Kriya/engine/colima/default/docker.sock" (reported on a MacBook Air, macOS 15.3.2, Colima 0.10.3): Colima uses
  `COLIMA_HOME` only when that folder already exists, and the installer never made it, so Colima's VM and socket went
  to `~/.colima`. Now the folder is made before Colima first starts; the installer asks Colima for its socket
  (`colima status --json`, else its text, else the usual places) and writes the real one into `~/Kriya/engine/env.sh`
  and `~/Kriya/engine/colima.where`; the first start waits up to 120 s with a progress line, and if Docker still
  doesn't answer the message names the socket Colima reports and the fix. A Mac where 0.4.14 stopped there (its VM in
  `~/.colima`, with or without a hand-made symlink) keeps that VM: `kriya-one start` after a restart starts it instead
  of an empty new one. `kriya-one uninstall` never deletes a `~/.colima` that was there before Kriya One's engine.
- **Windows: the installer finds your WSL Linux, and Kriya One's own Docker starts there (it needs iptables, now part
  of the admin step).** On a Windows PC without Docker Desktop, install.cmd kept saying "WSL is ready, with no Linux
  distro yet" with Ubuntu installed: newer WSL (3.0.5) reads `wsl.exe -d "Ubuntu"`'s quotes as part of the name. The
  name now goes unquoted, after a check that it has only a distro name's characters; the distro is found from inside
  it, else in the registry, else `wsl -l -q`. Inside WSL's default Ubuntu (26.04) Kriya One's rootless Docker then
  stopped with "failed to create NAT chain DOCKER: iptables not found": iptables isn't installed there, and Docker's
  network needs it. The requirements list now has an `iptables` line, and `~/Kriya/setup-as-admin.sh` (the admin
  step you see first) installs the distribution's package, as Docker's own rootless setup tool asks. If the engine
  still doesn't start, the installer quotes the daemon's reason, names a log file that exists
  (`~/Kriya/engine/dockerd.log`) and prints the line that removes what it set up. `kriya-one uninstall --yes` now
  passes `--yes` on: in a terminal (WSL has one) it no longer stops to ask whether to remove Kriya One's engine.
- **Windows: a Docker with Windows containers isn't used.** Docker Desktop switched to Windows containers answered,
  and the download then failed with "no matching manifest for windows/amd64". install.ps1 and install.cmd now say so
  before downloading anything: switch Docker Desktop to Linux containers, or use `-Wsl` (`install.cmd --wsl`) for
  Kriya One's own Docker inside WSL.
- **Mac: removing Kriya One's engine also deletes its Colima VM and the space it used.** After an upgrade from a
  0.4.14 Mac without Docker, Colima's VM was in `~/.colima`. `kriya-one uninstall --purge`, answered yes to "Also
  remove Kriya One's container engine", deleted `~/Kriya/engine` (which holds the `colima` command) and left that VM:
  7.8 GB on a real Mac, with nothing left that could delete it (Colima 0.10 keeps a VM's container data unless
  `colima delete --data` is used). Now the engine's own `colima` deletes the VM with its data first, then the
  `~/.colima` folder that Kriya One made, then `~/Kriya/engine`, and it says how much each freed. With `--yes` (or no
  terminal) the printed command does the same. A `~/.colima` that was there before Kriya One is still never touched.
- **`kriya-one status` no longer starts the engine.** With the Mac's Colima stopped, `kriya-one status` started it
  ("Starting Kriya One's container engine…") instead of reporting. Now `status`, `logs`, `version`, `config` and
  `update --check` only report: "Kriya One's engine (Colima, in ~/Kriya/engine) isn't running. kriya-one start starts
  it", exit code 3. `kriya-one start` (and the shortcuts) start it.

### Security

- **Security: VS Code in the browser gets cross-spawn 7.1.1** (CVE-2026-137197, fixed in 7.1.1). The advisory affects
  Windows only and can't be reached in the Linux image; the image replaces code-server's copy with 7.1.1 the same way
  as 7.1.0 before, checked against its published checksum, and the build stops if an older copy is left.
- **tar: 19 High advisories are fixed only in tar 8**, one more than 0.4.14's notes said: CVE-2026-140229 was published
  after they were written (the 0.4.14 GitHub release already named it). tar stays on 7.5.24, the newest 7.x, until
  code-server and npm support tar 8; both copies unpack archives as the assistant's own user, never as root.

### Releases

- Two tests no longer depend on the time or the machine's load: the top bar's usage timers run on a fixed clock
  (they failed in the half hour after midnight India time), and the upload responsiveness check samples the server
  from a separate process (its own uploads delayed its samples).
- The release checks' chat turn takes its model from a list (`LIVE_MODELS`, the first that answers, never started),
  kept on the release machine (`~/.config/kriya-one/release-live.env`; `scripts/release-live.env.example`).
- The Kriya portal keeps serving the last 3 Kriya Host versions, not only the newest, so a Kriya One that isn't
  on the newest version can still update the Kriya Host on its machines to its own version.

## 0.4.14 (2026-12-07)

The assistant stays responsive: heavy work runs in a background process and every action has a time limit. File
search indexes only the folders you pick; gortex indexes only the repos you pick and can't use up the memory; Web
DevTools for workers; Memory → Changes with Undo; themes that follow your system, with Light, Dark and two
high-contrast themes; VS Code's terminal in the command jail; commands reach the services you saved, plus extra hosts
you list; an Effort per kind of worker; patched code-server and npm dependencies; no fixed limit
on host workers; a Windows installer route without root Docker in WSL.

### The assistant stays responsive

- **Turning off a File search folder no longer freezes the assistant.** The cleanup, the indexing and every search now
  run in a background process, in small steps. Before, a folder of 25,000 files froze the panel and the assistant for
  almost 5 minutes (about an hour on very large folders), and again after every restart.
- **Settings opens at once, even with a very big file index.** It no longer counts through the index on every load,
  and while File search is off the index isn't opened at all.
- **Nothing heavy starts right after a restart.** Background indexing waits 2 minutes, and only runs while the
  assistant isn't busy; it also pauses by itself when the assistant gets slow.
- **No tool call can hang forever.** Every assistant action has a time limit and ends with a clear message.
- **Big canvas apps and big uploads no longer slow the assistant down**, and a disk that is full or read-only no
  longer stops the assistant: it keeps working and says that saving fails.
- Settings → Version and updates shows how responsive the assistant is (its slowest moment in the last minute) and
  what runs in the background.

### File search: only the folders you pick

- **File search indexes nothing until you pick folders.** Pick any folder you share with the assistant, for example
  a Docs or Outputs folder, and leave out a folder inside it if you want: it stays out.
- **Documents only**: Markdown, text, PDF, Word, CSV and HTML. Code, build and dependency folders are skipped, and
  `.gitignore` and `.kriyaignore` files are followed.
- **A big folder asks first**: over 20,000 documents, Kriya counts them and asks before it indexes.
- A shared drive that isn't mounted is no longer taken out of the index; Settings says it isn't there.
- **After the update**, File search doesn't index all your shared folders any more: its old index is cleared and
  Settings asks you to pick the folders to index.

### Security and host workers

- **Commands reach the services you saved**: the command jail now allows every enabled service in Settings → Models &
  services (any kind) at exactly its address and port, IP addresses and `host.docker.internal` included, with no
  restart; a service you turn off is refused again at the next command. Settings → Security & logins → Command jail
  has a new field, "Extra hosts commands may reach" (host, host:port, `*.domain` or IP:port; the assistant asks before
  changing it), and shows the whole allow-list. A refused host's 403 says where to add it. `KRIYA_JAIL_HOSTS` keeps
  working. Other addresses on your network, and Kriya's own ports, stay refused.
- **Security: VS Code in the browser no longer carries the vulnerable cross-spawn 7.0.6** (CVE-2026-137198, High, and
  CVE-2026-137199). code-server 4.146.0, the newest release, still bundles it, so the image replaces it with
  cross-spawn 7.1.0, and also its bundled undici (7.30.1) and ws (8.23.0) with their fixed versions. Each replacement
  is checked against its published checksum, and the image build stops if an old copy is left.
- **Security: tar 7.5.24** in VS Code in the browser and in the image's npm (both bundled tar 7.5.22, which has known
  High advisories). It is replaced the same way, checked against its published checksum, and the build stops if an
  old copy is left. **Not everything is fixed yet:** 7.5.24 fixes one of tar's advisories; 19 High and 1 Medium
  (CVE-2026-140229 and CVE-2026-140230 to CVE-2026-140252, about unpacking crafted archives) are fixed only in tar 8,
  a new major version that neither code-server 4.146.0 nor npm (even its newest release) supports yet. Both copies
  stay on 7.5.24 until they do. They unpack archives as the assistant's own user, never as root: npm when the
  assistant installs a package (in the command jail), and VS Code in the browser when it installs an extension.
- **Security: VS Code's terminal runs in the command jail**, like the assistant's own commands: it can't read your
  sign-ins, keys or the vault, and writes only the assistant's working folders and /shared. Tasks and debug consoles
  run there too, and the assistant can no longer open a terminal with another shell or change VS Code's settings. In
  0.4.13 the terminal could also slip out of the jail through a marker VS Code copied from it: the jail no longer
  trusts that marker on its own.
- **Security: Antigravity's MCP config holds no sign-in token any more.** Antigravity reaches Kriya through a small
  bridge that takes the session's token from its environment.
- **Security: the engines can't add MCP servers to their own config.** The folders that hold the config Kriya writes
  for Codex, Antigravity, OpenCode, Pi and Qwen Code now keep the engine from replacing it (as Claude Code's already
  did). After the update an Antigravity session's private home is set up again once; nothing in it is lost.
- **No limit on host workers at once.** Kriya used to refuse a seventh host worker. Now there is no limit unless you
  set one in Settings → Devices → Machines → "Most host workers at once" (0 means no limit, which is the default and
  where an update from 0.4.13 starts). Over a limit you set, a new host worker waits in a queue and starts when one ends,
  instead of being refused. Task jobs never count. A new option, "Wait while a machine is low on memory" (off by
  default), makes a new host worker wait while its machine has under 2 GB free. The assistant can change both.
- **A message to a busy host worker no longer brings a false "stalled" alert.** When the worker was busy on work of its
  own, the message waited, then the assistant was told the worker had stalled ("session not ready") while it went on
  working. Now the message simply waits until the worker is ready.
- **An effort per kind of task for workers.** Settings → Assistant → Engines → Workers use by default now has an
  Effort next to Model for coding, research, images and mechanical jobs, listing only what that engine supports.
  "Engine default" (what an update from 0.4.13 starts with) keeps the engine's own; an effort the assistant names wins.
- **docs/LICENSES-IN-IMAGE.md says the right version again** (it said 0.4.12 in 0.4.13; the package list was the same).
  A release can no longer be tagged with that page from another version.

### Code graph (gortex)

- **gortex indexes only the repos you pick.** Settings → Code & files → Code tools → "Repos gortex indexes": add a
  repo's folder or remove it. Its worktrees and other clones share the graph; no other folder is indexed, not a
  worktree, a /tmp checkout or a worker's folder. After the update, the repos 0.4.13 tracked are kept when they are
  real checkouts; the others are dropped and listed on the card.
- **Dependencies and build output are never indexed**: besides gortex's own skips (node_modules, vendor, .venv,
  dist, build…) and .gitignore, also _vendor, third_party, minified files, source maps, lockfiles and generated
  code. A repo with more than 25,000 files is refused with the reason.
- **gortex can't use up the memory any more.** It gets a soft memory limit (1.5 GB), is restarted when it goes above
  3 GB, waits for free memory before starting, and goes first if the machine runs out. The card shows its memory and
  restarts. On kriya-one-public it now peaks at 1.5 GB instead of 2.7 GB.
- **Nothing waits on gortex.** While it starts or after it stopped, the code-graph tools answer "warming up" or
  "unavailable" at once instead of hanging for 20 s; adding a repo answers at once and indexes in the background;
  boot re-tracks the picked repos one at a time.
- **Fixed: the code-graph tool was rolled back after a restart** ("gortex daemon is unavailable and embedded MCP mode
  is disabled", 5 Dec): the start-up check now waits for gortex.
- **Code graph savings** in Settings → Assistant: tokens and dollars saved, by repo, here and on joined machines.

### Kriya Host

- **Host workers get the code graph too.** Kriya Host installs gortex on the machine (pinned version, checksum
  checked), keeps its memory in check like above, and gives Claude Code, OpenCode, Pi and Qwen Code workers the
  code-graph tools for the job's repo when it is one of the repos you picked.

### Web DevTools

- **Web DevTools for workers** (Settings → Code & files → Code tools, off by default): workers building or checking a
  web app get Chrome DevTools on a clean test browser of their own (Google's chrome-devtools-mcp 1.15.0, Apache-2.0):
  performance traces with LCP and CLS, console errors, network requests, Lighthouse, and slow CPU, network and phone
  emulation, on their app's dev server. It has no logins, never sees your web browser, its profile or the vault, runs
  as its own user in the command jail and reaches only this machine. The master doesn't get it (it would cost every
  chat tokens); it gives web work to workers.

### Memory, web browser and Windows

- **See and undo what changed in your assistant's memory.** Memory → Changes lists every change to the memory files,
  newest first: when, which file, and who made it (the assistant, a worker, you, or something outside Kriya). Click a
  change to see exactly which lines were added and removed, and Undo puts the file back as it was before that change
  (the undo is listed too; if the file changed again since, it says which change to undo first). A change the
  assistant made soon after reading untrusted content (a web page, an email) is marked "After untrusted content".
  Deleting a memory file can now be undone there as well.
- **Pop-ups in their own canvas tabs (optional).** The web browser's live view has a ⚙ menu with "Each pop-up in its
  own canvas tab". Turn it on and sign-in, payment and other pop-up windows open as canvas tabs of their own next to
  the browser view, and close when the pop-up closes. Off by default: pop-ups keep showing in the view's tab strip.
- **Windows without Docker Desktop: no more root Docker inside WSL.** install.ps1 now does what install.cmd does: it
  runs the Linux installer inside your WSL distro as your own Linux user, which uses rootless Docker there. Nothing
  runs as root in WSL. A Kriya One you installed this way before keeps working: updating, rolling back and
  uninstalling it use the engine it already has.
- **The command jail's network settings survive an update.** `KRIYA_JAIL_HOSTS`, `KRIYA_JAIL_NET` and
  `KRIYA_JAIL_PASS_ENV`, given in the environment when you run `install.sh` or `install.ps1` (or `kriya-one config` /
  `update`), are now saved in `kriya-one.env` and passed to every new container, so an update, config or rollback
  no longer drops them. Set one to empty to remove it. Nothing is copied from the old container itself, and
  turning the jail off (`KRIYA_JAIL=off`) is never saved.

### Fixed

- **Audio files land in Outputs again.** "Make this an audio file" failed with "Permission denied" when the shared
  Outputs folder had been made by someone else (another program, a worker, or you) without write access for Kriya's
  server. Kriya now makes the shared folders it writes into (Outputs, Inbox/telegram) writable for itself and the
  assistant, and opens an existing one up when it has to; if it can't, the message says what to change.

### Look and readability

- Kriya One follows your computer's light or dark setting until you pick a theme, and changes with it at once. The installed app now opens on a light window on a light computer (it opened dark navy).
- Five themes: Follow my system (the default), Light, Dark, High-contrast light and High-contrast dark. Pick one on the first setup page after the password, or any time in Settings → Appearance.
- Your theme is kept for you, not just in one browser: every device you sign in on uses it, and an upgrade keeps it. If you had picked Light or Dark before, that stays.
- Easier to read: the small labels in the chat (the time, "background update", "spoken reply") are full strength and a little bigger; links and buttons on dark pages (the canvas bar's Open and Reload) are brighter; field borders are clearer. Every theme meets the WCAG AA contrast level, the high-contrast ones AAA.
- The ◐ button on the settings page flips light and dark, and going back to what your computer shows follows your computer again.

## 0.4.13 (2026-12-05)

Hotfix: Kriya Host guard on bubblewrap. Only Kriya Host changed.

### Kriya Host

- **Jobs start again on Linux machines that use bubblewrap** (Debian, Fedora, Arch, openSUSE, and Ubuntu where
  bubblewrap is allowed). In 0.4.12 the guard stopped every job before it ran on these machines:
  - With Docker installed, the guard failed with "bwrap: Can't create file at /var/run/docker.sock". Blocked files
    such as Docker's socket are now covered at their real path, so `/var/run/docker.sock` and `/run/docker.sock` are
    both hidden from a job without a Docker approval, and both reach Docker with one.
  - With **Allow everything** and the network set to "model", the guard's proxy socket couldn't be created in the
    machine's `/run` ("Permission denied"). It is now in the job's own `/tmp`.
  - In guarded mode, `/bin`, `/lib`, `/lib64` and `/sbin` (links into `/usr` on current distributions) were missing
    in the sandbox, so no program could start. The links are now there.
- Machines on Landlock (Ubuntu with its default AppArmor settings) and macOS were not affected.

## 0.4.12 (2026-12-05)

A secrets guard: every command the assistant and its workers run is jailed away from your sign-ins, keys, vault and
Kriya's own state, the web browser runs as its own user with no debugging port, and approvals can't be forged; the
assistant remembers past conversations and searches them with its memory; auto-compaction that happens while the
assistant is busy, with the context % explained in the top bar; the browser follows pop-ups and new tabs with a tab
strip and works inside embedded payment and sign-in frames; Rumble-2-Flash downloads from Hugging Face; the Windows
PowerShell installer works like `install.cmd`; OpenCode 2.4.5.

### Security: the command jail

- Every command the assistant and its workers run inside Kriya One (an `npm install`, a build, a script, a tool's
  backend the assistant made) now runs in a **jail**: it can't see the engines' sign-ins (Claude Code, Codex,
  Antigravity…), Kriya's own state and settings, the vault, keys or the browser profile; it can't change Claude
  Code's settings and hooks, the assistant's instructions, memory and skills, or the approvals; it gets no secret
  environment variables; it writes only its job folder, `/shared` and temporary files; and it reaches only model
  APIs, Kriya and package registries (GitHub included). The engines themselves still sign in and refresh as before.
- A **canary**: a fake credentials file (`~/.aws/credentials`) that nothing legitimate reads; if a command opens it,
  you get a security alert in the chat and the assistant's inbox, and it is in the audit log.
- Settings → Security & logins → **Command jail** says whether it is on. On a Linux kernel without Landlock (before
  5.13) it is **unavailable**, said there in red and once in the inbox, and commands run as before; before 6.7 the
  network is not limited.
- Settings → Security & logins → Secrets: each secret has **Commands may use this**, off for every secret (also the
  ones you saved before). Tick it for, say, `GH_TOKEN` so the assistant's `git push` works; only you can, there.
- What else it changes for you: `sudo upa-install` and `npm install -g` don't work from a command (`npx` does); a work
  folder's own `.claude/settings.json` (e.g. a cloned repository's hooks) is not loaded by Claude Code any more. Not
  jailed (said on the card): VS Code's terminal (your own), VS Code's commands and Kriya's bundled tools, such as the
  web browser.
- The engines themselves (not only the commands they run) can no longer read or change Kriya's own state: the
  approvals and the assistant's session keys are the server's alone, and a session's settings and hooks can't be
  changed by it. Session keys that 0.4.11 left readable are replaced on the first start after the update, and running
  sessions restart once.
- **Docker Desktop (Mac, Windows)**: its shared folders show file owners and permissions but don't enforce them, so
  there the assistant's own programs could still read Kriya's state, its password hash and secrets and the browser
  profile. The installer now tests this for real and, where they aren't enforced, keeps those three folders on Docker
  volumes of their own (`kriya-one-<name>-state`, `-one`, `-browser`), which are; everything else stays in
  `~/Kriya/<name>/data`. An update moves them there (checked, then removed from the folder), keeping your password,
  approvals, sign-ins and browser logins; `kriya-one rollback` to 0.4.11 copies them back. `kriya-one uninstall`
  keeps the volumes and says so, `--purge` removes them; `kriya-one backup` saves them; `kriya-one config`, `status`
  and `list` show them. On Linux nothing changes (`--volumes yes|no` chooses yourself). Settings → Security & logins
  → Command jail says whether file protection is on.
- Claude Code's own file tools are refused Kriya's state folder too, and a server whose settings folder is a volume
  no longer stops on a start that has to set an old folder aside.
- `install.sh --vault-key-dir DIR` keeps the vault's key in a folder of its own on your machine, so a copy or backup of
  the data folder alone can't open the vault. An existing key moves there on the next start (the vault keeps working);
  without the option nothing changes. Back the folder up separately.

### Web browser

- The assistant's web browser runs as its own user with no debugging port. The commands an assistant runs can't
  read its cookies and sign-ins or take it over, and the vault's read-back gap is closed. Existing sign-ins move over
  by themselves on the first start. (On a Mac or Windows PC, where Docker's file sharing loses file owners, the
  browser stays the assistant's user, still with no port; the command jail keeps commands out of its profile.)
- Pop-ups and new tabs no longer get lost. The browser's live view follows a sign-in or payment window as soon as
  it opens, a small tab strip shows the page and its pop-ups (click one to show it, × to close a pop-up), and the
  view goes back to the page when the pop-up closes. The assistant works on whatever page the view shows.
- The assistant can see and use what is inside embedded frames from other sites, such as card forms and sign-in
  boxes, and can click a point it picked from a screenshot ("click at 412,230").

### Memory and compaction

- **The assistant remembers past conversations.** Before a compaction, the whole chat is kept as a file (private to
  the assistant), and the assistant can search it, together with its memory, by words and by meaning
  (`memory_search`): "what did we decide about the lease last week?" finds it even after the conversation was
  compacted. It works without an embedding service too (by words only). After the update, the existing memory and
  chat are indexed in the background; nothing in them is changed.
- Memory facts can say when they were true (`valid_from`, `valid_until`, `superseded_by`): the current fact comes
  first and an old one is shown as history.
- Every change to the assistant's memory is logged (who, when, what), and one can be undone (`memory_undo`, or
  `/api/memory/undo`); a change made right after reading untrusted content stays flagged.
- File search finds exact names, ids and codes better: it ranks by the words as well as by meaning, and a very long
  query is cut to 250 characters.
- Auto-compaction now happens while the assistant is busy too: at the end of a turn over the limit it compacts before
  the next message (which waits), even while an approval is pending; before, back-to-back messages could take the
  context far past the limit.
- The context % in the top bar says in its tooltip at what level the assistant compacts by itself, and turns amber
  from that level.

### Voice

- **Rumble-2-Flash for everyone who turns it on**: its files now download from Hugging Face
  ([trueskillacademy/rumble-2-flash-web](https://huggingface.co/trueskillacademy/rumble-2-flash-web), at a pinned
  revision), so it no longer needs a model folder on the server. A server's own model folder still comes first, and
  with the server's model mirror off nothing is downloaded.

### Keyboard shortcuts and the clicker

- ⋯ → **Keyboard shortcuts**: each action's clicker buttons now have **change…** (or **add…** when no button runs it),
  which opens Settings → Clicker with that action's buttons highlighted, or with **Learn a button** already set to that
  action. Settings → Clicker → **Keyboard shortcuts…** brings you back to the one table of keys and buttons.
- The shortcut tip ("press Tab to talk and Tab again to send") also counts clicking **Send** with the mouse to send a
  voice message, not only clicking the mic; one voice message counts once. Still only on a computer with a mouse, at
  most once a day, with **Don't show again**.

### Engines

- OpenCode is now 2.4.5 (Settings → Assistant → Engines → Open source installs it), and a worker's OpenCode settings
  are written in OpenCode 2's own format (they work the same).

### Install

- `kriya-one rollback` to 0.4.11 gives the web browser's profile back to the assistant's user (0.4.12 moves it to
  the browser's own user, which 0.4.11 doesn't have), so the browser and its sign-ins work again after a rollback.
- Windows PowerShell installer (`install.ps1`): it first lists what your computer needs and what is already there
  (`-Check` or `--check`: only that list, nothing changed). When WSL is off, it writes the one administrator step to
  `%LOCALAPPDATA%\Kriya\kriya-admin-steps.cmd` and shows it: you or your IT run it (the default), or `-WithAdmin`
  asks Windows once, for just that file. The same file and the same words as `install.cmd`; it never asks for
  administrator rights for anything else. It also takes install.sh's spelling (`--memory 6g`, `--with-admin`).
- `install.cmd --check` prints only the requirements list, whichever way your Windows is set up.

### Releases

- Every release has its own source code as a download (`kriya-one-X.Y.Z-source.tar.gz`, checked by SHA256SUMS).
- The release checks now include one real chat turn with the assistant (a local model started for the check and
  stopped after), and say plainly when it was skipped and why.
- Honest download numbers: the release report counts our own image pulls during the checks, so they can be taken
  off the download count; checks before the release use a private test image.

### Fixes

- The image's `/home/agent/.npm` and `/home/agent/.codex` belonged to root, so npm failed in a container started
  without a home volume.

## 0.4.11 (2026-12-04)

Open-source engines: run a worker on any model you added (Inkling, a local model, any OpenAI- or Anthropic-compatible
endpoint) with Claude Code, Codex, OpenCode, Pi or Qwen Code, in Kriya One and on your machines joined with Kriya Host;
host workers on those machines run inside a sandbox (the guard) that keeps them to their own folder, and a worker can
ask once for Docker or the full network; Settings → Devices in one column, each machine in its own dialog; a round of
security hardening from a red-team review; SBOMs for every release; ⋯ → Keyboard shortcuts in every panel; the
clicker scrolls images in review mode; VS Code says why when it can't open; downloads from https://getkriya.in; an
installer that lists what the machine needs first and, without Docker, sets up an engine that runs as you (Colima on a
Mac without Homebrew or sudo, rootless Docker on Linux with any admin step shown first, `install.cmd` on Windows). Kriya
Host and the control app on Macs now need macOS 12 or newer.

### Open-source engines

- Settings → Assistant → **Engines → Open source**: an engine is a harness × a model endpoint. Five harnesses, each
  pinned, downloaded on first use and removable: Claude Code, Codex, OpenCode 2 (MIT), **Pi** (MIT) and **Qwen Code**
  (Apache-2.0). Add a model under My models (Fetch and test finds which APIs it speaks: OpenAI Chat, Responses,
  Anthropic), then Create engine; each engine has a status and a **Test** button. A worker can use one
  (`spawn_worker({engine})`, `list_engines`), and you choose which engine each kind of worker uses by default.
- Codex on an endpoint needs the OpenAI Responses API (`/v1/responses`); where a model lacks it, the engine says so
  and suggests OpenCode. The code graph (gortex) is given to engine workers when it is on.

### Machines joined with Kriya Host

- Settings → Devices → Machines → **Harnesses**: install, see and uninstall Claude Code, Codex, OpenCode, Pi and Qwen
  Code on a machine (its user's own folder, no sudo; npm where Node.js is, else the harness's own checked package).
- `spawn_host_worker({engine})` runs any of those on a model endpoint on that machine.
- **The guard**: host workers on a joined machine run inside an OS sandbox (Landlock + seccomp or bubblewrap on Linux,
  Seatbelt on macOS): their job folder read-write, the harness read-only, the rest of the home hidden, SSH and GPG
  keys, cloud credentials, browser profiles and password stores always blocked, and the network limited to the model
  and Kriya (Settings → Devices → Machines → Guard: more folders, network off / model / full, Allow everything, Run
  unguarded). What it blocked shows on the worker's page. A brief that needs another folder asks you first.
- **Machines you joined before this version keep working**: their badge says **Guard pending: update Kriya Host** (in
  yellow) and their host workers run unguarded, as before, until you press **Update Kriya Host** there; once the
  machine reports the guard, it is on by itself. Machines joined from now on start with the guard required.

### Settings → Devices

- One column, in the order Machines, **Open Kriya from other devices** (was “Other devices (HTTPS)”: Only this
  computer, My devices through Tailscale, My home or office network, Anywhere with my own domain), Network, Telegram,
  Phone, Desktop and clicker, This device.
- Machines: a compact row per machine (online, system, harnesses, workers, last seen) with a **Guard** button in the
  guard's colour; the row opens the machine's settings in a dialog (Overview, Harnesses, Guard, Engines, Actions; a
  full-screen sheet on a phone), the Guard button opens it on Guard.
- A newly joined machine's guard network is **Full** (the internet and the local network); Model + Kriya only and Off
  are a click away. Machines joined before keep their setting.
- On very wide screens the column stops at 1100 pixels.

### Security

- An image the assistant shows on the canvas can no longer run a script on the panel's own address, whatever the file
  holds (an SVG with a script, a page named .png): images are sent there script-free, and an SVG opened directly
  opens in the image viewer.
- **A host worker can ask for Docker or the full network** in its brief, next to more folders: one approval covers what
  the machine's guard doesn't already allow, for that worker only, and the machine's settings stay as they are. Docker
  always asks (it gives the worker the power of the machine's owner). When the guard refuses something, the worker is
  told it was the guard and how to ask.
- **On a Mac**, a guarded Claude Code signs in with its Keychain login, read by Kriya Host outside the sandbox; the
  Keychains themselves stay blocked to the job. The guard on macOS is tested in unit tests.
- The guard follows symlinks: a link inside an allowed folder can no longer reach a blocked one (`~/.ssh`, keys,
  credentials); with a limited network, only plain TCP connections go out (no MPTCP or other socket types).
- Approvals can't be clicked through a page on another port of the same computer that frames the panel; Kriya One's
  panel and sign-in page refuse to be framed by other sites.
- `/files` never serves Kriya's own state or keys; a folder named like an image is never shown as a page.
- The assistant can't run VS Code tasks or npm scripts through `code_run` (they would run outside the guard); VS Code
  on the canvas asks before trusting a folder and runs no tasks by itself.
- Chat images load only from Kriya's own address; canvas pages and tool apps load scripts, styles, fonts and frames
  only from Kriya (fonts are now bundled) unless a version names its outside sites.
- Sign-in: after 10 wrong passwords from one address in 15 minutes, sign-in waits until the 15 minutes are over; the
  sign-in cookie is marked Secure over https; every panel response says `nosniff`, and Help and the VS Code notice
  page have a content security policy.

### Installer

- **Installer: the requirements first, then an engine of its own that runs as you** (WIN1). Before it changes
  anything, `install.sh` prints what this machine needs and what is here (container engine, and on Linux uidmap,
  subordinate IDs, user namespaces / AppArmor, the docker group, cgroup limits, a systemd user session, the admin steps).
  An engine that works is used as before; otherwise Kriya One sets up its own in `~/Kriya/engine`, pinned and
  sha256-checked, found by the `kriya-one` command and the shortcuts (and started again after a restart), offered for
  removal by `kriya-one uninstall`; shell startup files are left alone (`. ~/Kriya/engine/env.sh`).
  - **macOS: no Homebrew, no sudo, no question.** Docker Desktop or OrbStack installed but stopped is opened; else
    "Docker isn't installed, so Kriya One is installing Colima …": Colima 0.10.3 (MIT), Lima 2.3.0 (Apache-2.0) and the
    static docker CLI 29.10.1 (Apache-2.0), Apple silicon and Intel, Colima started with Apple's Virtualization
    (`--vm-type vz`, macOS 13+) sized from your answers.
  - **Linux and WSL: rootless Docker 29.10.1** (Docker's static binaries and rootless extras, Apache-2.0), as a
    systemd user service or in the background. What only root can add (uidmap, subordinate IDs, user namespaces or an
    AppArmor profile for Kriya One's rootlesskit only) is written to `~/Kriya/setup-as-admin.sh`, commented and safe
    to run twice, and shown: (a) you run it (`sudo sh …`, or your admin does) and the installer goes on without sudo,
    or (b) it runs exactly that with sudo after showing it (`--with-sudo`). `--yes` defaults to (a) and stops with the
    path (exit 3). The old get.docker.com + sudo route is gone; the installer never runs sudo for anything else.
  - Pins: top of `install.sh`; `node scripts/engine-pins.mjs` checks them against the projects' published checksums
    and bumps them.
- **Windows without PowerShell: `install.cmd`** (WIN1). A cmd.exe starter that picks the route and says why: Docker
  Desktop (install.ps1), else Docker inside your WSL distro (install.sh there: free, no Windows admin), else the one
  administrator step, written to `%LOCALAPPDATA%\Kriya\kriya-admin-steps.cmd` (commented, safe to run again) and shown
  first: run it yourself or give it to IT and run install.cmd again (it continues where it left off), or continue
  here with a standard UAC prompt for just that file (`--with-admin`; `--yes` never elevates). Downloads are checked
  against SHA256SUMS with certutil.

### Release notes

- Every version's notes in plain words (docs/WHATS-NEW.md), checked by `npm run lint` and `npm run release`; the
  image's labels and the package page's description come from them, and the in-app update card's **Release notes**
  link opens that version's notes on https://getkriya.in/releases/.
- Release notes say only what shipped: `scripts/release-notes.mjs --check` refuses a roadmap section
  (planned items), and the README's "What's new" and the GitHub Release no longer point to one.

### Supply chain

- SBOMs: `scripts/sbom.sh` (syft) writes CycloneDX 1.6 and SPDX 2.3 SBOMs of the source and of the images;
  `npm run release -- --sbom` adds them to the GitHub Release's assets. `npm run ci:local -- --security` (or
  `--security-image <image>`) runs OSV-Scanner, npm audit, govulncheck and Trivy as an advisory step.
  docs/SECURITY-SUPPLY-CHAIN.md, with the plan for signed images (a cosign key pair).
- Dependencies past their advisories (all through the MCP SDK): cross-spawn 7.1.2, body-parser 2.4.0, hono 4.13.23,
  @hono/node-server 2.1.11, fast-uri 3.1.9.
- kriya-host and the control app (kriya-one-panel) are built with Go 1.26 (was 1.24.13, with standard-library
  advisories in reachable code: net/http, crypto/tls, crypto/x509, net/url). Their macOS builds need macOS 12
  Monterey or later (was 11).
- **Kriya Host and the control app on Macs now need macOS 12 or newer.**

### Panel

- ⋯ → **Keyboard shortcuts** is its own item in every panel, not only Kriya One's, and in the sliders menu beside
  Clicker…. Settings → Clicker lists the clicker's buttons only: the keyboard's keys (F8 …) are the shortcuts', with a
  **Keyboard shortcuts…** button there (KB6).

### Clicker

- Review mode: the clicker's scroll (a page for ▲ ▼, half a page twice quickly or held) moves image items too, not only
  pages: an image of the canvas shows in a small viewer of the panel's (`web/imageview.html`, like PDFs in pdf.js) at
  the frame's width, so a tall one scrolls; a click fits it to the screen. A URL item that names this panel's own
  address in full gets the same viewers for an image or a PDF, and scrolls (R22, D18).

### Kriya One's line

- The app says **"Your AI team, run from one desk."** (the README's headline) with its sub-line where it fits: the
  installable app's description, the first-run page, Help (Getting started and the guide) and Settings → About
  (`web/help/tagline.js`, one place).

### getkriya.in

- The installers, the update check, Kriya Host's npx join command and the npx launchers (kriya-host, kriya-clicker)
  download from **https://getkriya.in** (release-identity.json `portal`; was https://kriya-ai.web.app). The portal
  serves the same files at both names, so installs from before keep updating from the old one.

### VS Code

- After Kriya restarts with a panel open, VS Code no longer falls back silently to the panel's port (where it can't
  start): a refused canvas token (403) renews the page (it reloads by itself when nothing would be lost; otherwise a
  banner "Kriya restarted — reload to reconnect VS Code" with **Reload**), and the check runs again when the tab comes
  back into view. The "VS Code can't open on this address" page says which check failed: the panel is from before a
  restart, the canvas origin isn't reachable, or a plain-http LAN address (use the HTTPS address) (VSC3).

## 0.4.10 (2026-12-03)

VS Code on the canvas, and the assistant can drive it (open a folder, show a diff, set breakpoints and step through a
debugger, run any VS Code command); talk to the assistant from Telegram with your own bot; every keyboard shortcut in
one table you can change, with **Tab** to talk and send (F8 too); on a phone, a voice-only mode and the screen kept
awake while you talk; a presenter clicker drives the Kriya One window on its own machine; better GPU detection picks
the right speech model for your computer, and Rumble-2-Flash (best for Indian English) as an opt-in on a strong GPU;
the browser hand-off's live view no longer freezes; the Windows installer has the 0.4.9 command-line verbs; the
architecture map is generated from this repository.

### VS Code on the canvas

- VS Code in the browser, in Kriya One's image: code-server 4.146.0 (VS Code 1.146, MIT), pinned with a sha256 per
  arch, run with the image's Node 24, without the Copilot extension and runtime (GitHub's proprietary terms) and the
  Mermaid preview: about 194 MB per arch. Extensions come from Open VSX only. It starts on first open, as the session
  user on 127.0.0.1, and stops after 15 minutes with no window open (`UPA_VSCODE_IDLE_MIN`). It is reached only
  through the panel's canvas origin under a canvas token, HTTP and WebSockets proxied: no new port, no password of its
  own, and the sign-in cookie never reaches it. docs/kriya-one/vscode.md.
- ⋯ → App → **VS Code**: a folder picker over the folders the assistant can see (shared files, its drafts, the micro
  apps, canvas pages, workers' folders; never its state or settings), then VS Code in front on the canvas. Its colours
  follow the panel (System, Light, Dark).
- The assistant's verbs `code_open({folder | file, line?})`, `code_diff({folder | file, base?})` and `code_focus()`:
  "show me the source code of <app>" opens its folder; "show me the diff of what you did in <app>" shows VS Code's
  diff view (git: uncommitted changes or the last commit's by default, `HEAD`, `last-commit`, `branch-point`, `today`
  or any ref; a canvas page against its previous version; a folder without git: said plainly).
- The assistant can drive VS Code with one general verb, `code_run({command, args?})`: any VS Code command (the
  debugger, the diff walkthrough, the terminal, any extension's command), with the helpers `kriya.reveal`,
  `kriya.breakpoint`, `kriya.debug` and `kriya.waitForStop`; and it sees what VS Code shows with `code_state()` (the
  active file, cursor, selection, tabs, diff, diagnostics, debug session, breakpoints). It all goes through Kriya's
  built-in extension `kriya-control` over its authenticated channel; no new port.
- VS Code safety: a denylist refuses extension installs, settings sync, accounts, remote and tunnels, other folders
  and windows, git push and VS Code's internal commands. Typing into VS Code's terminal needs the new setting **Let
  the assistant type into VS Code's terminal** (Settings → Code & files → VS Code, off by default; the assistant can
  only ask for it through an approval). Every `code_run` is in the audit log.
- Fix: VS Code no longer shows a blank white page when the panel's check of the canvas origin failed once (slow over
  a tailnet, the server restarting, a forwarder for the panel's port only). The panel checks again by itself and
  moves VS Code to the canvas origin once it answers; until then it says what is wrong.

### Telegram

- Settings → Devices → **Telegram**: talk to the assistant from Telegram with your own bot. Paste the token from
  @BotFather (`/newbot`; kept in the server's own folder, never shown again or logged), then **Pair my chat**: a
  one-time link (10 minutes, five wrong codes cancel it, private chats only) makes that chat the only one heard. The
  card shows the bot, the paired chat, the last message and how many messages from other chats were ignored, with
  On/off, Test, Unpair and Remove the bot. ⋯ → **Connect to Telegram** opens it; it reads **Telegram · connected**
  once a chat is paired.
- A message from the paired chat reaches the assistant and shows in the panel's chat with a *telegram* tag; the reply
  goes back (Markdown as Telegram formatting, split under Telegram's limit), as does a result asked for from
  Telegram, with "typing…" while it works.
- Files: documents, photos, voice notes, audio and video sent to the bot are saved in `<shared>/Inbox/telegram/` (up
  to 20 MB) and handled as untrusted content; a voice note is transcribed when a speech-to-text server answers. The
  assistant's new verb `telegram_send_file({path, caption})` sends a file to the chat (up to 50 MB).
- Security: long polling (no webhook, no open port); every other chat is ignored and logged without its text;
  approvals can't be given from Telegram (the bot says so); forwarded messages are wrapped as untrusted; 20 messages a
  minute; the off switch stops polling. docs/kriya-one/TELEGRAM.md, Help → Devices → Telegram.
- Download links (and `telegram_send_file`) now also refuse Kriya One's own folder (the password hash, cookie key,
  vault and bot token).

### Keyboard shortcuts

- ⋯ → **Keyboard shortcuts**: every shortcut in one table, changeable. **Change** records a new combination (Esc
  keeps the old one); a key another action has asks which one keeps it; keys the browser keeps (Ctrl+W, Alt+F4 …) are
  refused and busy ones (F5, F12, Ctrl+F …) warned about; **Default** / **Clear** per row, **Reset all**. Kept per
  browser; **Same shortcuts in every browser** keeps them on the server too.
- **Tab** talks and sends (press, speak, press again), with **F8** as the second key; **Shift+F8** talks about the
  item on screen, **Esc** cancels a recording, **Ctrl+← / Ctrl+→** go to the previous / next canvas tab, **Alt+R**
  toggles review mode. Tab talks only with no modifier and the focus on the page, the panel's buttons or the chat
  composer (where it inserts nothing and keeps your text); in any other text box, a dialog, a menu, a canvas page or
  VS Code, Tab moves the focus as before, and **Shift+Tab** always does. For keyboard and screen-reader users, **F8
  only (Tab moves the focus)** in the dialog keeps Tab for focus. Shortcuts saved by a 0.4.10 preview are carried
  over.
- Tab to talk works on every computer even when another computer's presenter clicker is connected through Kriya
  Host. Before, such a clicker could leave Tab only moving the focus in every browser.
- From a canvas page with the focus, shortcuts with Ctrl / Alt / Meta reach the panel too (never from a text box in
  the page).
- The table also shows the presenter clicker's buttons for each action (press, twice, held, and what review mode
  changes), with **Edit clicker buttons…** to Settings → Clicker; a Norwii presenter's ▼ hold shows as Review mode.
  The USB presenter's presentation button sends Tab and runs once.
- On a computer, after three voice messages started with the mouse in a day, a tip "press Tab to talk and Tab again
  to send", at most once a day, with **Shortcuts…** and **Don't show again**. The Talk button's and the mic's tooltips
  name the keys as set.

### Phones: voice-only mode, the screen kept awake, Send sends a recording

- **Voice-only mode**: one large button over the whole panel: tap to talk, tap again to send; what is happening under
  it (listening, sending, thinking, speaking, not sent); the reply spoken and the last exchange small below; Cancel
  (×) or a swipe drops the take; Repeat; **Full panel** goes back. From the bar's **Voice** switch on a phone, the ⋯
  menu or the Settings menu.
- **Keep the screen awake**: while you record, the assistant works on what you said or a reply is spoken, and for a
  minute after the last tap (5 minutes in voice-only mode). Settings → Voice → **Keep screen awake**: Off, In use (the
  default), Always. A browser without it (or plain http:// other than localhost) is told so in Settings.
- **Send sends the recording**: while a take is recorded, the blue Send button sends it too (and Enter in an empty
  message box), on a phone and a PC; Settings → Voice → **Send button sends the recording too** (on by default).
- Settings gets a **Voice** section for this browser's choices; Help → Talk and voice describes voice-only mode and
  keeping the screen awake.

### Voice

- Better GPU detection: Settings → Voice and the setup's Voice step rate this browser's GPU none / weak / mid / strong
  (from the adapter, the RAM, a few seconds of GPU load and real takes) and say it plainly, e.g. "This computer:
  integrated Intel graphics — light models only". Weak → Moonshine base, mid → Parakeet 110M, strong → Parakeet 110M
  with heavy models offered. Older integrated graphics no longer get Parakeet 110M by default; a heavy model's card
  says when it is too heavy here; a model you chose stays chosen. Check again (Advanced) runs it again.
- **Rumble-2-Flash** (Reson8, Apache-2.0) in the browser: the most accurate for Indian English (10.85 % word errors on
  500 real Indian-English clips against Parakeet 110M's 14.6 %; ~600 MB). Opt-in only, never picked automatically,
  and offered only where the browser has WebAssembly JSPI and the GPU is rated **strong**; any failure hears the take
  with Parakeet 110M and says so. Its files are served from the server's own model folder (`$KRIYA_MODEL_DIR`, default
  `<data>/models/rumble-2-flash-web/`) until it is published on Hugging Face. ONNX Runtime Web 1.31.1's JSPI build
  (MIT) is vendored for it. docs/kriya-one/browser-voice.md.
- Setup's "Getting your voice ready" bar moves from the first megabyte.

### Presenter clicker and Kriya Host

- A presenter held by a machine's Kriya Host now drives the Kriya One window open on that same machine, whichever
  panel elsewhere was used last (before, a clicker back on after a while could go to a phone used last). A panel is
  known to be on the machine by the address both connect from, or because that browser chose it: Settings → Clicker →
  **Send <machine>'s clicker to this window**. With no Kriya One window on that machine, the window you used last, as
  before. Settings → Clicker says where each machine's presses go.
- Kriya Host clicker: a presenter unplugged right after it was opened no longer stays listed as connected.
- Host workers on a joined machine: copying the work back into the shared folder no longer fails for files the
  assistant had prepared (EACCES on folders it made). Unchanged files are not written at all, changed ones are written
  in place, and the report says per file what wasn't copied and why.

### Browser hand-off

- The live view no longer freezes after a hand-off: handing back releases take-control and any mouse button still
  held and restarts the view's connection; every new page gets a fresh view, and a click or key the page doesn't
  answer reconnects and is sent again, instead of each one timing out behind the last.
- One place for a hand-off instead of six: the live view's banner (what to do, Take control, Dictate secret, Done,
  hand back), one quiet line in the chat that reminders and the hand-back update in place, and a system notification
  only while the panel is out of sight.

### Windows installer, the architecture map and tests

- Windows: `kriya-one.ps1` has the 0.4.9 verbs of install.sh too: `kriya-one vocab`, `kriya-one brand`,
  `kriya-one join-code` and `kriya-one config --host-ports / --display-name / --accent`, with the same behaviour and
  messages; its revision is 3, as install.sh's.
- The architecture map (the portal's /docs/architecture/) is generated from this repository: `npm run arch-map`
  (`scripts/arch-map.mjs`) builds it from the public code and VERSION, and `npm run release` checks it and writes
  `dist/architecture/`, so each release refreshes it (docs/RELEASING.md).
- Tests: the installer tests no longer download the control app from the real portal or use fixed ports, and the
  speech-queue and voice-progress browser tests no longer depend on fixed sleeps, so they pass on a busy machine.

## 0.4.9 (2026-12-02)

A presenter's buttons do more (hold Talk to speak, hold ▼ for Review mode, hold ▲ to repeat); the kriya-one
command sets up vocabulary, name and brand, host ports and Kriya Host join codes without clicking; one approval for a
whole vocabulary list, and Settings → Vocabulary → Import a list; a lighter, more accurate speech-to-text (Parakeet
110M) on PCs with a capable GPU, and voice errors in plain words; the installer no longer refuses a port another
address of the machine uses; the control app shows the setup code; Antigravity's sign-in is seen at once after an
update; services with their own health path; host workers on a second Kriya Host report back; auto-compaction as a
setting.

### Set up and run it from the command line, and the control app

- Installer and `kriya-one config`: the port check looks only at the address the instance binds (`--bind`, default
  127.0.0.1), so a forwarder on the same port on another address of the machine (a docker bridge, the LAN) no longer
  makes it refuse "port taken"; a listener on that address or on every address still does, and the refusal now says
  which program and address hold it, e.g. "port 8814 is taken on 127.0.0.1 by nginx (pid 42, listening on
  0.0.0.0:8814)".
- The kriya-one command sets up the rest without clicking: `kriya-one vocab list|import FILE|- [--replace]` (Settings →
  Vocabulary; it reads a file as Settings → Vocabulary → Import a list does, Markdown tables too; what `list` prints
  imports again elsewhere; the owner on the machine, so no approval card),
  `kriya-one config --host-ports none|all|LIST` (Settings → Devices → Network; offers the restart it needs),
  `kriya-one brand [--assistant-name] [--org] [--logo FILE] [--no-logo] [--display-name] [--accent]` (Settings → Name
  and brand, and the badge) and `kriya-one join-code [--label] [--url]` (a join code for Kriya Host, with the commands
  to run). Same way in as `services`/`voice` (the server's socket in the container); help, cheat sheet and
  INSTALL-ONE.md list them; the command's revision is 3.
- "Kriya One Server" (the control app) shows the setup code while setup isn't finished: the code, a Copy button and
  "only needed from another device", so nobody needs the terminal or the logs to find it; it is gone once setup is
  done. `kriya-one status --json` adds `setupCode` only for the control app (KRIYA_ONE_PANEL=1) and only while setup
  is pending (install.sh and install.ps1); the app passes it to its page (127.0.0.1, behind its token) only then.
- Image builds: `.dockerignore` leaves out every local build and test artefact at any depth (`.ci-local/`,
  `coverage/`, `dist/`, `node_modules/`, logs, `.env*`, keys and signing files, …), not only at the top, so an image
  built from a normal worktree is clean; a test checks each `.gitignore` line has its counterpart, with Docker.

### Vocabulary, settings and the assistant

- Vocabulary without dozens of approval cards: `vocab_suggest` takes a whole list (`words: [{term, sounds_like}]`)
  and asks ONE approval that shows every word with a tick box (approve all, reject, or untick some; the assistant is
  told which were left out). Soon after the assistant read untrusted content each word still asks on its own (at
  most 5), and a word that touches "approve" and the other words approvals are decided with is flagged on the card.
  Settings → Vocabulary → **Import a list**: paste or pick a file (a Markdown table "Word | Sounds like", or lines
  "word: a, b"), previewed, then merged in.
- Kriya One's settings opened in the assistant's web browser (http://host.docker.internal:…) stay read-only, now
  said plainly: a "Read-only here" note at the top, and a Save answers "Settings can only be changed by you, in your
  own browser" (code `panel-none`) instead of "only the Kriya One settings page itself can change this", without
  reloading for a token it can never get. The page there never had a panel token because Chromium sends no
  Sec-Fetch headers to a plain-http origin that isn't localhost; issuing one would let that browser decide approvals
  too, so it is not.
- Auto-compaction thresholds are settings: Settings → Assistant → Engines → "Workers use by default" → "Compact by
  itself" (the assistant at 70%, each worker at 80% of its context by default; 0 off, 30 to 95), and the assistant's
  settings_list / settings_change as `assistant.autoCompactPct` and `assistant.autoCompactWorkerPct` (the change
  asks first). A saved value wins over UPA_AUTOCOMPACT_PCT / UPA_AUTOCOMPACT_WORKER_PCT, which stay the install-time
  default; cleared, the env var's applies again.
- The assistant's `service_add` takes a `health_path` too (e.g. /ready): its probe asks that path and the service it
  adds keeps it, as Settings and `--health-path` already do.

### Voice

- Voice in the browser: **Parakeet 110M** (NVIDIA Parakeet TDT-CTC 110M, CC BY 4.0, the public int4 ONNX build by
  mewse, ~101 MB) is the speech-to-text "Automatic" picks on a PC whose GPU passes the WebGPU self-test: 14.4 % word
  errors on 500 real Indian-English clips against Moonshine base's 17.5 %, ~0.7 s per 10 s of speech on WebGPU, ~1.6 s
  on WASM. Where the self-test fails (or the model ran slowly or broke here) Moonshine base stays; a Mac keeps Fluid
  Speech Mini; a model you chose stays chosen. It says numbers as words, so they are written as digits where it is
  safe ("twenty five" → "25", PIN codes, years, "the 25th", "25%"; a single number under ten stays a word).
- Voice: a voice message that wasn't sent, or a reply that wasn't spoken, says what happened in plain words, never the
  engine's ("Not sent: memory access out of bounds"). This browser's engine: "Speech recognition stopped working in
  this browser. Your recording is saved: Resend, or switch the speech model in Settings → Voice & speech" (Resend,
  and a link to that section); a voice server: "The speech server (Granite on build-box:8150) isn't answering" (the
  service and its machine, from /api/voice/status `servers`). The technical words are behind a small "details", in
  the chat and in the voice overlay; takes kept by 0.4.8 with an engine error show plainly too.
- Voice: setup with voice Off (or Voice servers) keeps the browser's speech-to-text on "auto" (the model recommended
  for each browser), as chosen: it no longer saves Moonshine base at the next start as if an older install had picked
  it. An install already set up with voice Off and no choice written also settles on "auto".

### Engines and services

- Engines: an install or upgrade of an engine's CLI (e.g. Antigravity's agy after an update), a sign-in or sign-out,
  and Settings → Engines → Check again (or the assistant's refresh) ask agy again at once, so Antigravity no longer
  shows "not signed in" for up to 15 minutes after an upgrade installs agy; a check already running is followed by a
  new one, not reused.
- Services: Check, Test and an edit or add of a service probe its own health path (`health_path`, `--health-path`),
  not always /health, so a service that answers only e.g. /ready (a video server) no longer shows "down".

### Kriya Host: the presenter clicker and host workers

- **Holding the presenter's Talk button is push to talk again.** A Norwii BLE Presenter Dongle (3243:03f2) sends no
  button while its Talk button is held: it turns its gyro pointer on and streams mouse reports, mostly all zero, until
  the release, and the kernel drops those, so the hold never reached Kriya. Kriya Host now also reads the presenter's
  hidraw node on Linux (read only): three all-zero reports in a row are Talk down, the stream going quiet is Talk up.
  The hidraw node needs a udev rule once (Kriya Host's log prints it); without it a short press is still Talk.
- Kriya Host clicker, Norwii BLE Presenter Dongle (3243:03f2): holding ▼ turns Review mode on or off (the panel's
  review button, one toggle per hold), and holding ▲ repeats the last reply as one plain F5. The GUI+Enter and
  Alt+GUI+P that the dongle sends on a held ▲ no longer reach Kriya. The journal logs each hold to talk (down, and up
  with how long it was held) and each ▲ / ▼ hold. A replay of an 18 s and a 9 s Talk hold is now a regression test.
- **A Kriya Host clicker's presses reach the panel on screen after a restart.** A press goes to the one panel tab
  the user is at; a panel the launchpad keeps mounted but hidden said it was in view, so when its stream reconnected
  after the desk's tab (as after an update) it took every press and dropped it. A panel now counts as in
  view only when it is on screen, and says so again whenever the launchpad shows or hides it.
- Host workers on joined machines: a machine with a second Kriya Host (`KRIYA_HOST_HOME`, as `kriya-host join` sets
  up when the machine is joined to another Kriya already) now reports the end of each Claude Code turn: its Stop hook
  runs as that Kriya Host, so the finished report reaches the master's inbox, the folder is copied back and messages
  are delivered. Before, the turn never ended for Kriya: no "[host worker … finished]", an empty copy-back in
  /shared/host-jobs, and messages queued for a turn that never came. Kriya One sets it in the hook's
  command, so machines with the current kriya-host are fixed with no update; a new kriya-host also sets it itself
  (covers Windows).
- A host worker that calls finish and keeps working stays "working" until its turn really ends; only then is it
  "done", its folder copied back (with what it wrote after finish) and the master told, once. A message sent
  meanwhile is typed into its turn, and a message to a finished worker resumes it. Claude Code on a
  joined machine also may not read a second Kriya Host's folder (its key), like ~/.kriya-host.
- Panel: the workers chip's tooltip names the machine each running host worker is on (a machine joined with Kriya
  Host), e.g. "Workers running: 0 in this agent, 1 on build-box, 1 on desk", not "1 on the host".

## 0.4.8 (2026-12-02)

**The first public release of Kriya One, under the Apache License 2.0** (LICENSE, NOTICE, TRADEMARKS.md,
THIRD_PARTY_LICENSES.md, docs/MODEL-LICENSES.md).

Kriya One on a Mac works from the first run, and an install stuck on 0.4.7 heals by pasting the install command
again; a "Kriya One Server" control app and a cheat sheet; lighter and better speech-to-text in the browser;
OpenAI-compatible speech servers; no proprietary CLI in the image and eSpeak NG no longer bundled; images from
ghcr.io/trueskillacademy/kriya-one, where installs move by themselves; the assistant's instructions less
than half as long; a web browser that handles pop-ups by itself.

### Kriya One on a Mac: the setup survives, a stuck install heals; no setup code on this machine

- **The setup survives the restart on a Mac.** Finishing setup on another engine than the one Kriya One started on
  (Antigravity, Codex, a Local model), or saving voice servers that need the firewall opened, restarts the container.
  Docker's file sharing on a Mac (Docker Desktop, colima) doesn't keep the owner a file was written with, so the
  restarted server took its own settings folder for a planted one, moved it aside (`.one.untrusted-<n>`) and began the
  setup again: the browser showed "5. Done" over an empty "Choose a password". Now a folder or file is refused only
  when it belongs to another account of the container (`agent`, which the sessions run as: a plant); the Mac user's
  uid, which no process in the container has, is the server's own folder read back through file sharing. Where a
  chown doesn't stick at all, the owner isn't asked (the entrypoint and the server check). One rule for every reader
  (`server/ownfile.ts`: the settings, the engine at start, HTTPS, the entrypoint's firewall files).
  An install that already hit this gets its setup back on the update: the newest folder moved aside comes back while
  the one in use has no password (and restarts once onto the engine it chose). A settings file that can't be read is
  kept aside, never written over.
- **No setup code on the machine Kriya One runs on.** Setup from `localhost` goes straight to "Choose a password";
  from another device (LAN, Tailscale, a proxy in front) the setup code is still asked, so nobody else on the network
  can claim an instance before its owner does; so is a request from inside the container (the agent's). Docker Desktop and colima hand every request over from their VM's
  address, so the installer says the port is on 127.0.0.1 (`KRIYA_ONE_BIND`, install.sh, install.ps1, compose.yaml)
  and the server trusts that. A port published on every interface still asks for the code. The installer and
  `kriya-one open` open `/setup` without a code and print the code for another device.
- **Two Kriya Ones on one machine no longer sign each other out**: the sign-in cookie is named after the port
  (`kriya_one_auth_8810`). Browsers don't tell ports apart for cookies, so both used `kriya_one_auth`. The old name is
  still accepted, so an update signs nobody out.
- The setup page never shows a later step over the password step, and it says so when Kriya One started again without
  its settings.
- **colima on a Mac, as a real Mac showed it** (macOS Virtualization.Framework, virtiofs): a file keeps the uid that
  wrote it, but every folder reads as root's, and `chown` does nothing. the entrypoint finds `chown` doesn't stick
  (`KRIYA_ONE_OWNERS=lost`) and the server trusts the folder; the server's own probe makes a folder too, so it tells
  this file system apart even without the entrypoint's answer. `test/onecolima.test.ts` replays the
  reporter's data folder (`.one.untrusted-1796141165466` with the setup, `.one.untrusted-1796141405713` empty, an
  empty `.one`): the older one comes back; it fails on 0.4.7's rule. End to end with a FUSE file system that reads
  exactly like the Mac's probe: 0.4.7 gets stuck, the same install command with 0.4.8 brings the setup back.

### The same install command again updates in place; a cheat sheet; "Kriya One Server", a control app

- **The same install command again updates in place.** Pasting the portal's command again (with or without
  `--name`) for a Kriya One installed here no longer just starts the old container: it finds the saved options, asks
  nothing, pulls the newest image (a saved version tag follows `latest`), recreates the container (also a stopped
  one; the old one is kept for `kriya-one rollback`) and keeps the data: "Found your existing Kriya One "therapist":
  updated to 0.4.8 and kept your settings." A setup 0.4.7 moved aside comes back on that start, so the browser lands
  on the sign-in page with the original password and the chosen engine. install.sh and install.ps1.
- **A cheat sheet at the end of every install and update**: the kriya-one commands (open, status, stop/start,
  restart, update, logs, config, services, voice, rollback, uninstall, menu, help) in one line each, where the command
  lives and the control app. `kriya-one help --short` prints it again.
- **"Kriya One Server": a control app on the desktop**, next to "Kriya One" (one per instance, the name in its title).
  It opens a small page on 127.0.0.1 (a random token in its address) with the status (running, stopped, Docker not
  running and what starts it), version, address and engine, and Open, Start, Stop, Restart, Update (with its output),
  Logs (live), Settings (port, image, services, voice), Roll back and Uninstall (type the name). It works while Kriya
  One or Docker is stopped: every button runs the `kriya-one` command. `kriya-one-panel` (deploy/one/panel) is a
  small Go program with no dependencies, built for macOS, Windows and Linux on Intel and ARM, downloaded next to the
  `kriya-one` command (checked against SHA256SUMS); without it the shortcut opens `kriya-one menu`. The "Kriya One"
  shortcut tidying itself away once the app is installed leaves it; `kriya-one uninstall` removes both.
- **New commands**: `kriya-one menu` (a numbered menu in the terminal), `kriya-one panel`, `kriya-one status --json`
  (also when Docker isn't running), `kriya-one help --short`.
- **`kriya-one update` orders release candidates** (install.sh and install.ps1): 0.4.8 is newer than 0.4.8-rc.5,
  rc.10 newer than rc.9 (it took two release candidates of one version for the same and said "this one is newer").

### Better speech-to-text in the browser

- **Four English speech-to-text models in Settings → Voice & speech → In this browser, lightest first**: Moonshine
  tiny, **Moonshine base** (recommended, and what Automatic uses everywhere but a Mac), **Fluid Speech Mini**
  (FluidVoice's, the WebGPU build `mosiah/fluid-speech-mini-onnx-webgpu`, 299 MB, CC BY 4.0: "try it if your computer
  has a strong GPU"; recommended, and what Automatic uses, on a **Mac with Apple silicon**: macOS and an Apple WebGPU
  adapter) and **Parakeet Ultra** (Moondream's fine-tune of NVIDIA Parakeet TDT 0.6B v3, the web build
  `ryusei-46/parakeet-ultra-ONNX-WebGPU`, 497 MB, CC BY 4.0, the most accurate; "heavy: may slow other pages").
  **Parakeet Ultra is opt-in only on every platform**: never picked by Automatic and never suggested by "a better model
  is available" (which suggests at most Fluid Speech Mini, on a Mac). The two new models run on WebGPU, on ONNX Runtime
  Web directly (`web/asrnets.js`, `web/voiceworker.js`), pinned and mirrored like the others. Measured in headless
  Chromium on the build machine's GPU, 17 clips (LibriSpeech, synthesised English and Indian English): English WER
  3.3 % (Parakeet Ultra) and 3.9 % (Fluid Speech Mini) against Moonshine base's 7.8 %, Indian names and places 7.9 %
  against 13.2 %. Whisper for other languages is unchanged.
- **Automatic is the default for a new install**, and an install on Automatic follows the rule above; a model chosen by
  hand is kept. A model that ran slower than half real time here isn't recommended again; without WebGPU a Parakeet
  model gives way to Moonshine base (unless WASM is chosen under Advanced).
- **Heavy speech-to-text models go easier on the page**: Fluid Speech Mini and Parakeet Ultra load on the first take,
  not when the chat opens; the live preview runs every 3 s instead of 1.5 s while listening; and after 2 minutes
  without a take they let go of the GPU (the next take loads them again from the browser's cache).
- **The slowness hint**: a heavy model that takes more than 0.5 s per second of speech here, or stalls, gets one line
  in Settings → Voice (**Use Moonshine base**) and once per page in the voice overlay after a take.
- WebGPU on a driver that answers no adapter to a "high-performance" request (the NVIDIA GB10 under Chromium's Vulkan
  backend) now gets the GPU anyway.

### OpenAI-compatible speech-to-text servers

- **A speech-to-text service speaks Kriya's `POST /v1/transcribe` or OpenAI's `POST /v1/audio/transcriptions`**:
  faster-whisper-server, speaches, vLLM audio models, Groq/OpenAI-style APIs, and servers like Fluid Speech Pro and
  Rumble showed "down" before. Settings → Models & services → Add has a Protocol select (Detect automatically /
  Kriya / OpenAI-compatible) and a Model field; each speech-to-text row has its Protocol select.
  `kriya-one services add ADDR --protocol openai --model M [--language L]`; the assistant's `service_add` takes them too.
- **Detected on Add and Test**: `/v1/transcribe` first, then `/v1/audio/transcriptions` with the model `/v1/models`
  lists. Takes (voice, dictation, Settings → Voice's Test) are mapped by `server/asrclient.ts`: file, model, language,
  the vocabulary as `prompt`, `response_format=json`; `text` back (json, verbose_json or plain text). Health for one
  without `/health` is `GET /v1/models`. docs/kriya-one/SERVICES.md.

### Images from ghcr.io/trueskillacademy/kriya-one; installs move by themselves

- **The images are published at `ghcr.io/trueskillacademy/kriya-one`.** `ghcr.io/abhishekashokvkumar/kriya-one`, where
  they were before, stays as a mirror and keeps getting every release, so an install that never updates keeps working.
- **An install moves without an uninstall**: the same install command again, or `kriya-one update` (macOS, Linux and
  Windows), turns a saved image at the old address into the same tag at the new one, pulls it and recreates the
  container with its data, settings and password (the old container kept for `kriya-one rollback`), and says "Kriya
  One now comes from ghcr.io/trueskillacademy/kriya-one" (the old address is the mirror). A custom image is left alone.

### Licensing: no proprietary CLI and no eSpeak NG bundled; the image's licences documented

- **Claude Code and Google's Antigravity CLI are no longer in the Kriya One image.** Both are proprietary, so Kriya One
  installs them the first time they are needed, at the version it is tested with, into the home volume
  (`~/.npm-global/bin/claude`, `~/.local/bin/agy`): picking the engine in setup or opening it in Settings → Engines
  shows the install with its progress, Retry when it fails, and a clear message when the machine is offline. At start,
  the engine the assistant runs on and every engine signed in before are installed first, so an update from 0.4.7 keeps
  working with its sign-ins. An older CLI than the pin shows "Update to …". Codex (Apache-2.0) stays in the
  image. docs/kriya-one/ENGINE-CLIS.md has the decision per CLI.
- **eSpeak NG (GPL-3.0) is no longer bundled with the browser voice.** `web/vendor/voice/kokorolibs.js` loads Kokoro's
  pronunciation from `/voice-runtime/`, which the server downloads once from the npm registry (pinned, checked) with
  eSpeak NG's licence and source link beside it. The other voices don't need it.
- **The image's third-party programs are documented**: docs/LICENSES-IN-IMAGE.md lists every Ubuntu package in the image
  with its version and source package, and FFmpeg: Ubuntu's unmodified package, built with `--enable-gpl` (GPL), which
  Kriya One runs as a separate program. NOTICE has the written offer for the source of the GPL and LGPL packages.
- `kriya-one help` lists `services add --protocol kriya|openai|auto --language L`; Settings → Voice's "Voice servers"
  names both speech-to-text protocols (`POST /v1/transcribe` and the OpenAI-compatible `POST /v1/audio/transcriptions`).

### The assistant's instructions are less than half as long

- **CLAUDE.md (and AGENTS.md / GEMINI.md) went from about 50k characters to 19k on a fresh Kriya One, 21k with a
  joined machine, 24k with everything set up** (Claude Code warned over 40k). docs/PROMPT.md.
- **Only what applies**: the phone tool once a phone is paired, computer control once it is on for a machine, Gmail once
  set up, the host-worker section once a machine is joined, the vault tools once it has entries, the
  task board and other agents once there is something there. What is not set up is named in one line with the step
  that sets it up. The safety rules (approvals, untrusted content, never a password in the chat) are always in.
- **The detail is on demand**: the long how-tos (the canvas and Point & say, each tool's notes, making tools, host
  workers, the vault, the watchdog, housekeeping, skills, automations, engines) are files in the assistant's
  `master/reference/` folder that it reads when it needs them. Tool manifests get a `summary` (their line); the
  `description` is the tool's notes. Workers are told where their tools' notes are.
- **Changes reach the running assistant**: pairing a phone, joining a machine, switching computer control, adding a
  vault entry, a tool or a skill rewrites the files within seconds, and the next prompt starts with a
  `[setup changed · …]` note with what changed and the new parts.
- **A size gate**: `node scripts/prompt-size.mjs` prints the size per section for three setups;
  `test/promptsize.test.ts` fails over 22k / 28k / 34k.

### Web browser: pop-ups handle themselves

- **Cookie banners are declined by themselves**: Reject all / Decline / Only essential (through the banner's settings
  when that is the only way), Accept only when it is the one choice. OneTrust, Cookiebot, Didomi, Quantcast, TrustArc,
  Usercentrics, Sourcepoint (in its iframe) and any "We use cookies" bar. The choice is remembered per site, so the
  next visit is instant.
- **Overlays in the way are closed**: newsletter and promo modals, app-install banners, open chat widgets, "Start with
  AI" panels and toasts, by their × / No thanks / Escape, never by their call-to-action; one the assistant opened
  itself stays.
- **A covered click** closes the pop-up over its target and tries once more, or says what covers it.
- **Pop-up windows and new tabs** (Google sign-in, payment and OTP pages) are followed, live view included, and the
  session comes back to the page that opened them when they close. Every result line says what was closed or
  followed. Off with the browser setting `popups: false` (`KRIYA_BROWSER_POPUPS=0`). web-browser 1.12.0.

### Kriya Host: one service per folder

- **A kriya-host with its own `KRIYA_HOST_HOME` never takes over the machine's own service**. Without
  `KRIYA_HOST_UNIT` it used the name `kriya-host`, so `KRIYA_HOST_HOME=… kriya-host join …` rewrote
  `~/.config/systemd/user/kriya-host.service` and restarted the machine's Kriya Host onto another program. Now only `~/.kriya-host` gets `kriya-host`; another folder gets a name of its own from the
  folder (`~/.kriya-host-test` → `kriya-host-test`; the same for the launchd label and the Windows logon task), saved
  in its `config.json`.
- **A service that belongs to another folder is left alone**: `start`, `join` (before the join code is spent), `stop`
  and `uninstall` read the installed service first and, when its folder is another one (or it is not Kriya Host's),
  say which folder owns it and how to go on (`KRIYA_HOST_UNIT=kriya-host-<name>`, or `--replace` to take it over;
  `install.sh --replace`, `install.ps1 -Replace`). Upgrades are as before: the same folder's service is replaced in
  place, the multi-instance installs (`KRIYA_HOST_UNIT=kriya-host-professional`, …) keep their names, and a folder
  whose service already is `kriya-host` keeps it.
- **`kriya-host status` says whose service it is**: `serviceInfo` (its name, file, the folder it belongs to, the
  program it runs) and a line under the JSON, with a warning when it is another folder's.
- **`install.ps1` honours `$env:KRIYA_HOST_HOME`** (the join commands of a second Kriya One set it): kriya-host.exe goes
  to that folder, and it no longer ends the machine's own `KriyaHost` task before installing (it renames the running
  program aside; `install-service` restarts the folder's own task). The systemd unit goes to `$XDG_CONFIG_HOME` when
  that is set.

### Fixes

- **Holding ▼ / ▲ on a presenter that sends the same key while held**: a Norwii whose → / ← (or ▼ / ▲ as
  PageDown / PageUp) reach Kriya One through the Kriya Host clicker sends its key down, the OS's autorepeat and the
  release, not a separate key for the hold ("." / "b", F5 / Esc), so a hold was just one more next / prev. A button
  whose press is next / prev and that has no long press of its own now has one: hold ▼ cancels (the recording, the
  speech, then the assistant's turn) and hold ▲ repeats the last reply; in review mode they scroll half a page, as ▲ ▼
  do there. Such a button's single press acts on the release (at once, no double-press wait). A long press learned
  in Settings → Clicker still wins, and the Clicker playground shows the hold.
