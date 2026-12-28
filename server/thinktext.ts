// A thinking model's thoughts, where its server leaves them in the answer: <think>…</think> (also <thinking>). Nothing an
// app gets has them (sdkworker.ts). The SDK's client does the same for text that comes in pieces (sdk/js/kriya.mjs).

const BLOCK = /<think(?:ing)?\s*>[^]*?<\/think(?:ing)?\s*>/gi;
/** Some templates open the tag themselves: only its end is in the answer. */
const TO_END_TAG = /^[^]*<\/think(?:ing)?\s*>/i;
/** Cut off while it thought. */
const OPEN = /<think(?:ing)?\s*>[^]*$/i;

export function withoutThinking(text: string): string {
  const s = text.replace(BLOCK, '').replace(TO_END_TAG, '').replace(OPEN, '');
  return s === text ? text : s.trim();
}

/** The same in every text of a JSON value. */
export function withoutThinkingIn(v: unknown): unknown {
  if (typeof v === 'string') return withoutThinking(v);
  if (Array.isArray(v)) return v.map(withoutThinkingIn);
  return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withoutThinkingIn(x)])) : v;
}
