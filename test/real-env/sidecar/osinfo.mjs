// Kriya One Lab control sidecar · what the OS says about the Lab's processes, tmux and sign-in stores. Read-only:
// /proc (Linux), ps + lsof (macOS), CIM (Windows); tmux -L <socket>; keyring item NAMES (never values).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { envDigest } from './redact.mjs';

const run = (file, args, opts = {}) => spawnSync(file, args, { encoding: 'utf8', timeout: 20_000, maxBuffer: 32 * 1024 * 1024, ...opts });

/** Every process of this user: [{ pid, ppid, comm, args }]. */
export function processes() {
  if (process.platform === 'win32') {
    const r = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine,ExecutablePath | ConvertTo-Json -Compress']);
    try {
      return JSON.parse(r.stdout || '[]').map((p) => ({ pid: p.ProcessId, ppid: p.ParentProcessId, comm: p.Name, args: p.CommandLine || '', exe: p.ExecutablePath || '' }));
    } catch {
      return [];
    }
  }
  const r = run('ps', ['-x', '-o', 'pid=,ppid=,comm=,args=']);
  return (r.stdout || '')
    .split('\n')
    .map((l) => l.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/))
    .filter(Boolean)
    .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), comm: path.basename(m[3]), args: m[4] }));
}

/** pid and all its descendants. */
export function tree(rootPid, list = processes()) {
  const out = [];
  const want = new Set([Number(rootPid)]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of list) if (!want.has(p.pid) && want.has(p.ppid)) (want.add(p.pid), (grew = true));
  }
  for (const p of list) if (want.has(p.pid)) out.push(p);
  return out;
}

/** The process's cwd and program, and whether either was deleted (an upgrade replaced the folder under it). */
export function procFiles(pid) {
  const res = { cwd: null, exe: null, cwdDeleted: false, exeDeleted: false };
  if (process.platform === 'linux') {
    try {
      res.cwd = fs.readlinkSync(`/proc/${pid}/cwd`);
    } catch {
      /* gone */
    }
    try {
      res.exe = fs.readlinkSync(`/proc/${pid}/exe`);
    } catch {
      /* gone */
    }
  } else if (process.platform === 'darwin') {
    const r = run('lsof', ['-a', '-p', String(pid), '-d', 'cwd,txt', '-Fn']);
    const names = (r.stdout || '').split('\n').filter((l) => l.startsWith('n')).map((l) => l.slice(1));
    res.cwd = names[0] ?? null;
    res.exe = names[1] ?? null;
  }
  const gone = (p) => !!p && (/ \(deleted\)$/.test(p) || !fs.existsSync(p.replace(/ \(deleted\)$/, '')));
  res.cwdDeleted = gone(res.cwd);
  res.exeDeleted = gone(res.exe);
  return res;
}

/** A process's environment as { NAME: sha8 } (Linux /proc, macOS ps -E for the same user); null when unreadable. */
export function procEnv(pid, { raw = false } = {}) {
  let env = null;
  if (process.platform === 'linux') {
    try {
      env = {};
      for (const kv of fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0')) {
        const i = kv.indexOf('=');
        if (i > 0) env[kv.slice(0, i)] = kv.slice(i + 1);
      }
    } catch {
      env = null;
    }
  } else if (process.platform === 'darwin') {
    const r = run('ps', ['-E', '-ww', '-o', 'command=', '-p', String(pid)]);
    if (r.status === 0) {
      env = {};
      for (const m of (r.stdout || '').matchAll(/\s([A-Za-z_][A-Za-z0-9_]*)=(\S*)/g)) env[m[1]] = m[2];
    }
  }
  if (!env) return null;
  return raw ? env : envDigest(env);
}

/** The process's argv (Linux /proc/<pid>/cmdline, else ps args split on spaces). */
export function procArgv(pid) {
  if (process.platform === 'linux') {
    try {
      return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean);
    } catch {
      return null;
    }
  }
  const p = processes().find((x) => x.pid === Number(pid));
  return p ? p.args.split(/\s+/) : null;
}

// ---------------------------------------------------------------- tmux

const tmux = (socket, args) => run('tmux', ['-L', socket, ...args]);

