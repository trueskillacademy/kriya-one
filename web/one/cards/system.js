// Kriya One settings → System (server/oneversion.ts): the version and "Check for updates", and the folders shared
// with the assistant. A container can't update itself or mount a folder: both cards give the exact kriya-one command
// to run on the machine Kriya One runs on (deploy/one/install.sh, installed as kriya-one). And "Coming later": what
// Kriya One doesn't do yet (the state's deferred list).
import { api } from '../core.js';
import { S } from '../state.js';
import { patch } from '../../kit/live.js';
import { busy, copyBtn, every, h, live, msg, restartNotice, say } from '../ui.js';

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
    if (!c.newer) return h('p', { class: 'msg ok', 'data-update': 'current', 'data-key': 'update-result' }, `Up to date: ${v.version} is the newest${c.latest && c.latest !== v.version ? ` (the registry has ${c.latest})` : ''}. Checked ${when(c.at)}.`);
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
  }) }, 'Check for updates');
  const $restart = h(
    'button',
    {
      type: 'button',
      name: 'restart-kriya',
      'data-act': 'restart-kriya',
      onclick: () => restartNotice($m, 'Restarting Kriya…'),
    },
    'Restart Kriya',
  );
  const $checkRow = h('div', { class: 'row' }, $check, $restart);
  function draw() {
    shown = JSON.stringify(v);
    const native = S?.runtime === 'native';
    patch($body, [
      h('dl', { class: 'kv small' },
        h('dt', {}, 'Version'), h('dd', { 'data-version': v.version }, h('b', {}, v.version)),
        native ? [h('dt', {}, 'Runtime'), h('dd', {}, 'Kriya Native')] : [h('dt', {}, 'Image'), h('dd', {}, h('code', {}, v.image))],
        // 0.4.14: how responsive the server is (its event loop, the last minute) and its background jobs (/healthz).
        v.health ? [h('dt', {}, 'Responsiveness'), h('dd', { 'data-key': 'resp', 'data-resp': v.health.degraded ? 'degraded' : 'ok' }, respLine(v.health))] : null),
      $checkRow,
      result(),
      native
        ? h('p', { class: 'muted small' }, 'Restart Kriya anytime to apply engine or runtime changes cleanly.')
        : [
            h('p', { class: 'small' }, 'Kriya One runs in a container, which can’t replace itself. To update, run this on the machine it runs on (the old version is kept: ', h('code', {}, 'kriya-one rollback'), ' goes back):'),
            cmdRow(v.command, 'update'),
            h('p', { class: 'muted small' }, 'Only check: ', h('code', {}, v.checkCommand), '. No kriya-one command yet? Install once more from ', h('a', { href: v.portal, target: '_blank', rel: 'noopener' }, v.portal.replace(/^https?:\/\//, '')), ': it adds it.'),
          ],
    ].flat());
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
  return live(h('div', { class: 'card' }, h('h2', {}, 'Version and updates'), $body, $m), refresh);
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
      h('p', { class: 'muted small' }, 'Folders on this machine the assistant sees under /shared (and ~/Kriya/shared at /shared itself).'),
      rows.length ? h('ul', { class: 'list shares' }, rows) : h('p', { class: 'small', 'data-share': 'none' }, 'No other folders are shared.'),
      h('p', { class: 'small' }, 'The container can’t mount a folder itself. To share one, run this on the machine Kriya One runs on (it restarts with the folder; your data stays). Add ', h('code', {}, ':ro'), ' for read-only:'),
      cmdRow(v.addShare, 'add-share'),
      h('p', { class: 'muted small' }, 'To stop sharing one: ', h('code', {}, v.removeShare), '. On Windows a path like C:\\Users\\me\\Documents works as it is.'),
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

/** Live backend console / logs viewer (GET /api/one/logs): scrubbed stdout & stderr with auto-refresh and copy. */
export function logsCard() {
  const $m = msg();
  const $meta = h('p', { class: 'muted small', 'data-logs-meta': '' }, 'Loading backend logs…');
  const $out = h('pre', { class: 'console-log', 'data-logs': 'out', 'aria-label': 'Backend stdout log' }, '');
  const $errWrap = h('div', { hidden: true, 'data-logs-err-wrap': '' });
  const $err = h('pre', { class: 'console-log console-err', 'data-logs': 'err', 'aria-label': 'Backend stderr log' }, '');
  $errWrap.append(h('p', { class: 'small muted', style: 'margin:8px 0 4px' }, 'Errors & warnings (stderr)'), $err);

  let auto = true;
  let lastText = '';
  let lastData = null;

  const combinedText = () => {
    if (!lastData) return '';
    const sections = [];
    if (lastData.lines?.length) sections.push(lastData.lines.join('\n'));
    if (lastData.errLines?.length) sections.push(`--- stderr ---\n${lastData.errLines.join('\n')}`);
    return sections.join('\n\n');
  };

  const draw = (d) => {
    lastData = d;
    const outText = d.lines?.length ? d.lines.join('\n') : '(no console output yet)';
    const errText = d.errLines?.length ? d.errLines.join('\n') : '';
    const sig = `${outText}\0${errText}\0${d.logPath ?? ''}`;
    const where = d.logPath ? d.logPath : 'in-memory server buffer';
    const stamp = d.updatedAt ? new Date(d.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
    $meta.textContent = `Source: ${where}${stamp ? ` · updated ${stamp}` : ''}`;
    if (sig === lastText) return;
    lastText = sig;
    const stickOut = $out.scrollTop + $out.clientHeight >= $out.scrollHeight - 24;
    $out.textContent = outText;
    if (stickOut) $out.scrollTop = $out.scrollHeight;
    $errWrap.hidden = !errText;
    if (errText) {
      const stickErr = $err.scrollTop + $err.clientHeight >= $err.scrollHeight - 24;
      $err.textContent = errText;
      if (stickErr) $err.scrollTop = $err.scrollHeight;
    }
  };

  const loadLogs = async () => {
    try {
      const d = await api('/api/one/logs?lines=200');
      draw(d);
    } catch (err) {
      say($m, err.message, 'err');
    }
  };

  const $refresh = h('button', { type: 'button', 'data-act': 'logs-refresh', onclick: () => busy($refresh, loadLogs) }, 'Refresh');
  const $copy = h('button', {
    type: 'button',
    class: 'small-btn',
    'data-act': 'logs-copy',
    onclick: async () => {
      try {
        await navigator.clipboard.writeText(combinedText() || '(no logs)');
        $copy.textContent = 'Copied';
      } catch {
        $copy.textContent = 'Select and copy';
      }
      setTimeout(() => ($copy.textContent = 'Copy'), 1500);
    },
  }, 'Copy');
  const $auto = h('input', { type: 'checkbox', name: 'logs-auto', checked: true, onchange: () => (auto = $auto.checked) });
  const $card = h(
    'div',
    { class: 'card', 'data-logs-card': '' },
    h('h2', {}, 'Backend console'),
    h('p', { class: 'muted small' }, 'Recent Kriya backend logs (sensitive tokens and setup codes are redacted automatically).'),
    h(
      'div',
      { class: 'row console-bar' },
      $refresh,
      $copy,
      h('label', { class: 'console-auto small' }, $auto, 'Auto-refresh'),
    ),
    $meta,
    $out,
    $errWrap,
    $m,
  );
  void loadLogs();
  every($card, 3000, () => (auto ? loadLogs() : null));
  return live($card, loadLogs);
}

export function deferredCard() {
  return h('div', { class: 'card' }, h('h2', {}, 'Not in Kriya One yet'), h('p', { class: 'muted small' }, 'These need the Kriya launchpad today, and come to Kriya One later:'), h('ul', { class: 'list' }, S.deferred.map((d) => h('li', { class: 'small' }, d))));
}
