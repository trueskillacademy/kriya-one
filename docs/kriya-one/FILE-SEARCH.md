# Semantic file search in Kriya One

Settings → **Code & files** → **File search**. The assistant finds the user's files by what they are about ("the
invoice from March") through the user's **own** embedding service. No model ships with Kriya: point it at a service
you run (Settings → Models & services, kind `embedding`).

**Nothing is indexed by default (0.4.14).** You pick the folders: any folder inside the folders the assistant can see
(`UPA_FILE_ROOTS`, `/shared` in the image), e.g. `/shared/company/Docs` or `/shared/Outputs`. Documents only. A
folder you leave out stays out, also inside a picked one.

**Privacy**: the text of the documents in the folders you pick goes to the embedding service you chose (on your LAN),
and nowhere else. The index stays in the assistant's own folder (`$UPA_HOME/.one/file-search/index.sqlite`, the
server's, which the sessions can't change).

## Embedding service

Any OpenAI-compatible `POST /v1/embeddings`: Ollama, TEI, vLLM, llama.cpp `--embeddings`. Recommended: EmbeddingGemma 2
(Apache-2.0, 768 dims, Matryoshka 512/256/128, 8K context, text and code), e.g.

    docker run -d --gpus all -p 11434:11434 -v ollama:/root/.ollama ollama/ollama
    docker exec <it> ollama pull embeddinggemma-2      # about 1.3 GB

then add `http://<host>:11434` as an `embedding` service with model `embeddinggemma-2`. Without a model in the service
Kriya asks for `embeddinggemma-2`.

## Settings (also changeable by the assistant, item 8)

| key | values | approval |
|---|---|---|
| `files.search` | on / off. Default: off until an embedding service exists, then on | ask (sends file text) |
| `files.folders` | `{ "<folder>": true / false / null }`: index it, leave it out, forget it. Any folder inside `UPA_FILE_ROOTS`. Default: none | ask |
| `files.promptStyle` | `auto` (default) / `embeddinggemma` / `none` | none |
| `files.dims` | `auto` (what the service returns) / 512 / 256 / 128 | none |

`auto` prompt style uses EmbeddingGemma's task prefixes when the model id contains `embeddinggemma`: the v2 model
card (google/embeddinggemma-2, checked 29 Nov 2026) keeps them, like v1: queries `task: search result | query: …`,
documents `title: <file name> | text: …`. Other models get the text as is. Fewer dimensions truncate the vector and
normalise it again. A change of model, URL, dimensions or prompt style rebuilds the index.

## Folders (0.4.14, FS1)

- **Picked folders only.** Settings → File search → **Add a folder…** browses the folders the assistant can see; *Index
  this folder* picks one, *Leave this folder out* excludes one (inside a picked folder: it stays out, also when the
  parent is picked again; the deepest choice around a file decides). *Remove* forgets a choice.
- **Documents only**: `md markdown mdx txt text rst org pdf docx csv tsv html htm`. No code, no JSON.
- **Skipped**: `.git`, `node_modules`, `dist`, `build`, `target`, `vendor`, `coverage`, `__pycache__`, virtualenvs,
  IDE folders and every dot folder and dot file; whatever a `.gitignore` or `.kriyaignore` in the folder (or above it,
  inside the picked folder) leaves out (the usual gitignore patterns: `*`, `**`, `/anchored`, `folder/`, `!again`).
- **Caps**: 5 MB per text document, 25 MB per PDF or Word document; per picked folder 100,000 documents or 5 GB (the
  walk stops there and Settings says so: pick smaller folders inside it).
- **A big folder asks first.** Picking a folder counts its documents (a dry run in the jobs process, nothing sent
  anywhere). Over 20,000 (`UPA_FILESEARCH_CONFIRM_ABOVE`) it waits: Settings shows how many and how big, with
  *Index them* / *Cancel*.
- **Upgrade from 0.4.13**, which indexed every mapped folder: after the upgrade no folder is picked, the old index is
  cleared (in the jobs process), File search stays on or off as it was, and Settings says why. Nothing indexes until
  you pick folders.
- A picked folder that is not there (a disk or share not mounted), or empty while the index holds more than 1,000 of
  its documents, is **not purged**: Settings says it is unavailable, and its documents stay until it is back.

## Index

- One indexer for every session, in the server's **jobs process** (0.4.14, `server/jobs.ts` + `server/jobsworker.ts`,
  library `tools/file-search/lib/`), never in the server's main thread: passes, purges, counts and searches. A pass
  after the start once the server is calm (not in the first 2 minutes; then only while the event loop's p99 lag is
  under 50 ms and memory is free), then every 30 minutes (also only when calm), and on `file_reindex` /
  **Reindex now**. While the server's event loop lags more than 500 ms, background passes pause at their next batch.
- Incremental by path + mtime + size; a deleted file (or a folder left out) leaves the index, 500 paths per
  transaction.
- Counts (documents, chunks, chunks without a vector, documents that failed) are kept in the index's `meta`, changed
  in the same transaction as the rows: Settings never scans the index (an index from 0.4.13 is counted once, in
  batches, by its next pass). While File search is off the index is not opened at all; Settings shows the last
  counts.
- Reads text, markdown (chunked by heading), csv, html (tags, scripts, styles stripped), PDF (`pdftotext`,
  poppler-utils, in the image) and docx (`word/document.xml`). Chunks of ~1,500 characters with 200 overlap.
- A symlink is read only when it points at a file inside a picked folder; symlinked folders are never followed.
- A pass first reads each changed file into chunks and the keyword index (SQLite FTS5); a chunk whose text didn't
  change keeps its vector. Then it embeds the chunks that have no vector yet, 32 inputs per `/v1/embeddings` call; a
  failed batch is retried 3 times with back-off (not on a 4xx other than 408/429). The service down: the pass stops
  and says so; the next one carries on with the chunks still without a vector (keyword search already finds them).
- Search is hybrid (0.4.12): keyword ranking (FTS5 bm25: names, ids, exact phrases; common English words left out)
  and brute-force cosine in JS over the vectors (~19 ms for 20,000 chunks × 768 on a DGX Spark (GB10) (arm64)),
  kept in memory up to 192 MB (`UPA_FILESEARCH_VEC_CACHE_MB`) and read page by page from disk above that, merged
  by reciprocal rank fusion (k = 60; a keyword hit counts 0.5–1.5 by the share of the query's words it has). The
  query is cut to 250 characters (a pasted prompt as a query wrecks recall). The score is that fused score.
- An index made by 0.4.11 gets its keyword index in the background, 500 chunks at a time (resumable; no row of it is
  rewritten). Until then keyword ranking covers what is filled in.

## Verbs (the `file-search` tool, master and workers)

- `file_search({query, k?, folder?, kind?})` → the best files: path, score, snippet, line, match (keyword, meaning
  or both).
- `file_index_status()` → on/off, service, folders, files, chunks, last pass, files that failed.
- `file_reindex({folder?})` → a pass now (returns at once).

The tool's MCP server (`tools/file-search/mcp.mjs`) calls the server's tool verbs `file_search_query`,
`file_search_status`, `file_search_reindex` (`server/verbs.ts`) with the session's token.
