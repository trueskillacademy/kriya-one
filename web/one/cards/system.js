// Kriya One settings → System: the version and updates, the folders shared with the assistant, and a backup.
// Native-only (Workstream 4): Kriya runs on this computer, so it updates itself (W3 U1/U2: POST /api/one/update/check
// and /apply, server/nativeupdater.ts: the release is downloaded, its SHA-256 checked, swapped in atomically, and
// rolled back by itself if the new version doesn't start), shares folders itself (W3 C2: /api/one/shares,
// server/oneshares.ts) and exports a backup of its settings, skills and memory (W3 O5: /api/one/backup/*,
// server/onebackup.ts). Run from a source checkout (no Kriya Native install), it says so: there it updates with git.
// SET2: in Express they are "Updates" and "Shared folders" in plain words (data-express); the technical rows carry
// data-adv.
// NAT-UPG3: in the Kriya One app (macOS, Windows: window.kriyaDesktop.update), the whole app updates through the
// one-line installer inside it (desktop/updater.mjs): "Kriya One <new> is available · What's new · Update", then
// downloading (with progress) → verifying → waiting for a reply → installing → restarting, and the outcome (up to date,
// failed, rolled back). The app's window relaunches onto the new version by itself.
import { confirm } from '../../kit/kit.js';
import { api } from '../core.js';
import { modeOf, S } from '../state.js';
import { patch } from '../../kit/live.js';
import { busy, h, live, msg, say } from '../ui.js';

/** The server's lag in the last minute and what its jobs process does, in one line. */
function respLine(hz) {
  const l = hz.lag ?? {};
  const j = hz.jobs ?? {};
  const jobs = j.paused ? `background jobs paused (${j.paused})` : j.running?.length ? `background: ${j.running.map((n) => (n === 'files' ? 'file search' : n === 'memory' ? 'memory index' : n)).join(', ')}` : 'no background jobs running';
  return `${hz.degraded ? 'Slow' : 'Good'}: answers within ${Math.max(1, Math.round(l.p99Ms ?? 0))} ms (worst ${Math.round(l.maxMs ?? 0)} ms, last minute) · ${jobs}${hz.stateWrite === 'failing' ? ' · saving the state is failing: it is kept in memory and retried' : ''}`;
}

const when = (iso) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

