// What needs the user's approval on their desktop (the same rules as Kriya Host's, host/desk.go, which checks again):
// a click on something that sends, pays, deletes or installs; typing an install / delete command; Enter (or
// Ctrl+Enter) in a messaging or mail app, which sends. Each needs an APPROVED request_approval({action:
// "desktop.<kind>", target: <the app>}) checked with outward_check before the step.

const SEND = /\b(send|post|publish|reply|submit|share|tweet|comment|forward)\b/i;
const PAY = /\b(pay|buy|checkout|check out|place order|purchase|transfer|donate|subscribe|confirm payment)\b/i;
const DELETE = /\b(delete|remove|erase|empty trash|discard|uninstall|format|wipe)\b/i;
const INSTALL = /\b(install|upgrade|update all|get the app)\b/i;
const CMD_INSTALL = /\b(sudo|apt(-get)?\s+(install|upgrade|dist-upgrade)|snap\s+install|flatpak\s+install|pip3?\s+install|npm\s+(i|install)\s+-g|curl[^|]*\|\s*(ba)?sh|wget[^|]*\|\s*(ba)?sh|dpkg\s+-i)\b/i;
const CMD_DELETE = /(\brm\s+-[a-z]*[rf]|\bapt(-get)?\s+(remove|purge|autoremove)\b|\bsnap\s+remove\b|\bflatpak\s+uninstall\b|\bmkfs\b|\bdd\s+if=|\bshred\b)/i;
// Apps where Enter sends what was typed.
const MESSAGING = /\b(whatsapp|telegram|signal|slack|discord|teams|skype|element|messenger|messages|gmail|outlook|thunderbird|evolution|geary|mail|chat|zoom)\b/i;

export const KINDS = ['send', 'pay', 'delete', 'install'];

/** A click on an element with this label: "pay" | "install" | "delete" | "send" | "". */
export function outwardKind(label) {
  const s = String(label ?? '');
  if (PAY.test(s)) return 'pay';
  if (INSTALL.test(s)) return 'install';
  if (DELETE.test(s)) return 'delete';
  if (SEND.test(s)) return 'send';
  return '';
}

/** Typed text that is an install / delete command (a terminal). */
export function commandKind(text) {
  const s = String(text ?? '');
  if (CMD_DELETE.test(s)) return 'delete';
  if (CMD_INSTALL.test(s)) return 'install';
  return '';
}

/** Enter / Ctrl+Enter in a messaging or mail app (window: {app, title}): "send", else "". */
export function enterKind(keys, window) {
  if (!/^(ctrl\+|control\+|shift\+)?(enter|return)$/i.test(String(keys ?? '').replace(/\s+/g, ''))) return '';
  const w = `${window?.app ?? ''} ${window?.title ?? ''}`;
  return MESSAGING.test(w) ? 'send' : '';
}

const clip = (s, n) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));

/** The line that tells the agent how to ask. */
export function askLine(kind, what, app) {
  const verb = { send: 'sends or posts', pay: 'pays or orders', delete: 'deletes', install: 'installs or changes the system', unknown: 'may send, pay or delete something: Kriya does not know its words' }[kind] ?? 'acts outward';
  const target = clip(app || 'the desktop', kind === 'unknown' ? 90 : 40).replace(/"/g, "'");
  return `not done: ${clip(what, 80)} ${verb}. Ask the user first: request_approval({title: "${clip(what, 50).replace(/"/g, "'")}${kind === 'unknown' ? ` (${target})` : ` in ${target}`}", details: "<what exactly, to whom / how much>", action: "desktop.${kind}", target: "${target}"}), end your turn, then do it again with approval_id.`;
}
