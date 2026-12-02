// Payment and PIN screens on the user's real phone (docs/PHONE-LINK.md 4.6): the assistant never types a UPI PIN,
// card PIN, CVV or password there, nor finishes a payment. A screen that looks like one is handed to the user: the
// verb does nothing and its result says to ask them. Plain functions over the UI rows (lib/ui.mjs nodes).
import { label } from './ui.mjs';

// UPI and wallet apps, the NPCI PIN pad (the "common library" every UPI app opens), and banks by their package names.
export const PAY_PKG = /^(in\.org\.npci\.|org\.npci\.|com\.google\.android\.apps\.nbu\.paisa|com\.phonepe\.|net\.one97\.paytm|com\.mobikwik|com\.freecharge|com\.dreamplug\.|money\.super\.|com\.bhim|in\.amazon\.mShop\.android\.shopping|com\.whatsapp\.payments)/;
export const BANK_PKG = /(^|\.)(sbi|hdfc|icici|axis|axismobile|kotak|yesbank|pnb|bankofbaroda|bob|canara|idfc|indusind|federal|unionbank|aubank|rbl|bank|banking|netbanking|imobile)(\.|$)/i;
// The PIN pad's own words, and the payment step's confirmation.
export const PIN_TEXT = /\b(enter (your )?(4|6)?[- ]?digit (upi )?pin|enter (your )?(upi |atm |card |transaction |t)?pin|upi pin|m-?pin|cvv|card verification|enter passcode|set (your )?upi pin|confirm (your )?upi pin)\b/i;

/** Why this screen is the user's to handle (a short reason), or null. `nodes`: the UI dump; `pkg`: the app in front. */
export function sensitiveScreen(nodes = [], pkg = '') {
  const app = pkg || nodes.find((n) => n.pkg && n.pkg !== 'com.android.systemui')?.pkg || '';
  const text = nodes.map((n) => label(n)).join('\n');
  if (PIN_TEXT.test(text)) return 'a PIN / CVV screen';
  const payApp = PAY_PKG.test(app) || BANK_PKG.test(app);
  if (payApp && nodes.some((n) => n.password)) return 'a password field in a payment or banking app';
  // A number pad (the digits 0–9 as separate keys) in a payment or banking app: a PIN pad.
  const digits = new Set(nodes.map((n) => label(n).trim()).filter((l) => /^\d$/.test(l)));
  if (payApp && digits.size >= 10) return 'a PIN pad in a payment app';
  if (nodes.some((n) => n.password && n.focus)) return 'a password field';
  return null;
}

/** The result line of a screen handed to the user. */
export const handToUser = (name, why) => `hand to the user: this is ${why} on ${name}. Don't tap, type or pay here: ask the user to finish it themselves on the phone (in the live view or in their hand), then continue.`;
