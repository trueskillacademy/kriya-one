# Google Cloud CLI (Settings → Sign-ins → Google Cloud CLI)

Google's `gcloud`, installed on demand on a computer where Kriya runs natively (Linux x64 and arm64, Mac with Apple chip
or Intel, Windows x64). It is not part of Kriya's own download. In the container the card says it isn't available.

Files: `server/gcloudtool.ts` (install), `server/gcloudaccount.ts` (sign-in, approvals, runs), `server/gcloudverbs.ts`
(the `gcloud_run` verb), `web/one/cards/gcloud.js` (the card).

## Install

- Google's versioned archive for this computer, pinned by size and SHA-256 in `GCLOUD_PINS`. On a Mac the archive has no
  Python, so Kriya's pinned standalone CPython comes with it, into the same folder.
- Unpacked in Node into a staging folder beside the target. Absolute paths, `..`, and links that leave the folder are
  refused; from the Windows zip no link is made at all. `gcloud version` must answer with the pinned version; then the
  folder is renamed into place. If anything fails, the older copy stays and nothing half done does.
- It goes to `~/Kriya/tools/gcloud`, with a starter at `~/Kriya/bin/gcloud`. That folder is already on the PATH of the
  assistant and its workers. No administrator, no change to shell files, and your own `gcloud` and `~/.config/gcloud` stay.
- Usage reports, update checks, surveys and log files are off. Only `gcloud` gets a starter, not `gsutil` (use
  `gcloud storage`) or `bq`.
- A new version: change `GCLOUD_VERSION` and the five pins together. The card then offers **Update**.

## Sign-in

The server runs `gcloud auth login --no-launch-browser` with a private settings folder and an environment built from
nothing. The card shows Google's link, which works on any device, and takes the code Google shows. The refresh token is then
sealed with the vault's key in `.one/gcloud-secrets.json` (`0600`) and gcloud's own copy is deleted. The account, project
and waiting approvals are in `.one/gcloud.json`, without a token. Neither file is in the portable backup. Sign out ends
the sign-in at Google and deletes it here.

## What runs, and what waits for an approval

`gcloud` on the PATH is **not signed in**. Signed-in commands run only through the verb `gcloud_run`, in the server:

| | |
|---|---|
| A command in the `READS` list, with only flags in `READ_FLAGS` | runs at once |
| Every other command | an approval card with the exact command, account, project and folder; it runs once, after Approve |
| `auth`, `config`, `init`, `components`, `interactive`, ssh and tunnel commands; `--account`, `--configuration`, `--flags-file`, `--access-token-file`, `--log-http` … | refused |

A run is in the command sandbox with an access token for one hour at most, in a file of its own that is deleted after.
It sees one work folder if one was named, which must be the same as when the card was shown. Tokens are taken out of
the output. Workers that read untrusted content, and the meeting coach, can't use the verb. A run that a restart cut off is reported, never repeated.

**What this doesn't stop:**

- What a read command returns (names, addresses, log lines) goes to the assistant without a question.
- Someone who gives the assistant other Google credentials (a key file, a token in a chat) lets it use them outside this path,
  with the `gcloud` on the PATH or any other program.
- The starter refuses `auth login` and `init` only as a hint. A sign-in made around it is a separate one.
- An approved command can do everything the signed-in account may do in that one command. Kriya can't undo it.
- With `KRIYA_NATIVE_GUARD=unguarded` there is no sandbox, and a program that runs as you can reach Kriya's files.
