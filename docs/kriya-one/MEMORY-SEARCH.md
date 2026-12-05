# Searchable long-term memory (0.4.12)

What the assistant said and was told before a compaction is no longer gone: the chat is archived as it was, and the
master can search it, with its memory files, by keyword and by meaning. Ideas borrowed from MemPalace (MIT); MemPalace
itself is not bundled. Code: `server/memsearch.ts`, `server/memlog.ts`, `tools/file-search/lib/index.mjs`.

## The chat archive

- Before a compaction replaces the chat (`compact()` in `server/master.ts`, by hand, by the assistant, by
  auto-compaction or before a model switch), the messages since the last archive are written to
  `$UPA_HOME/state/chat-archive/YYYY-MM-DD-<n>.md` (the day of the compaction; `n` counts that day's archives): a
  frontmatter (archived, reason, from, to, messages) and each message as `### you · <ISO time>` + its text. Tool-step
  lists are left out; a compaction marker keeps its summary. The files are 0600 in a 0700 folder, the server's own.
- A blind Clear (the panel's Clear button) is not archived: it means "forget this chat". A clear the assistant asks
  for compacts first, so that one is archived.

## memory_search (the master)

`memory_search({query, since?, kind?, k?})` searches three sources, one index per assistant
(`$UPA_HOME/.one/memory-search/index.sqlite`, 0600):

- `memory/*.md`, the facts (`MEMORY.md`, which is always in context, is left out);
- the chat archive;
- the chat as it is now (`state/chat.jsonl`, read only), one document per day.

Each result: `file` (`memory/<name>.md`, `chat-archive/<file>.md` or `chat (current conversation)`), `kind` (fact or
chat), `date` (a message's own time; a fact's `valid_from`, else when it was written), `snippet` (400 characters),
`line`, `match` (keyword, meaning or both) and, for a fact, `status` (current or superseded) with `superseded_by`,
`valid_from`, `valid_until`. `since: "YYYY-MM-DD"` keeps what is dated from then on; `kind` one of the two. The query
is cut to 250 characters (`query_truncated: true` says so). The results are the user's own data: they are not wrapped
as untrusted content.

Ranking is the file-search index's (see FILE-SEARCH.md): keyword always, meaning when File search is on and there is
an embedding service (the memory text goes to that service only then). Without one it is keyword-only.

Workers don't get it: their briefs carry what they need, and some read untrusted content (MEM1-REPORT idea 7, a
read-only view for workers the master opts into, is left for later).

## Dated facts

A fact can carry, in its frontmatter, `valid_from: YYYY-MM-DD`, `valid_until: YYYY-MM-DD` and `superseded_by: <file>`.
The instructions tell the assistant to keep a changed fact as history this way instead of deleting it. A fact with
`superseded_by`, or a `valid_until` in the past, is superseded: it is still found, counts half in the ranking, and
says so.

## The memory log and undo

Every change to `memory/*.md` is a line in `$UPA_HOME/state/memory-log/log.jsonl` (0600): id, when, who (assistant,
you (panel), outside Kriya, a worker, "(undo)"), file, created / edited / deleted, lines added and removed, a short
preview, and `flagged` when the guard flagged the write (soon after an untrusted read). The contents before and after
are kept by hash in `blobs/`. Changes are found by comparing `memory/` with a snapshot: right after a Write/Edit (the
guard hook), after every turn of the master, after a panel edit, and every minute.

- `memory_log({limit?, file?})` (master) and `GET /api/memory/log` list them.
- `memory_undo({id})` (master) and `POST /api/memory/undo {id}` put the file back as it was before that change (a
  created file is removed, a deleted one comes back), only while the file is still as that change left it (else 409,
  naming the later change). The undo is logged; an undo soon after an untrusted read is flagged in the audit too.

## Indexing and upgrades

The memory index is built in the background: 20 s after start (`UPA_MEMSEARCH_DELAY_MS`), every 10 minutes, after a
compaction and after a change to memory/; a search first brings the keyword index up to date (fast) and the vectors
follow. Keyword first, then the vectors, so a pass the server or the embedding service stops half way resumes where it
was. On the first start after an upgrade from 0.4.11 the existing memory/ and chat are indexed this way (2,500
messages: keyword search at once, vectors within a minute on a local service) and nothing in them is rewritten; the
memory log takes its first snapshot then and logs nothing.
