// A fake OpenAI-compatible embedding service for the file-search tests: POST /v1/embeddings gives each input a
// deterministic bag-of-words vector (each word hashed into one of `dims` buckets), so texts that share words are
// close. It records every input (to check the EmbeddingGemma prefixes) and can be told to fail.
import crypto from 'node:crypto';
import http from 'node:http';

const STOP = new Set(['the', 'a', 'an', 'of', 'and', 'to', 'in', 'for', 'from', 'is', 'on', 'with', 'task', 'search', 'result', 'query', 'title', 'text', 'none']);
export const words = (s) => String(s).toLowerCase().match(/[a-z0-9]+/g)?.filter((w) => !STOP.has(w)) ?? [];

// Each word is a pseudo-random ±1 vector (seeded by its hash): a random projection of the bag of words, so the
// leading dimensions alone (Matryoshka truncation) still keep texts that share words close.
const wordVecs = new Map();
function wordVec(w, dims) {
  const key = `${dims}:${w}`;
  if (wordVecs.has(key)) return wordVecs.get(key);
  let s = crypto.createHash('sha1').update(w).digest().readUInt32BE(0) || 1;
  const v = new Float64Array(dims);
  for (let i = 0; i < dims; i++) {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    v[i] = s & 1 ? 1 : -1;
  }
  wordVecs.set(key, v);
  return v;
}
export function vectorOf(text, dims) {
  const v = new Array(dims).fill(0);
  for (const w of words(text)) {
    const wv = wordVec(w, dims);
    for (let i = 0; i < dims; i++) v[i] += wv[i];
  }
  v[0] += 0.01; // never all zeros
  return v;
}

export async function fakeEmbed({ dims = 768 } = {}) {
  const state = { inputs: [], calls: 0, fail: 0, status: 500, token: null, models: [] };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.url !== '/v1/embeddings' || req.method !== 'POST') return res.writeHead(404).end('{}');
      state.calls++;
      state.token = req.headers.authorization ?? null;
      if (state.fail > 0) {
        state.fail--;
        return res.writeHead(state.status, { 'content-type': 'application/json' }).end('{"error":"busy"}');
      }
      const j = JSON.parse(body);
      const input = Array.isArray(j.input) ? j.input : [j.input];
      state.inputs.push(...input);
      state.models.push(j.model);
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ object: 'list', model: j.model, data: input.map((t, index) => ({ object: 'embedding', index, embedding: vectorOf(t, dims) })) }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, state, close: () => new Promise((r) => server.close(r)) };
}
