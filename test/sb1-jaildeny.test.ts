import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// SB1 (0.4.16): the protected set and its plain words (docker/jail/policy.json, server/jaildeny.ts), the same as
// kriya-jail prints (jail/explain.go), and a refusal in the jail's log surfaced as a chat line for the user.
process.env.UPA_HOME = tmpDir('upa-sb1d-');
const { explainLine, explainText, protectedSet, readDenials, watchDenials, whyProtected } = await import('../server/jaildeny.ts');
const A = process.env.UPA_HOME;

test('SB1: the protected set is written down, each path with its reason', () => {
  const set = protectedSet();
  const has = (p: string, kind: string, word: RegExp) => {
    const e = set.find((x) => x.path === p);
    assert.ok(e, `${p} missing`);
    assert.equal(e!.kind, kind, p);
    assert.match(e!.why, word, p);
  };
  has('${HOME}/.claude', 'hidden', /Claude Code/);
  has('${HOME}/.codex', 'hidden', /Codex/);
  has('${HOME}/.gemini', 'hidden', /Antigravity/);
  has('${UPA_HOME}/state', 'hidden', /session tokens/);
  has('${UPA_HOME}/.one', 'hidden', /secrets.*vault/);
  has('/vault-key', 'hidden', /vault/);
  has('${UPA_HOME}/tool-data', 'hidden', /browser/);
  has('/var/lib/kriya-browser', 'hidden', /browser/);
  has('${HOME}/.npm-global', 'write-protected', /engine/);
  has('${UPA_HOME}/master', 'write-protected', /instructions/);
  has('${UPA_HOME}/skills', 'write-protected', /skills/);
  for (const e of set) assert.ok(e.why, `${e.path} has no reason`);
});

test('SB1: refusals in plain words; ordinary paths are not protected', () => {
  assert.match(whyProtected(`${A}/tool-data/web-browser/profile/Default/Cookies`), /browser's profile and cookies/);
  assert.equal(whyProtected(`${A}/workspaces/job2/README`), '');
  assert.equal(whyProtected('/shared/crm-app/data/crm.db'), '');
  assert.equal(whyProtected(`${A}/app-data/c1/x.json`), '');
  assert.match(explainLine(`sqlite3.OperationalError: unable to open database file: Permission denied: '${A}/state/crm.db'`), /it's protected \(Kriya's state: the session tokens and approvals\)/);
  assert.match(explainLine("cat: /home/agent/.codex/auth.json: Permission denied"), /^kriya-jail: reading \/home\/agent\/\.codex\/auth\.json was blocked: it's protected \(Codex's sign-in\)/);
  assert.match(explainLine("touch: cannot touch '/etc/hosts': Permission denied"), /file permissions/);
  assert.equal(explainLine('all good'), '');
  // A /proc or /dev path refused is not the jail's file rules, and never the program's own path.
  assert.equal(explainLine('/opt/upa/jail/bin/bash: line 1: /proc/3897/environ: Permission denied'), '');
  // Claude Code's own shell snapshot in the session's hidden folder: harmless (refused before 0.4.16 too), not said.
  assert.equal(explainLine(`/opt/upa/jail/bin/bash: line 6: ${A}/state/sessions/master/claude-local/shell-snapshots/snapshot-bash-1-x.sh: Permission denied`), '');
  const t = explainText("a\nPermissionError: [Errno 13] Permission denied: '/home/agent/.claude/x'\nb");
  assert.equal(t.split('\n').length, 4);
});

test('SB1: a refusal the jail logged is posted for the user (once per path), not silent', async () => {
  const f = path.join(tmpDir('upa-sb1d-log-'), 'jail.jsonl');
  fs.writeFileSync(f, '');
  const posted: string[] = [];
  const stop = watchDenials((text) => posted.push(text), f, 50);
  const ev = (p: string, why?: string) => JSON.stringify({ event: 'denied', kind: 'file', path: p, why, session: 'w-job1', message: 'm', at: 'now' }) + '\n';
  fs.appendFileSync(f, ev('/home/agent/.codex/auth.json', "Codex's sign-in") + ev('/home/agent/.codex/auth.json', "Codex's sign-in") + ev('/etc/hosts') + ev('/agent/state/sessions/master/claude-local/shell-snapshots/snapshot-bash-1-x.sh', "Kriya's state") + '{"event":"denied","kind":"network","host":"x"}\n');
  await new Promise((r) => setTimeout(r, 300));
  stop();
  assert.deepEqual(posted, ["Command jail: a command of w-job1 tried to use /home/agent/.codex/auth.json and was blocked: it's protected (Codex's sign-in)."]);
  assert.equal(readDenials(f, 0).denials.length, 4);
});

test('SB1: localhost canvas URLs are refused in Kriya One’s container, not on the user’s own machine', async () => {
  const { localUrlProblem } = await import('../server/canvas.ts');
  const container = { KRIYA_ONE_CONTAINER: '1' };
  for (const u of ['http://localhost:8000/', 'http://127.0.0.1:5000', 'http://0.0.0.0:3000', 'localhost:8080', 'http://[::1]:9000/']) assert.match(localUrlProblem(u, container) ?? '', /start\.sh/, u);
  for (const u of ['https://example.com/', 'http://192.0.2.10:8000/', '/ui/board.html']) assert.equal(localUrlProblem(u, container), null, u);
  assert.equal(localUrlProblem('http://localhost:8000/', {}), null);
  assert.match(localUrlProblem('http://localhost:8000/', { KRIYA_CANVAS_LOCAL_URLS: 'refuse' }) ?? '', /refused/);
});
