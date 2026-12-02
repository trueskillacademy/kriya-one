// File search: the user's own embedding service (OpenAI-compatible POST /v1/embeddings: Ollama, TEI, vLLM,
// llama.cpp --embeddings), 32 inputs per call, retried with back-off. EmbeddingGemma's task prefixes (its model
// card, v1 and v2 alike: "task: search result | query: …" for a query, "title: … | text: …" for a document) when the
// prompt style says so, and Matryoshka truncation to fewer dimensions (then normalised again).

export const BATCH = 32;

export class EmbedError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

/** auto: EmbeddingGemma's prefixes when the model id says embeddinggemma (v1 or v2), none otherwise. */
export function resolveStyle(style, model) {
  if (style === 'embeddinggemma' || style === 'none') return style;
  return /embedding-?gemma/i.test(String(model ?? '')) ? 'embeddinggemma' : 'none';
}

export const queryText = (q, style) => (style === 'embeddinggemma' ? `task: search result | query: ${q}` : q);
export const docText = (text, title, style) => (style === 'embeddinggemma' ? `title: ${title || 'none'} | text: ${text}` : text);

/** The vector cut to `dims` (when it is shorter than the vector) and normalised to length 1. */
export function shape(vec, dims) {
  const v = Float32Array.from(dims && dims > 0 && dims < vec.length ? vec.slice(0, dims) : vec);
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= n;
  return v;
}

export const endpoint = (url) => {
  const u = String(url).replace(/\/+$/, '');
  return /\/v1$/.test(u) ? `${u}/embeddings` : /\/embeddings$/.test(u) ? u : `${u}/v1/embeddings`;
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * An embedder for one service: embed(texts) → Float32Array[] (raw, not yet shaped). Retries a failed batch three
 * times (0.5 s, 1 s, 2 s; a 4xx other than 408/429 isn't retried).
 */
export function embedder({ url, token, model, timeoutMs = 120_000, retries = 3, backoffMs = 500, fetchImpl = fetch }) {
  if (!url) throw new EmbedError('no embedding service: add one in Settings → Models & services (e.g. EmbeddingGemma 2 on Ollama)', 409);
  const to = endpoint(url);
  const headers = { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) };
  async function batch(input) {
    let last;
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (attempt) await sleep(backoffMs * 2 ** (attempt - 1));
      try {
        const r = await fetchImpl(to, { method: 'POST', headers, body: JSON.stringify({ model, input }), signal: AbortSignal.timeout(timeoutMs) });
        if (!r.ok) {
          const body = (await r.text().catch(() => '')).slice(0, 200);
          last = new EmbedError(`the embedding service answered ${r.status}${body ? `: ${body}` : ''}`);
          if (r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429) throw last;
          continue;
        }
        const j = await r.json();
        const data = Array.isArray(j?.data) ? [...j.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)) : null;
        if (!data || data.length !== input.length || !data.every((d) => Array.isArray(d.embedding) && d.embedding.length)) throw new EmbedError('the embedding service gave no vectors (is it an OpenAI-compatible /v1/embeddings?)');
        return data.map((d) => Float32Array.from(d.embedding));
      } catch (e) {
        if (e instanceof EmbedError && e.message.startsWith('the embedding service answered 4')) throw e;
        last = e instanceof EmbedError ? e : new EmbedError(`the embedding service at ${url} is not reachable (${e.name === 'TimeoutError' ? 'no answer in time' : e.message})`);
      }
    }
    throw last;
  }
  return {
    url,
    model,
    async embed(texts) {
      const out = [];
      for (let i = 0; i < texts.length; i += BATCH) out.push(...(await batch(texts.slice(i, i + BATCH))));
      return out;
    },
  };
}
