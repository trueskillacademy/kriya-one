import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function runUntilLine(script: string, args: string[], env: Record<string, string>, match: RegExp, timeoutMs = 8_000): Promise<{ line: string; code: number | null; out: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let settled = false;
    const finish = (res: { line: string; code: number | null; out: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      resolve(res);
    };
    const onData = (chunk: Buffer) => {
      out += chunk.toString('utf8');
      for (const line of out.split(/\r?\n/)) {
        if (match.test(line)) {
          finish({ line, code: null, out });
          return;
        }
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => finish({ line: '', code, out }));
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      reject(new Error(`timed out waiting for ${match} from ${script}\noutput:\n${out}`));
    }, timeoutMs);
  });
}

describe('CAPLINK1: entrypoints start when reached through a symlinked folder', () => {
  let tmp = '';
  let linkRepo = '';

  before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'caplink1-'));
    linkRepo = path.join(tmp, 'repo-link');
    fs.symlinkSync(REPO, linkRepo);
  });

  after(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('sdk/examples/live-captions/start.mjs starts through a symlink', async () => {
    const stateDir = path.join(tmp, 'live-captions-state');
    const r = await runUntilLine(
      path.join(linkRepo, 'sdk/examples/live-captions/start.mjs'),
      [],
      { PORT: '0', APP_DATA: stateDir, KRIYA_URL: 'http://127.0.0.1:1' },
      /live-captions app listening on http:\/\/127\.0\.0\.1:\d+/,
    );
    assert.match(r.line, /live-captions app listening on http:\/\/127\.0\.0\.1:\d+/, `expected server to listen, got code=${r.code} out=${JSON.stringify(r.out)}`);
  });

  test('sdk/js/fake-kriya.mjs starts through a symlink', async () => {
    const r = await runUntilLine(
      path.join(linkRepo, 'sdk/js/fake-kriya.mjs'),
      ['--port', '0'],
      {},
      /Fake Kriya SDK v1 listening on http:\/\/127\.0\.0\.1:\d+/,
    );
    assert.match(r.line, /Fake Kriya SDK v1 listening on http:\/\/127\.0\.0\.1:\d+/, `expected fake-kriya to listen, got code=${r.code} out=${JSON.stringify(r.out)}`);
  });

  test('server/voicedaemon/server.ts starts through a symlink', async () => {
    const r = await runUntilLine(
      path.join(linkRepo, 'server/voicedaemon/server.ts'),
      [],
      { KRIYA_VOICE_PORT: '0', KRIYA_VOICE_HOST: '127.0.0.1' },
      /"ready":true/,
    );
    assert.match(r.line, /"ready":true/, `expected voicedaemon to print ready JSON, got code=${r.code} out=${JSON.stringify(r.out)}`);
  });

  test('server/voicedaemon/bench.ts runs through a symlink', async () => {
    const r = await runUntilLine(
      path.join(linkRepo, 'server/voicedaemon/bench.ts'),
      [],
      { KRIYA_VOICE_BENCH_ARGS: JSON.stringify({ providers: ['cpu'], threads: 1, budgetMs: 500 }) },
      /"ok":(true|false)/,
    );
    assert.match(r.line, /"ok":(true|false)/, `expected voicedaemon bench to emit JSON, got code=${r.code} out=${JSON.stringify(r.out)}`);
  });

  test('server/gortexproxy.mjs enters main through a symlink', async () => {
    const r = await runUntilLine(
      path.join(linkRepo, 'server/gortexproxy.mjs'),
      [],
      {},
      /usage: gortexproxy\.mjs/,
    );
    assert.match(r.out, /usage: gortexproxy\.mjs/, `expected gortexproxy usage on stderr, got code=${r.code} out=${JSON.stringify(r.out)}`);
  });

  test('server/officemake.ts enters main through a symlink', async () => {
    const r = await runUntilLine(
      path.join(linkRepo, 'server/officemake.ts'),
      [],
      {},
      /node server\/officemake\.ts/,
    );
    assert.match(r.out, /node server\/officemake\.ts/, `expected officemake usage, got code=${r.code} out=${JSON.stringify(r.out)}`);
  });
});
