import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { tmpDir } from './harness.ts';

// NAT-SHELL2 (0.5.5): opt-in soft "shell + reading images + web" system-instruction steering for engines
// that cannot hard-restrict tools (Codex, Antigravity, OpenCode).
// Tests:
//   - per-engine persistence (built-in Codex/Antigravity via engineregistry, open-source OpenCode/Codex via ossengines)
//   - per-worker persistence, inheritance from engine default, and explicit override (shell_soft: true / false)
//   - system-instruction injection when ticked, absent when unticked (local workers + host worker engineFiles)
//   - hard-restricted engines (Claude Code, Local, Pi, Qwen) are completely unaffected

const HOME = tmpDir('upa-shell-soft-');
const SOCKET = `upa-shell-soft-${process.pid}`;
process.env.UPA_HOME = path.join(HOME, 'home');
process.env.KRIYA_MODE = 'one';
process.env.UPA_TMUX_SOCKET = SOCKET;
process.env.UPA_CLAUDE_BIN = '/bin/false';
process.env.UPA_CODEX_BIN = '/bin/false';
process.env.UPA_AGY_BIN = '/nonexistent/agy';
process.env.UPA_AGY_HOME = path.join(HOME, 'agy-home');
process.env.CLAUDE_CONFIG_DIR = path.join(HOME, 'claude-config');
const CODEX = path.join(HOME, 'codex-auth');
process.env.UPA_CODEX_AUTH_DIR = CODEX;
fs.mkdirSync(CODEX, { recursive: true });
fs.writeFileSync(path.join(CODEX, 'auth.json'), '{"fake":true}');

const ts = await import('../server/toolset.ts');
const reg = await import('../server/engineregistry.ts');
const svc = await import('../server/oneservices.ts');
const oss = await import('../server/ossengines.ts');
const workers = await import('../server/workers.ts');
const { engineFiles } = await import('../server/hosts/enginehost.ts');

const files = new Map<string, unknown>();
const storeObj = {
  read: <T>(n: string) => (files.get(n) as T) ?? null,
  write: (n: string, d: unknown) => void files.set(n, JSON.parse(JSON.stringify(d))),
};
reg.init({ ...storeObj, models: () => [] });
svc.init(storeObj);
oss.init(storeObj);

const llm = svc.upsert(
  { url: 'http://192.0.2.50:8000/v1', kind: 'llm', label: 'Test LLM', model: 'qwen-coder', apiStyle: 'both' },
  'user',
  { api: 'openai', apis: { anthropic: true, openai: true, responses: true }, context: 131_072, vision: true, lastCheck: { at: new Date().toISOString(), ok: true, ms: 5 } },
);

after(async () => {
  await new Promise((r) => setTimeout(r, 400));
  for (const w of workers.workersView()) await workers.stopWorker(w.id).catch(() => {});
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
});

describe('NAT-SHELL2: pure toolset resolution & rules line', () => {
  test('softShellSupported is true only for unsupported harnesses (codex, agy, opencode)', () => {
    for (const h of ['codex', 'agy', 'opencode']) assert.equal(ts.softShellSupported(h), true, h);
    for (const h of ['claude', 'local', 'pi', 'qwen']) assert.equal(ts.softShellSupported(h), false, h);
  });

  test('resolveToolset + shellRulesLine inject soft steering ONLY when ticked on unsupported harnesses; tools stay full', () => {
    assert.match(ts.SOFT_SHELL_INSTRUCTION, /shell \+ reading images \+ web/, 'soft steering text matches preset');
    for (const h of ['codex', 'agy', 'opencode']) {
      const on = ts.resolveToolset(undefined, h, true, { shellSoft: true });
      assert.equal(on.mode, 'full', `${h} stays full (soft steering, not hard restriction)`);
      assert.equal(ts.slim(on), false, `${h} is not slim`);
      assert.equal(on.shellSoft, true);
      assert.equal(ts.shellRulesLine(on), ts.SOFT_SHELL_INSTRUCTION);

      const off = ts.resolveToolset(undefined, h, true, { shellSoft: false });
      assert.equal(off.shellSoft, undefined);
      assert.equal(ts.shellRulesLine(off), '');
    }
  });

  test('hard-restricted harnesses (claude, local, pi, qwen) ignore shellSoft and keep NAT-SHELL1 behaviour', () => {
    for (const h of ['claude', 'local', 'pi', 'qwen']) {
      const rFull = ts.resolveToolset('full', h, true, { shellSoft: true });
      assert.equal(rFull.shellSoft, undefined, h);
      assert.equal(ts.shellRulesLine(rFull), '', `${h} full gets no soft line`);

      const rShell = ts.resolveToolset('shell-web', h, true, { shellSoft: true });
      assert.equal(rShell.mode, 'shell-web', h);
      assert.equal(rShell.shellSoft, undefined, h);
      assert.equal(ts.slim(rShell), true, h);
      assert.doesNotMatch(ts.shellRulesLine(rShell), /Shell-first preference \(soft\)/);
      assert.match(ts.shellRulesLine(rShell), /^Toolset: shell \+ image \+ web\./);
    }
  });
});

