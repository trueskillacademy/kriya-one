// Kriya One → Settings → Meeting Coach (MC1, server/coach.ts): the Mac app that listens to a therapy session and gets
// short nudges from a coach worker here. This card: Pair a Mac (a 6-digit code, single use, 10 minutes, and the
// address to type), the paired Macs (last seen, Revoke), the recent sessions (open one: the de-identified transcript,
// the nudges, the note draft) and how long sessions are kept. The second card: the context packs (techniques and
// documents the coach grounds its nudges on).
import { confirm } from '../../kit/kit.js';
import { api } from '../core.js';
import { busy, copyBtn, every, h, live, msg, say } from '../ui.js';

const when = (iso) => (iso ? new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const kb = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
// The address the Mac types: this page's own origin (over HTTPS when the panel is opened that way).
const address = () => location.origin;

let V = null; // the last GET /api/one/coach

export function coachCard() {
  const $card = h('div', { class: 'card', id: 'coach', 'data-coach': '' }, h('h2', {}, 'Meeting Coach'), h('p', { class: 'muted small' }, 'Loading…'));
  const $m = msg();
  let shown = '';
  let open = null; // the session opened below the list: {id, data}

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
            h('div', { class: 'muted small' }, `Push ${p.seq}${p.paused ? ' (paused)' : ''}`),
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
    $card.replaceChildren(
      h('h2', {}, 'Meeting Coach'),
      h('p', { class: 'muted small' }, 'A helper for practising in the flow of a session: the Meeting Coach app on a Mac sends the new, de-identified transcript every 1, 2 or 5 minutes, and a coach worker here answers with up to three short nudges: what to ask, and which technique to apply.'),
      v.code ? codeBox(v.code) : h('div', { class: 'row' }, h('button', { class: 'primary', type: 'button', 'data-act': 'pair', onclick: pairNow }, 'Pair a Mac')),
      h('h3', {}, 'Paired Macs'),
      v.devices.length ? h('ul', { class: 'list' }, v.devices.map(deviceRow)) : h('p', { class: 'muted small' }, 'No Mac paired yet.'),
      h('h3', {}, 'Sessions'),
      v.sessions.length ? h('ul', { class: 'list' }, v.sessions.slice(0, 10).map((s) => [sessionRow(s), open?.id === s.id ? h('li', { class: 'coach-open' }, sessionView(open.data)) : null])) : h('p', { class: 'muted small' }, 'No sessions yet. They also show in the Workers list while they run, as “Meeting Coach”.'),
      h('label', { class: 'row small', style: 'gap:8px;align-items:center', 'data-setting': 'coach-retention' }, 'Keep sessions for', $ret, 'days, then delete them.'),
      h('p', { class: 'muted small' }, 'Kept on this Kriya One: only the de-identified transcript, the nudges and the note draft. Never audio. Names arrive as tags ([Client], [Person A]); the Mac puts the real names back on its own screen only.'),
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
  const $card = h('div', { class: 'card', id: 'coach-packs', 'data-coach-packs': '' }, h('h2', {}, 'Context packs'), h('p', { class: 'muted small' }, 'Loading…'));
  const $m = msg();
  let packs = [];
  let limits = { docBytes: 10 * 1024 * 1024, docsPerPack: 20 };
  let editing = null; // a pack id whose form is open, or 'new'

  const load = async () => {
    const v = await api('/api/one/coach');
    packs = v.packs;
    limits = v.limits;
    draw();
  };

  const packForm = (p) => {
    const $name = h('input', { name: 'pack-name', class: 'text', maxlength: '80', value: p?.name ?? '', placeholder: 'e.g. Practice techniques', 'aria-label': 'Pack name' });
    const $tech = h('textarea', { name: 'pack-techniques', rows: '6', class: 'text', placeholder: 'One per line, e.g.\nSocratic questioning\nReflective listening\nScaling questions', 'aria-label': 'Techniques, one per line' });
    $tech.value = (p?.techniques ?? []).join('\n');
    const $save = h('button', { class: 'primary', type: 'submit' }, p ? 'Save' : 'Create pack');
    return h('form', { class: 'coach-packform', 'data-pack-form': p?.id ?? 'new', onsubmit: (e) => (e.preventDefault(), busy($save, async () => {
      try {
        const body = { name: $name.value, techniques: $tech.value };
        const r = p ? await api(`/api/one/coach/packs/${p.id}`, body, 'PUT') : await api('/api/one/coach/packs', body);
        editing = null;
        await load();
        say($m, p ? 'Saved.' : `“${r.name}” is made: add documents to it below.`, 'ok');
      } catch (err) {
        say($m, err.message, 'err');
      }
    })) },
      h('label', {}, h('span', {}, 'Name'), $name),
      h('label', {}, h('span', {}, 'Techniques the therapist is practising ', h('span', { class: 'muted' }, '(one per line)')), $tech),
      h('div', { class: 'row' }, $save, h('button', { type: 'button', class: 'link', onclick: () => ((editing = null), draw()) }, 'Cancel')));
  };

  const packIdCopy = (id) => {
    const b = copyBtn(id, 'Copy');
    b.className = 'link';
    b.dataset.act = 'copy-pack-id';
    b.setAttribute('aria-label', `Copy the pack id ${id}`);
    return b;
  };

  const packRow = (p) => {
    const $file = h('input', { type: 'file', accept: '.pdf,.md,.markdown,.txt,application/pdf,text/markdown,text/plain', multiple: true, hidden: true });
    const $add = h('button', { type: 'button', 'data-act': 'add-doc', onclick: () => $file.click() }, 'Add documents');
    $file.addEventListener('change', () =>
      busy($add, async () => {
        for (const f of [...$file.files]) {
          if (f.size > limits.docBytes) {
            say($m, `${f.name} is too big (${kb(limits.docBytes)} at most).`, 'err');
            continue;
          }
          try {
            await api(`/api/one/coach/packs/${p.id}/docs?name=${encodeURIComponent(f.name)}`, undefined, 'POST', new Blob([f], { type: 'application/octet-stream' }));
            say($m, `${f.name} added.`, 'ok');
          } catch (err) {
            say($m, `${f.name}: ${err.message}`, 'err');
          }
        }
        $file.value = '';
        await load();
      }));
    const del = async (e) => {
      const btn = e.currentTarget;
      if (!(await confirm({ title: `Delete “${p.name}”?`, message: 'Its techniques and documents are deleted. Sessions that used it keep their transcripts.', ok: 'Delete', danger: true }))) return;
      busy(btn, async () => {
        await api(`/api/one/coach/packs/${p.id}`, undefined, 'DELETE');
        await load();
        say($m, `“${p.name}” is deleted.`, 'ok');
      });
    };
    const delDoc = (d) => (e) =>
      busy(e.currentTarget, async () => {
        await api(`/api/one/coach/packs/${p.id}/docs/${d.id}`, undefined, 'DELETE');
        await load();
        say($m, `${d.name} removed.`, 'ok');
      });
    return h('li', { class: 'coach-pack', 'data-pack': p.id },
      editing === p.id ? packForm(p) : [
        h('div', { class: 'coach-pack-head' }, h('b', {}, p.name), h('span', { class: 'muted small' }, ` · ${plural(p.techniques.length, 'technique')} · ${plural(p.docs.length, 'document')}`)),
        // The id the Mac's "Context pack" box takes (its name works too, when no other pack has it).
        h('div', { class: 'coach-pack-id muted small' }, 'ID ', h('code', { 'data-pack-id': '' }, p.id), packIdCopy(p.id)),
        p.techniques.length ? h('div', { class: 'coach-tags' }, p.techniques.map((t) => h('span', { class: 'pill' }, t))) : h('p', { class: 'muted small' }, 'No techniques yet.'),
        p.docs.length ? h('ul', { class: 'coach-docs small' }, p.docs.map((d) => h('li', {}, h('span', {}, d.name, h('span', { class: 'muted' }, ` · ${d.type.toUpperCase()} · ${kb(d.size)}`)), h('button', { type: 'button', class: 'link', 'aria-label': `Remove ${d.name}`, onclick: delDoc(d) }, 'Remove')))) : null,
        h('div', { class: 'row' }, $add, $file, h('button', { type: 'button', 'data-act': 'edit', onclick: () => ((editing = p.id), draw()) }, 'Edit'), h('button', { type: 'button', 'data-act': 'delete-pack', onclick: del }, 'Delete')),
      ]);
  };

  function draw() {
    $card.replaceChildren(
      h('h2', {}, 'Context packs'),
      h('p', { class: 'muted small' }, `What the coach grounds its nudges on: the techniques being practised and documents (PDF, Markdown or text, ${kb(limits.docBytes)} each, ${limits.docsPerPack} per pack). The Mac picks a pack when a session starts.`),
      packs.length || editing === 'new' ? h('ul', { class: 'list coach-packs' }, packs.map(packRow), editing === 'new' ? h('li', {}, packForm(null)) : null) : h('p', { class: 'muted small' }, 'No context packs yet.'),
      editing === 'new' ? null : h('div', { class: 'row' }, h('button', { type: 'button', 'data-act': 'new-pack', onclick: () => ((editing = 'new'), draw()) }, 'New pack')),
      $m,
    );
  }

  load().catch((err) => $card.replaceChildren(h('h2', {}, 'Context packs'), h('p', { class: 'msg err' }, err.message)));
  return live($card);
}