/** After an update or a rollback: wait for Kriya to answer again, then load the page again. */
async function comeBack($m) {
  const t0 = Date.now();
  await new Promise((r) => setTimeout(r, 2000));
  while (Date.now() - t0 < 180_000) {
    try {
      if ((await fetch('/healthz', { cache: 'no-store' })).ok) return location.reload();
    } catch {
      // still restarting
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  say($m, 'Kriya has not come back yet. Check that the computer it runs on is on, then load this page again.', 'err');
}

/** NAT-UPDBACKUP1: after "Roll back": wait until Kriya answers as that version (it first lets a reply finish), then reload. */
async function comeBackAs($m, version) {
  const t0 = Date.now();
  while (Date.now() - t0 < 600_000) {
    await new Promise((r) => setTimeout(r, 1500));
    try {
      const hz = await (await fetch('/healthz', { cache: 'no-store' })).json();
      if (hz?.version === version) return location.reload();
    } catch {
      // restarting
    }
  }
  say($m, `Kriya has not come back as ${version} yet. Its log of the rollback: logs/rollback.log in its folder.`, 'err');
}

/** NAT-LNX3 F3: how Kriya One updates on Linux (no in-place update there). */
const PACKAGE_HOW_START = 'On Linux, Kriya One updates with its package: install the new .deb, or download the new AppImage, from ';
const PACKAGE_HOW_END = '. Your chats, settings and files stay.';
const PACKAGE_HOW = `${PACKAGE_HOW_START}the download page${PACKAGE_HOW_END}`;
/** The install.sh one-liner for this instance (its --name when it isn't the default "assistant"). */
const installShLine = (portal, instance) => `curl -fsSL ${(portal || 'https://getkriya.in').replace(/\/+$/, '')}/install.sh | sh${instance && instance !== 'assistant' ? ` -s -- --name ${instance}` : ''}`;

const APP_STEPS = { waiting: 'Waiting for the reply to finish', downloading: 'Downloading', verifying: 'Checking the download', installing: 'Installing', restarting: 'Restarting' };
const APP_BUSY = Object.keys(APP_STEPS);

// NAT-LINUXUPD1: "Update now" on Linux (an install.sh install): the installer's steps (server/linuxupdate.mjs).
const JOB_STEPS = {
  start: 'Starting', check: 'Reading the release', download: 'Downloading', verify: 'Checking the download', prepare: 'Getting it ready',
  turn: 'Waiting for the reply to finish', backup: 'Saving a light backup of your data', restart: 'Restarting', health: 'Checking that it answers', rollback: 'Going back to the version you had',
};
/** The update that runs now, or how the last one ended (nothing for one that ended well over a day ago). */
function jobRow(job, away) {
  if (!job) return null;
  if (job.state === 'running') {
    const step = away ? 'Restarting' : (JOB_STEPS[job.phase] ?? job.text);
    const pct = !away && job.phase === 'download' && job.total > 0 ? Math.min(100, Math.round((100 * job.done) / job.total)) : null;
    const mb = (n) => (n / 1e6).toFixed(1);
    return h('div', { 'data-key': 'update-job', 'data-update-job': 'running', 'data-phase': away ? 'restart' : job.phase, role: 'status', 'aria-live': 'polite' },
      h('p', { class: 'msg' }, h('b', {}, `Updating to Kriya One ${job.to}`), ` · ${step}${pct != null ? ` · ${mb(job.done)} of ${mb(job.total)} MB` : ''}`),
      h('progress', { class: 'dl app-update-bar', max: 100, ...(pct != null ? { value: pct } : {}), 'aria-label': step }),
      h('p', { class: 'muted small' }, 'You can close this page: the update goes on by itself. If the new version doesn’t start, the one you have now comes back.'));
  }
  const at = job.endedAt ? ` (${when(job.endedAt)})` : '';
  if (job.state === 'done') return Date.now() - Date.parse(job.endedAt) > 86_400_000 ? null : h('p', { class: 'msg ok', 'data-key': 'update-job', 'data-update-job': 'done' }, h('b', {}, `Updated to Kriya One ${job.to}`), ` from ${job.from}${at}. Your chats, settings and files are as they were.`);
  if (job.state === 'rolled_back') return h('div', { 'data-key': 'update-job', 'data-update-job': 'rolled_back' }, h('p', { class: 'msg warn' }, h('b', {}, `Kriya One ${job.to} didn’t start, so ${job.from} is back`), `${at}. Your data is as it was before the update.`), h('details', { class: 'small' }, h('summary', {}, 'Details'), h('p', { class: 'small' }, job.reason), h('p', { class: 'small muted' }, `Log: ${job.log}`)));
  return h('div', { 'data-key': 'update-job', 'data-update-job': 'failed' }, h('p', { class: 'msg err' }, h('b', {}, `The update to Kriya One ${job.to} didn’t finish`), `${at}: ${job.reason}`), h('p', { class: 'small muted' }, `Log: ${job.log}`));
}

/** The Kriya One app's own update (window.kriyaDesktop.update): the status, What's new, Update, Check for updates. */
function appUpdate(bridge, $m) {
  let st = null;
  let timer = null;
  const $body = h('div', { 'data-key': 'app-update' });
  const $check = h('button', { type: 'button', name: 'check-updates', onclick: () => busy($check, async () => {
    say($m, 'Checking…');
    st = await bridge.check();
    draw();
    say($m, st.state === 'available' ? `Kriya One ${st.latest} is available.` : st.state === 'error' ? st.text : 'Up to date.', st.state === 'error' ? 'err' : st.state === 'available' ? 'warn' : 'ok');
  }) }, 'Check for updates');
  const $update = h('button', { type: 'button', class: 'primary', name: 'apply-update', onclick: () => busy($update, async () => {
    if (!(await confirm({ title: `Update to Kriya One ${st.latest}?`, message: 'Kriya One downloads the new version, checks it, waits for a reply in progress to finish, then restarts with it. If the new version doesn’t start, the one you have now comes back by itself. Your chats, settings and sign-ins stay.', ok: 'Update' }))) return;
    const r = await bridge.install();
    st = r.status;
    draw();
    if (!r.ok) say($m, 'The update could not start. Check for updates, then try again.', 'err');
  }) }, 'Update');
  const poll = async () => {
    try {
      const next = await bridge.status();
      if (JSON.stringify(next) !== JSON.stringify(st)) (st = next), draw();
    } catch {}
    clearTimeout(timer);
    timer = setTimeout(poll, APP_BUSY.includes(st?.state) ? 1000 : 30_000);
  };
  function draw() {
    const s = st ?? { state: 'idle', text: 'Not checked yet.' };
    const checked = s.checkedAt ? ` Checked ${when(s.checkedAt)}.` : '';
    let row;
    if (s.state === 'available') {
      row = h('div', { 'data-update': 'newer' },
        h('p', { class: 'msg warn' }, h('b', {}, `Kriya One ${s.latest} is available`), ` (this one is ${s.current}).${checked}`),
        s.changes?.length || s.notesUrl
          ? h('details', { class: 'small', 'data-key': 'whats-new' }, h('summary', {}, 'What’s new'),
            s.changes?.length ? h('ul', {}, ...s.changes.map((c) => h('li', {}, c))) : null,
            s.notesUrl ? h('p', {}, h('a', { href: s.notesUrl, target: '_blank', rel: 'noopener' }, 'Release notes')) : null)
          : null,
        h('div', { class: 'row' }, $update));
    } else if (APP_BUSY.includes(s.state)) {
      const pct = s.state === 'downloading' && s.pct != null ? s.pct : null;
      const mb = (n) => (n / 1e6).toFixed(1);
      row = h('div', { 'data-update': s.state, role: 'status', 'aria-live': 'polite' },
        h('p', { class: 'msg' }, h('b', {}, s.latest ? `Updating to Kriya One ${s.latest}` : 'Updating Kriya One'), ` · ${APP_STEPS[s.state]}${pct != null ? ` · ${mb(s.done)} of ${mb(s.total)} MB` : ''}`),
        h('progress', { class: 'dl app-update-bar', max: 100, ...(pct != null ? { value: pct } : {}), 'aria-label': APP_STEPS[s.state] }),
        h('p', { class: 'muted small' }, s.text),
        h('p', { class: 'muted small' }, s.state === 'waiting' ? 'Kriya One never updates in the middle of a reply.' : 'You can keep using Kriya One; it restarts by itself at the end.'));
    } else if (s.state === 'failed') {
      row = h('p', { class: 'msg err', 'data-update': 'failed' }, h('b', {}, 'The update didn’t install. '), s.text, ' Nothing was changed.');
    } else if (s.state === 'rolled-back') {
      row = h('p', { class: 'msg warn', 'data-update': 'rolled-back' }, h('b', {}, 'Rolled back. '), s.text);
    } else if (s.state === 'error') {
      row = h('p', { class: 'msg err', 'data-update': 'error' }, s.text);
    } else if (s.state === 'up-to-date') {
      row = h('p', { class: 'msg ok', 'data-update': 'current' }, `${s.text}.${checked}`);
    } else {
      row = h('p', { class: 'muted small', 'data-update': s.state }, s.text);
    }
    // NAT-LNX3 F3: an app that can't update itself (Linux: the .deb or AppImage does) shows no Check for updates.
    const unsupported = s.state === 'unsupported';
    patch($body, [
      APP_BUSY.includes(s.state) || unsupported ? null : h('div', { class: 'row' }, $check),
      unsupported ? null : row,
      h('p', { class: 'muted small', 'data-key': 'update-how', 'data-update-how': unsupported ? 'package' : 'app' }, unsupported ? PACKAGE_HOW : 'Kriya One checks for updates when it starts and once a day. An update is downloaded over HTTPS from Kriya’s release, checked against the release’s SHA-256 checksums, and the version you have is kept until the new one answers.'),
    ]);
    if (st) dispatchEvent(new CustomEvent('kriya:update-status', { detail: st }));
  }
  draw();
  poll();
  addEventListener('focus', poll);
  return $body;
}

export function systemCard() {
  const $m = msg();
  const $body = h('div', {}, h('p', { class: 'muted small' }, 'Loading…'));
  const express = modeOf() === 'express';
  let v = null;
  let up = null; // GET /api/one/update/status (Kriya Native)
  let shown = ''; // what is drawn now (JSON): the same again draws nothing
  const native = () => v?.selfUpdateSupported === true;
  // Kriya Native that updates with its package (Linux): Check for updates says what is new, never Update now.
  const packaged = () => v?.runtime === 'native' && !native();
  // NAT-LINUXUPD1: Linux, installed with the one-line installer, and able to update itself with one click.
  const oneClick = () => packaged() && up?.oneClick?.ok === true;
  const jobRuns = () => up?.job?.state === 'running';
  let away = false; // Kriya doesn't answer: it restarts
  let following = false;
  /** Follow the update until it ended. Kriya restarted meanwhile: the page is loaded again (and shows the result). */
  async function follow() {
    if (following) return;
    following = true;
    const id = up?.job?.id;
    let restarted = false;
    try {
      while (jobRuns()) {
        await new Promise((r) => setTimeout(r, 1000));
        if (!$body.isConnected) return;
        try {
          const u = await api('/api/one/update/status');
          restarted ||= away || u.current !== up.current;
          away = false;
          up = u;
        } catch (err) {
          if (err.status === 401) return location.reload();
          away = true;
        }
        draw();
      }
      if (restarted || up?.job?.state !== 'failed') return location.reload();
      if (up?.job?.id === id) say($m, 'The update didn’t finish. Kriya runs as before.', 'err');
    } finally {
      following = false;
    }
  }
  const appBridge = typeof window.kriyaDesktop?.update?.status === 'function' ? window.kriyaDesktop.update : null;
  const $app = appBridge ? appUpdate(appBridge, $m) : null;

  const $apply = h('button', { type: 'button', class: 'primary', name: 'apply-update', onclick: () => busy($apply, async () => {
    const latest = (native() ? up?.lastCheck : v?.last)?.latest ?? '';
    if (oneClick()) {
      if (!(await confirm({ title: `Update to Kriya One ${latest}?`, message: 'Kriya downloads the new version, checks it, saves a light backup of your data, waits for a reply in progress to finish, then restarts (about a minute). If the new version doesn’t start, the one you have now comes back by itself. Your chats, settings and sign-ins stay.', ok: 'Update' }))) return;
      try {
        const r = await api('/api/one/update/apply', {});
        if (r.upToDate) return say($m, 'Already up to date.', 'ok');
        say($m, '');
      } catch (err) {
        if (err.status !== 409) return say($m, err.message, 'err');
        say($m, err.message, 'warn'); // another page started it, or it can't be done here: the row below says which
      }
      up = await api('/api/one/update/status').catch(() => up);
      draw();
      void follow();
      return;
    }
    if (!(await confirm({ title: `Update to Kriya One ${latest}?`, message: 'Kriya downloads the new version, checks it, and restarts with it (a few seconds). If it doesn’t start, the version you have now comes back by itself.', ok: 'Update' }))) return;
    say($m, 'Downloading and checking the update…');
    try {
      const r = await api('/api/one/update/apply', {});
      if (r.upToDate) return say($m, 'Already up to date.', 'ok');
      say($m, 'Updated: Kriya is restarting with the new version. This page comes back by itself.', 'ok');
      await comeBack($m);
    } catch (err) {
      say($m, err.message, 'err');
    }
  }) }, 'Update now');
  const $applyRow = h('div', { class: 'row', 'data-key': 'apply-row' }, $apply);
  const $rollback = h('button', { type: 'button', name: 'rollback-update', onclick: () => busy($rollback, async () => {
    if (!(await confirm({ title: 'Go back to the previous version?', message: 'Kriya restarts with the version it had before the last update.', ok: 'Go back' }))) return;
    try {
      await api('/api/one/update/rollback', {});
      say($m, 'Going back: Kriya is restarting.', 'ok');
      await comeBack($m);
    } catch (err) {
      say($m, err.message, 'err');
    }
  }) }, 'Go back to the previous version');

  // NAT-UPDBACKUP1: every native install (Linux too, the Mac and Windows apps): back to the version before the last
  // update, its app AND the light backup of the data taken just before it (server/nativeupdater.ts rollback-previous).
  const $rollbackPrev = h('button', { type: 'button', name: 'rollback-previous', onclick: () => busy($rollbackPrev, async () => {
    const prev = up?.previous;
    if (!prev) return;
    const ok = await confirm({
      title: `Roll back to Kriya One ${prev.version}?`,
      message: `Kriya goes back to ${prev.version}, and your memory, skills, settings, automations, approvals and chats go back to how they were just before the update (${when(prev.at)}). What changed since is set aside in the backup folder, not deleted. Canvases, workspaces and files are not touched. Kriya restarts when no reply is running.`,
      ok: 'Roll back',
    });
    if (!ok) return;
    try {
      const r = await api('/api/one/update/rollback-previous', {});
      say($m, `Rolling back to ${r.version ?? prev.version}: Kriya restarts when no reply is running. This page comes back by itself.`, 'ok');
      await comeBackAs($m, r.version ?? prev.version);
    } catch (err) {
      say($m, err.message, 'err');
    }
  }) }, 'Roll back');

  function result() {
    // Kriya Native: the updater's last check (server/nativeupdater.ts); a source checkout: the version check's.
    const c = native() ? up?.lastCheck : v.last;
    if (!c) return h('p', { class: 'muted small', 'data-update': 'unchecked', 'data-key': 'update-result' }, 'Not checked yet.');
    if (c.error) return h('p', { class: 'msg err', 'data-update': 'error', 'data-key': 'update-result' }, `Couldn’t check: ${c.error}`);
    const newer = native() ? c.available : c.newer;
    const at = c.checkedAt ?? c.at;
    if (!newer) return h('p', { class: 'msg ok', 'data-update': 'current', 'data-key': 'update-result' }, express ? `Kriya is up to date. Checked ${when(at)}.` : `Up to date: ${v.version} is the newest${c.latest && c.latest !== v.version ? ` (the release channel has ${c.latest})` : ''}. Checked ${when(at)}.`);
    const notes = c.notesUrl ?? c.notes;
    return h('div', { 'data-update': 'newer', 'data-key': 'update-result' },
      h('p', { class: 'msg warn' }, h('b', {}, `Kriya One ${c.latest} is available`), ` (this one is ${v.version}). Checked ${when(at)}.`),
      c.changes?.length ? h('pre', { class: 'changes small' }, c.changes.join('\n')) : null,
      notes && /^https?:/.test(notes) ? h('p', { class: 'small' }, h('a', { href: notes, target: '_blank', rel: 'noopener' }, 'Release notes')) : null,
      native() || (oneClick() && !jobRuns()) ? $applyRow : null);
  }

  // Made once (the card is drawn in place, web/kit/live.js): the button, and the row it sits in.
  const $check = h('button', { type: 'button', name: 'check-updates', onclick: () => busy($check, async () => {
    say($m, 'Checking…');
    try {
      if (native()) {
        await api('/api/one/update/check', {});
        up = await api('/api/one/update/status');
      } else {
        v = { ...(await api('/api/one/version/check', {})), health: v?.health };
      }
      draw();
      const c = native() ? up.lastCheck : v.last;
      if (c?.error) say($m, `Couldn’t check: ${c.error}`, 'err');
      else if (native() ? c?.available : c?.newer) say($m, `Kriya One ${c.latest} is available.`, 'warn');
      else say($m, 'Up to date.', 'ok');
    } catch (err) {
      say($m, err.message, 'err');
    }
  }) }, express ? 'Check now' : 'Check for updates');
  const $checkRow = h('div', { class: 'row' }, $check);

  function draw() {
    shown = JSON.stringify([v, up]);
    const pending = up?.pending;
    patch($body, [
      h('dl', { class: 'kv small' },
        h('dt', {}, 'Version'), h('dd', { 'data-version': v.version }, h('b', {}, v.version)),
        h('dt', { 'data-adv': '' }, 'Runs'), h('dd', { 'data-adv': '', 'data-runtime': v.runtime === 'native' ? 'native' : 'source' }, v.runtime === 'native' ? `On this computer (${v.platform})` : 'From a source checkout'),
        // 0.4.14: how responsive the server is (its event loop, the last minute) and its background jobs (/healthz).
        v.health ? [h('dt', { 'data-adv': '' }, 'Responsiveness'), h('dd', { 'data-key': 'resp', 'data-resp': v.health.degraded ? 'degraded' : 'ok', 'data-adv': '' }, respLine(v.health))] : null,
        // NAT-BROWSER1: the assistant's web browser (/healthz browser): an installed Chrome / Edge / Brave / Chromium, or Kriya's own.
        v.health?.browser ? [h('dt', {}, 'Web browser'), h('dd', { 'data-key': 'browser', 'data-browser-state': v.health.browser.state }, v.health.browser.state === 'ready' ? v.health.browser.label : v.health.browser.state === 'installing' ? 'Installing Kriya’s own Chromium…' : 'Not installed (see Setup to retry)')] : null,
        // NAT-TOOLS1 / NAT-TOOLS2: programming tools summary with link to Settings → System → Programming tools.
        S?.progTools?.tools ? [h('dt', {}, 'Programming tools'), h('dd', { 'data-key': 'prog-tools-row' }, S.progTools.tools.map((t) => (t.state === 'ready' ? `${t.name}${t.version ? ` ${t.version}` : ''}` : t.state === 'installing' ? `${t.name} (installing…)` : `${t.name} (not installed)`)).join(' · '), ' · ', h('a', { href: '#settings/system/tools' }, 'Manage'))] : null),
      $app ?? (jobRuns() ? null : $checkRow),
      $app ? null : jobRow(up?.job, away),
      $app || jobRuns() ? null : result(),
      $app ? null : native()
        ? h('p', { class: 'muted small', 'data-key': 'update-how' }, express ? 'Kriya updates itself on this computer. Your chats, settings and files stay.' : 'Updates come from the Kriya One release channel: the download is checked (SHA-256) before it is swapped in, and the previous version is kept, so a failed start goes back by itself.')
        : oneClick()
          ? h('p', { class: 'muted small', 'data-key': 'update-how', 'data-update-how': 'one-click' }, 'Kriya updates itself on this computer: the download is checked first, a light backup of your data is saved, and the version you have is kept until the new one answers. Your chats, settings and files stay.')
        : packaged() && up?.installer === 'install.sh' && up?.oneClick?.code !== 'package'
          ? // 0.5.7: installed with the one-liner (install.sh): running it again is how it updates, not a .deb/AppImage.
            h('p', { class: 'muted small', 'data-key': 'update-how', 'data-update-how': 'install-sh' }, up?.oneClick?.reason ? `No “Update now” here: ${up.oneClick.reason} ` : '', 'This Kriya One was installed with the one-line installer: to update it, run it again in a terminal: ', h('code', {}, installShLine(v.portal, up.instance)), '. It takes a light backup of your data first; your chats, settings and files stay.')
          : packaged()
          ? h('p', { class: 'muted small', 'data-key': 'update-how', 'data-update-how': 'package' }, PACKAGE_HOW_START, h('a', { href: v.portal, target: '_blank', rel: 'noopener' }, 'the download page'), PACKAGE_HOW_END)
          : h('p', { class: 'muted small', 'data-key': 'update-how' }, 'This Kriya runs from a source checkout: update it with ', h('code', {}, 'git pull'), ', then Restart Kriya. An installed Kriya One updates itself here.'),
      up?.previous && !jobRuns()
        ? h('div', { class: 'row', 'data-key': 'rollback-previous-row', 'data-previous': up.previous.version },
          Object.assign($rollbackPrev, { textContent: `Roll back to ${up.previous.version}` }),
          h('span', { class: 'muted small' }, `With your data as it was before the update (${when(up.previous.at)}).`))
        : !$app && native() && pending?.prevDir && !express ? h('div', { class: 'row', 'data-key': 'rollback-row', 'data-adv': '' }, $rollback, h('span', { class: 'muted small' }, `Previous: ${pending.fromVersion}`)) : null,
    ]);
  }
  // At first, and when the page asks for a repaint: the version again, drawn only if something changed.
  const refresh = async () => {
    try {
      const r = await api('/api/one/version');
      r.health = await fetch('/healthz', { cache: 'no-store' }).then((x) => x.json(), () => null);
      const u = r.selfUpdateSupported || r.runtime === 'native' ? await api('/api/one/update/status').catch(() => null) : null;
      if (JSON.stringify([r, u]) === shown) return;
      v = r;
      up = u;
      draw();
      if (jobRuns() && !$app) void follow();
    } catch (err) {
      if (!v) patch($body, [h('p', { class: 'msg err' }, err.message)]);
    }
  };
  refresh();
  return live(h('div', { class: 'card', 'data-system': '' }, h('h2', {}, express ? 'Updates' : 'Version and updates'), $body, $m), refresh);
}

export function sharesCard() {
  const $m = msg();
  const $body = h('div', {}, h('p', { class: 'muted small' }, 'Loading…'));
  let shown = '';
  const $path = h('input', { type: 'text', name: 'share-path', placeholder: 'A folder on this computer, e.g. /Users/me/Documents or C:\\Users\\me\\Documents', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Folder to share' });
  const $name = h('input', { type: 'text', name: 'share-name', placeholder: 'Name (optional)', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Name for the folder' });
  const $ro = h('input', { type: 'checkbox', name: 'share-ro' });
  const $pickRo = h('input', { type: 'checkbox', name: 'share-pick-ro' });

  const sharePath = async (p, name = '', ro = false) => {
    const r = await api('/api/one/shares', { path: p, ...(name ? { name } : {}), mode: ro ? 'ro' : 'rw' });
    say($m, `Shared “${r.share?.name ?? p}”. The assistant can open it now.`, 'ok');
    shown = '';
    await refresh();
  };

  const $add = h('button', { type: 'button', name: 'share-add', onclick: () => busy($add, async () => {
    const p = $path.value.trim();
    if (!p) return say($m, 'Type the folder’s full path first.', 'err');
    try {
      await sharePath(p, $name.value.trim(), $ro.checked);
      $path.value = '';
      $name.value = '';
      $ro.checked = false;
    } catch (err) {
      say($m, err.message, 'err');
    }
  }) }, 'Share folder');

  const $manual = h('details', { class: 'share-manual', 'data-share-manual': '' },
    h('summary', { class: 'small muted' }, 'Or enter a folder path manually'),
    h('div', { class: 'share-manual-body' },
      h('div', { class: 'row' }, $path),
      h('div', { class: 'row' }, $name, h('label', { class: 'small' }, $ro, ' Read-only'), $add)));

  const $pick = h('button', { type: 'button', class: 'primary', name: 'share-pick', 'data-act': 'share-pick', onclick: () => busy($pick, async () => {
    try {
      let picked = null;
      if (typeof window.kriyaDesktop?.pickFolder === 'function') {
        const res = await window.kriyaDesktop.pickFolder();
        if (typeof res === 'string' && res.trim()) picked = res.trim();
        else if (res && res.ok === false) throw new Error(res.error ? `Could not open the folder picker (${res.error}) — type the folder path below.` : 'Could not open the folder picker — type the folder path below.');
        else if (res && !res.cancelled && typeof res.path === 'string' && res.path.trim()) picked = res.path.trim();
        else return;
      } else {
        const res = await api('/api/one/pick-folder', {});
        if (res?.cancelled || !res?.path) return;
        picked = String(res.path).trim();
      }
      if (!picked) return;
      await sharePath(picked, '', $pickRo.checked);
      $pickRo.checked = false;
    } catch (err) {
      $manual.open = true;
      $path.focus();
      say($m, err.message || 'Could not open the folder picker — type the folder path below.', 'err');
    }
  }) }, 'Choose folder…');

  const $form = h('div', { class: 'share-add', 'data-share-form': '' },
    h('div', { class: 'row' }, $pick, h('label', { class: 'small' }, $pickRo, ' Read-only')),
    $manual);

  const remove = (s, $btn) => busy($btn, async () => {
    if (!(await confirm({ title: `Stop sharing “${s.name}”?`, message: 'The folder and its files stay on this computer; the assistant just can’t open it any more.', ok: 'Stop sharing' }))) return;
    try {
      await api(`/api/one/shares/${encodeURIComponent(s.name)}`, undefined, 'DELETE');
      say($m, `Stopped sharing “${s.name}”.`, 'ok');
      shown = '';
      await refresh();
    } catch (err) {
      say($m, err.message, 'err');
    }
  });

  // In place (web/kit/live.js), and only when the folders changed.
  const draw = (v) => {
    const rows = v.shares.map((s) => {
      const $rm = v.editable ? h('button', { type: 'button', class: 'small-btn', name: 'share-remove', 'data-share-remove': s.name }, 'Stop sharing') : null;
      if ($rm) $rm.onclick = () => remove(s, $rm);
      return h('li', { 'data-key': s.name, 'data-share': s.name },
        h('b', {}, s.name), ' ', h('code', {}, s.host || s.path), ' ', h('span', { class: `pill ${s.mode}` }, s.mode === 'ro' ? 'read-only' : 'read & write'), ' ', $rm);
    });
    patch($body, [
      h('p', { class: 'muted small' }, 'Folders on this computer your assistant can open: read-only, or it can also edit them. The shared folder in your Kriya data folder is always there.'),
      rows.length ? h('ul', { class: 'list shares' }, rows) : h('p', { class: 'small', 'data-share': 'none' }, 'No other folders are shared.'),
      v.editable ? $form : h('p', { class: 'muted small', 'data-share': 'source' }, 'This Kriya runs from a source checkout: its folders come from UPA_FILE_ROOTS when it starts.'),
    ]);
  };
  const refresh = async () => {
    try {
      const v = await api('/api/one/shares');
      const now = JSON.stringify([v.shares, v.editable]);
      if (now === shown) return;
      shown = now;
      draw(v);
    } catch (err) {
      if (!shown) patch($body, [h('p', { class: 'msg err' }, err.message)]);
    }
  };
  refresh();
  return live(h('div', { class: 'card', 'data-shares': '' }, h('h2', {}, 'Shared folders'), $body, $m), refresh);
}

/** W3 O5: a backup of the settings, skills, memory and instructions (never passwords, keys or sign-ins). */
export function backupCard() {
  const $m = msg();
  const $export = h('button', { type: 'button', class: 'primary', name: 'backup-export', onclick: () => busy($export, async () => {
    try {
      const bundle = await api('/api/one/backup/export');
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const a = h('a', { href: URL.createObjectURL(blob), download: `kriya-backup-${new Date().toISOString().slice(0, 10)}.json` });
      document.body.append(a);
      a.click();
      setTimeout(() => (URL.revokeObjectURL(a.href), a.remove()), 1000);
      say($m, `Saved a backup (${bundle.entries?.length ?? 0} files).`, 'ok');
    } catch (err) {
      say($m, err.message, 'err');
    }
  }) }, 'Download a backup');
  const $file = h('input', { type: 'file', accept: 'application/json,.json', name: 'backup-file', hidden: true });
  const $restore = h('button', { type: 'button', name: 'backup-restore', onclick: () => $file.click() }, 'Restore from a backup…');
  $file.onchange = () => busy($restore, async () => {
    const f = $file.files?.[0];
    $file.value = '';
    if (!f) return;
    try {
      const bundle = JSON.parse(await f.text());
      const dry = await api('/api/one/backup/restore', { dryRun: true, bundle });
      if (!(await confirm({ title: 'Restore this backup?', message: `${dry.restored.length} files are put back (settings, skills, memory, instructions)${dry.skipped.length ? `; ${dry.skipped.length} are skipped` : ''}. Passwords, keys and sign-ins are never in a backup. Restart Kriya afterwards.`, ok: 'Restore' }))) return;
      const r = await api('/api/one/backup/restore', { bundle });
      say($m, `Restored ${r.restored.length} files. Restart Kriya to use them.`, 'ok');
    } catch (err) {
      say($m, err instanceof SyntaxError ? 'That file is not a Kriya backup.' : err.message, 'err');
    }
  });
  return h('div', { class: 'card', 'data-backup': '' },
    h('h2', {}, 'Backup'),
    h('p', { class: 'muted small' }, 'A file with your assistant’s settings, skills, memory and instructions, to keep or to move to another computer. Passwords, keys and sign-ins are never in it.'),
    h('div', { class: 'row' }, $export, $restore, $file),
    $m);
}
