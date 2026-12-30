# AI agents can use this app

A small server next to a web app on Firebase: an AI agent signs in for a person (OAuth 2.1, MCP 2026-07-28) and uses the
app's verbs. Kriya puts these files into `agents/` of the app. **Only `verbs.mjs` is the app's own.** When the app is
published, Kriya takes everything else from its own copy again.

    node check.mjs     # can verbs.mjs be read, and what will agents see (with npm ci: the inputs too)

## Whose rights count

A verb never gets the server's own access to the database. It gets a connection that is signed in **as the person**
(`server/person.mjs`), so `firestore.rules` decide about every read and write, exactly as they do in the browser. A verb
can't reach what the person can't. In the rules, `request.auth.token.kriya_agent == true` means an agent is asking.
A verb marked `read` gets only the functions that read (`READS` in `server/verbs.mjs`).

## What is kept

One document for each permission in `kriya_agents`: who, which client, what it may do, and hashes of its tokens. Never a
token. No rule may open this collection; nothing matches it, so it is shut. There is no secret key or password anywhere.

- code: 1 minute, once. Used twice: the permission ends.
- access token: 15 minutes, for this app only.
- refresh token: 30 days, new each time. An old one used again: the permission ends. After a year the person is asked again.

People see and take back permissions at `/oauth/access`. Link it in the app.

## Where to look first

`server/grants.mjs` (codes and tokens), `server/oauth.mjs` (consent), `server/client.mjs` (who asks; the only place that
calls an address a stranger chose), `server/person.mjs` (whose rights). Tests: `test/webapp-agents*.test.ts` in Kriya.
