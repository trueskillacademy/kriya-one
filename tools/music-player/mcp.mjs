// Music Player MCP server: open local audio on the upa canvas and control playback through the item's state.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// The MCP SDK and zod: UPA_NODE_MODULES (set in the upa image), else the node_modules of the repo this copy ships in.
const SDK = process.env.UPA_NODE_MODULES ? pathToFileURL(process.env.UPA_NODE_MODULES).href : new URL('../../node_modules', import.meta.url).href;
const { McpServer } = await import(`${SDK}/@modelcontextprotocol/sdk/dist/esm/server/mcp.js`);
const { StdioServerTransport } = await import(`${SDK}/@modelcontextprotocol/sdk/dist/esm/server/stdio.js`);
const { z } = await import(`${SDK}/zod/index.js`).catch(() => import(`${SDK}/zod/lib/index.mjs`));

async function upa(verb, args) {
  if (!process.env.UPA_API || !process.env.UPA_TOKEN) throw new Error('not running inside upa (UPA_API/UPA_TOKEN missing)');
  const r = await fetch(`${process.env.UPA_API}/api/agent/${verb}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${process.env.UPA_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify(args),
    // 0.4.14: never wait forever on the server (its verbs have their own deadlines; this is the backstop).
    signal: AbortSignal.timeout(Number(process.env.UPA_TOOL_FETCH_MS) || 16 * 60_000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `upa ${verb}: HTTP ${r.status}`);
  return j;
}

const ok = (v) => ({ content: [{ type: 'text', text: JSON.stringify(v, null, 2) }] });
const fail = (e) => ({ content: [{ type: 'text', text: `Error: ${e.message}` }], isError: true });
const titleOf = (p) => path.basename(p).replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

let lastItem = null;
const itemOf = (id) => {
  const it = id || lastItem;
  if (!it) throw new Error('no player open; call play first or pass item_id');
  return it;
};

const server = new McpServer({ name: 'music-player', version: '1.0.0' });

server.registerTool(
  'play',
  {
    description: 'Open the music player on the canvas with one or more local audio files and start playing (the browser may need one tap if it blocks autoplay; status.blocked tells you). Returns item_id.',
    inputSchema: {
      tracks: z.array(z.object({
        path: z.string().describe('Absolute path of an audio file'),
        title: z.string().optional(),
        artist: z.string().optional(),
      })).min(1),
      start_index: z.number().int().optional(),
      volume: z.number().min(0).max(1).optional().describe('0..1, default 0.8'),
      loop: z.boolean().optional().describe('Loop the playlist'),
      title: z.string().optional().describe('Canvas tab title (default "Music Player")'),
      item_id: z.string().optional().describe('Reuse an existing player item'),
    },
  },
  async (a) => {
    try {
      const tracks = a.tracks.map((t) => {
        if (!fs.existsSync(t.path)) throw new Error(`no such file: ${t.path}`);
        return { path: t.path, title: t.title ?? titleOf(t.path), artist: t.artist ?? '' };
      });
      const state = { tracks, index: a.start_index ?? 0, playing: true, volume: a.volume ?? 0.8, loop: a.loop ?? false, seek: null, status: null };
      const r = await upa('canvas_open_tool', { tool: 'music-player', title: a.title ?? 'Music Player', item_id: a.item_id, state });
      lastItem = r.item_id;
      return ok(r);
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  'control',
  {
    description: 'Control an open player: play, pause, toggle, stop, seek (value = seconds), volume (value = 0..1), next, previous, track (value = index), loop (value = 1/0).',
    inputSchema: {
      action: z.enum(['play', 'pause', 'toggle', 'stop', 'seek', 'volume', 'next', 'previous', 'track', 'loop']),
      value: z.number().optional(),
      item_id: z.string().optional().describe('Default: the last player opened'),
    },
  },
  async (a) => {
    try {
      const id = itemOf(a.item_id);
      const { state = {} } = await upa('canvas_get_state', { item_id: id });
      const n = state.tracks?.length ?? 0;
      const nonce = Date.now();
      let patch;
      switch (a.action) {
        case 'play': patch = { playing: true }; break;
        case 'pause': patch = { playing: false }; break;
        case 'toggle': patch = { playing: !state.playing }; break;
        case 'stop': patch = { playing: false, seek: { to: 0, id: nonce } }; break;
        case 'seek': patch = { seek: { to: Math.max(0, a.value ?? 0), id: nonce } }; break;
        case 'volume': patch = { volume: Math.max(0, Math.min(1, a.value ?? 0.8)) }; break;
        case 'next': patch = { index: n ? ((state.index ?? 0) + 1) % n : 0, playing: true }; break;
        case 'previous': patch = { index: n ? ((state.index ?? 0) - 1 + n) % n : 0, playing: true }; break;
        case 'track': patch = { index: Math.max(0, Math.min(n - 1, a.value ?? 0)), playing: true }; break;
        case 'loop': patch = { loop: !!a.value }; break;
      }
      const r = await upa('canvas_set_state', { item_id: id, state: patch });
      return ok({ item_id: id, applied: patch, state: r.state });
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  'status',
  { description: 'What the player is doing: current track, playing, position/duration (reported by the page every few seconds), volume, and blocked (autoplay needs a tap).', inputSchema: { item_id: z.string().optional() } },
  async (a) => {
    try {
      const id = itemOf(a.item_id);
      const { state = {} } = await upa('canvas_get_state', { item_id: id });
      return ok({ item_id: id, track: state.tracks?.[state.index ?? 0], index: state.index, playing: state.playing, volume: state.volume, loop: state.loop, status: state.status });
    } catch (e) {
      return fail(e);
    }
  },
);

await server.connect(new StdioServerTransport());
