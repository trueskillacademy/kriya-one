// Fixtures for the tests that run an agent server (server/main.ts) and, the browser ones, Chromium against its
// panel. What nearly every such file used to spell out for itself: the seeded state, the environment, waiting for
// "upa: http", Chromium's path, the first page. (Not in harness.ts on purpose: that file names no server code, so
// `--changed` does not pick every test that only wants a port for a server change.)
//   agentServer({ home, port, token })   started, ready; .stop() ends it and its tmux server, and waits for that
//   CHROME, needsChromium                 Chromium's path, and the `skip` reason when there is none
//   launchChromium({ mic })               Playwright's Chromium, one per file: tests share it (a context each if needed)
//   openPanel(ctx, base)                  a page on the panel, loaded and listening (watchPanel + panelLive)
import { spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { agentPorts, killTracked, panelLive, spawnTracked, watchPanel } from './harness.ts';

const REPO = path.resolve(import.meta.dirname, '..');

export type AgentServer = { child: ChildProcess; base: string; port: number; home: string; tmuxSocket: string; stop(): Promise<void> };

/**
 * An agent server on `port` (the first of `await freePort(2)`: its canvas origin takes the next one) with its data in
 * `home` (a `tmpDir()`), without agents, password, tools or speech servers unless `env` says otherwise. `token` is
 * the master's (for /api/agent/<verb> and MCP); `state` is merged into the seeded state.json, `chat` is the chat so
 * far. Resolves once the server listens. Variables of this shell that would configure the server (UPA_*) don't reach it.
 */
export async function agentServer(o: { home: string; port: number; token?: string; state?: Record<string, unknown>; chat?: unknown[]; env?: Record<string, string> }): Promise<AgentServer> {
  const dir = path.join(o.home, 'state');
  fs.mkdirSync(dir, { recursive: true });
  const sessions = o.token ? { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: o.token, configHash: null, turn: null } } : {};
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ sessions, ...o.state }));
  if (o.chat) fs.writeFileSync(path.join(dir, 'chat.jsonl'), o.chat.map((m) => JSON.stringify(m)).join('\n') + '\n');
  const tmuxSocket = o.env?.UPA_TMUX_SOCKET ?? `upa-test-${o.port}`;
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_')));
  const child = spawnTracked('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...inherited, UPA_HOME: o.home, ...agentPorts(o.port), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: tmuxSocket, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none', ...o.env },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    child.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    child.once('exit', (c) => reject(new Error(`the agent server exited (${c}) before it listened`)));
  });
  return {
    child,
    base: `http://127.0.0.1:${o.port}`,
    port: o.port,
    home: o.home,
    tmuxSocket,
    // Waits for the server to be gone: only then is nothing writing into `home` any more.
    async stop() {
      await killTracked(child);
      spawnSync('tmux', ['-L', tmuxSocket, 'kill-server'], { stdio: 'ignore' });
    },
  };
}

export const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
/** For `{ skip: needsChromium }`: false when Chromium is there. */
export const needsChromium: false | string = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';

/** Chromium for this file (headless). `mic`: a fake microphone that needs no permission prompt, and sound that plays without a gesture. */
export async function launchChromium(o: { mic?: boolean; args?: string[] } = {}): Promise<Browser> {
  const { chromium } = await import('playwright-core');
  const mic = o.mic ? ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] : [];
  return chromium.launch({ executablePath: CHROME, args: [...mic, ...(o.args ?? [])] });
}

/**
 * A new page of `ctx` on the panel at `base`: loaded (`ready` is attached, by default the first chat message), its
 * event stream open, so what the server sends from here on reaches it (panelLive). Page errors go to the test's
 * output; toasts(page) has every toast it shows.
 */
export async function openPanel(ctx: BrowserContext, base: string, o: { ready?: string } = {}): Promise<Page> {
  await watchPanel(ctx);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(base);
  await page.waitForSelector(o.ready ?? '#messages .msg', { state: 'attached' });
  await panelLive(page);
  return page;
}
