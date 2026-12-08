import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

// deploy/one/install.cmd, the cmd.exe starter for Windows without PowerShell, checked statically on Linux (no cmd.exe
// here; wine runs it only to parse it when it is installed): ASCII and CRLF (cmd's goto misreads LF-only files),
// every goto/call has its label, the parentheses balance, the three routes say which they picked, the administrator
// steps it writes (its ::ADMIN: lines, copied out by :write_admin) are commented, guarded (safe to run again) and
// hold no secret, elevation comes only after the steps are shown, and --yes never elevates.

const REPO = path.resolve(import.meta.dirname, '..');
const CMD = path.join(REPO, 'deploy/one/install.cmd');
const PS1 = path.join(REPO, 'deploy/one/install.ps1');
const raw = fs.readFileSync(CMD);
const text = raw.toString('latin1');
const lines = text.split('\r\n');
/** What :write_admin writes: the dated header, then each ::ADMIN: line without its prefix (as `echo(!L:~8!` does). */
const ADMIN = ['@echo off', 'rem Written by the Kriya One installer (install.cmd) on <date>.', ...lines.filter((l) => l.startsWith('::ADMIN:')).map((l) => l.slice(8))];
const body = lines.filter((l) => !l.startsWith('::ADMIN:'));
const isRem = (l: string) => /^\s*(rem\b|::)/i.test(l);

/** Labels defined, and the labels goto / call : use (goto :eof is built in). */
function labels(ls: string[]) {
  const defined = new Set(ls.filter((l) => /^:[A-Za-z_]/.test(l)).map((l) => l.slice(1).split(/\s/)[0]!.toLowerCase()));
  const used = ls.filter((l) => !isRem(l)).flatMap((l) => [...l.matchAll(/\b(?:goto\s+:?|call\s+:)([A-Za-z_][\w-]*)/gi)].map((m) => m[1]!.toLowerCase())).filter((x) => x !== 'eof');
  return { defined, used };
}
/** The block depth after each line: ( and ) outside quotes and not ^-escaped (echo( is echo), rem and :: lines skipped. */
function depths(ls: string[]) {
  let d = 0;
  const out: number[] = [];
  for (const l of ls) {
    if (!isRem(l)) {
      let q = false;
      for (let i = 0; i < l.length; i++) {
        const c = l[i];
        if (c === '"') q = !q;
        else if (!q && c === '^') i++;
        else if (!q && c === '(' && !/echo$/i.test(l.slice(0, i))) d++; // echo( prints, it opens nothing
        else if (!q && c === ')') d--;
        assert.ok(d >= 0, `a ) closes nothing: ${l}`);
      }
    }
    out.push(d);
  }
  return out;
}

test('install.cmd: ASCII, CRLF line endings, @echo off and delayed expansion', () => {
  assert.equal(/[^\x00-\x7f]/.test(text), false, 'ASCII only');
  assert.equal(/(^|[^\r])\n/.test(text), false, 'every line ends in CRLF');
  assert.ok(text.endsWith('\r\n'));
  assert.equal(lines[0], '@echo off');
  assert.equal(lines[1], 'setlocal EnableExtensions EnableDelayedExpansion');
});

test('install.cmd: every goto and call has its label; the parentheses balance', () => {
  const { defined, used } = labels(body);
  for (const u of used) assert.ok(defined.has(u), `goto/call ${u}: no :${u}`);
  for (const l of ['detect', 'route_desktop', 'route_wsl', 'route_nowsl', 'elevate', 'admin_yourself', 'need_distro', 'find_distro', 'fetch', 'write_admin']) assert.ok(defined.has(l), l);
  assert.equal(depths(body).at(-1), 0);
  const a = labels(ADMIN);
  for (const u of a.used) assert.ok(a.defined.has(u), `admin steps: goto ${u}: no :${u}`);
  assert.equal(depths(ADMIN).at(-1), 0);
});

