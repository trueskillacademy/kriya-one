# REAL-ENV testing: Kriya One Lab, the P0 tier, and what stays manual

Our unit, e2e and QA tiers run Kriya against stubs: fake harness binaries, a fake guard, temp HOMEs, a checkout instead
of the packaged app. The four field bugs of NAT-AGY1/2/3 and NAT-UPG1 all lived in the gap between those stubs and a
real machine (audit: `host-jobs/nat-sim-vs-real-gaps/REPORT.md`). The REAL-ENV tier runs the **packaged app** on the
**real machines** with the **real harnesses and sign-ins**, and this page says how.

## 1. Kriya One Lab

The Lab is the release build with one file added. The packagers write `lab-flavor.json` next to the desktop shell;
`desktop/flavor.mjs` reads it at start. No env var or command-line switch turns a release into a Lab, and nothing in
the server knows about the Lab.

| | Release | Lab |
|---|---|---|
| App | `Kriya One.app`, `KriyaOne.exe`, `kriya-one` | `Kriya One Lab.app`, `KriyaOneLab.exe`, `kriya-one-lab` |
| Bundle id / AUMID | `in.getkriya.one` | `in.getkriya.one.lab` |
| Instance, data folder, port | `assistant`, `~/Kriya`, 8810 (canvas 8910) | `lab`, `~/KriyaLab`, 8830 (canvas 8930) |
| LaunchAgent / systemd / Windows task | `in.getkriya.one.assistant`, `kriya-one-assistant.service`, `KriyaOneNative-assistant` | `in.getkriya.one.lab`, `kriya-one-lab.service`, `KriyaOneNative-lab` |
| tmux socket, sign-in socket | `kriya-one-assistant`, `kriya-signin-kriya-one-assistant` | `kriya-one-lab`, `kriya-signin-kriya-one-lab` |
| Vault keychain service | `in.getkriya.one.vault.<hash of ~/Kriya/assistant/agent>` | `in.getkriya.one.vault.<hash of ~/KriyaLab/lab/agent>` |
| Electron userData | `Kriya One` | `Kriya One Lab` |
| Windows install folder / AppId | `…\Programs\Kriya One` | `…\Programs\Kriya One Lab`, its own AppId |
| Fuses: RunAsNode, NODE_OPTIONS | **off** | **off** (same backend launch) |
| Fuse: `--inspect` | **off** | on |
| `--remote-debugging-port` | the shell refuses to start | on, 127.0.0.1, random port (`DevToolsActivePort`) |
| Control sidecar | not shipped | `lab/sidecar/` (run from a copy, outside the app) |

Code, guard, HOME and env are the same, and RE-00 proves it on every run (§3). The Lab uses the machine's real harness
sign-ins (it is the same OS user), but it never signs anything out: sign-out tests use throwaway homes in
`~/KriyaLab/throwaway/<engine>`.

### Building it

```sh
# macOS (on the Mac; Linux can build the .app.tar.gz too, then re-sign on the Mac, see NAT-SEC2 below)
scripts/package-macos-native.sh --flavor lab            # dist/native-macos/Kriya One Lab.app + KriyaOneLab-…tar.gz/.dmg
# Windows (on oldwindows)
pwsh scripts/package-windows-native.ps1 -Flavor lab     # dist/native-windows/KriyaOneLab-Setup-<v>-x64-unsigned.exe
# Linux run mode (the Linux test server): a folder app built from this checkout + the pinned Electron zip
node test/real-env/run.mjs --machine linux --tier p0 --build-linux --electron-zip <electron-v45.7.0-linux-arm64.zip> --electron-sums <SHASUMS256.txt>
```

`KRIYA_BUILD_FLAVOR=lab` works too. The packagers check every build in both directions with
`release-no-test-hooks --expect release|lab`.

### NAT-SEC2: Electron fuses and the release check

`scripts/electron-fuses.mjs` writes the fuse wire of the bundled Electron offline. Its format is the one
`@electron/fuses` uses, but this script needs no dependency. Electron 45.7.0 ships `RunAsNode`,
`EnableNodeOptionsEnvironmentVariable`, `EnableNodeCliInspectArguments` and `GrantFileProtocolExtraPrivileges`
switched on.

- **Release:** the first three are switched off.
- **Lab:** keeps `--inspect`.
- **Unchanged in both:** cookie encryption, which would add a macOS Keychain prompt, and the asar fuses, because there is no asar.
- **Backend launch is unaffected:** the backend never runs through Electron. It uses the bundled Node, the launcher, `kriya-native.sh` or `kriya-native.ps1`.
- **Remote debugging:** Chromium has no fuse for `--remote-debugging-port`, so the release shell exits before any window when it is given that switch (or `--inspect*` / `--remote-debugging-pipe`).
- **macOS signing:** the fuse bytes are inside `Electron Framework`. A bundle fused on Linux must be ad-hoc re-signed on the Mac with `codesign --force --deep --sign -` (the packager does it on a Mac).