describe('NAT-SHELL2: per-engine persistence (built-in + open-source)', () => {
  test('built-in engineDefaults persists shellSoft for codex & agy and ignores it for claude', () => {
    reg.setSettings({
      engineDefaults: {
        codex: { shellSoft: true },
        agy: { shellSoft: true },
        claude: { shellSoft: true },
      },
    });
    const s = reg.settings();
    assert.equal(s.engineDefaults.codex?.shellSoft, true);
    assert.equal(s.engineDefaults.agy?.shellSoft, true);
    assert.equal(s.engineDefaults.claude?.shellSoft, undefined);

    // Reload from store verifies persistence
    reg.init({ ...storeObj, models: () => [] });
    const reloaded = reg.settings();
    assert.equal(reloaded.engineDefaults.codex?.shellSoft, true);
    assert.equal(reloaded.engineDefaults.agy?.shellSoft, true);

    // Unticking clears it
    reg.setSettings({ engineDefaults: { codex: { shellSoft: false }, agy: { shellSoft: false } } });
    assert.equal(reg.settings().engineDefaults.codex?.shellSoft, undefined);
    assert.equal(reg.settings().engineDefaults.agy?.shellSoft, undefined);
  });

  test('open-source engines persist shellSoft for opencode/codex and ignore it for pi/qwen/claude', () => {
    const oc = oss.create({ harness: 'opencode', model: llm.id, shellSoft: true });
    assert.equal(oc.shellSoft, true);
    const ocView = oss.engineView(oc);
    assert.equal(ocView.shellSoft, true);
    assert.equal(ocView.softShellSupported, true);
    assert.equal(oss.hostEngine(oc.id)?.shellSoft, true);

    const piEng = oss.create({ harness: 'pi', model: llm.id, shellSoft: true });
    assert.equal(piEng.shellSoft, undefined);
    assert.equal(oss.engineView(piEng).shellSoft, false);
    assert.equal(oss.engineView(piEng).softShellSupported, false);

    // Reload from store verifies persistence
    oss.init(storeObj);
    assert.equal(oss.get(oc.id)?.shellSoft, true);
    assert.equal(oss.get(piEng.id)?.shellSoft, undefined);

    // Toggle off via update
    oss.update(oc.id, { shellSoft: false });
    assert.equal(oss.get(oc.id)?.shellSoft, undefined);
    assert.equal(oss.engineView(oss.get(oc.id)!).shellSoft, false);
  });
});

