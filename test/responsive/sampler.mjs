// The /healthz sampler of harness.ts sampleHealthProcess, in a process of its own (node sampler.mjs <base> <every>,
// with an IPC channel): the test process may be busy (pushing 3 × 190 MB of uploads) and would delay its own samples,
// which then looked like a slow server (0.4.14: one ~360 ms sample in the test vs 6 ms max from a separate sampler).
// Messages from the parent: 'resetLag' (count the server's lag from now), 'stop' (reply { samples, lagMax, lagP99 }).
const [base, everyArg] = process.argv.slice(2);
const every = Number(everyArg) || 50;
const samples = [];
const t0 = Date.now();
let inflight = 0;
let lagMax = null;
let lagP99 = null;

async function one() {
  inflight++;
  const s = performance.now();
  let ok = false;
  try {
    const r = await fetch(`${base}/healthz`, { signal: AbortSignal.timeout(300_000) });
    const j = await r.json();
    ok = r.ok;
    if (j?.lag && typeof j.lag.maxMs === 'number') {
      lagMax = Math.max(lagMax ?? 0, j.lag.maxMs);
      lagP99 = Math.max(lagP99 ?? 0, j.lag.p99Ms ?? 0);
    }
  } catch {}
  samples.push({ at: Date.now() - t0, ms: performance.now() - s, ok });
  inflight--;
}

const iv = setInterval(() => inflight < 5 && void one(), every);
process.on('disconnect', () => process.exit(0));
process.on('message', async (m) => {
  if (m === 'resetLag') {
    lagMax = lagP99 = null;
  } else if (m === 'stop') {
    clearInterval(iv);
    while (inflight) await new Promise((r) => setTimeout(r, 20));
    process.send({ samples, lagMax, lagP99 }, () => process.exit(0));
  }
});
process.send('ready');
