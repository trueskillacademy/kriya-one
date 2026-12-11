// SET2 Advanced › System & diagnostics: the server's console (GET /api/one/logs: Kriya Native's server.log and
// server.err.log, else this run's console from memory; secrets hidden) with Refresh, Auto-refresh and Copy; and
// "Restart Kriya" (POST /api/one/restart: the container, Kriya Native's service manager, or a relauncher), shown in
// System and, quietly, in Express › Updates. The page waits for Kriya to come back (/healthz) and loads again.
import { confirm, toggle } from '../../kit/kit.js';
import { api, nativeFetch } from '../core.js';
import { modeOf } from '../state.js';
import { busy, every, h, live, msg, say } from '../ui.js';

export function logsCard() {
  const $m = msg();
  const $pre = h('pre', { class: 'logs-view', tabindex: '0', 'aria-label': 'Kriya’s console, newest at the bottom', 'data-logs': '' }, 'Loading…');
  const $meta = h('p', { class: 'muted small', 'data-logs-meta': '' });
  let auto = false;
  let text = '';
  const load = async () => {
    try {
      const r = await api('/api/one/logs?lines=200');
      const stick = $pre.scrollTop + $pre.clientHeight >= $pre.scrollHeight - 8;
      text = r.lines.map((l) => (l.stream === 'err' ? `! ${l.text}` : l.text)).join('\n');
      if ($pre.textContent !== text) $pre.textContent = text || '(nothing yet)';
      if (stick) $pre.scrollTop = $pre.scrollHeight;
      $meta.textContent = `${r.lines.length} lines · ${r.source === 'files' ? `from ${r.files.join(' and ')}` : 'from this run (kept in memory)'} · ${new Date(r.at).toLocaleTimeString()} · lines starting with ! are errors.`;
    } catch (err) {
      say($m, err.message, 'err');
    }
  };
  const $refresh = h('button', { type: 'button', name: 'logs-refresh', onclick: () => busy($refresh, load) }, 'Refresh');
  const $copy = h('button', { type: 'button', name: 'logs-copy', onclick: async () => {
    try {
      await navigator.clipboard.writeText(text);
      say($m, 'Copied the lines shown.', 'ok');
    } catch {
      say($m, 'Copy didn’t work here: select the lines and copy them.', 'err');
    }
  } }, 'Copy');
  const $card = h('section', { class: 'card logs-card', 'data-logs-card': '' },
    h('h2', {}, 'Logs'),
    h('p', { class: 'muted small' }, 'What Kriya’s server has been saying: the last 200 lines. Keys and passwords are hidden.'),
    h('div', { class: 'row' }, $refresh, $copy, toggle({ label: 'Auto-refresh', checked: false, name: 'logs-auto', onChange: (on) => ((auto = on), on && void load()) })),
    $pre,
    $meta,
    $m);
  void load();
  every($card, 3000, () => (auto ? load() : null));
  return live($card, load);
}

/** Wait for Kriya to go and come back (a new process), then load the page again. */
async function comeBack(before, $m) {
  const t0 = Date.now();
  while (Date.now() - t0 < 180_000) {
    await new Promise((r) => setTimeout(r, 1500));
    try {
      if (!(await nativeFetch('/healthz', { cache: 'no-store' })).ok) continue;
      const r = await nativeFetch('/api/one/restart', { credentials: 'same-origin', cache: 'no-store' });
      if (r.ok && (await r.json()).pid !== before) return location.reload();
    } catch {
      // still restarting
    }
  }
  say($m, 'Kriya has not come back yet. Check that the computer it runs on is on, then load this page again.', 'err');
}

export function restartCard() {
  const $m = msg();
  const express = modeOf() === 'express';
  const $btn = h('button', { type: 'button', class: express ? '' : 'primary', name: 'restart-kriya', 'data-act': 'restart-kriya', onclick: () => busy($btn, async () => {
    if (!(await confirm({ title: 'Restart Kriya?', message: 'Your assistant stops for a few seconds and starts again. Nothing is lost; open chats carry on.', ok: 'Restart' }))) return;
    try {
      const { pid } = await api('/api/one/restart');
      await api('/api/one/restart', {});
      say($m, 'Restarting… this page comes back by itself.', 'ok');
      await comeBack(pid, $m);
    } catch (err) {
      say($m, err.message, 'err');
    }
  }) }, 'Restart Kriya');
  return h('section', { class: `card restart-card${express ? ' quiet' : ''}`, 'data-restart': '' },
    h('h2', {}, 'Restart Kriya'),
    h('p', { class: 'muted small' }, express ? 'If something seems stuck, a restart often helps. It takes a few seconds.' : 'Stops the server and starts it again (in the container, or as the background service on this computer). Takes a few seconds; open chats carry on.'),
    h('div', { class: 'row' }, $btn),
    $m);
}
