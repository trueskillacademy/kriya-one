// Kriya One settings → System (server/oneversion.ts): the version and "Check for updates", and the folders shared
// with the assistant. A container can't update itself or mount a folder: both cards give the exact kriya-one command
// to run on the machine Kriya One runs on (deploy/one/install.sh, installed as kriya-one). SET2: in Express they are
// "Updates" and "Shared folders" in plain words, with the command behind "Copy instructions" for a technical person
// (the technical rows carry data-adv, the plain ones data-express). "Coming later" is gone (SMS codes: Login codes).
import { api } from '../core.js';
import { modeOf } from '../state.js';
import { patch } from '../../kit/live.js';
import { busy, copyBtn, h, live, msg, say } from '../ui.js';

// One unit with a key (web/kit/live.js): Copy copies the command it stands next to, so a changed command replaces both.
function cmdRow(text, name) {
  return h('div', { class: 'row cmdrow', 'data-cmd': name, 'data-key': `cmd-${name}`, 'data-unit': '' }, h('code', { class: 'cmd' }, text), copyBtn(text));
}

/** The server's lag in the last minute and what its jobs process does, in one line. */
function respLine(hz) {
  const l = hz.lag ?? {};
  const j = hz.jobs ?? {};
  const jobs = j.paused ? `background jobs paused (${j.paused})` : j.running?.length ? `background: ${j.running.map((n) => (n === 'files' ? 'file search' : n === 'memory' ? 'memory index' : n)).join(', ')}` : 'no background jobs running';
  return `${hz.degraded ? 'Slow' : 'Good'}: answers within ${Math.max(1, Math.round(l.p99Ms ?? 0))} ms (worst ${Math.round(l.maxMs ?? 0)} ms, last minute) · ${jobs}${hz.stateWrite === 'failing' ? ' · saving the state is failing: it is kept in memory and retried' : ''}`;
}

