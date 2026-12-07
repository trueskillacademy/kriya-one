// Run by test/image/cv1-delete.image.ts inside the image, as the server runs there (uid upa, gid agent,
// UPA_SESSION_USER=agent, UPA_HOME=/agent): files_delete of a folder and a file the session user (agent) made, the
// approval decided, so the server moves them into trash/<id>/ through `sudo -n -u agent env mv`; then Restore moves
// them back the same way. Prints one JSON line (RESULT …) with what it saw at each step.
import fs from 'node:fs';

const S = process.env.KRIYA_SERVER_DIR || '/opt/upa/server';
const { store } = await import(`${S}/store.ts`);
const canvas = await import(`${S}/canvas.ts`);
const deletes = await import(`${S}/deletes.ts`);
store.load();

const W = '/agent/workspaces/job1';
const targets = [`${W}/out`, `${W}/report.md`];
const st = (p) => {
  try {
    const s = fs.lstatSync(p);
    return { uid: s.uid, gid: s.gid, mode: (s.mode & 0o7777).toString(8), dir: s.isDirectory() };
  } catch {
    return null;
  }
};
const res = { who: { uid: process.getuid(), gid: process.getgid() }, before: Object.fromEntries(targets.map((p) => [p, st(p)])) };
try {
  const ask = deletes.filesDelete({ paths: targets });
  res.ask = { status: ask.status, files: ask.files?.length ?? 0 };
  res.movedWhilePending = targets.some((p) => !fs.existsSync(p));
  canvas.decide(ask.approval_id, 'approve', null);
  // The bus event runs the delete; the follow-up call returns its result (and runs it if the event hasn't yet).
  let done = deletes.filesDelete({ paths: targets, approval_id: ask.approval_id });
  for (let i = 0; i < 50 && done.status === 'running'; i++) {
    await new Promise((r) => setTimeout(r, 100));
    done = deletes.filesDelete({ paths: targets, approval_id: ask.approval_id });
  }
  res.done = { ok: done.ok, status: done.status ?? null, error: done.error ?? null, deleted: done.deleted?.map((d) => d.path), skipped: done.skipped, trash_id: done.trash_id };
  const tdir = `/agent/trash/${done.trash_id}`;
  res.afterDelete = {
    gone: targets.every((p) => !fs.existsSync(p)),
    trashRoot: st('/agent/trash'),
    trashDir: st(tdir),
    files: st(`${tdir}/files`),
    moved: [0, 1].map((n) => st(`${tdir}/files/${n}`)),
    nested: st(`${tdir}/files/0/sub/b.txt`),
  };
  res.list = deletes.trashList().map((e) => ({ id: e.id, files: e.files, paths: e.paths }));
  const back = deletes.restore(done.trash_id);
  res.restore = { ok: back.ok, paths: back.paths };
  res.afterRestore = {
    back: Object.fromEntries(targets.map((p) => [p, st(p)])),
    nested: st(`${W}/out/sub/b.txt`),
    content: fs.readFileSync(`${W}/out/sub/b.txt`, 'utf8'),
    trashDirGone: !fs.existsSync(tdir),
    list: deletes.trashList().length,
  };
} catch (e) {
  res.error = `${e.message}\n${e.stderr ?? ''}`;
}
console.log(`RESULT ${JSON.stringify(res)}`);
process.exit(0);
