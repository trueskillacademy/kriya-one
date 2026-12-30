// NAT-WSTRIP1: pure data model for the worker strip above the composer (no DOM).
// Normalizes S.workers, S.hostWorkers.workers and S.hostWorkers.approvals into sorted strip entries,
// formats elapsed / last-progress times, and computes visible icon capacity from strip width.

import { taskOf } from './fleetmodel.js';

export const RECENT_WINDOW_MS = 15 * 60_000;

export const ENGINE_META = {
  claude: { label: 'Claude', vendor: 'Anthropic' },
  agy: { label: 'Gemini', vendor: 'Google / Antigravity' },
  codex: { label: 'Codex', vendor: 'OpenAI' },
  local: { label: 'Local', vendor: 'Local model' },
};

export const STATE_META = {
  working: { label: 'working', order: 2 },
  asks: { label: 'asks a question', order: 0 },
  stalled: { label: 'stalled', order: 1 },
  failed: { label: 'failed', order: 3 },
  finished: { label: 'finished', order: 4 },
};

/** Map a worker's harness / harnessLabel to one of the 4 icon groups: claude | agy | codex | local. */
export function normalizeEngine(w) {
  const raw = String(w?.harness ?? '').toLowerCase();
  if (raw === 'claude') return 'claude';
  if (raw === 'agy' || raw === 'antigravity' || raw === 'gemini') return 'agy';
  if (raw === 'codex' || raw === 'openai') return 'codex';
  if (raw === 'local' || raw === 'opencode' || raw === 'pi' || raw === 'qwen') return 'local';
  const lbl = String(w?.harnessLabel ?? '').toLowerCase();
  if (lbl.includes('antigravity') || lbl.includes('gemini')) return 'agy';
  if (lbl.includes('codex') || lbl.includes('openai')) return 'codex';
  if (lbl.includes('local') || lbl.includes('opencode') || lbl.includes('qwen') || /\bpi\b/.test(lbl)) return 'local';
  return 'claude';
}

/** Map raw worker status + flags into the 5 strip states: asks | stalled | working | finished | failed. */
export function normalizeState(w) {
  if (w?.status === 'done') return 'finished';
  if (w?.status === 'failed' || w?.status === 'blocked' || w?.status === 'stopped') return 'failed';
  if (w?.awaitingAnswer) return 'asks';
  if (w?.status === 'stalled' || w?.waitingLabel) return 'stalled';
  return 'working';
}

