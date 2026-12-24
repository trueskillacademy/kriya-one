// Kriya One → Settings → Meeting Coach (MC1, MC2; server/coach.ts): a window that listens to a meeting (any kind)
// and gets short nudges from a coach worker here. NAT-MEETPACK1: it ships inside Kriya (/coach, web/coach/): Open
// shows it (the desktop app's own window, or a pop-up in a browser), no pairing. The older Mac app still pairs, under
// "Older Mac app". This card: Open, Pair a Mac (a 6-digit code, single use, 10 minutes, and the
// address to type), the paired Macs (last seen, Revoke), the recent sessions (open one: the de-identified transcript,
// the nudges, the note draft) and how long sessions are kept. The second card: the context packs (MC2: a read-only list;
// they are made in the chat).
import { popupSize } from '../../coach/cardslib.js';
import { enginePicker } from '../../coach/engine.js';
import { confirm } from '../../kit/kit.js';
import { api } from '../core.js';
import { busy, copyBtn, every, h, live, msg, say } from '../ui.js';

const when = (iso) => (iso ? new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
// The address the Mac types: this page's own origin (over HTTPS when the panel is opened that way).
const address = () => location.origin;

let V = null; // the last GET /api/one/coach

/** NAT-MEETPACK1: the coach's window: the desktop app's own (tray-sized, on top), else a pop-up of this Kriya's /coach. */
export function openCoach() {
  if (window.kriyaDesktop?.openCoach) return void window.kriyaDesktop.openCoach();
  let shape = 'portrait'; // as the window was left (web/coach/coach.js)
  try {
    shape = JSON.parse(localStorage.getItem('kriya.coach.v1') || '{}').orientation;
  } catch {}
  const { width, height } = popupSize(shape);
  window.open('/coach', 'kriya-meeting-coach', `popup,width=${width},height=${height}`);
}

export function coachCard() {
  const $card = h('div', { class: 'card', id: 'coach', 'data-coach': '' }, h('h2', {}, 'Meeting Coach'), h('p', { class: 'muted small' }, 'Loading…'));
  const $m = msg();
  let shown = '';
  let open = null; // the session opened below the list: {id, data}
  let olderOpen = false; // NAT-MEETPACK1: "Older Mac app" opened by the user (kept across redraws)

  // MEET-CARDS1: the model that answers in meetings (one control, kept across redraws: a pick is never lost).
  const $engine = enginePicker({ api, onChange: () => say($m, 'Saved. Meetings that start from now on use it.', 'ok') });
  $engine.load().catch(() => {}); // an older server has no such choice: the control stays hidden

  const refresh = async (force = false) => {
    const v = await api('/api/one/coach');
    const key = JSON.stringify([v.devices, v.code, v.sessions, v.retentionDays]);
    // The code was used: say which Mac paired (the code box goes).
    if (V?.code && !v.code && v.devices.length > V.devices.length) say($m, `${v.devices.at(-1).name} is paired.`, 'ok');
    V = v;
    if (!force && key === shown) return;
    shown = key;
    draw();
  };

  const pairNow = (e) =>
    busy(e.currentTarget, async () => {
      try {
        await api('/api/one/coach/code', {});
        await refresh(true);
        say($m, 'Type this code in the Meeting Coach app on the Mac.', 'ok');
      } catch (err) {
        say($m, err.message, 'err');
      }
    });
  const cancelCode = (e) =>
    busy(e.currentTarget, async () => {
      await api('/api/one/coach/code', undefined, 'DELETE').catch(() => {});
      await refresh(true);
      say($m, 'Pairing code cancelled.', 'ok');
    });

  const codeBox = (c) =>
    h('div', { class: 'pairbox', 'data-coach-code': '' },
      h('b', {}, 'Pair a Mac'),
      h('ol', { class: 'small' },
        h('li', {}, 'Open the Meeting Coach app on the Mac → Settings → Kriya.'),
        h('li', {}, 'Type this address:', h('div', { class: 'row' }, h('div', { class: 'url grow', 'data-coach-address': '' }, address()), copyBtn(address(), 'Copy address'))),
        h('li', {}, 'And this code:')),
      h('div', { class: 'coach-code', 'aria-label': `Pairing code ${c.code.split('').join(' ')}` }, c.code.slice(0, 3), h('span', { class: 'gap' }), c.code.slice(3)),
      h('p', { class: 'muted small' }, `Works once, until ${when(c.expiresAt)}. Waiting for the Mac…`),
      h('div', { class: 'row' }, h('button', { class: 'link', type: 'button', 'data-act': 'code-cancel', onclick: cancelCode }, 'Cancel')));

  const deviceRow = (d) => {
    const revoke = async (e) => {
      const btn = e.currentTarget;
      if (!(await confirm({ title: `Revoke ${d.name}?`, message: 'The Meeting Coach app on it stops working here at once (a session running now stops). Pair it again to use it.', ok: 'Revoke', danger: true }))) return;
      busy(btn, async () => {
        try {
          await api(`/api/one/coach/devices/${d.id}`, undefined, 'DELETE');
          await refresh(true);
          say($m, `${d.name} is revoked.`, 'ok');
        } catch (err) {
          say($m, err.message, 'err');
        }
      });
    };
    return h('li', { 'data-coach-device': d.id },
      h('span', { class: 'coach-main' }, h('span', {}, h('b', {}, d.name), ' ',
        d.live ? h('span', { class: 'pill ok' }, 'in a session') : d.connected ? h('span', { class: 'pill ok' }, 'connected') : h('span', { class: 'pill' }, d.lastSeen ? `seen ${when(d.lastSeen)}` : 'not connected yet')),
        h('span', { class: 'muted small' }, `Paired ${when(d.pairedAt)}${d.lastSeen ? ` · last seen ${when(d.lastSeen)}` : ''}`)),
      h('button', { type: 'button', 'data-act': 'revoke', onclick: revoke }, 'Revoke'));
  };

  const sessionRow = (s) => {
    const toggle = (e) =>
      busy(e.currentTarget, async () => {
        if (open?.id === s.id) open = null;
        else open = { id: s.id, data: await api(`/api/one/coach/sessions/${encodeURIComponent(s.id)}`) };
        draw();
      });
    const del = async (e) => {
      const btn = e.currentTarget;
      if (!(await confirm({ title: 'Delete this session?', message: 'Its transcript, nudges and note draft are deleted from Kriya.', ok: 'Delete', danger: true }))) return;
      busy(btn, async () => {
        await api(`/api/one/coach/sessions/${encodeURIComponent(s.id)}`, undefined, 'DELETE');
        if (open?.id === s.id) open = null;
        await refresh(true);
        say($m, 'Session deleted.', 'ok');
      });
    };
    const running = s.state !== 'stopped';
    return h('li', { 'data-coach-session': s.id },
      h('span', { class: 'coach-main' }, h('span', {}, h('b', {}, s.title || 'Session'), ' ', h('span', { class: `pill ${running ? 'ok' : ''}` }, running ? s.state : s.endedBy === 'idle' ? 'auto-stopped' : 'ended')),
        h('span', { class: 'muted small' }, `${when(s.startedAt)} · ${s.device} · ${plural(s.pushes, 'push', 'pushes')} · ${plural(s.nudges, 'nudge')}${s.note ? ' · note draft' : ''}${s.pack ? ` · ${s.pack}` : ''}`)),
      h('span', { class: 'row' },
        h('button', { type: 'button', 'data-act': 'open', 'aria-expanded': String(open?.id === s.id), onclick: toggle }, open?.id === s.id ? 'Close' : 'Open'),
        running ? null : h('button', { type: 'button', 'data-act': 'delete', onclick: del }, 'Delete')));
  };

  const sessionView = (d) =>
    h('div', { class: 'coach-session', 'data-coach-open': d.id },
      d.note ? [h('h4', {}, 'Note draft'), h('pre', { class: 'coach-note' }, d.note)] : null,
      h('h4', {}, 'Transcript and nudges'),
      d.pushes.length
        ? d.pushes.map((p) => h('div', { class: 'coach-push' },
            h('div', { class: 'muted small' }, `${p.now && !p.lines.length ? 'Suggest now' : 'Push'} ${p.seq}${p.paused ? ' (paused)' : ''}${p.now && p.lines.length ? ' · Suggest now' : ''}`),
            p.lines.map((l) => h('div', { class: 'small' }, h('b', {}, l.speaker === 'me' ? 'Me: ' : 'Them: '), l.text)),
            (p.nudges ?? []).map((n) => h('div', { class: 'coach-nudge small' }, h('span', { class: 'pill' }, n.kind), ' ', n.text, n.technique ? h('span', { class: 'muted' }, ` · ${n.technique}`) : null))))
        : h('p', { class: 'muted small' }, 'Nothing was said in this session.'));

  const $ret = h('input', { type: 'number', name: 'coach-retention', min: '1', max: '3650', class: 'text', style: 'width:5.5em;flex:none', 'aria-label': 'Keep sessions for (days)' });
  $ret.addEventListener('change', () =>
    busy($ret, async () => {
      try {
        V = await api('/api/one/coach/retention', { days: Number($ret.value) });
        say($m, `Sessions are kept ${plural(V.retentionDays, 'day')}, then deleted.`, 'ok');
      } catch (err) {
        say($m, err.message, 'err');
        $ret.value = String(V.retentionDays);
      }
    }));

  function draw() {
    const v = V;
    if (document.activeElement !== $ret) $ret.value = String(v.retentionDays);
    const older = h('details', { class: 'coach-older', 'data-coach-older': '', open: olderOpen || !!v.code || v.devices.length > 0, ontoggle: (e) => (olderOpen = e.currentTarget.open) },
      h('summary', {}, `Older Mac app${v.devices.length ? ` (${plural(v.devices.length, 'Mac')} paired)` : ' (optional)'}`),
      h('p', { class: 'muted small' }, 'Not needed any more: the Meeting Coach is part of Kriya. A Mac that still runs the separate app keeps working; pair it here.'),
      v.code ? codeBox(v.code) : h('div', { class: 'row' }, h('button', { type: 'button', 'data-act': 'pair', onclick: pairNow }, 'Pair a Mac')),
      h('h3', {}, 'Paired Macs'),
      v.devices.length ? h('ul', { class: 'list' }, v.devices.map(deviceRow)) : h('p', { class: 'muted small' }, 'No Mac paired.'));
    $card.replaceChildren(
      h('h2', {}, 'Meeting Coach'),
      h('p', { class: 'muted small' }, 'A coach beside you in any meeting (a sales pitch, a client meeting, an interview, a negotiation, a therapy session). Its window listens with Kriya’s speech-to-text and keeps three or four cards up to date: what to ask next, terms explained, what to be careful about, or whatever you want them to show. Nothing to pair or set up: pick a context pack and start. In the desktop app it is also in the tray menu.'),
      h('div', { class: 'row' }, h('button', { class: 'primary', type: 'button', 'data-act': 'open-coach', onclick: openCoach }, 'Open the Meeting Coach'), v.local?.live ? h('span', { class: 'pill ok' }, 'in a session') : null),
      $engine,
      older,
      h('h3', {}, 'Sessions'),
      v.sessions.length ? h('ul', { class: 'list' }, v.sessions.slice(0, 10).map((s) => [sessionRow(s), open?.id === s.id ? h('li', { class: 'coach-open' }, sessionView(open.data)) : null])) : h('p', { class: 'muted small' }, 'No sessions yet. They also show in the Workers list while they run, as “Meeting Coach”.'),
      h('label', { class: 'row small', style: 'gap:8px;align-items:center', 'data-setting': 'coach-retention' }, 'Keep sessions for', $ret, 'days, then delete them.'),
      h('p', { class: 'muted small' }, 'Kept on this Kriya One: only the transcript (names you list in the window as hidden arrive as tags such as [Person A], put back on its own screen only), the nudges and the note draft. Never audio.'),
      $m,
    );
  }

  refresh(true).catch((err) => $card.replaceChildren(h('h2', {}, 'Meeting Coach'), h('p', { class: 'msg err' }, err.message)));
  // Every 2 s while a code waits for the Mac (the Mac shows up by itself), else every 10 s.
  let round = 0;
  every($card, 2000, () => (V?.code || ++round % 5 === 0 ? refresh() : null));
  return live($card, () => refresh());
}

export function coachPacksCard() {
  // MC2 (0.4.17-dev.4): packs are made and changed in the chat (the assistant drafts the Markdown on the canvas and
  // saves it when the user says so); here they are listed read-only: name, meeting type, updated, id (Copy), the
  // Markdown (View), Delete.
  const $card = h('div', { class: 'card', id: 'coach-packs', 'data-coach-packs': '' }, h('h2', {}, 'Context packs'), h('p', { class: 'muted small' }, 'Loading…'));
  const $m = msg();
  let packs = [];
  const shown = new Map(); // pack id → its GET /api/one/coach/packs/<id> (the Markdown), while open

  const load = async () => {
    const v = await api('/api/one/coach');
    packs = v.packs;
    for (const id of [...shown.keys()]) if (!packs.some((p) => p.id === id)) shown.delete(id);
    draw();
  };

  const packIdCopy = (id) => {
    const b = copyBtn(id, 'Copy');
    b.className = 'link';
    b.dataset.act = 'copy-pack-id';
    b.setAttribute('aria-label', `Copy the pack id ${id}`);
    return b;
  };

  const packRow = (p) => {
    const open = shown.get(p.id);
    const view = (e) =>
      busy(e.currentTarget, async () => {
        try {
          if (shown.has(p.id)) shown.delete(p.id);
          else shown.set(p.id, await api(`/api/one/coach/packs/${p.id}`));
          draw();
        } catch (err) {
          say($m, err.message, 'err');
        }
      });
    const del = async (e) => {
      const btn = e.currentTarget;
      if (!(await confirm({ title: `Delete “${p.name}”?`, message: 'The pack, its earlier versions and its documents are deleted. Sessions that used it keep their transcripts.', ok: 'Delete', danger: true }))) return;
      busy(btn, async () => {
        try {
          await api(`/api/one/coach/packs/${p.id}`, undefined, 'DELETE');
          shown.delete(p.id);
          await load();
          say($m, `“${p.name}” is deleted.`, 'ok');
        } catch (err) {
          say($m, err.message, 'err');
        }
      });
    };
    const docs = p.docs?.length ? ` · ${plural(p.docs.length, 'document')}` : '';
    return h('li', { class: 'coach-pack', 'data-pack': p.id },
      h('div', { class: 'coach-pack-head' }, h('b', {}, p.name), p.meetingType ? h('span', { class: 'pill' }, p.meetingType) : null),
      h('div', { class: 'muted small', 'data-pack-updated': '' }, `Updated ${when(p.updatedAt)} · version ${p.version}${docs}`),
      // The id the Mac's "Context pack" box takes (its name works too, when no other pack has it).
      h('div', { class: 'coach-pack-id muted small' }, 'ID ', h('code', { 'data-pack-id': '' }, p.id), packIdCopy(p.id)),
      open ? h('pre', { class: 'coach-note coach-pack-md', 'data-pack-markdown': '' }, open.markdown) : null,
      open?.documents?.length ? h('ul', { class: 'coach-docs small' }, open.documents.map((d) => h('li', {}, h('span', {}, d.name, h('span', { class: 'muted' }, ` · ${d.type.toUpperCase()} · ${plural(d.chars, 'character')}`))))) : null,
      h('div', { class: 'row' },
        h('button', { type: 'button', 'data-act': 'view-pack', 'aria-expanded': String(!!open), onclick: view }, open ? 'Hide' : 'View'),
        h('button', { type: 'button', 'data-act': 'delete-pack', onclick: del }, 'Delete')));
  };

  function draw() {
    $card.replaceChildren(
      h('h2', {}, 'Context packs'),
      h('p', { class: 'muted small' }, 'What the coach knows about a meeting: its type, your role and company, who you are meeting, your goals, talking points and techniques, and what to avoid. You pick a pack in the Meeting Coach window when a session starts.'),
      h('p', { class: 'small', 'data-coach-packs-hint': '' }, 'Packs are made in the chat: ask the assistant to make or change a pack (for example: “I’m meeting a client tomorrow, here is my company… make a context pack”). It drafts it with you and saves it when you say so; then press refresh in the Meeting Coach window.'),
      packs.length ? h('ul', { class: 'list coach-packs' }, packs.map(packRow)) : h('p', { class: 'muted small' }, 'No context packs yet.'),
      $m,
    );
  }

  load().catch((err) => $card.replaceChildren(h('h2', {}, 'Context packs'), h('p', { class: 'msg err' }, err.message)));
  return live($card);
}