`scripts/release-no-test-hooks.mjs` checks:

- `--source` (part of `npm run lint`): no Lab marker in the shipped folders, and no new env-gated QA hook outside its allowlist.
- `<artefact>…` (packagers and `scripts/release.mjs`): unpacks `.app`, `.app.tar.gz`, `.zip` or a Linux folder. `.dmg` needs a Mac; `setup.exe` needs innounp or the packager's signed-off receipt. It fails on:
  - any Lab file, Lab id or marker
  - a test hook not on the list
  - a fuse that is not as the flavour says

## 2. Running the P0 tier

One command per machine. It installs the Lab, launches the real app, starts the sidecar, signs in (first run: a random
Lab password kept 0600 in `~/KriyaLab/lab-control/`), runs `test/real-env/p0/*.test.mjs` one file at a time, and writes
`REPORT.md`, `report.html`, `results.jsonl`, `budget.json`, `screenshots/` and `stream-snapshots/`:

```sh
REAL_ENV_TOKENS=1 REAL_ENV_BUDGET_USD=1 node test/real-env/run.mjs --machine mac --tier p0 \
  --lab "dist/native-macos/KriyaOneLab-<v>-arm64-unsigned.app.tar.gz" --release "<path to Kriya One.app>" \
  --n1 <Lab build N+1> --n2 <Lab build N+2> --out ~/KriyaLab/results/<date>
```

The host-task scripts wrap this command: `test/real-env/host-task.sh` for the Mac and the Linux test server, and
`test/real-env/host-task.ps1` for oldwindows.

| Option | Meaning |
|---|---|
| `REAL_ENV_TOKENS=1` | Turns real turns on. Without it, everything that needs a turn is skipped. |
| `REAL_ENV_BUDGET_USD`, `REAL_ENV_TOKEN_BUDGET` | Hard budget. The run refuses the next turn once it is spent. |
| `--only <text>[,<text>…]` | Runs only test files whose name contains one of them (`--only 00-re00,04-lived`). |
| `--no-install` | Uses the Lab that is installed. |
| `--stop` | Quits the Lab (window and backend) at the end. By default it is kept, so the next run is lived-in. |
| `--unguarded-host` | **Linux only.** On a host whose AppArmor blocks bubblewrap (Ubuntu 24.04+ without `/etc/apparmor.d/bwrap`), records the guard as unavailable (a failed `host.native-guard` check, with the root fix), then runs the Lab and the release twin with Kriya's documented opt-out `--unguarded`. Such a run does not count for the parity checklist's "guard on" line. |

Turns use the cheapest choice the panel offers. For Claude that is `claude-haiku-5-5`. Codex and Antigravity offer
only their CLI's default model. Every engine runs at effort `low`.

### Linux run mode

the Linux test server has no desktop session. The runner starts a headless GNOME Shell Wayland display, which needs no root
(`gnome-shell --headless --wayland --virtual-monitor 1280x860`; its runtime dir is in `~/KriyaLab/lab-control/wl`), and
the real Lab window runs on it with `--ozone-platform=wayland`. It also runs with `--no-sandbox`:
`chrome-sandbox` can't be setuid root without sudo, and the same AppArmor rule blocks the user-namespace sandbox.
Electron's GTK window code aborts on `--ozone-platform=headless`, so that mode is not used.

### What P0 covers (ids as in the audit §5.3)

