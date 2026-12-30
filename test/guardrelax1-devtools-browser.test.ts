import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { after, describe, test } from 'node:test';

// GUARD-RELAX1 (a), the whole way: the tool's own relay with a real test browser saves a screenshot, a trace and a
// Lighthouse report in the worker's job folder, says those paths, and still refuses everything else.

const TOOL = path.resolve(import.meta.dirname, '..', 'tools', 'web-devtools');
const { findChromium } = await import(path.join(TOOL, 'lib', 'devtoolsd.mjs'));
const { servePage } = await import(path.join(TOOL, 'test', 'demo-audit.mjs'));

describe('GUARD-RELAX1 a · with a real test browser', { skip: findChromium(false, process.env) ? false : 'no Chromium here' }, () => {
  // Not the runner's own temp folder: its path is too long for the socket a full Chromium makes in its profile (108 characters).
  const ROOT = fs.realpathSync(fs.mkdtempSync('/tmp/gr1ab-')); // parallel-safe: mkdtemp gives it a name of its own
  const JOB = path.join(ROOT, 'job');
  const OUT = path.join(ROOT, 'outside');
  for (const d of [JOB, OUT]) fs.mkdirSync(d);
  const child = spawn(process.execPath, [path.join(TOOL, 'mcp.mjs')], { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, WEB_DEVTOOLS_STATE: path.join(ROOT, 'st'), UPA_CALLER: 'worker', KRIYA_DEVTOOLS_SAVE_TO: JOB } });
  const waiting = new Map<number, (m: any) => void>();
  readline.createInterface({ input: child.stdout }).on('line', (l) => {
    const m = JSON.parse(l);
    waiting.get(m.id)?.(m);
  });
  let id = 0;
  const rpc = (method: string, params: object) => new Promise<any>((res) => (waiting.set(++id, res), child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')));
  const call = async (name: string, args: object) => {
    const r = (await rpc('tools/call', { name, arguments: args })).result;
    return { error: !!r.isError, text: (r.content as { text?: string }[]).map((c) => c.text ?? '').join('\n') };
  };
  let srv: { close(): void } | undefined;
  after(async () => {
    child.stdin.end();
    await new Promise((r) => (child.exitCode === null ? child.once('exit', r) : r(0)));
    srv?.close();
    fs.rmSync(ROOT, { recursive: true, force: true });
  });

  test('a screenshot, a trace and a report land in the job folder; outside and through a link: refused', { timeout: 240_000 }, async () => {
    await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const page = await servePage();
    srv = page.srv ?? page;
    const url = page.url ?? `http://127.0.0.1:${page.port}/`;
    const opened = await call('new_page', { url });
    assert.equal(opened.error, false, opened.text);

    const shot = path.join(JOB, 'shots', 'home.png');
    const s = await call('take_screenshot', { filePath: shot });
    assert.equal(s.error, false, s.text);
    assert.ok(s.text.includes(shot), s.text);
    assert.equal(fs.readFileSync(shot).subarray(1, 4).toString(), 'PNG');

    const trace = path.join(JOB, 'trace.json.gz');
    const t = await call('performance_start_trace', { reload: true, autoStop: true, filePath: trace });
    assert.ok(t.text.includes(trace), t.text);
    assert.deepEqual([...fs.readFileSync(trace).subarray(0, 2)], [0x1f, 0x8b]);

    const l = await call('lighthouse_audit', { outputDirPath: path.join(JOB, 'audit') });
    assert.ok(l.text.includes(path.join(JOB, 'audit', 'report.html')), l.text);
    assert.ok(fs.readdirSync(path.join(JOB, 'audit')).includes('report.json'));

    fs.symlinkSync(OUT, path.join(JOB, 'link'));
    for (const p of [path.join(OUT, 'x.png'), path.join(JOB, 'link', 'x.png')]) {
      const r = await call('take_screenshot', { filePath: p });
      assert.ok(r.error && /^Refused: /.test(r.text), r.text);
    }
    assert.deepEqual(fs.readdirSync(OUT), []);
    // Its copies are gone from the tool's own folder; a call without a path still answers inline.
    const own = path.join(ROOT, 'st', fs.readdirSync(path.join(ROOT, 'st'))[0]!, 'files');
    assert.deepEqual(fs.readdirSync(own).filter((f) => f.startsWith('job-')), []);
    assert.equal((await call('take_screenshot', {})).error, false);
  });
});