/** The tmux server on `socket`: { socket, running, serverPid, serverCwd, serverCwdDeleted, sessions: [{ name, panePid, paneCmd, paneCwd }] }. */
export function tmuxInfo(socket) {
  if (process.platform === 'win32') return { socket, running: false, sessions: [], note: 'no tmux on Windows (direct session host)' };
  const ls = tmux(socket, ['list-panes', '-a', '-F', '#{session_name}\t#{pane_pid}\t#{pane_current_command}\t#{pane_current_path}']);
  if (ls.status !== 0) return { socket, running: false, sessions: [] };
  const sessions = ls.stdout
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [name, panePid, paneCmd, paneCwd] = l.split('\t');
      return { name, panePid: Number(panePid), paneCmd, paneCwd };
    });
  const pid = Number((tmux(socket, ['display-message', '-p', '#{pid}']).stdout || '').trim()) || null;
  const f = pid ? procFiles(pid) : {};
  return { socket, running: true, serverPid: pid, serverCwd: f.cwd ?? null, serverCwdDeleted: !!f.cwdDeleted, sessions };
}

export function paneText(socket, session, lines = 200) {
  const r = tmux(socket, ['capture-pane', '-p', '-J', '-t', `${session}:`, '-S', `-${Math.max(1, Math.min(5000, lines))}`]);
  return r.status === 0 ? r.stdout : '';
}

export function killTmuxServer(socket) {
  return tmux(socket, ['kill-server']).status === 0;
}

// ---------------------------------------------------------------- sign-in stores (names only)

const exists = (p) => {
  try {
    return fs.statSync(p).size > 0;
  } catch {
    return false;
  }
};

/**
 * Where each engine keeps a sign-in on this machine, by NAME only: [{ engine, store, name }]. store: 'file',
 * 'keychain' (macOS: security find-generic-password -s, exit code only, never -w), 'credman' (Windows: cmdkey /list:
 * <target>), 'secret-service' (Linux: D-Bus SearchItems, item paths only). `homes` points engines at a throwaway home.
 */
export function keyringInventory({ home = os.homedir(), codexHome, claudeConfigDir, platform = process.platform } = {}) {
  const inv = [];
  const file = (engine, p) => exists(p) && inv.push({ engine, store: 'file', name: p });
  const cHome = claudeConfigDir || path.join(home, '.claude');
  file('claude', path.join(cHome, '.credentials.json'));
  file('codex', path.join(codexHome || path.join(home, '.codex'), 'auth.json'));
  const agyDir = path.join(home, '.gemini', 'antigravity-cli');
  try {
    for (const f of fs.readdirSync(agyDir)) if (/oauth-token|credentials/i.test(f)) file('agy', path.join(agyDir, f));
  } catch {
    /* none */
  }
  if (platform === 'darwin') {
    for (const [engine, svc] of [
      ['claude', 'Claude Code-credentials'],
      ['agy', 'gemini:antigravity'],
      ['agy', 'antigravity'],
      ['codex', 'Codex Auth'],
      ['codex', 'codex'],
    ]) {
      if (run('security', ['find-generic-password', '-s', svc]).status === 0) inv.push({ engine, store: 'keychain', name: svc });
    }
  } else if (platform === 'win32') {
    for (const [engine, target] of [
      ['agy', 'gemini:antigravity'],
      ['codex', 'codex'],
      ['claude', 'Claude Code-credentials'],
    ]) {
      const r = run('cmdkey', [`/list:${target}`]);
      if (r.status === 0 && /Target:/i.test(r.stdout)) inv.push({ engine, store: 'credman', name: target });
    }
  } else {
    for (const [engine, attrs] of [
      ['agy', ['service', 'gemini:antigravity']],
      ['codex', ['service', 'codex']],
      ['claude', ['service', 'Claude Code-credentials']],
    ]) {
      // Secret Service SearchItems over D-Bus: item PATHS only ("aoao <n> <paths>… <m> <paths>…"); never secret-tool,
      // which prints the secret values
      const r = run('busctl', ['--user', 'call', 'org.freedesktop.secrets', '/org/freedesktop/secrets', 'org.freedesktop.Secret.Service', 'SearchItems', 'a{ss}', '1', ...attrs], { timeout: 5000 });
      const m = (r.stdout || '').match(/^aoao (\d+)(?: "[^"]*")* (\d+)/);
      if (r.status === 0 && m && Number(m[1]) + Number(m[2]) > 0) inv.push({ engine, store: 'secret-service', name: attrs.join('='), items: Number(m[1]) + Number(m[2]) });
    }
  }
  return inv;
}

/** Is a port taken on 127.0.0.1? */
export async function portBusy(port) {
  const net = await import('node:net');
  return new Promise((resolve) => {
    const s = net.createConnection({ host: '127.0.0.1', port });
    s.once('connect', () => (s.destroy(), resolve(true)));
    s.once('error', () => resolve(false));
    s.setTimeout(1500, () => (s.destroy(), resolve(false)));
  });
}
