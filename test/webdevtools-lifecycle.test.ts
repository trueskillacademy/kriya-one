import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = path.join(ROOT, 'tools', 'web-devtools');
const { findChromium } = await import(path.join(TOOL, 'lib', 'devtoolsd.mjs'));
const HAS_CHROME = !!findChromium(false, process.env);
const IS_LINUX = process.platform === 'linux';

const WEBGL_HTML = `<!doctype html><html><body style="margin:0;background:#111">
<canvas id="c" width="128" height="128"></canvas>
<script>
const gl = document.getElementById('c').getContext('webgl', { preserveDrawingBuffer: true });
window.__webgl = { ok: false, renderer: '', pixel: null };
if (gl) {
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  window.__webgl.renderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  gl.viewport(0, 0, 128, 128);
  gl.clearColor(0.2, 0.6, 0.9, 1.0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  const px = new Uint8Array(4);
  gl.readPixels(64, 64, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  window.__webgl.pixel = Array.from(px);
  window.__webgl.ok = px[0] > 40 && px[1] > 140 && px[2] > 210 && px[3] === 255;
}
</script></body></html>`;

const WEBGL_ALLOC_HTML = `<!doctype html><html><body style="margin:0;background:#111">
<canvas id="c" width="512" height="512"></canvas>
<script>
const gl = document.getElementById('c').getContext('webgl2') || document.getElementById('c').getContext('webgl');
if (gl) {
  const vs = gl.createShader(gl.VERTEX_SHADER);
  gl.shaderSource(vs, 'attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }');
  gl.compileShader(vs);
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  gl.shaderSource(fs, 'precision mediump float; uniform sampler2D u; void main(){ gl_FragColor = texture2D(u, vec2(0.5,0.5)); }');
  gl.compileShader(fs);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
  gl.useProgram(prog);
  const loc = gl.getAttribLocation(prog, 'p');
  const qbuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, qbuf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, 1,1]), gl.STATIC_DRAW);
  const keep = [];
  let frame = 0;
  function step() {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    const px = new Uint8Array(1024 * 1024 * 4);
    px.fill((frame * 17) & 255);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1024, 1024, 0, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const fbo = gl.createFramebuffer();
    const rtTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, rtTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1024, 1024, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const rb = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, 1024, 1024);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, rtTex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb);
    gl.viewport(0, 0, 1024, 1024);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.bindBuffer(gl.ARRAY_BUFFER, qbuf);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    const vbuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(1024 * 1024), gl.STATIC_DRAW);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.flush();
    keep.push(tex, fbo, rtTex, rb, vbuf);
    frame++;
    requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}
</script></body></html>`;

/** Find all processes belonging ONLY to this test's unique WEB_DEVTOOLS_STATE folder and their descendants/PGIDs (by PID, never by name). */
function listSessionProcs(stateRoot: string) {
  const all = new Map<number, { pid: number; ppid: number; pgrp: number; cmd: string; env: string }>();
  for (const name of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    if (pid === process.pid) continue;
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const rp = stat.lastIndexOf(')');
      const fields = stat.slice(rp + 2).split(' ');
      const ppid = Number(fields[1]);
      const pgrp = Number(fields[2]);
      const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim();
      const env = fs.readFileSync(`/proc/${pid}/environ`, 'utf8');
      all.set(pid, { pid, ppid, pgrp, cmd, env });
    } catch {}
  }
  const matched = new Set<number>();
  const pgrps = new Set<number>();
  for (const p of all.values()) {
    if (p.cmd.includes(stateRoot) || p.env.includes(stateRoot)) {
      matched.add(p.pid);
      if (p.pgrp === p.pid) pgrps.add(p.pgrp);
    }
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const p of all.values()) {
      if (!matched.has(p.pid) && (matched.has(p.ppid) || pgrps.has(p.pgrp))) {
        matched.add(p.pid);
        changed = true;
      }
    }
  }
  return [...matched].map((pid) => {
    const p = all.get(pid)!;
    return { pid: p.pid, ppid: p.ppid, cmd: p.cmd };
  });
}

