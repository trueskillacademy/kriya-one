#!/usr/bin/env node
// Cross-OS Claude Code hook for upa sessions (X12): pure Node replacement for bash+jq bin/upa-hook.
// `node upa-hook.mjs statusline` atomically records status.json and prints a one-line summary;
// `node upa-hook.mjs stop` atomically records stop.json so the server knows the turn ended.
import fs from 'node:fs';
import path from 'node:path';

let raw = '';
for await (const chunk of process.stdin) raw += chunk;

const kind = process.argv[2] ?? '';
const stateDir = process.env.UPA_STATE ?? '';
if (stateDir) {
  const file = kind === 'statusline' ? 'status.json' : kind === 'stop' ? 'stop.json' : '';
  if (!file) process.exit(0);
  try {
    fs.mkdirSync(stateDir, { recursive: true });
    const dest = path.join(stateDir, file);
    const tmp = `${dest}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, raw, 'utf8');
    fs.renameSync(tmp, dest);
  } catch {
    /* best effort: never block Claude Code */
  }
}

if (kind === 'statusline') {
  const label = process.env.UPA_LABEL || 'upa';
  try {
    const j = JSON.parse(raw);
    const model = String(j?.model?.display_name ?? '');
    const cost = Math.round((Number(j?.cost?.total_cost_usd ?? 0) || 0) * 100) / 100;
    const pct = Number(j?.context_window?.used_percentage ?? 0) || 0;
    process.stdout.write(`${label} · ${model} · $${cost} · context ${pct}%\n`);
  } catch {
    process.stdout.write(`${label}\n`);
  }
}
process.exit(0);
