// Kriya One Lab control sidecar · fault injection, OS-level and outside the app (REPORT §6.3 POST /lab/fault).
// Every fault is fenced to the Lab: its own tmux socket, paths inside ~/KriyaLab, token files in the throwaway homes
// only, processes in the Lab master's own process tree.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { sessionGuard } from './guard.mjs';
import { killTmuxServer } from './osinfo.mjs';
import { assertLabPath, labPaths, LAB_INSTANCE } from './paths.mjs';

const isRoot = () => typeof process.getuid === 'function' && process.getuid() === 0;

/** @returns {{ kind, done: boolean, feasible?: boolean, why?: string, command?: string, ... }} */
export function injectFault(inst, f = {}) {
  const lp = labPaths();
  if (inst.name !== LAB_INSTANCE && f.instanceOk !== true) throw new Error(`faults only on the Lab instance (got ${inst.name})`);
  switch (f.kind) {
    case 'kill-tmux': {
      if (inst.tmuxSocket !== `kriya-one-${inst.name}` || inst.name === 'assistant') throw new Error('refused: not a Lab tmux socket');
      return { kind: f.kind, done: killTmuxServer(inst.tmuxSocket), socket: inst.tmuxSocket };
    }
    case 'delete-cwd': {
      const target = assertLabPath(f.path, [lp.dataDir]);
      fs.rmSync(target, { recursive: true, force: true });
      return { kind: f.kind, done: !fs.existsSync(target), path: target };
    }
    case 'expire-token': {
      // a COPY of the throwaway engine home's token is moved aside (the person's own sign-in is never touched)
      const engine = String(f.engine || '');
      const home = assertLabPath(path.join(lp.throwawayDir, engine), [lp.throwawayDir]);
      const files = { codex: ['auth.json'], claude: ['.credentials.json'], agy: ['.gemini/antigravity-cli'] }[engine] || [];
      const moved = [];
      for (const rel of files) {
        const p = path.join(home, rel);
        if (fs.existsSync(p)) {
          fs.renameSync(assertLabPath(p, [lp.throwawayDir]), `${p}.expired-${Date.now()}`);
          moved.push(rel);
        }
      }
      return { kind: f.kind, done: moved.length > 0, engine, moved };
    }
    case 'harness-exit': {
      // the master's harness process dies (SIGKILL): what a crash or an OOM kill looks like from Kriya
      const g = sessionGuard(inst, f.session || 'master');
      const victim = g.processTree.find((p) => /^(claude|codex|agy)$/.test(p.comm));
      if (!victim) return { kind: f.kind, done: false, why: 'no harness process in the Lab master pane right now' };
      process.kill(victim.pid, 'SIGKILL');
      return { kind: f.kind, done: true, pid: victim.pid, comm: victim.comm };
    }
    case 'block-network': {
      // Only the Lab's processes: needs root on every OS (iptables owner match / pf anchor / a Windows Firewall rule).
      const command =
        process.platform === 'linux'
          ? 'sudo iptables -I OUTPUT -m owner --uid-owner <lab-user> -j REJECT   # only for a dedicated lab user'
          : process.platform === 'darwin'
            ? 'sudo pfctl -a kriya-lab -f <rules blocking user lab>'
            : 'New-NetFirewallRule -DisplayName KriyaLab -Program "<lab>\\runtime\\node\\node.exe" -Direction Outbound -Action Block';
      if (!isRoot()) return { kind: f.kind, done: false, feasible: false, why: 'needs root (or a dedicated lab OS user); not run', command };
      return { kind: f.kind, done: false, feasible: false, why: 'refusing to change the firewall from the sidecar; run the command by hand', command };
    }
    case 'stale-tmux': {
      // lived-in fixture (RE-05 / NAT-UPG1): a tmux server on the Lab's socket whose cwd is then deleted
      const dir = assertLabPath(path.join(lp.fixturesDir, `stale-cwd-${Date.now()}`), [lp.dataDir]);
      fs.mkdirSync(dir, { recursive: true });
      const r = spawnSync('tmux', ['-L', inst.tmuxSocket, 'new-session', '-d', '-s', 'lab-stale-fixture', '-c', dir, 'sleep 86400'], { cwd: dir, encoding: 'utf8' });
      fs.rmSync(dir, { recursive: true, force: true });
      return { kind: f.kind, done: r.status === 0, socket: inst.tmuxSocket, deletedCwd: dir, err: r.stderr?.trim() || undefined };
    }
    default:
      throw new Error(`unknown fault ${f.kind} (kill-tmux, delete-cwd, expire-token, harness-exit, block-network, stale-tmux)`);
  }
}