// Not the runner's own temp folder: its path is too long for the socket a full Chromium makes in its profile (108 characters).
const stateDir = (name: string) => fs.mkdtempSync(`/tmp/dtm-${name}-`);

async function waitForZero(stateRoot: string, timeoutMs = 6_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (listSessionProcs(stateRoot).length === 0) return [];
    await new Promise((r) => setTimeout(r, 150));
  }
  return listSessionProcs(stateRoot);
}

function cleanupSession(stateRoot: string) {
  for (const p of listSessionProcs(stateRoot)) {
    try {
      process.kill(p.pid, 'SIGKILL');
    } catch {}
  }
  fs.rmSync(stateRoot, { recursive: true, force: true });
}

describe('DT-MEM1: web-devtools Chromium bounds, WebGL rendering, and clean session teardown', { skip: !HAS_CHROME || !IS_LINUX ? 'needs Linux + Chromium' : false }, () => {
  let srv: http.Server;
  let port = 0;

  before(async () => {
    srv = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(req.url === '/alloc' ? WEBGL_ALLOC_HTML : WEBGL_HTML);
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    port = (srv.address() as any).port;
  });

  after(() => {
    srv?.close();
  });

  async function startSession(stateRoot: string) {
    const nm = path.join(ROOT, 'node_modules');
    const { Client } = await import(path.join(nm, '@modelcontextprotocol/sdk/dist/esm/client/index.js'));
    const { StdioClientTransport } = await import(path.join(nm, '@modelcontextprotocol/sdk/dist/esm/client/stdio.js'));
    const c = new Client({ name: 'dtmem1-test', version: '1.0.0' });
    const t = new StdioClientTransport({
      command: process.execPath,
      args: [path.join(TOOL, 'mcp.mjs')],
      env: { ...process.env, WEB_DEVTOOLS_STATE: stateRoot },
      stderr: 'pipe',
    });
    await c.connect(t);
    await c.callTool({ name: 'new_page', arguments: { url: `http://127.0.0.1:${port}/` } }, undefined, { timeout: 60_000 });
    return { c, t };
  }

const isBrowserProc = (p: { cmd: string }) => /chrom/i.test(p.cmd) && !p.cmd.includes('chrome-devtools-mcp');

  test('normal end: WebGL renders, memory flags are active, and 0 processes remain after close', { timeout: 90_000 }, async () => {
    const stateRoot = stateDir('normal');
    try {
      const { c } = await startSession(stateRoot);
      const procs = listSessionProcs(stateRoot);
      const chromeProc = procs.find((p) => isBrowserProc(p) && !p.cmd.includes('--type='));
      assert.ok(chromeProc, `expected Chromium browser process in ${JSON.stringify(procs)}`);
      assert.match(chromeProc.cmd, /--js-flags=--max-old-space-size=\d+/);
      assert.match(chromeProc.cmd, /--renderer-process-limit=\d+/);
      assert.doesNotMatch(chromeProc.cmd, /--force-gpu-mem-available-mb/);

      const res = await c.callTool({ name: 'evaluate_script', arguments: { function: '() => window.__webgl' } }, undefined, { timeout: 30_000 });
      const text = ((res.content ?? []) as any[]).map((x) => x.text ?? '').join('');
      assert.match(text, /"ok":\s*true/, `expected normal WebGL page to render pixels, got: ${text}`);

      await c.close();
      const leftover = await waitForZero(stateRoot);
      assert.deepEqual(leftover, [], `expected 0 leftover processes after normal close`);
    } finally {
      cleanupSession(stateRoot);
    }
  });

  test('crash: SIGKILL to chrome-devtools-mcp leaves 0 dangling Chromium processes', { timeout: 90_000 }, async () => {
    const stateRoot = stateDir('crash');
    try {
      const { c } = await startSession(stateRoot);
      const procs = listSessionProcs(stateRoot);
      const cdm = procs.find((p) => p.cmd.includes('chrome-devtools-mcp'));
      assert.ok(cdm, `expected chrome-devtools-mcp process in ${JSON.stringify(procs)}`);
      assert.ok(procs.some(isBrowserProc), `expected Chromium process running in ${JSON.stringify(procs)}`);

      process.kill(cdm.pid, 'SIGKILL');
      const leftover = await waitForZero(stateRoot, 8_000);
      await c.close().catch(() => {});
      assert.deepEqual(leftover, [], `expected 0 leftover processes after chrome-devtools-mcp crash`);
    } finally {
      cleanupSession(stateRoot);
    }
  });

  test('killed parent: SIGKILL to mcp.mjs leaves 0 dangling devtoolsd or Chromium processes', { timeout: 90_000 }, async () => {
    const stateRoot = stateDir('killparent');
    try {
      const { c, t } = await startSession(stateRoot);
      const mcpPid = (t as any).pid;
      assert.ok(typeof mcpPid === 'number' && mcpPid > 0, `expected mcp.mjs pid, got ${mcpPid}`);
      const procs = listSessionProcs(stateRoot);
      assert.ok(procs.some(isBrowserProc), `expected Chromium process running in ${JSON.stringify(procs)}`);

      process.kill(mcpPid, 'SIGKILL');
      const leftover = await waitForZero(stateRoot, 8_000);
      await c.close().catch(() => {});
      assert.deepEqual(leftover, [], `expected 0 leftover processes after SIGKILL to mcp.mjs`);
    } finally {
      cleanupSession(stateRoot);
    }
  });

  test('memory watch: runaway WebGL page ends only this session browser, explains why on next call, and keeps MCP alive', {
    timeout: 90_000,
    skip: os.freemem() < 15 * 1024 ** 3 ? 'needs >=15 GB free RAM' : false,
  }, async () => {
    const stateRoot = stateDir('memwatch');
    try {
      const { c } = await startSession(stateRoot);
      await c.callTool({ name: 'navigate_page', arguments: { url: `http://127.0.0.1:${port}/alloc` } }, undefined, { timeout: 60_000 });
      // Wait up to 35s for devtoolsd's 4 GB sustained memory watch to end ONLY the browser processes.
      const deadline = Date.now() + 35_000;
      let browserGone = false;
      while (Date.now() < deadline) {
        const procs = listSessionProcs(stateRoot);
        const browsers = procs.filter(isBrowserProc);
        if (browsers.length === 0 && procs.some((p) => p.cmd.includes('chrome-devtools-mcp'))) {
          browserGone = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 300));
      }
      assert.ok(browserGone, 'expected memory watch to end browser while keeping chrome-devtools-mcp alive');

      // Next tool call explains plainly why the browser was ended.
      const nextCall = await c.callTool({ name: 'take_screenshot', arguments: {} }, undefined, { timeout: 15_000 });
      const nextText = ((nextCall.content ?? []) as any[]).map((x) => x.text ?? '').join('');
      assert.equal(nextCall.isError, true);
      assert.equal(nextText, 'the page used more than 4 GB; pause its animation loop or make the scene smaller');

      // The same MCP connection still works for a fresh normal WebGL page.
      const fresh = await c.callTool({ name: 'new_page', arguments: { url: `http://127.0.0.1:${port}/` } }, undefined, { timeout: 60_000 });
      assert.ok(!fresh.isError, `expected new_page after memory watch to succeed, got: ${JSON.stringify(fresh)}`);
      const ev = await c.callTool({ name: 'evaluate_script', arguments: { function: '() => window.__webgl' } }, undefined, { timeout: 30_000 });
      const evText = ((ev.content ?? []) as any[]).map((x) => x.text ?? '').join('');
      assert.match(evText, /"ok":\s*true/, `expected normal WebGL page to render after recovery, got: ${evText}`);

      await c.close();
      const leftover = await waitForZero(stateRoot);
      assert.deepEqual(leftover, [], `expected 0 leftover processes after close`);
    } finally {
      cleanupSession(stateRoot);
    }
  });
});
