// The agent's upa server as the tool sees it: POST $UPA_API/api/agent/<verb> with the session token (UPA_TOKEN).
export async function upa(verb, args) {
  if (!process.env.UPA_API || !process.env.UPA_TOKEN) throw new Error('not running inside upa (UPA_API/UPA_TOKEN missing)');
  const r = await fetch(`${process.env.UPA_API}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${process.env.UPA_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args), signal: AbortSignal.timeout(Number(process.env.UPA_TOOL_FETCH_MS) || 16 * 60_000) }); // 0.4.14: a backstop past the verbs' own deadlines
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `upa ${verb}: HTTP ${r.status}`);
  return j;
}
