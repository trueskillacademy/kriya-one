// What stands in the message box, unsent, over a switch between Classic and the OS view in a browser, where one page makes
// way for the other: the text and the files that are uploaded. Kept in this tab only, and gone once it is back in a box. In
// the desktop app both pages stay, so there it only matters when a page is loaded again.
const KEY = 'kriya-draft';
const boxes = [];

/** b: { input, files() → the box's attachments, put({ text, files }), here: false for a box that is not on this screen } */
export function keepDraft(b) {
  boxes.push(b);
  if (b.here !== false) back(b);
}
function back(b) {
  try {
    const was = JSON.parse(sessionStorage.getItem(KEY));
    sessionStorage.removeItem(KEY);
    if (was && (was.text || was.files?.length)) b.put({ text: String(was.text ?? ''), files: was.files ?? [] });
  } catch {}
}
addEventListener('pagehide', () => {
  const text = boxes.map((b) => b.input.value).filter((t) => t.trim()).join('\n');
  const files = boxes.flatMap((b) => b.files()).filter((a) => a.status === 'done').map(({ key, name, size, path }) => ({ key, name, size, path }));
  try {
    if (text || files.length) sessionStorage.setItem(KEY, JSON.stringify({ text, files }));
    else sessionStorage.removeItem(KEY);
  } catch {}
});
// The browser brought this page back as it was, with its box: what it kept is there already.
addEventListener('pageshow', (e) => {
  try {
    if (e.persisted) sessionStorage.removeItem(KEY);
  } catch {}
});
