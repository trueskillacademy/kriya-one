import path from 'node:path';
import fs from 'node:fs';
import { z } from 'zod';
import { bus } from './bus.ts';
import * as canvas from './canvas.ts';
import * as packs from './coachpacks.ts';
import { config } from './config.ts';
import { enqueue } from './inbox.ts';
import { atomicWrite } from './store.ts';
import type { Caller, Verb } from './verbs.ts';

// MC2 (0.4.17-dev.4): the Meeting Coach's context packs, authored in the chat. The user tells the assistant about the
// meeting ("I'm meeting client X, this is my company…"), the assistant drafts the pack as Markdown on the canvas
// (coachpacks.ts TEMPLATE), they iterate, and on the user's "freeze" coach_pack_save keeps it; the Mac app's refresh
// then lists it (GET /api/coach/packs). The bundled skill meeting-coach-pack tells the assistant this flow.
//
// - Master only, Kriya One only. Saving needs no approval (the user's own data, which they asked for); deleting asks:
//   an approval card, and the pack goes the moment the user approves (the onesettingsverbs.ts pattern). What waits is
//   kept in <coach dir>/packs/.pending-deletes.json (the server's own, under .one: the sessions can't read or plant it),
//   bound to that approval and that pack: an approval the agent asked for itself (request_approval) deletes nothing.

const masterOnly: Caller['role'][] = ['master'];
const oneMode = () => config.mode === 'one';

type Pending = { approval: string; packId: string; name: string; at: string; done?: Record<string, unknown> & { ok: boolean } };
const pendingFile = () => path.join(packs.rootDir(), '.pending-deletes.json');
function readPending(): Pending[] {
  try {
    const l = JSON.parse(fs.readFileSync(pendingFile(), 'utf8'));
    return Array.isArray(l) ? l : [];
  } catch {
    return [];
  }
}
const writePending = (l: Pending[]) => atomicWrite(pendingFile(), JSON.stringify(l.slice(-100)), 0o600);

/** An approval was decided: the pack that waited on it goes (approved), or stays (changes). */
export function onDecided(a: { id: string; status: string }) {
  if (a.status === 'pending' || config.mode !== 'one') return;
  let l: Pending[];
  try {
    l = readPending();
  } catch {
    return;
  }
  const p = l.find((x) => x.approval === a.id && !x.done);
  if (!p) return;
  if (a.status === 'approved') {
    try {
      if (packs.exists(p.packId)) packs.remove(p.packId);
      p.done = { ok: true, deleted: p.packId, name: p.name };
    } catch (e) {
      p.done = { ok: false, error: (e as Error).message };
    }
  } else p.done = { ok: false, deleted: null, status: a.status, note: 'The user did not approve: the pack stays.' };
  writePending(l);
  if (p.done.ok) enqueue('settings', `Deleted the context pack “${p.name}” (${p.packId}) after approval ${a.id}.`);
}
bus.on('event', (e: any) => {
  if (e?.type === 'approval' && e.approval?.status !== 'pending') {
    try {
      onDecided(e.approval);
    } catch (err) {
      console.error(`coach packs: applying approval ${e.approval?.id}: ${(err as Error).message}`);
    }
  }
});

function del(a: { pack: string; approval_id?: string }) {
  if (a.approval_id) {
    const l = readPending();
    const p = l.find((x) => x.approval === a.approval_id);
    if (!p) throw new packs.PackError(`no delete waits on approval ${a.approval_id}`, 404);
    const ref = a.pack.trim().toLowerCase();
    if (p.packId !== a.pack.trim() && p.name.trim().toLowerCase() !== ref) throw new packs.PackError(`approval ${a.approval_id} is for the pack “${p.name}” (${p.packId})`, 409);
    if (p.done) return p.done;
    const ap = canvas.getApproval(a.approval_id);
    if (ap.status === 'pending') return { ok: false, status: 'pending', note: 'The user has not decided yet: end your turn.' };
    onDecided(ap);
    return readPending().find((x) => x.approval === a.approval_id)?.done ?? { ok: false, status: ap.status };
  }
  const g = packs.get(a.pack);
  const sizes = `${g.documents.length} attached document${g.documents.length === 1 ? '' : 's'}, version ${g.version}`;
  const r = canvas.requestApproval({ title: `Delete the context pack “${g.name}”`, details: `The Meeting Coach context pack “${g.name}” (${g.id}; ${sizes}) is deleted from Kriya, with its earlier versions. The Meeting Coach no longer lists it after a refresh; sessions that used it keep their transcripts.` });
  writePending([...readPending(), { approval: r.approval_id, packId: g.id, name: g.name, at: new Date().toISOString() }]);
  return { ok: true, approval_id: r.approval_id, status: 'pending', note: 'Nothing is deleted until the user approves on the card; it goes by itself when they do. Tell the user and end your turn; then call coach_pack_delete again with the same pack and the approval_id for the result.' };
}