export function systemCard() {
  const $m = msg();
  const $body = h('div', {}, h('p', { class: 'muted small' }, 'Loading…'));
  let v = null;
  let shown = ''; // what is drawn now (JSON): the same again draws nothing
  const when = (iso) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

  function result() {
    const c = v.last;
    if (!c) return h('p', { class: 'muted small', 'data-update': 'unchecked', 'data-key': 'update-result' }, 'Not checked yet.');
    if (c.error) return h('p', { class: 'msg err', 'data-update': 'error', 'data-key': 'update-result' }, `Couldn’t check: ${c.error}`);
    if (!c.newer) return h('p', { class: 'msg ok', 'data-update': 'current', 'data-key': 'update-result' }, modeOf() === 'express' ? `Kriya is up to date. Checked ${when(c.at)}.` : `Up to date: ${v.version} is the newest${c.latest && c.latest !== v.version ? ` (the registry has ${c.latest})` : ''}. Checked ${when(c.at)}.`);
    return h('div', { 'data-update': 'newer', 'data-key': 'update-result' },
      h('p', { class: 'msg warn' }, h('b', {}, `Kriya One ${c.latest} is available`), ` (this one is ${v.version}). Checked ${when(c.at)}.`),
      c.changes.length ? h('pre', { class: 'changes small' }, c.changes.join('\n')) : null,
      c.notes ? h('p', { class: 'small' }, h('a', { href: c.notes, target: '_blank', rel: 'noopener' }, 'Release notes')) : null);
  }
  // Made once (the card is drawn in place, web/kit/live.js): the button, and the row it sits in.
  const $check = h('button', { type: 'button', name: 'check-updates', onclick: () => busy($check, async () => {
    say($m, 'Checking…');
    try {
      v = await api('/api/one/version/check', {});
      draw();
      const c = v.last;
      if (c?.error) say($m, `Couldn’t check: ${c.error}`, 'err');
      else if (c?.newer) say($m, `Kriya One ${c.latest} is available.`, 'warn');
      else say($m, 'Up to date.', 'ok');
    } catch (err) {
      say($m, err.message, 'err');
    }
  }) }, modeOf() === 'express' ? 'Check now' : 'Check for updates');
  const $checkRow = h('div', { class: 'row' }, $check);
  function draw() {
    shown = JSON.stringify(v);
    patch($body, [
      h('dl', { class: 'kv small' },
        h('dt', {}, 'Version'), h('dd', { 'data-version': v.version }, h('b', {}, v.version)),
        h('dt', { 'data-adv': '' }, 'Image'), h('dd', { 'data-adv': '' }, h('code', {}, v.image)),
        // 0.4.14: how responsive the server is (its event loop, the last minute) and its background jobs (/healthz).
        v.health ? [h('dt', { 'data-adv': '' }, 'Responsiveness'), h('dd', { 'data-key': 'resp', 'data-resp': v.health.degraded ? 'degraded' : 'ok', 'data-adv': '' }, respLine(v.health))] : null),
      $checkRow,
      result(),
      h('p', { class: 'small', 'data-express': '', 'data-key': 'update-plain' }, 'Updates are installed on the computer Kriya runs on. Ask your technical person to do it, or copy the instructions for them: ', copyBtn(`Update Kriya One: run this on the computer it runs on\n${v.command}`, 'Copy instructions')),
      h('p', { class: 'small', 'data-adv': '' }, 'Kriya One runs in a container, which can’t replace itself. To update, run this on the machine it runs on (the old version is kept: ', h('code', {}, 'kriya-one rollback'), ' goes back):'),
      h('div', { 'data-adv': '', 'data-key': 'update-cmd' }, cmdRow(v.command, 'update')),
      h('p', { class: 'muted small', 'data-adv': '' }, 'Only check: ', h('code', {}, v.checkCommand), '. No kriya-one command yet? Install once more from ', h('a', { href: v.portal, target: '_blank', rel: 'noopener' }, v.portal.replace(/^https?:\/\//, '')), ': it adds it.'),
    ]);
  }
  // At first, and when the page asks for a repaint: the version again, drawn only if something changed.
  const refresh = async () => {
    try {
      const r = await api('/api/one/version');
      r.health = await fetch('/healthz', { cache: 'no-store' }).then((x) => x.json(), () => null);
      if (JSON.stringify(r) === shown) return;
      v = r;
      draw();
    } catch (err) {
      if (!v) patch($body, [h('p', { class: 'msg err' }, err.message)]);
    }
  };
  refresh();
  return live(h('div', { class: 'card' }, h('h2', {}, modeOf() === 'express' ? 'Updates' : 'Version and updates'), $body, $m), refresh);
}

export function sharesCard() {
  const $body = h('div', {}, h('p', { class: 'muted small' }, 'Loading…'));
  let shown = '';
  // In place (web/kit/live.js), and only when the folders changed.
  const draw = (v) => {
    const rows = v.shares.map((s) => h('li', { 'data-key': s.name, 'data-share': s.name },
      h('code', {}, s.path), ' ', h('span', { class: `pill ${s.mode}` }, s.mode === 'ro' ? 'read-only' : 'read & write'),
      s.host ? h('span', { class: 'muted small' }, ` ← ${s.host}`) : null));
    patch($body, [
      h('p', { class: 'muted small', 'data-adv': '' }, 'Folders on this machine the assistant sees under /shared (and ~/Kriya/shared at /shared itself).'),
      h('p', { class: 'muted small', 'data-express': '' }, 'Folders on this computer your assistant can open: read-only, or it can also edit them.'),
      rows.length ? h('ul', { class: 'list shares' }, rows) : h('p', { class: 'small', 'data-share': 'none' }, 'No other folders are shared.'),
      h('p', { class: 'small', 'data-express': '', 'data-key': 'share-plain' }, 'To add a folder, ask your technical person, or copy the instructions for them: ', copyBtn(`Share a folder with Kriya One: run this on the computer it runs on (add :ro for read-only)\n${v.addShare}`, 'Copy instructions')),
      h('p', { class: 'small', 'data-adv': '' }, 'The container can’t mount a folder itself. To share one, run this on the machine Kriya One runs on (it restarts with the folder; your data stays). Add ', h('code', {}, ':ro'), ' for read-only:'),
      h('div', { 'data-adv': '', 'data-key': 'share-cmd' }, cmdRow(v.addShare, 'add-share')),
      h('p', { class: 'muted small', 'data-adv': '' }, 'To stop sharing one: ', h('code', {}, v.removeShare), '. On Windows a path like C:\\Users\\me\\Documents works as it is.'),
    ]);
  };
  const refresh = async () => {
    try {
      const v = await api('/api/one/version');
      const now = JSON.stringify([v.shares, v.addShare, v.removeShare]);
      if (now === shown) return;
      shown = now;
      draw(v);
    } catch (err) {
      if (!shown) patch($body, [h('p', { class: 'msg err' }, err.message)]);
    }
  };
  refresh();
  return live(h('div', { class: 'card' }, h('h2', {}, 'Shared folders'), $body), refresh);
}
