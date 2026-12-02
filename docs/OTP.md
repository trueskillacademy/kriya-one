# One-time codes

An agent's browser often stops at "enter the code we sent you". With the user's per-site approval it can get that code
by itself, from three places. All three are **off by default** (launchpad → Settings → One-time codes, each user for
their own agents), every use and refusal is in the vault's audit log (Settings → Vault → Recent uses), and the code goes
from page to page through the agent server: never into the Claude session (its context, transcript, tool results or
logs). The session only hears one line: `filled the code from the email from <sender>`.

```
browser_fill_otp({source, entry?, target?})      web-browser tool (lib/handoff.mjs): focuses the code box, names its tab
   └─▶ otp_fill verb (server/otp.ts, the agent server, user upa; tools only)
          email ── launchpad: POST /agent-api/otp/allow {host} → the user's rule for this site {sender, kind}
                   first use for the site in this Claude session: an approval card
                   a background tab in the agent's browser: Gmail search from:(<sender>) → the newest fresh mail → its
                   code (or, kind "link", the verification link on that site) → tab closed
          sms  ──  launchpad: POST /agent-api/otp/sms {host} → a code the phone forwarded from an allowed sender
          totp ──  vault_fill: the launchpad computes the current code from the entry's authenticator secret
       └─▶ typed into the focused field (CDP Input.insertText), masked and marked like a vault value; or the link opened
           in the tab. The answer: "filled the code from the email from otp@bank.example" / "… from the SMS from
           VM-HDFCBK" / "filled the authenticator code of Bank 2FA" / "opened the verification link from the email from …"
```

If a source is off, the site has no rule, or nothing arrives within `wait_s` (default 60 s), nothing is typed and the
agent should use `browser_handoff` (docs/BROWSER-HANDOFF.md).

## (a) From email: the mailbox in the agent's browser

- **Rule**: `{site, sender, kind}`: for pages on `site` (or a subdomain), read mail from `sender` (an address
  `otp@bank.example`, or a domain `@bank.example` / `bank.example`, subdomains included), and take its `code`
  (4–8 digits after a word like code/OTP/verification, else the only such number; `123 456` and `123-456` count) or its
  `link` (a link on `site` whose text or URL looks like verify/confirm/sign in/…).
- **The mailbox** is the one the agent's browser is signed in to: Gmail web (the user signs in once through the live
  view; the login is shared by every session). `UPA_OTP_MAILBOX_URL` (`…{q}…`) points elsewhere, e.g. a Gmail account
  other than `/u/0/`; the reader expects Gmail's search page (rows `tr.zA`, the message body `div.a3s`).
- **Freshness**: only the newest mail from the sender, and only if it is no older than `max_age_min` (default 15). A
  code (or link) typed once is remembered (a hash, in memory) and never typed again, so an old mail can't be replayed;
  the agent waits for the new one (polling every 3 s up to `wait_s`).
- **What the session can still see**: after a link is opened, the page the site redirects to (as with any page).

## (b) From SMS: the Kriya phone app forwards them

The Android app (separate repo) reads incoming SMS (with the user's permission) and forwards **only** those from
senders the user allowed, to the launchpad. The launchpad checks the sender again, keeps **only the code** (not the
message), **in memory only**, for 10 minutes, and hands it out once, to an agent of that user, for a page on the rule's
site.

### The endpoint

```
POST <launchpad>/api/device/sms
Authorization: Bearer upad_…            the app's device token (My account → Kriya app; a staff phone, it has an owner)
Content-Type: application/json

{"from": "VM-HDFCBK", "body": "804613 is your OTP to log in to NetBanking. Do not share it.", "received_at": "2026-10-30T09:12:44Z"}
```

| Answer | When |
|---|---|
| `200 {"accepted": true}` | kept (audited "received", without the code) |
| `200 {"accepted": false, "reason": "…"}` | SMS codes off for this user, sender not allowed, no code in it, older than 10 min (audited; the app may stop forwarding that sender) |
| `401` | unknown or revoked device token |
| `403` | an admin device without an owner: pair the phone with the staff account |
| `400` | `from` or `body` missing; `body` over 2000 characters is cut |

### What the app does

1. A setting **"Forward SMS codes"**, off by default; turning it on asks for `RECEIVE_SMS` and shows the allowed
   senders. It fetches them from the launchpad's settings (`GET /api/otp` with the user's session, `sms.rules[].sender`)
   or lets the user type them; it forwards only matching senders (the launchpad checks again anyway).
2. **Sender matching** (the same rule as the launchpad's `smsSenderMatches`): case-insensitive, spaces ignored; an
   alphanumeric rule matches the sender id exactly or one of its dash-separated parts (`HDFCBK` matches `VM-HDFCBK` and
   `AD-HDFCBK-S`); a phone-number rule matches on the last 10 digits.
3. Forward at once (a `BroadcastReceiver` for `SMS_RECEIVED`, a short `WorkManager` job when offline, dropped after 10
   minutes). Never store the message; never log its body.
4. Optional: a quiet notification "Code from VM-HDFCBK sent to your assistant" so the user knows.

## (c) Authenticator (TOTP) codes from the vault

A vault field can be of the kind **Authenticator**: the user pastes the 2-step secret a site shows under its QR code
(`JBSW Y3DP …`) or the QR code's `otpauth://totp/…` link (6–8 digits, 10–300 s period, SHA1/SHA256/SHA512). The
launchpad stores it encrypted like any value and never releases it: `POST /agent-api/vault/reveal` for such a field
answers the **current code** (`{type: "totp", value: "<code>", valid_for: <s>}`), only while the owner has
"Authenticator codes" on, only for the entry's sites, and refuses `purpose: "check"`. The agent types it with
`browser_fill_otp({source: "totp", entry})` (or `browser_fill_secret` on that field), with the vault's first-use approval;
a code about to expire (< 3 s) is fetched again for the next period. RFC 6238 test vectors are in
`launchpad/test/otp.test.ts`.

## Routes

| Route | Auth | |
|---|---|---|
| `GET /api/otp`, `PUT /api/otp {email: {on, rules: [{site, sender, kind}]}, sms: {on, rules: [{site, sender}]}, totp: {on}}` | staff session (any user, their own) | the settings (`_launchpad/otp.json`, 0600), audited `otp.settings` |
| `POST /api/device/sms` | device token | above |
| `POST /agent-api/otp/allow {source: "email", host, session, browser_session}` | agent token | the rule, or 403 (audited) |
| `POST /agent-api/otp/sms {host, since?}` | agent token | `{ok, code, sender}` once, or `{ok: false, waiting, senders}`, or 403 |
| `POST /agent-api/otp/outcome {source, host, sender, result}` | agent token | audit |
| verb `otp_fill {source, target_id, browser_session?, entry?, wait_s?, max_age_min?}` | tools only | |

## Tests

`launchpad/test/otp.test.ts` (TOTP vectors and a fake secret's known code, settings, SMS rules, the vault field),
`test/otp-browser.test.ts` (real Chromium, a fake Gmail-shaped mailbox and a fake launchpad: the code lands in the page
and nowhere else, used codes aren't typed twice, link rules, SMS, TOTP), `launchpad/test/otp.browser.mjs` (the settings
sheet and the Authenticator field, light and dark, desktop and phone).
