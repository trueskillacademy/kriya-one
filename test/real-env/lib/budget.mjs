// REAL-ENV · the token and cost budget of one run, shared by every test file of the run (OUT/budget.json).
// Real turns happen only with REAL_ENV_TOKENS=1. Each turn adds what the master reported (cost delta from Claude's
// statusline; token counts from the session's status.json where the engine writes them). The run stops spending
// once REAL_ENV_BUDGET_USD (default 1.00) or REAL_ENV_TOKEN_BUDGET (default 600000) is reached.
import fs from 'node:fs';
import path from 'node:path';

export const tokensAllowed = () => process.env.REAL_ENV_TOKENS === '1';
const limits = () => ({ usd: Number(process.env.REAL_ENV_BUDGET_USD || '1'), tokens: Number(process.env.REAL_ENV_TOKEN_BUDGET || '600000') });

export function budgetFile(out) {
  return path.join(out, 'budget.json');
}

export function readBudget(out) {
  try {
    return JSON.parse(fs.readFileSync(budgetFile(out), 'utf8'));
  } catch {
    return { turns: 0, usd: 0, tokens: 0, byEngine: {}, limits: limits(), entries: [] };
  }
}

/** Throws when the budget is spent (call before a turn). */
export function assertBudget(out) {
  const b = readBudget(out);
  const l = limits();
  if (b.usd >= l.usd) throw new Error(`REAL-ENV budget spent: $${b.usd.toFixed(4)} of $${l.usd} (REAL_ENV_BUDGET_USD)`);
  if (b.tokens >= l.tokens) throw new Error(`REAL-ENV budget spent: ${b.tokens} of ${l.tokens} tokens (REAL_ENV_TOKEN_BUDGET)`);
  return b;
}

/** Sum of the input/output token counters in a usage object ({ "context_window.total_input_tokens": n, ... }). */
export function tokensIn(usage) {
  if (!usage) return 0;
  let n = 0;
  for (const [k, v] of Object.entries(usage)) if (typeof v === 'number' && /(^|\.|_)(total_)?(input|output)_tokens$/.test(k) && !/cache/i.test(k)) n += v;
  return n;
}

/** Adds one turn: { engine, test, costDeltaUsd, tokensBefore, tokensAfter, ms }. */
export function addTurn(out, t) {
  const b = readBudget(out);
  const tokens = Math.max(0, (t.tokensAfter ?? 0) - (t.tokensBefore ?? 0));
  const usd = Math.max(0, Number(t.costDeltaUsd ?? 0) || 0);
  b.turns += 1;
  b.usd = +(b.usd + usd).toFixed(6);
  b.tokens += tokens;
  const e = (b.byEngine[t.engine] ??= { turns: 0, usd: 0, tokens: 0 });
  e.turns += 1;
  e.usd = +(e.usd + usd).toFixed(6);
  e.tokens += tokens;
  b.limits = limits();
  b.entries.push({ ts: new Date().toISOString(), engine: t.engine, test: t.test ?? null, usd, tokens, ms: t.ms ?? null, costReported: t.costDeltaUsd !== null && t.costDeltaUsd !== undefined });
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(budgetFile(out), JSON.stringify(b, null, 2) + '\n');
  return b;
}