test('install.cmd: says which route it picked and why; never asks "Docker or WSL?"', () => {
  assert.match(text, /echo Kriya One: Docker Desktop found, using it \(install\.ps1 with Windows PowerShell\)\./);
  assert.match(text, /echo Kriya One: Using Docker inside your WSL %DISTRO%: free, no Windows admin needed\./);
  assert.match(text, /echo Kriya One needs WSL \^\(Windows Subsystem for Linux\^\): free, from Microsoft/);
  // The only question: a or b, for the administrator step.
  const asks = body.filter((l) => /set \/p/i.test(l));
  assert.equal(asks.length, 1, asks.join('\n'));
  assert.match(asks[0]!, /a or b \[a\]/);
  assert.doesNotMatch(body.filter((l) => !isRem(l)).join('\n'), /Docker or WSL/i);
  // Downloads are checked against SHA256SUMS with certutil before use; never Docker Desktop's own distros.
  assert.match(text, /certutil -hashfile "%KDIR%\\%~1" SHA256/);
  assert.match(text, /doesn't match its checksum in SHA256SUMS: not used/);
  assert.match(text, /"docker-desktop"/);
});

test('install.cmd: the administrator steps are shown before any elevation, and --yes never elevates', () => {
  const at = (re: RegExp) => body.findIndex((l) => re.test(l));
  const shown = at(/^type "%ADMIN%"$/);
  assert.ok(shown > 0, 'the steps are printed');
  const elevations = body.map((l, i) => (/RunAs|"runas"|ShellExecute/i.test(l) && !isRem(l) ? i : -1)).filter((i) => i >= 0);
  assert.ok(elevations.length >= 2, 'Start-Process -Verb RunAs, and the VBScript fallback');
  for (const i of elevations) assert.ok(i > shown, `elevation before the steps are shown: ${body[i]}`);
  // The only ways into :elevate are after the steps are shown.
  const gotos = body.map((l, i) => (/goto elevate\b/i.test(l) ? i : -1)).filter((i) => i >= 0);
  assert.ok(gotos.length >= 1);
  for (const i of gotos) assert.ok(i > shown);
  assert.ok(at(/^:elevate$/) > shown);
  // Only the written file is elevated.
  assert.match(text, /Start-Process -Verb RunAs -Wait -FilePath '%ADMINQ%'/);
  // --yes: (a); only --with-admin / --with-sudo picks (b); the question only without either.
  assert.ok(body.includes('set "PICK=a"'));
  assert.ok(body.includes('if "%WITHADMIN%"=="1" set "PICK=b"'));
  assert.ok(body.includes('if "%YES%"=="1" if "%WITHADMIN%"=="0" set "PICK=a"'));
  assert.ok(body.includes('if "%YES%"=="0" if "%WITHADMIN%"=="0" ('));
  assert.match(text, /if \/i "!T!"=="--with-admin" set "WITHADMIN=1"/);
  // (a) ends with how to continue and exit code 3 (needs a step), never running anything as administrator.
  const a = at(/^:admin_yourself$/);
  const aEnd = body.findIndex((l, i) => i > a && /^exit \/b 3$/.test(l));
  assert.ok(aEnd > a);
  for (const l of body.slice(a, aEnd)) assert.doesNotMatch(l, /RunAs|ShellExecute|powershell/i);
  assert.match(body.slice(a, aEnd).join('\n'), /run this installer again \^\(no admin\^\): it checks again and continues from where it left off/);
});

test('kriya-admin-steps.cmd (what :write_admin writes): commented, every change guarded by its check, no secrets', () => {
  const steps = ADMIN.join('\r\n');
  assert.equal(/!/.test(lines.filter((l) => l.startsWith('::ADMIN:')).join('')), false, 'no ! (delayed expansion while copying)');
  // Administrator rights checked first.
  assert.match(steps, /net session >nul 2>&1 \|\| \(echo This needs administrator rights/);
  // Every line that changes the machine is behind its check (a || after a check, or && after "already").
  const changes = ADMIN.filter((l) => !isRem(l) && /enable-feature|wsl\.exe --update|wsl\.exe --install|wsl --install/i.test(l));
  assert.ok(changes.length >= 3, changes.join('\n'));
  for (const l of changes) assert.match(l, /^(dism\.exe \/online \/English \/get-featureinfo \/featurename:\S+ \| find "State : Enabled" >nul|wsl\.exe --version >nul 2>&1) \|\| /, `not guarded: ${l}`);
  assert.match(steps, /wsl\.exe --status >nul 2>&1 && \(echo WSL is ready already: nothing to do\. & goto done\)/);
  // Each command has a comment above it saying what it does and why.
  ADMIN.forEach((l, i) => {
    if (i < 2 || isRem(l) || /^(setlocal|set "REBOOT=0"|:done|exit \/b 0|if "%REBOOT%")/.test(l)) return;
    assert.ok(isRem(ADMIN[i - 1]!), `no comment above: ${l}`);
  });
  // No secrets, no URLs, no passwords, no Linux distro for the administrator's account (the user installs Ubuntu).
  assert.doesNotMatch(steps, /https?:\/\/|token|secret|api[_-]?key|\/p(assword)?:|password\s*=|[A-Za-z0-9+/]{32,}/i);
  assert.doesNotMatch(steps, /--install -d|sudo/);
  // It leaves its result next to itself (an over-the-shoulder administrator has another %LOCALAPPDATA%).
  assert.match(steps, /> "%~dp0kriya-admin-steps\.result" echo reboot=%REBOOT%/);
});

test('install.cmd: install.sh options become install.ps1 parameters (--foo-bar → -foobar)', () => {
  const ps1 = fs.readFileSync(PS1, 'utf8');
  const params = new Set([...(ps1.match(/function Install-KriyaOne \{[\s\S]*?param\(([\s\S]*?)\n {2}\)/)?.[1] ?? '').matchAll(/\$(\w+)/g)].map((m) => m[1]!.toLowerCase()));
  for (const a of ['Brand', 'Accent']) params.add(a.toLowerCase());
  assert.ok(params.has('noopen'));
  // The mapping install.cmd does: strip the leading --, drop every -, one - in front (case doesn't matter in PowerShell).
  const toPs = (o: string) => `-${o.slice(2).replace(/-/g, '')}`;
  for (const o of ['--check', '--with-admin', '--name', '--display-name', '--accent', '--port', '--memory', '--cpus', '--data', '--disk', '--share', '--network', '--bind', '--https', '--model-url', '--model', '--public-url', '--no-open', '--no-shortcut', '--yes', '--upgrade', '--rollback', '--uninstall', '--no-engine-setup']) {
    assert.ok(params.has(toPs(o).slice(1)), `${o} → ${toPs(o)}: no such install.ps1 parameter`);
  }
  assert.match(text, /if "!T:~0,2!"=="--" \(set "P=!T:~2!" & set "P=-!P:-=!" & set "PSARGS=!PSARGS! !P!"\)/);
});

test('install.cmd --check: the requirements list only, on every route; nothing written, elevated or installed (WIN2)', () => {
  assert.match(text, /if \/i "!T!"=="--check" set "CHECK=1"/);
  // Docker Desktop: install.ps1 -check (its own list); WSL: install.sh --check (SHARGS keeps it); no WSL: the list here.
  const at = (re: RegExp) => body.findIndex((l) => re.test(l));
  const nowsl = at(/^:route_nowsl$/);
  assert.equal(body[nowsl + 1], 'if "%CHECK%"=="1" goto check_nowsl', 'before anything is written or asked');
  const c = at(/^:check_nowsl$/);
  const end = body.findIndex((l, i) => i > c && /^exit \/b 0$/.test(l));
  assert.ok(c > 0 && end > c);
  const blk = body.slice(c, end + 1).join('\n');
  assert.match(blk, /echo What Kriya One needs on this machine, and what is here:/);
  assert.match(blk, /WSL \^\(Windows Subsystem for Linux\^\): off: turning it on is the one admin step/);
  assert.match(blk, /Admin steps: +1: turn on WSL \^\(in a file you see first: %ADMIN%\^\)/);
  assert.doesNotMatch(blk, /write_admin|state_set|RunAs|ShellExecute|--install|:fetch|goto (elevate|need_distro)/);
});

test('install.cmd parses under wine (when wine is installed)', { skip: spawnSync('sh', ['-c', 'command -v wine']).status !== 0 && 'no wine' }, () => {
  // A portal where nothing listens: whatever route wine's cmd takes, nothing is downloaded or run.
  const r = spawnSync('wine', ['cmd', '/c', CMD, '--yes'], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, KRIYA_ONE_DOWNLOAD: 'http://127.0.0.1:1' } });
  assert.doesNotMatch(`${r.stdout}${r.stderr}`, /was unexpected at this time|The syntax of the command is incorrect/);
});

// WIN5 (0.4.15): on WSL 3.0.5 (a GitHub windows-2025 runner) `wsl.exe -d "Ubuntu"` answers "There is no distribution
// with the supplied name" while `wsl.exe -d Ubuntu` works: wsl.exe takes the quotes as part of the name. install.cmd
// quoted the name everywhere, so it said "WSL is ready, with no Linux distro yet" with Ubuntu installed and running.
// The name goes unquoted, so it is checked first: only a WSL distro name's characters (letters, digits, . _ -; WSL
// allows nothing else), never Docker Desktop's own. The candidates, in order: the default distro's own name (from
// inside it), the registry (HKCU\...\Lxss DistributionName: plain text), wsl -l -q (UTF-16 on older WSL: WSL_UTF8=1
// asks for UTF-8; whatever isn't a clean name is dropped by the check).
test('install.cmd (WIN5): the distro name goes to wsl.exe unquoted, checked first; found from inside it, the registry, then wsl -l -q', () => {
  const code = body.filter((l) => !isRem(l));
  const wslD = code.filter((l) => /wsl\.exe\b.*\s(-d|--distribution)\s/i.test(l));
  assert.ok(wslD.length >= 3, wslD.join('\n'));
  for (const l of wslD) {
    assert.doesNotMatch(l, /\s(-d|--distribution)\s+"/i, `quoted distro name: ${l}`);
    assert.match(l, /\s-d (!DISTRO!|!C!|%DISTRO%) |--install -d Ubuntu\b/, `the distro is DISTRO (or C in :try_distro; or wsl --install's Ubuntu): ${l}`);
  }
  assert.doesNotMatch(code.join('\n'), /-u\s+"/, 'no quoted Linux user either');
  // Every candidate goes through :try_distro, which checks the characters before wsl.exe sees the name.
  const at = (re: RegExp) => body.findIndex((l) => re.test(l));
  const fd = at(/^:find_distro$/);
  const fdEnd = body.findIndex((l, i) => i > fd && /^exit \/b 0$/.test(l));
  const find = body.slice(fd, fdEnd + 1);
  const firstWsl = find.findIndex((l) => /wsl\.exe -/.test(l) && !isRem(l));
  assert.ok(find.findIndex((l) => l === 'set "WSL_UTF8=1"') < firstWsl, 'WSL_UTF8=1 before its first wsl.exe call');
  assert.match(find.join('\n'), /echo \$WSL_DISTRO_NAME[\s\S]*call :try_distro/);
  assert.match(find.join('\n'), /reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss" \/s \/v DistributionName[^\n]*call :try_distro/);
  assert.match(find.join('\n'), /wsl\.exe --list --quiet[\s\S]*call :try_distro/);
  for (const l of find.filter((x) => /set "DISTRO=/.test(x))) assert.equal(l.trim(), 'set "DISTRO="', `DISTRO set outside :try_distro: ${l}`);
  const td = at(/^:try_distro$/);
  assert.ok(td > 0, ':try_distro');
  const tdEnd = body.findIndex((l, i) => i > td && /^:[A-Za-z]/.test(l));
  const tryBlk = body.slice(td, tdEnd);
  const check = tryBlk.findIndex((l) => /for \/f "delims=([^"]+)" %%x in \("x!C!"\) do set "BAD=1"/.test(l));
  const run = tryBlk.findIndex((l) => /wsl\.exe -d !C! -e true/.test(l));
  assert.ok(check > 0 && run > check, tryBlk.join('\n'));
  const delims = tryBlk[check]!.match(/delims=([^"]+)"/)![1]!;
  assert.deepEqual([...delims].sort().join(''), [...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-'].sort().join(''), 'exactly a distro name\'s characters');
  assert.match(tryBlk.join('\n'), /if \/i "!C:~0,14!"=="docker-desktop" exit \/b 0/);
  // What the check does (cmd's for /f: a token appears only when a character outside delims is there; the leading x
  // keeps a ; at the start from making the line a comment): the names WSL allows pass, nothing else does.
  const passes = (name: string) => [...`x${name}`].every((c) => delims.includes(c)) && name !== '';
  for (const ok of ['Ubuntu', 'Ubuntu-24.04', 'kali-linux', 'my_distro.2']) assert.ok(passes(ok), ok);
  for (const bad of ['"Ubuntu"', 'Ub untu', 'a&b', 'x|y', 'U\0b\0u\0n\0t\0u', 'Ubuntu\r', ';calc', '']) assert.ok(!passes(bad), JSON.stringify(bad));
});

// WIN7 (0.4.15): a Docker that answers but runs Windows containers (Docker Desktop switched to Windows containers; a
// windows-2025 runner's Docker Engine) was taken as Docker Desktop; the pull then failed with "no matching manifest
// for windows/amd64". install.cmd asks docker info for the OSType: windows → it says how to switch Docker Desktop to
// Linux containers, or --wsl: Kriya One's own Docker inside the WSL Linux instead (never chosen without asking).
test('install.cmd (WIN7): a Windows-containers Docker is not used: it says how to switch to Linux containers, or --wsl', () => {
  const code = body.filter((l) => !isRem(l));
  const s = code.join('\n');
  assert.match(s, /for \/f "usebackq delims=" %%O in \(`docker\.exe info --format "\{\{\.OSType\}\}" 2\^>nul`\) do if \/i "%%O"=="windows" set "WINCONT=1"/);
  const at = (re: RegExp) => body.findIndex((l) => re.test(l));
  const det = at(/^:detect$/);
  const toDesk = body.findIndex((l, i) => i > det && l === 'if "%DESKTOP%"=="1" goto route_desktop');
  const toWin = body.findIndex((l, i) => i > det && l === 'if "%WINCONT%"=="1" goto windows_containers');
  assert.ok(toWin > det && toWin < toDesk, 'checked before the Docker Desktop route');
  const w = at(/^:windows_containers$/);
  const wEnd = body.findIndex((l, i) => i > w && /^exit \/b 1$/.test(l));
  const blk = body.slice(w, wEnd + 1).join('\n');
  assert.match(blk, /runs Windows containers/);
  assert.match(blk, /Switch to Linux containers/);
  assert.match(blk, /--wsl/);
  assert.doesNotMatch(blk, /goto route_wsl|goto run_in_wsl|:fetch/, 'never the WSL route without --wsl');
  // --wsl: read here (WSLROUTE), never passed on to install.sh; with it, Docker on Windows is not used.
  assert.match(s, /if \/i "!T!"=="--wsl" set "WSLROUTE=1"/);
  assert.match(s, /if "%WSLROUTE%"=="1" set "DESKTOP=0" & set "WINCONT=0"/);
  assert.match(s, /if \/i not "!T!"=="--wsl" \(/);
  // --check with a Windows-containers Docker: the requirements list says so (nothing else happens).
  assert.match(blk, /if "%CHECK%"=="1"/);
});