const REFRESH = 'Tell the user it is saved, and to press refresh next to “Context pack” in the Meeting Coach window (the Kriya tray icon → Meeting Coach; or the older Mac app) to see it (they pick it by name). Settings → Meeting Coach → Context packs lists it too.';

export const COACH_VERBS: Record<string, Verb> = {
  coach_pack_list: {
    description: 'Meeting Coach: the context packs (each one Markdown document with a name, for one kind of meeting): id, name, meeting type, version, updated, the documents attached. Not their text: coach_pack_get.',
    input: {},
    roles: masterOnly,
    enabled: oneMode,
    run: () => ({ packs: packs.rows().map(({ docs, techniques: _t, ...r }) => ({ ...r, documentNames: docs.map((d) => d.name) })) }),
  },
  coach_pack_get: {
    description: 'Meeting Coach: one context pack by id or name: its Markdown (to show on the canvas and change), its version and its attached documents (names and sizes).',
    input: { pack: z.string().min(1).max(200).describe('The pack\'s id (p + 8 hex) or its name') },
    roles: masterOnly,
    enabled: oneMode,
    run: (a) => packs.get(a.pack),
  },
  coach_pack_save: {
    description:
      'Meeting Coach: save a context pack, ONLY when the user says to freeze / save / keep it (the meeting-coach-pack skill has the flow and the template: draft it as Markdown on the canvas with canvas_show, iterate with the user, then save). ' +
      'A new pack, or a new version of an existing one (give its id; or the same name, when one pack has it); the earlier version is kept. No approval needed: it is the user\'s own data. ' +
      'docs: documents to attach as text (e.g. a PDF\'s text from pdftotext, notes the user pasted); one with the name of an attached document replaces it. Returns the id. Then tell the user to press refresh in the Meeting Coach window (tray icon → Meeting Coach).',
    input: {
      name: z.string().min(1).max(80).describe('The pack\'s name, as the user calls it (the Mac lists it by this name)'),
      markdown: z.string().min(1).max(packs.MARKDOWN_MAX).describe('The whole pack, in the template\'s Markdown form (as it stands on the canvas)'),
      id: z.string().max(20).optional().describe('The pack to save a new version of (from coach_pack_list); leave out for a new pack'),
      docs: z.array(z.object({ name: z.string().min(1).max(120), text: z.string().min(1).max(packs.DOC_TEXT_MAX) })).max(packs.DOCS_PER_PACK).optional().describe('Documents to attach, as text'),
      drop_docs: z.array(z.string().max(120)).max(packs.DOCS_PER_PACK).optional().describe('Names (or ids) of attached documents to remove'),
    },
    roles: masterOnly,
    enabled: oneMode,
    run: (a) => ({ ...packs.save({ id: a.id, name: a.name, markdown: a.markdown, docs: a.docs, dropDocs: a.drop_docs }), note: REFRESH }),
  },
  coach_pack_delete: {
    description: 'Meeting Coach: delete a context pack (by id or name) when the user asks. It asks the user\'s approval on a card; end your turn, then call again with the same pack and the approval_id for the result.',
    input: { pack: z.string().min(1).max(200).describe('The pack\'s id or name'), approval_id: z.string().max(64).optional().describe('Only on the second call') },
    roles: masterOnly,
    enabled: oneMode,
    run: (a) => del(a),
  },
};
