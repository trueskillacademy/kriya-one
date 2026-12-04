// Severity counts from the vulnerability scanners' JSON (scripts/ci-local.mjs --security, docs/SECURITY-SUPPLY-CHAIN.md).
//   countSeverities('osv' | 'npm' | 'trivy', json) → { critical, high, moderate, low, unknown } (only the non-zero ones)
// OSV-Scanner: one count per advisory group of a package (its aliases counted once), by the GitHub-advisory severity,
// else the group's CVSS score. npm audit: its metadata. Trivy: one per finding; MEDIUM is counted as moderate.

const level = (score) => (score >= 9 ? 'critical' : score >= 7 ? 'high' : score >= 4 ? 'moderate' : score > 0 ? 'low' : 'unknown');

export function countSeverities(kind, json) {
  const c = {};
  const add = (sev, n = 1) => {
    const k = String(sev || 'unknown').toLowerCase().replace(/^medium$/, 'moderate');
    c[k] = (c[k] ?? 0) + n;
  };
  if (kind === 'osv') {
    for (const r of json?.results ?? []) {
      for (const p of r.packages ?? []) {
        const groups = p.groups ?? (p.vulnerabilities ?? []).map((v) => ({ ids: [v.id] }));
        for (const g of groups) {
          const ids = new Set(g.ids ?? []);
          const v = (p.vulnerabilities ?? []).find((x) => ids.has(x.id));
          const named = v?.database_specific?.severity;
          add(named ?? level(Number(g.max_severity ?? 0)));
        }
      }
    }
  } else if (kind === 'npm') {
    for (const [k, n] of Object.entries(json?.metadata?.vulnerabilities ?? {})) if (k !== 'total' && n) add(k, n);
  } else if (kind === 'trivy') {
    for (const r of json?.Results ?? []) for (const v of r.Vulnerabilities ?? []) add(v.Severity);
  } else throw new Error(`countSeverities: unknown scanner ${kind}`);
  return c;
}

const ORDER = ['critical', 'high', 'moderate', 'low', 'unknown', 'info'];
/** "1 critical, 2 high" (most severe first), or "none". */
export const fmtCounts = (c) =>
  Object.entries(c)
    .filter(([, n]) => n)
    .sort(([a], [b]) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99))
    .map(([k, n]) => `${n} ${k}`)
    .join(', ') || 'none';
