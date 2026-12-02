// Desk control (upa-desk DESK-CONTROL-SPEC.md): in the UPA Desk's Electron shell the preload exposes window.UPADesk,
// and this panel opens its event stream with ?desk=1 so the server can send it {type:'desk-action', id, action, args}.
// The panel runs it with UPADesk.run and posts the result to /api/desk/result. Any other browser ignores the
// message (it never acts). desk.pause also turns off this panel's voice and mic; the shell does the rest.

/** This panel runs inside the UPA Desk shell. */
export const isDesk = () => typeof window.UPADesk?.run === 'function';

const b64 = (bytes) => {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
};

/** A file from UPADesk.run ({name, base64} or {name, bytes}) as {name, base64}. */
function fileOf(f) {
  if (!f || typeof f !== 'object') return undefined;
  if (typeof f.base64 === 'string') return { name: String(f.name ?? ''), base64: f.base64 };
  if (typeof f.bytes === 'string') return { name: String(f.name ?? ''), base64: f.bytes };
  if (f.bytes instanceof ArrayBuffer || ArrayBuffer.isView(f.bytes)) return { name: String(f.name ?? ''), base64: b64(f.bytes.buffer ? new Uint8Array(f.bytes.buffer, f.bytes.byteOffset, f.bytes.byteLength) : f.bytes) };
  return undefined;
}

/**
 * The live channel's desk-action handler. `post(body)` sends the result to /api/desk/result; `pause()` / `resume()`
 * are the panel's own part of desk.pause / desk.resume (voice and mic). Returns the posted body, or null when ignored.
 */
export async function onDeskAction(e, { post, pause, resume, gamepad } = {}) {
  if (!isDesk() || !e?.id || typeof e.action !== 'string') return null;
  if (e.action === 'desk.pause') pause?.();
  if (e.action === 'desk.resume') resume?.();
  let body;
  try {
    let args = e.args ?? {};
    let pad = null;
    // desktop_window {gamepad: off | on} (item 99): Gamepad control is this panel's setting (web/gamepad.js), so it
    // is applied here; Kriya Desktop gets only the window state, if one came with it.
    if (e.action === 'desk.dot' && args && typeof args === 'object' && 'gamepad' in args) {
      const { gamepad: want, ...rest } = args;
      if (want !== 'on' && want !== 'off') throw new Error('gamepad: on or off');
      if (typeof gamepad !== 'function') throw new Error('this panel has no gamepad control');
      pad = gamepad(want === 'on') ? 'on' : 'off';
      args = rest;
      if (!('state' in rest)) {
        body = { id: e.id, ok: true, result: { gamepad: pad } };
        await post?.(body);
        return body;
      }
    }
    const r = (await window.UPADesk.run(e.action, args)) ?? {};
    const result = pad && (r.result === undefined || (r.result && typeof r.result === 'object')) ? { ...(r.result ?? {}), gamepad: pad } : r.result;
    body = { id: e.id, ok: r.ok !== false && !r.error, ...(result !== undefined ? { result } : {}), ...(r.error ? { error: String(r.error) } : {}) };
    const file = fileOf(r.file);
    if (file) body.file = file;
  } catch (err) {
    body = { id: e.id, ok: false, error: String(err?.message ?? err) };
  }
  await post?.(body);
  return body;
}
