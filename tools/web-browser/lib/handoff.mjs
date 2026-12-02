// Hand-offs and one-time codes (docs/BROWSER-HANDOFF.md, docs/OTP.md): browser_handoff hands the session's tab to the
// user (they are notified on their phone and panels, with a link to the live view in take-control mode) and
// browser_fill_otp types a one-time code the agent server fetched (email, SMS, authenticator) without the session
// ever seeing it. The agent server does the work (browser_handoff and otp_fill verbs); this only names the tab.
import { act, mark, pageLine } from './act.mjs';
import { getSession, saveSession } from './browser.mjs';

/** Open (or focus) the session's live view on the canvas; its item id. */
export async function showLive(upa, tab, s) {
  const open = (item) => upa('canvas_open_tool', { tool: 'web-browser', title: `Browser · ${s}`, ...(item ? { item_id: item } : {}), state: { session: s, opened: Date.now() }, focus: true });
  const prev = getSession(s)?.item;
  const r = await open(prev).catch((e) => {
    if (!prev) throw e;
    return open(null); // closed by the user: open a fresh one
  });
  saveSession(s, { item: r.item_id });
  return r.item_id;
}

export function registerHandoffTools(server, { z, serial, text, upa, note, SESSION, S }) {
  server.registerTool(
    'browser_handoff',
    {
      description:
        'Hand the browser to the user when only they can go on: a CAPTCHA, a one-time code you can\'t get with browser_fill_otp, an "is this you?" check, a login only they may do. ' +
        'They get a notification on their phone and open panels that opens this session\'s live view in take-control mode; when they press "Done, hand back", ' +
        '"[browser handoff done · <session>]" arrives in your inbox. End your turn after calling it and carry on from the inbox item (look at the page first). ' +
        'Reminds them every `remind_min` minutes (default 5), gives up after `timeout_min` (default 30: "[browser handoff timed out · <session>]"). `cancel: true` withdraws a waiting one. ' +
        'For a password or code with no vault entry, click into the field first: the banner offers "Dictate secret" (they say it, it is typed; you only get "[secure dictation · <session>] … typed N characters").' + S,
      inputSchema: {
        reason: z.string().max(300).optional().describe('What the user must do, in a few words: "solve the CAPTCHA on the login page", "approve the sign-in on your phone"'),
        remind_min: z.number().min(0.01).max(240).optional(),
        timeout_min: z.number().min(0.02).max(1440).optional(),
        cancel: z.boolean().optional(),
        session: SESSION,
      },
    },
    serial(async (a, tab, s) => {
      if (a.cancel) return text((await upa('browser_handoff_cancel', { session: s })).text);
      if (!a.reason?.trim()) return text('say what the user must do (reason)');
      await tab.attach({ create: true });
      const item = await showLive(upa, tab, s).catch(() => null);
      const r = await upa('browser_handoff', { session: s, reason: a.reason, target_id: tab.id, ...(item ? { item_id: item } : {}), ...(a.remind_min ? { remind_min: a.remind_min } : {}), ...(a.timeout_min ? { timeout_min: a.timeout_min } : {}) });
      mark(tab, { kind: 'status', text: `Waiting for you: ${a.reason}` });
      return text(`${r.text} Page: ${pageLine(await tab.info())}`);
    }),
  );

  server.registerTool(
    'browser_fill_otp',
    {
      description:
        `Type a one-time code into a field of the current page without you ever seeing it, where the user allowed it (${process.env.KRIYA_MODE === 'one' ? 'Kriya One settings → One-time codes; SMS is not in Kriya One yet' : 'launchpad Settings → One-time codes'}; all off by default): ` +
        'source "email": the newest code (or verification link: it is opened in this tab) from the sender the user named for this site, read from the mailbox this browser is signed in to (Gmail); ' +
        '"sms": a code the user\'s phone forwarded; "totp": an authenticator code from a vault entry with an authenticator secret (`entry`). ' +
        'Waits up to `wait_s` (default 60) for the mail or SMS. The first use for a site in your session asks the user. Returns e.g. "filled the code from the email from <sender>". If it is refused or nothing arrives, use browser_handoff.' + S,
      inputSchema: {
        source: z.enum(['email', 'sms', 'totp']),
        entry: z.string().optional().describe('totp: the vault entry with the authenticator secret'),
        target: z.string().optional().describe('The code box, in plain words ("the verification code box"); default: the field that has the focus'),
        wait_s: z.number().min(0).max(180).optional(),
        session: SESSION,
      },
    },
    serial(async (a, tab, s) => {
      await tab.attach();
      if (a.target) {
        const clicked = await act(tab, `click ${a.target}`);
        if (/FAILED/.test(clicked)) return text(`nothing typed: ${clicked}`);
      }
      const r = await upa('otp_fill', { source: a.source, target_id: tab.id, browser_session: s, ...(a.entry ? { entry: a.entry } : {}), ...(a.wait_s !== undefined ? { wait_s: a.wait_s } : {}) });
      mark(tab, { kind: 'status', text: r.text });
      return text(r.text + note(s));
    }),
  );
}