/** Crisp duration since an ISO timestamp ("18s", "14m 20s", "1h 05m"). */
export function formatElapsed(iso, now = Date.now()) {
  const t = Date.parse(String(iso ?? ''));
  if (!Number.isFinite(t)) return '0s';
  const sec = Math.max(0, Math.floor((now - t) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ${String(sec % 60).padStart(2, '0')}s`;
  const hr = Math.floor(min / 60);
  return `${hr}h ${String(min % 60).padStart(2, '0')}m`;
}

/** Relative time since last progress ("just now", "18s ago", "12m ago", "2h ago"). */
export function formatRelative(iso, now = Date.now()) {
  const t = Date.parse(String(iso ?? ''));
  if (!Number.isFinite(t)) return 'just now';
  const sec = Math.max(0, Math.floor((now - t) / 1000));
  if (sec < 10) return 'just now';
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

function pickHostIcon(machine) {
  const s = String(machine ?? '').toLowerCase();
  if (/\b(mac|macbook|laptop|air|pro|book)\b/.test(s)) return 'laptop';
  return 'server';
}

function formatEngineLine(engine, w) {
  const meta = ENGINE_META[engine] ?? ENGINE_META.claude;
  const label = w?.harnessLabel ? String(w.harnessLabel).trim() : '';
  const model = w?.model ? String(w.model).trim() : '';
  const effort = w?.effort ? String(w.effort).trim() : '';
  if (engine === 'local' && label) return label;
  const modelPart = model ? (effort && !model.toLowerCase().includes(effort.toLowerCase()) ? `${model} (${effort})` : model) : '';
  if (modelPart) return `${meta.label} (${meta.vendor}) · ${modelPart}`;
  if (label) return label;
  return `${meta.label} (${meta.vendor})`;
}

const oneLine = (x) => String(x ?? '').replace(/\s+/g, ' ').trim();

/** The latest it said: the report of one that ended, else its last progress note ('' when there is none yet). */
function noteOf(w, state) {
  const res = state === 'finished' || state === 'failed' ? oneLine(typeof w?.result === 'string' ? w.result : w?.result?.summary) : '';
  return (res || oneLine(w?.progress?.at?.(-1)?.text)).slice(0, 240);
}

function summarizeWorker(w, state) {
  if (state === 'asks' && w?.question) return String(w.question).trim();
  if (w?.waitingLabel) return String(w.waitingLabel).trim();
  const last = Array.isArray(w?.progress) && w.progress.length ? w.progress.at(-1)?.text : null;
  if (state === 'finished' || state === 'failed') {
    const res = typeof w?.result === 'string' ? w.result : w?.result?.summary;
    if (res && String(res).trim()) return String(res).replace(/\s+/g, ' ').trim().slice(0, 180);
  }
  if (last && String(last).trim()) return String(last).replace(/\s+/g, ' ').trim().slice(0, 180);
  if (state === 'finished') return 'Finished';
  if (state === 'failed') return w?.status === 'stopped' ? 'Stopped' : 'Failed';
  return 'Started';
}

function isRecent(w, now) {
  const ts = Date.parse(String(w?.finishedAt ?? w?.progress?.at?.(-1)?.ts ?? w?.createdAt ?? ''));
  if (!Number.isFinite(ts)) return false;
  return now - ts <= RECENT_WINDOW_MS;
}

/**
 * Combine S.workers, S.hostWorkers.workers and S.hostWorkers.approvals into normalized strip items.
 * Active/waiting items always appear; finished/failed items appear within RECENT_WINDOW_MS (15 min).
 */
export function buildStripItems({ workers = [], hostWorkers = { workers: [], approvals: [] }, now = Date.now() } = {}) {
  const out = [];

  for (const a of hostWorkers?.approvals ?? []) {
    const hw = a?.hostWorker ?? {};
    const engine = normalizeEngine(hw);
    const machineRaw = hw.machine && hw.machine !== 'master' ? (hw.machineLabel || hw.machine) : 'this machine';
    const createdAt = a.createdAt ?? new Date(now).toISOString();
    out.push({
      id: a.id,
      kind: 'approval',
      name: hw.name || 'host worker',
      engine,
      engineLine: formatEngineLine(engine, hw),
      machine: machineRaw,
      isHost: true,
      hostIcon: pickHostIcon(machineRaw),
      state: 'asks',
      summary: 'Waiting for your approval',
      task: taskOf(hw),
      note: '',
      question: 'Waiting for your approval',
      endedAt: null,
      createdAt,
      lastProgressAt: createdAt,
      sortTs: Date.parse(createdAt) || now,
    });
  }

  const pushWorker = (w, isHost) => {
    if (!w?.id) return;
    const state = normalizeState(w);
    if ((state === 'finished' || state === 'failed') && !isRecent(w, now)) return;
    const engine = normalizeEngine(w);
    const createdAt = w.createdAt ?? new Date(now).toISOString();
    const lastProgressAt = w.progress?.at?.(-1)?.ts ?? w.finishedAt ?? createdAt;
    const machine = isHost
      ? (w.machine && w.machine !== 'master' ? (w.machineLabel || w.machine) : 'this machine')
      : 'here';
    out.push({
      id: w.id,
      kind: isHost ? 'host' : 'local',
      name: w.name || w.id,
      engine,
      engineLine: formatEngineLine(engine, w),
      machine,
      isHost,
      hostIcon: isHost ? pickHostIcon(machine) : 'box',
      state,
      summary: summarizeWorker(w, state),
      task: taskOf(w),
      note: noteOf(w, state),
      question: state === 'asks' ? oneLine(w.question) || 'It waits for your answer' : state === 'stalled' ? oneLine(w.waitingLabel) : '',
      endedAt: state === 'finished' || state === 'failed' ? w.finishedAt ?? null : null,
      createdAt,
      lastProgressAt,
      sortTs: Date.parse(lastProgressAt) || Date.parse(createdAt) || 0,
    });
  };

  for (const w of workers ?? []) pushWorker(w, false);
  for (const w of hostWorkers?.workers ?? []) pushWorker(w, true);

  out.sort((a, b) => {
    const pa = STATE_META[a.state]?.order ?? 9;
    const pb = STATE_META[b.state]?.order ?? 9;
    if (pa !== pb) return pa - pb;
    return b.sortTs - a.sortTs;
  });

  return out;
}

/** How many inline worker icons fit comfortably inside a strip of `stripWidthPx` (leaving room for +N and Workers ›). */
export function stripCapacity(stripWidthPx, coarse = false, narrow = false) {
  const w = Number(stripWidthPx) || 0;
  if (w <= 0) return coarse ? 4 : 6;
  const tile = coarse ? 38 : 32;
  const gap = 7;
  // Reserve space for horizontal padding (24), +N pill (~48), Workers link (~76 wide, ~36 narrow), and flex gaps (16).
  const reserve = narrow ? 124 : 164;
  const avail = Math.max(tile, w - reserve);
  const fit = Math.floor((avail + gap) / (tile + gap));
  return Math.max(2, Math.min(7, fit));
}
