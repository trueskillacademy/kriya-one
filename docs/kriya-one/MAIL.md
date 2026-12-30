# Mail accounts (Settings → Sign-ins → Email)

The `mail` tool (`tools/mail`, called `gmail` before; that name still works everywhere) reads, sorts and drafts in one or
more mailboxes and sends after an approval. This page: the accounts, Microsoft, and what keeps a send safe.

## Accounts

| Id | What | Where its sign-in is |
|---|---|---|
| `gmail` | the Gmail (or IMAP mailbox) set up before there were several | the vault entry or `UPA_IMAP_USER` / `UPA_IMAP_PASSWORD`, as before |
| `gmail-2`, … | a Gmail added in Settings (app password, checked at Gmail first) | a vault entry; `.one/mail.json` names it |
| `outlook-1`, … | Outlook.com, Hotmail, Live | the refresh token in `.one/mail.json` (0600) |
| `m365-1`, … | Microsoft 365, work or school | the same |

- A number is never given out twice. Message ids of an added account start with its id (`outlook-1~…`), and work on no other.
- One account: nobody names it. Several: a read without `account` uses the first and lists the others; a draft and a send
  have to say which.
- Access tokens are only in memory. No token or password is in a result, a page, a log or the portable backup.
- Removing an added account deletes its sign-in here. The first Gmail is only switched off (**Use it again**): its
  settings may also serve email automations.

## Microsoft: one setting

Outlook needs an app registered at Microsoft. Its **Application (client) ID** is the one setting:
`MICROSOFT_CLIENT_ID`, in the server's environment or in **Settings → Secrets**. It is not a secret, and there is no
client secret. **The released Kriya One has none, so Outlook and Microsoft 365 can't be used in it yet**: Settings says so in one
sentence and shows no button.

The registration: accounts in any organisation **and** personal Microsoft accounts; platform **Mobile and desktop
applications** with the redirect `http://localhost/api/mail-signin/callback`; **Allow public client flows: Yes**; delegated
Microsoft Graph permissions `User.Read`, `Mail.ReadWrite`, `Mail.Send`, `offline_access`.

- Kriya opened on its own computer over `http://localhost` or `http://127.0.0.1`: the authorization code flow with PKCE;
  the browser comes back by itself. The callback needs no cookie: a random state that counts once is the proof.
- From another device, over https, or in a container: a code to type at Microsoft.
- A company that wants its administrator to agree: the card says so, with a text to send and the admin consent address.
- Microsoft no longer accepts a sign-in: the account shows **Signed out**; **Sign in again** takes only the same person.

## Sending

`server/mailbox.ts` checks, whoever calls: the approval is approved and unused; its text names the draft id, every recipient
and the subject; its `From:` line (above the subject) is the sending account; then `guard.outwardCheck`. The `From:` line
may be missing only for `gmail`, in an approval asked for while no other account existed.

Gmail gives a draft a new id with every save, so its id stands for its content. Outlook keeps the id, so there the tool's id
ends in a fingerprint of the sender, recipients, reply address, subject, body and attachments (name, size, type). A draft
changed after the approval is refused. The message that was checked is what is sent, not "that draft".

An approval sends once. `state/mail-sent.json` says `sending` before the message is handed over and `sent` after it. Only a
clear refusal (an SMTP error code, a 4xx from Graph) frees the approval again. After a lost connection, a 5xx from Graph or a
stop of the server the mail may have been sent: the answer says so, and another try needs a new approval.

## In the code

`server/mailaccounts.ts` accounts and sign-in · `server/msgraph.ts` Graph · `server/mailbox.ts` choosing the account, Gmail,
sending · `web/one/cards/mail.js` the card. Tests: `test/mail-accounts.test.ts`, `test/mail-accounts-browser.test.ts`,
`test/mail-upgrade.test.ts`, with `tools/mail/test/fake-gmail.mjs` and `fake-microsoft.mjs`. For tests only:
`KRIYA_MICROSOFT_LOGIN_URL`, `KRIYA_GRAPH_URL`, `KRIYA_MICROSOFT_POLL_UNIT_MS`, `KRIYA_GMAIL_IMAP`, `KRIYA_GMAIL_SMTP`.