describe('NAT-SHELL2: per-worker inheritance, override & system-instruction injection', () => {
  test('Codex & Antigravity workers inherit engine default, respect per-worker override, and inject SOFT_SHELL_INSTRUCTION', () => {
    reg.setSettings({ engineDefaults: { codex: { shellSoft: true } } });

    // Inherited from codex engine default
    const r1 = workers.spawnWorker({ name: 'soft-codex-inh', task: 'Check repo', harness: 'codex', folder: path.join(HOME, 'ws', 'soft-codex-inh') }) as any;
    assert.equal(r1.shell_soft, true);
    const w1 = workers.getWorker(r1.worker_id);
    const v1 = workers.workerView(w1) as any;
    assert.equal(v1.shellSoft, true);
    assert.match(v1.toolsShown, /^full: Codex's own tools/);
    const rules1 = workers.workerRules(w1.tools, workers.workerToolset(w1));
    assert.ok(rules1.includes(ts.SOFT_SHELL_INSTRUCTION), 'Codex worker gets soft shell instruction when ticked');

    // Explicit per-worker override shell_soft: false turns it off even though engine default is on
    const r2 = workers.spawnWorker({ name: 'soft-codex-off', task: 'Check repo', harness: 'codex', shell_soft: false, folder: path.join(HOME, 'ws', 'soft-codex-off') }) as any;
    assert.equal(r2.shell_soft, undefined);
    const w2 = workers.getWorker(r2.worker_id);
    assert.equal((workers.workerView(w2) as any).shellSoft, undefined);
    const rules2 = workers.workerRules(w2.tools, workers.workerToolset(w2));
    assert.ok(!rules2.includes(ts.SOFT_SHELL_INSTRUCTION), 'Codex worker omits soft shell instruction when unticked');

    // Explicit per-worker shell_soft: true on Antigravity (engine default is off)
    const r3 = workers.spawnWorker({ name: 'soft-agy-on', task: 'Inspect UI', harness: 'agy', shell_soft: true, folder: path.join(HOME, 'ws', 'soft-agy-on') }) as any;
    assert.equal(r3.shell_soft, true);
    const w3 = workers.getWorker(r3.worker_id);
    assert.equal((workers.workerView(w3) as any).shellSoft, true);
    assert.ok(workers.workerRules(w3.tools, workers.workerToolset(w3)).includes(ts.SOFT_SHELL_INSTRUCTION));

    // Claude Code ignores shell_soft: true (hard-restricted engine unchanged)
    const r4 = workers.spawnWorker({ name: 'soft-claude', task: 'Check repo', harness: 'claude', shell_soft: true, folder: path.join(HOME, 'ws', 'soft-claude') }) as any;
    assert.equal(r4.shell_soft, undefined);
    const w4 = workers.getWorker(r4.worker_id);
    assert.equal((workers.workerView(w4) as any).shellSoft, undefined);
    assert.ok(!workers.workerRules(w4.tools, workers.workerToolset(w4)).includes(ts.SOFT_SHELL_INSTRUCTION));

    reg.setSettings({ engineDefaults: { codex: null } });
  });

  test('host worker engineFiles injects SOFT_SHELL_INSTRUCTION for codex, agy, opencode when ticked and omits when unticked', () => {
    const baseWorker = {
      id: 'hw-soft',
      name: 'hw-soft',
      model: 'gpt-5',
      effort: 'medium',
      allow: [] as string[],
      extraDirs: [] as string[],
      token: 'tok-123',
      endpoint: { url: 'http://192.0.2.50:8000/v1', api: 'openai' as const, model: 'qwen-coder', vision: true },
    };
    for (const eng of ['codex', 'agy', 'opencode'] as const) {
      const onFiles = engineFiles(eng, { ...baseWorker, toolset: ts.resolveToolset(undefined, eng, true, { shellSoft: true }) } as any, 'http://127.0.0.1:7800/hw/mcp');
      const onRules = onFiles.find((f) => /AGENTS\.md|GEMINI\.md/.test(f.name))?.content ?? '';
      assert.ok(onRules.includes(ts.SOFT_SHELL_INSTRUCTION), `${eng} host worker rules include soft instruction when ticked`);

      const offFiles = engineFiles(eng, { ...baseWorker, toolset: ts.resolveToolset(undefined, eng, true, { shellSoft: false }) } as any, 'http://127.0.0.1:7800/hw/mcp');
      const offRules = offFiles.find((f) => /AGENTS\.md|GEMINI\.md/.test(f.name))?.content ?? '';
      assert.ok(!offRules.includes(ts.SOFT_SHELL_INSTRUCTION), `${eng} host worker rules omit soft instruction when unticked`);
    }
  });
});
