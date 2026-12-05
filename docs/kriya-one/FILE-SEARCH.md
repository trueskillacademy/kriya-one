# Semantic file search in Kriya One

Settings → **Code & files** → **File search**. The assistant finds the user's files by what they are about ("the
invoice from March") through the user's **own** embedding service. No model ships with Kriya: point it at a service
you run (Settings → Models & services, kind `embedding`).

**Privacy**: the text of the files in the folders you turn on goes to the embedding service you chose (on your LAN),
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
| `files.folders` | `{ "<folder>": true/false }` over `UPA_FILE_ROOTS` (`/shared` in the image) | ask |
| `files.promptStyle` | `auto` (default) / `embeddinggemma` / `none` | none |
| `files.dims` | `auto` (what the service returns) / 512 / 256 / 128 | none |

`auto` prompt style uses EmbeddingGemma's task prefixes when the model id contains `embeddinggemma`: the v2 model
card (google/embeddinggemma-2, checked 29 Nov 2026) keeps them, like v1: queries `task: search result | query: …`,
documents `title: <file name> | text: …`. Other models get the text as is. Fewer dimensions truncate the vector and
normalise it again. A change of model, URL, dimensions or prompt style rebuilds the index.

## Index

- One indexer in the server for every session (`server/onefilesearch.ts`, library `tools/file-search/lib/`): a pass
  30 s after start, then every 30 minutes, and on `file_reindex` / **Reindex now**.
- Incremental by path + mtime + size; a deleted file (or a folder turned off) leaves the index.
- Reads text, markdown (chunked by heading), code, csv, json, html (tags, scripts, styles stripped), PDF (`pdftotext`,
  poppler-utils, in the image) and docx (`word/document.xml`). Chunks of ~1,500 characters with 200 overlap.
- Skips `.git`, `node_modules`, every dot folder and dot file, binaries, files over 5 MB. A symlink is read only when
  it points at a file inside a root; symlinked folders are never followed.
- A pass first reads each changed file into chunks and the keyword index (SQLite FTS5); a chunk whose text didn't
  change keeps its vector. Then it embeds the chunks that have no vector yet, 32 inputs per `/v1/embeddings` call; a
  failed batch is retried 3 times with back-off (not on a 4xx other than 408/429). The service down: the pass stops
  and says so; the next one carries on with the chunks still without a vector (keyword search already finds them).
- Search is hybrid (0.4.12): keyword ranking (FTS5 bm25: names, ids, exact phrases; common English words left out)
  and brute-force cosine in JS over the vectors kept in memory (~19 ms for 20,000 chunks × 768 on a DGX Spark (GB10)
  (arm64), so about 0.2 s at 200k chunks; then ~600 MB of vectors at 768 dims: use 256 dims for big folders), merged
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
