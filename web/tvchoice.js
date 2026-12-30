// Is this screen a TV (docs: TV layout)? ?tv=1 (or 0) in the address, else the choice kept in this browser. For Classic's layout
// (web/app/layout.js), and in both views for the clicker helper of a TV's computer (web/clicker.js bridgeTv).
const param = new URLSearchParams(location.search).get('tv');
export const tvParam = () => (param === '1' ? true : param === '0' ? false : null);
export function tvSaved() {
  try {
    return localStorage.getItem('upa.tv') === '1';
  } catch {
    return false;
  }
}
export function saveTv(on) {
  try {
    localStorage.setItem('upa.tv', on ? '1' : '0');
  } catch {}
}
