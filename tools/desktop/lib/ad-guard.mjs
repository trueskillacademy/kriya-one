// What the agent-desktop driver (ad-driver.mjs) never does, and what it asks about first. On top of guard.mjs (the words
// Kriya Host checks too): the server has the whole window here, so it can also judge a plain "OK" by the question the
// window asks, a key by what has the focus, and text by where it goes. Pure functions: no I/O.
import { commandKind, enterKind, outwardKind } from './guard.mjs';
import { readable, worded } from './ui-words.mjs';

const MESSAGING = /\b(whatsapp|telegram|signal|slack|discord|teams|skype|element|messenger|messages|gmail|outlook|thunderbird|evolution|geary|mail|chat|zoom)\b/i;
const BROWSER = /^(google[- ]?chrome.*|chrome|chromium.*|firefox.*|safari|microsoft edge.*|msedge.*|brave.*|opera.*|vivaldi.*|arc|librewolf|zen|duckduckgo)(\.exe)?$/i;
const FILES = /^(finder|explorer|file explorer|files|nautilus|org\.gnome\.nautilus|dolphin|thunar|nemo|pcmanfm.*)(\.exe)?$/i;
// The operating system asking the person something: permission, password, "run this program?". Only they answer.
const SYSTEM_APP = /^(securityagent|usernotificationcenter|coreservicesuiagent|coreautha|universalaccessauthwarn|loginwindow|localauthentication.*|screensaverengine|consent|credentialuibroker|logonui|lockapp|smartscreen|useraccountcontrolsettings|securityhealth.*|windows security|user account control|xdg-desktop-portal.*|xdg-permission.*|polkit.*|lxpolkit|gcr-prompter|gnome-keyring.*|seahorse|gnome-screensaver|kwalletd.*|kscreenlocker.*)(\.exe)?$/i;
const SYSTEM_TITLE = /^(user account control|windows security|authentication (is )?required|authenticate|unlock (login )?keyring|allow remote interaction\??|remote desktop)$/i;
const SETTINGS_APP = /^(system settings|system preferences|systemsettings|settings|gnome-control-center|applicationframehost)(\.exe)?$/i;
const PRIVACY = /\b(privacy|security|accessibility|screen (&|and) system audio recording|screen recording|input monitoring|full disk access|automation|touch id|face id|password|passkeys)\b/i;
const ASKS_ACCESS = /\b(would like to|wants to|is trying to|requests? (permission|access)|allow (this|the|“|"|')?.{0,60}\b(to|access))\b.{0,80}\b(access|control|record|use|find|send|connect|make changes|install|share|monitor|notifications?)\b/i;
const GRANTS = /^(allow|always allow|allow once|allow while using( the)? app|ok|yes|grant|grant access|continue|open system settings|run|run anyway|open|share)$/i;
const YES = /^(ok|okay|yes|confirm|continue|proceed|apply|done|accept|i agree|agree|do it|yes,.*)$/i;
const TRASH = /\b(move to (the )?(trash|bin|recycle bin)|empty (the )?(trash|bin|recycle bin)|clear (all|history|data)|reset|overwrite|replace)\b/i;
// Closing a window without keeping what is in it: there may be the user's own work in it.
const DROPS = /^(don['’]?t save|do not save|close without saving|discard( changes)?|delete|revert( changes)?)$/i;
const SECRET = /\b(pass ?(word|code|phrase)|passwort|kennwort|senha|parola|wachtwoord|lösenord|adgangskode|mot de passe|pin( code)?|cvv|cvc|security code|card number|one[- ]time (code|password)|verification code|otp|2fa|private key|recovery (key|phrase)|seed phrase)\b/i;
const SECRET_ELSEWHERE = /contraseña|hasło|heslo|пароль|密码|密碼|口令|パスワード|暗証番号|비밀번호|كلمة (المرور|السر)|סיסמה|पासवर्ड|পাসওয়ার্ড|ਪਾਸਵਰਡ|પાસવર્ડ|கடவுச்சொல்|పాస్‌?వర్డ్|ಪಾಸ್‌?ವರ್ಡ್|പാസ്‌?വേഡ്/iu;

const bare = (s) => String(s ?? '').trim();
export const isBrowser = (w) => BROWSER.test(bare(w?.app));
export const isFiles = (w) => FILES.test(bare(w?.app));
export const isMessaging = (w) => MESSAGING.test(`${w?.app ?? ''} ${w?.title ?? ''}`);

/** A window of the operating system that asks for a permission, a password or a go-ahead. */
export function isSystemPrompt(w) {
  if (SYSTEM_APP.test(bare(w?.app)) || SYSTEM_TITLE.test(bare(w?.title))) return true;
  return SETTINGS_APP.test(bare(w?.app)) && PRIVACY.test(bare(w?.title));
}

/** Kriya's own window (its app, or its panel in a browser): the approvals are answered there, by the user only. */
export function isOwnWindow(w, names = ['kriya']) {
  const app = bare(w?.app).toLowerCase();
  const title = bare(w?.title).toLowerCase();
  return names.map((n) => bare(n).toLowerCase()).filter(Boolean).some((n) => app === n || app.startsWith(`${n} `) || app.startsWith(`${n}-`) || (isBrowser(w) && title.includes(n)));
}

/** A field whose content is a secret: never read, never typed into. */
export const isSecret = (node) => (node.states ?? []).includes('secure') || /secure|password/i.test(node.role ?? '') || (isField(node) && [SECRET, SECRET_ELSEWHERE].some((re) => re.test(`${node.name ?? ''} ${node.description ?? ''}`.normalize('NFC'))));
export const isField = (node) => /^(textfield|textarea|textbox|searchfield|combobox|document|terminal|entry|spinbutton|incrementor|securetextfield)$/i.test(node?.role ?? '');

const SHEET_APP = /^(numbers|microsoft excel|excel|libreoffice calc|gnumeric)(\.exe)?$/i;
const CELL = /^(cell|gridcell|tablecell)$/i;
const PRESSED = /button|link|checkbox|switch|toggle|menu|tab$|slider|option|incrementor/i;
const focusedOnes = (obs) => obs.nodes.filter((n) => (n.states ?? []).includes('focused'));
/** What has the focus: the cell when a table and its cell both say so. */
export const focusOf = (obs) => focusedOnes(obs).find((n) => CELL.test(n.role ?? '')) ?? focusedOnes(obs)[0];
export const secretFocus = (obs) => focusedOnes(obs).some(isSecret);

const TERMINAL = /terminal|iterm|warp|ghostty|kitty|alacritty|wezterm|hyper|konsole|xterm|console|powershell|^(cmd|foot|tilix|terminator|st)(\.exe)?$/i;
const ITEM = /^(list|listbox|listitem|row|tablerow|cell|gridcell|tablecell|table|grid|tree|treeitem|outline|outlineitem|dialog|alert|sheet|window)$/i;
const asks = (obs) => !!obs.surface || obs.nodes.some((n) => /^(alert|dialog|sheet)$/.test(n.role));

/** Do keys go to the cells of a spreadsheet now, so that Tab and Enter only move on? Only in an app known for it (a cell in a
 * file manager or a database is not one), with the focus seen in it; never in a dialog, a chat or a page. */
export function isSheet(obs) {
  const w = obs.window;
  if (!w || obs.surface || obs.page || obs.blind || isMessaging(w) || isBrowser(w) || secretFocus(obs)) return false;
  const f = focusOf(obs);
  const app = SHEET_APP.test(bare(w.app)) || (/^soffice(\.bin|\.exe)?$/i.test(bare(w.app)) && /calc/i.test(w.title ?? ''));
  if (!app || !f || asks(obs)) return false;
  if (CELL.test(f.role ?? '')) return true;
  if (isDialog(obs)) return false;
  // Numbers and Excel edit a cell in a text box of their own; a search box is not one.
  return !PRESSED.test(f.role ?? '') && !/search|find|filter|name box/i.test(`${f.role} ${f.name ?? ''} ${f.description ?? ''}`);
}
/** A drawing area or another place without a field of its own: plain text may go there as keys. Not where single letters are
 * commands: a list, a dialog, a file manager, a mail app, a terminal. */
export function isCanvas(obs) {
  const f = focusOf(obs);
  const w = obs.window;
  if (!f || isField(f) || PRESSED.test(f.role ?? '') || ITEM.test(f.role ?? '') || obs.pageFocused || obs.blind || asks(obs) || secretFocus(obs)) return false;
  return !isMessaging(w) && !isBrowser(w) && !isFiles(w) && !TERMINAL.test(bare(w?.app)) && !dropButton(obs);
}
/** The button in this window that throws away unsaved work. A plain "Delete" is one only beside a "Save". */
export const dropButton = (obs) => obs.nodes.find((n) => /button/.test(n.role) && dropsWork(n, obs));
export const dropsWork = (n, obs) => DROPS.test(bare(n.name)) && (!/^delete$/i.test(bare(n.name)) || obs.nodes.some((x) => /button/.test(x.role) && /^save\b/i.test(bare(x.name))));

const texts = (nodes) => nodes.map((n) => bare(n.name)).filter(Boolean);
/** Does this window look like one question (a dialog), so that its plain text says what "OK" means? */
const isDialog = (obs) => !!obs.surface || obs.nodes.some((n) => /^(alert|dialog|sheet)$/.test(n.role)) || obs.nodes.length <= 25;

/** Pressing a button that hands an app a system permission: refused, whoever draws the dialog. */
export const grantsAccess = (label, obs) => GRANTS.test(bare(label)) && isDialog(obs) && ASKS_ACCESS.test(texts(obs.nodes).join(' ').slice(0, 2000));

// What only shows, opens or picks something, whatever it is called: rows, tabs, entries of a list, fields, a menu's title.
const HARMLESS = /^(listitem|row|tablerow|cell|gridcell|columnheader|treeitem|outlineitem|tab|option|radiobutton|menubaritem|menubutton|popupbutton|disclosuretriangle|scrollarea|slider|image)$/i;
const understood = (x) => readable(x) || !!outwardKind(x) || TRASH.test(x) || YES.test(x) || GRANTS.test(x);
/** The words of this window's controls (in a dialog, its text too) are mostly ones Kriya can't read. */
export function foreign(obs) {
  const ask = isDialog(obs);
  const said = obs.nodes.filter((n) => worded(n.name) && (/button|menuitem|menubar|link|checkbox|switch|toggle|tab|heading/i.test(n.role) || (ask && /text/i.test(n.role) && !isField(n)))).map((n) => n.name);
  return said.length > 0 && said.filter((x) => !understood(x)).length * 2 >= said.length;
}

/** What a click on this element does that needs the user's approval: send | pay | delete | install | "", or unknown: its words are not ones Kriya can read. */
export function clickKind(node, obs) {
  const label = `${node.name ?? ''} ${node.description ?? ''}`.trim();
  const kind = outwardKind(label) || (TRASH.test(label) || DROPS.test(bare(node.name)) ? 'delete' : '');
  if (kind) return kind;
  if (!label && /button/.test(node.role ?? '') && isMessaging(obs.window)) return 'send'; // an icon without a name in a chat app
  if (YES.test(label) && isDialog(obs)) {
    const q = [obs.window?.title, ...texts(obs.nodes)].join(' ').slice(0, 2000);
    return outwardKind(q) || (TRASH.test(q) ? 'delete' : '') || (foreign(obs) ? 'unknown' : '');
  }
  if (HARMLESS.test(node.role ?? '') || isField(node)) return '';
  if (!label) return /button/.test(node.role ?? '') && foreign(obs) ? 'unknown' : '';
  return readable(label) ? '' : 'unknown';
}

const lastLine = (n) => (n ? String(n.value ?? '').trimEnd().split('\n').at(-1) : '');

const MANY_LINES = /textarea|document|terminal/i;
/** Text typed into this window (field: where, with the text it has now): a command that installs or deletes, also when only its
 * last piece is typed now, or a line break that sends in a chat app. */
export function typeKinds(text, enter, obs, field = null) {
  const w = { app: obs.window?.app, title: obs.window?.title };
  const had = String(field?.value ?? '').split('\n').at(-1);
  const kinds = [commandKind(text) || commandKind(had + text)];
  if ((enter || /[\r\n]/.test(text)) && (enterKind('Enter', w) || isMessaging(w))) kinds.push('send');
  else if (/[\r\n]/.test(text) && field && !MANY_LINES.test(field.role ?? '') && foreign(obs)) kinds.push('unknown');
  return [...new Set(kinds.filter(Boolean))];
}

const MODS = { ctrl: 'ctrl', control: 'ctrl', shift: 'shift', alt: 'alt', option: 'alt', opt: 'alt', cmd: 'cmd', command: 'cmd', meta: 'cmd', super: 'cmd', win: 'cmd', windows: 'cmd' };
const KEYS = { enter: 'return', return: 'return', esc: 'escape', escape: 'escape', del: 'forwarddelete', delete: 'forwarddelete', backspace: 'backspace', pgdn: 'pagedown', pagedown: 'pagedown', pgup: 'pageup', pageup: 'pageup', arrowup: 'up', arrowdown: 'down', arrowleft: 'left', arrowright: 'right', spacebar: 'space' };

/** "Ctrl+S" → {combo: "ctrl+s", mods, key}; null when it isn't one chord. "delete" is the key that deletes forwards. */
export function parseKeys(keys) {
  const parts = String(keys ?? '').replace(/\s+/g, '').toLowerCase().split('+');
  const raw = parts.pop();
  if (!raw || !/^([a-z0-9]|f([1-9]|1[0-2])|[a-z]{2,14}|[-=[\]\\;',./`])$/.test(raw)) return null;
  const mods = [];
  for (const p of parts) {
    if (!MODS[p]) return null;
    if (!mods.includes(MODS[p])) mods.push(MODS[p]);
  }
  if (MODS[raw]) return null; // a modifier alone opens menus and overviews: name what to open instead
  const key = KEYS[raw] ?? raw;
  return { combo: [...mods, key].join('+'), mods, key };
}

/** Chords that lock, log out, switch the session or open the system's own controls. */
export function blockedKeys({ mods, key }, platform = process.platform) {
  const has = (...m) => m.every((x) => mods.includes(x));
  if (platform === 'darwin') {
    if (has('cmd') && ['tab', 'space'].includes(key)) return true; // the app switcher, Spotlight: desktop_focus / desktop_open
    if (key === 'q' && has('cmd') && (has('ctrl') || has('shift'))) return true; // lock, log out
    return has('alt', 'cmd') && ['escape', 'eject'].includes(key);
  }
  if (has('cmd')) return true; // the Windows / Super key: lock, Run, the desktop, the shell's own panels
  if (has('alt') && ['tab', 'escape', 'f2'].includes(key)) return true;
  if (has('ctrl', 'alt') && (['forwarddelete', 'backspace', 'l', 't'].includes(key) || /^f\d+$/.test(key))) return true;
  return has('ctrl', 'shift') && key === 'escape';
}

/** What pressing this chord does that needs the user's approval, given what has the focus. */
export function keyKind(k, obs) {
  const f = focusOf(obs);
  // "Save your changes?": its buttons have keys of their own (cmd+d, alt+n, a plain n), so any other key may be one.
  if (isDialog(obs) && !['escape', 'tab', 'up', 'down', 'left', 'right', 'return', 'space'].includes(k.key) && !(f && isField(f) && !k.mods.some((m) => m !== 'shift')) && obs.nodes.some((n) => /button/.test(n.role) && DROPS.test(bare(n.name)))) return 'delete';
  if (k.key === 'return') {
    if (isMessaging(obs.window)) return 'send';
    if (f && !isField(f)) return clickKind(f, obs);
    const c = commandKind(lastLine(f)); // the command this Enter runs, however it got there
    if (c) return c;
    // Enter in a dialog presses its default button, whatever has the focus.
    if (isDialog(obs)) for (const n of obs.nodes) if (/button/.test(n.role) && outwardKind(n.name ?? '')) return outwardKind(n.name);
    if ((isDialog(obs) || !MANY_LINES.test(f?.role ?? '')) && foreign(obs)) return 'unknown';
    return '';
  }
  if (k.key === 'space' && !k.mods.length && f && !isField(f)) return clickKind(f, obs);
  if (['forwarddelete', 'backspace'].includes(k.key) && !(f && isField(f)) && (FILES.test(bare(obs.window?.app)) || isMessaging(obs.window) || foreign(obs))) return FILES.test(bare(obs.window?.app)) || isMessaging(obs.window) ? 'delete' : 'unknown';
  if (k.key === 'd' && k.mods.includes('cmd') && k.mods.includes('shift') && isMessaging(obs.window)) return 'send'; // Apple Mail
  return '';
}
