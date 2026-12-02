#!/usr/bin/env node
// A fake `tailscale` for test/oneinstall.test.ts (deploy/one/reach.sh through install.sh --https tailscale and
// --uninstall): `status --self --json`, `serve status --json` and `serve --yes [--bg] --https=P <target>|off`, with the
// serve config in $FAKE_TS_STATE ({ TCP, Web } as tailscale writes it). Each call is logged to $FAKE_TS_LOG.
import fs from 'node:fs';

const args = process.argv.slice(2);
const STATE = process.env.FAKE_TS_STATE;
const HOST = 'box.tail1.ts.net';
if (process.env.FAKE_TS_LOG) fs.appendFileSync(process.env.FAKE_TS_LOG, JSON.stringify(args) + '\n');
const load = () => { try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return {}; } };
const save = (s) => fs.writeFileSync(STATE, JSON.stringify(s, null, 2));
if (args[0] === 'status') {
  process.stdout.write(JSON.stringify({ BackendState: 'Running', Self: { DNSName: `${HOST}.` } }, null, 2) + '\n');
} else if (args[0] === 'serve' && args[1] === 'status') {
  process.stdout.write(JSON.stringify(load(), null, 2) + '\n');
} else if (args[0] === 'serve' || args[0] === 'funnel') {
  const port = (args.find((a) => a.startsWith('--https=')) ?? '').split('=')[1];
  const target = args[args.length - 1];
  const s = load();
  s.TCP ??= {};
  s.Web ??= {};
  if (target === 'off') {
    if (!s.TCP[port]) { process.stderr.write(`error: nothing on ${port}\n`); process.exit(1); }
    delete s.TCP[port];
    delete s.Web[`${HOST}:${port}`];
  } else {
    s.TCP[port] = { HTTPS: true };
    s.Web[`${HOST}:${port}`] = { Handlers: { '/': { Proxy: target } } };
  }
  save(s);
} else {
  process.stderr.write(`fake tailscale: ${args.join(' ')}?\n`);
  process.exit(1);
}