| File | Ids | What |
|---|---|---|
| `p0/00-re00-parity` | RE-00 | The Lab against a release twin (instance `re00`, the first free port pair from 8850, `~/KriyaLab/re00`; it refuses to touch a port whose `/healthz` build is not the release artefact's), started with the release shell's own backend command. Compares guard plans, harness env (names, and hashed values after placeholders), HOME layout, pane argv and harness argv. |
| `p0/01-engine-contract` | RE-01, RE-02 | Per engine: panel card and version; sign-in asked inside the master's own guard plan with its env, compared with the probe and with the terminal; one real turn; the stream shape (`stream-snapshots/<engine>.json`, compared with `REAL_ENV_PREV_OUT`). |
| `p0/02-keyring-inventory` | RE-03 | Credential stores by name only. On Linux this uses Secret Service `SearchItems` over D-Bus, which returns paths only. |
| `p0/03-signout-roundtrip` | RE-07 | Signed out in an empty throwaway home, per the real CLI; an expired token copy flips it. The sign-in half is manual (M3). |
| `p0/04-lived-in` | RE-05, RE-11 | Previous state dir; stale tmux server with a deleted cwd, then a backend restart; harness killed; old LaunchAgent (macOS). |
| `p0/05-engine-switch-matrix` | RE-06 | A ring of real switches with a turn after each, plus a switch made mid-turn. |
| `p0/06-upgrade-in-place` | RE-04 | Replace while running (N→N+1, appStale seen, quit and open, backend on N+1); stale server plus upgrade again (window quit, backend kept, N+2 installed, open). |
| `p0/07-switch-leftover-pane` | RE-06 | After a Claude → Codex / Antigravity switch, no Claude Code is left in the master's pane, and the master goes idle with no new message. |

**Faults the sidecar can inject** (`POST /lab/fault`), each fenced to the Lab:

- `kill-tmux`
- `delete-cwd` (only inside `~/KriyaLab`)
- `expire-token` (throwaway homes only)
- `harness-exit`
- `stale-tmux`
- `block-network`: reported as not feasible without root, with the command to run by hand

## 3. The manual checklist (founder, about 15–20 min per release)

Run it on the **release** build: on the Mac, and the Windows subset on oldwindows. Attach one screenshot per line to the
release's host-job folder.

| # | Check | Why it is manual |
|---|---|---|
| M1 | Install the `.dmg` and open it from /Applications. Gatekeeper shows no "damaged" or "unidentified developer" warning. Windows: SmartScreen and Defender stay quiet on `setup.exe`. | Notarisation and SmartScreen reputation |
| M2 | Sign in to **Claude** from Kriya: the browser opens, consent is given, the code is pasted, and the row shows "signed in". Then send **one chat**. | Real OAuth in a browser |
| M3 | Sign in to **Antigravity** and **Codex** from Kriya the same way. **Once per machine:** seed the Lab's throwaway accounts, e.g. `HOME=~/KriyaLab/throwaway/codex codex login` (agy and Claude likewise, using a throwaway account, never your own). | Google/OpenAI OAuth, 2FA |
| M4 | macOS: any Keychain prompt ("node wants to use your confidential information…") reads as expected, and "Always allow" works. Kriya's vault key survives a restart. | Keychain ACL dialogs |
| M5 | macOS TCC: share a Desktop or Documents folder through the folder picker. The permission prompt appears, and files are visible to a worker afterwards. Windows: Controlled Folder Access, if enabled. | TCC dialogs |
| M6 | Microphone permission for voice (first use) and a notification permission, if used. | TCC |
| M7 | Update the **release** app through its real channel (the in-app updater, or download N+1 and drag it over). Then send one chat: no "current directory no longer exists", no sign-in asked. | The release bundle id and the real updater feed |
| M8 | Quit Kriya completely from the tray. Nothing named Kriya and no tmux `kriya-one-assistant` is left running (Activity Monitor or Task Manager). Reopen it: the chat history is still there. | The real tray and quit UX |

## 4. Environment-parity checklist (the integrator signs this before saying "tested")

Tick each line in the release's REPORT.md.

- [ ] **Artefact:** P0 tested the **packaged** artefacts (sha256 listed) built from commit `<sha>`, not a checkout. Lab and release share the commit and differ only in the flavour file.
- [ ] **Release check:** `release-no-test-hooks` passed on every release artefact, and its fuses read off (`RunAsNode`, `EnableNodeOptionsEnvironmentVariable`, `EnableNodeCliInspectArguments`).
- [ ] **Machines:** P0 ran on **all three** machines (Mac, oldwindows, the Linux test server). Skips are listed with their reasons. A skip of RE-02, RE-04 or RE-07 on the Mac or Windows blocks the release.
- [ ] **Guard on:** `KRIYA_NATIVE_GUARD` was **not** `unguarded` anywhere (no `--unguarded-host` run counts here). The report's `host.native-guard` check passed: bwrap, Seatbelt or AppContainer active.
- [ ] **Session host:** the macOS and Linux runs used **tmux** (Windows: direct). QA2's `KRIYA_SESSION_HOST=direct` result is not counted as tmux coverage.
- [ ] **Real harnesses:** they were signed in and their versions recorded. Any stream-shape drift (`stream-snapshots`, `drift: changed`) is resolved or waived in writing.
- [ ] **Parity:** RE-00 (Lab vs release twin) was clean, and RE-02 (probe = session = terminal) passed for every signed-in engine on every machine.
- [ ] **Upgrade:** RE-04 passed from the **last released** version to this candidate, at least on the Mac (replace-running).
- [ ] **Lived-in state:** the run was on a lived-in Lab (not wiped before the run), and the RE-05 fixtures ran.
- [ ] **Sign-out:** RE-07 passed for agy and codex on throwaway accounts. The keyring inventory of the throwaway homes was empty afterwards on Windows and macOS.
- [ ] **Budget:** the budget was not exceeded, and the cost (`budget.json`) is in the report.
- [ ] **Manual:** the founder ticked M1–M8 on the release build, with screenshots.
- [ ] **Clean-up:** no Lab process was left on the founder's Mac unless kept on purpose. The founder's `~/Kriya`, the `kriya-one-assistant` socket and the LaunchAgent are untouched (mtimes compared before and after).
