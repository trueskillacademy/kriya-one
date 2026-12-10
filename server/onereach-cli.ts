import fs from 'node:fs';
import path from 'node:path';
import { trustedOwner } from './ownfile.ts';

// What deploy/one/reach.sh (on the host) and Kriya One's server tell each other, through the server's own folder:
//   docker exec -u upa <container> node /opt/upa/server/onereach-cli.ts plan            → prints the wanted settings
//   … | docker exec -i -u upa <container> node /opt/upa/server/onereach-cli.ts report <key>   (stdin: one JSON value)
// `plan` prints $UPA_HOME/.one/https.json and hooks.json (the choices made in Kriya One settings; never a secret);
// `report` merges the value under <key> (funnel, tailscale, caddy) into $UPA_HOME/.one/reach-host.json. Only the
// server's uid (upa) can do either: the folder is 0700, and a file not owned by it is never read or replaced, as in
// one.ts. The Claude sessions (user agent) can't write there, so they can't fake what the host did.

const KEYS = new Set(['funnel', 'tailscale', 'caddy']);
const dir = path.join(process.env.UPA_HOME || process.env.KRIYA_AGENT_ROOT || '/agent', '.one');
const uid = process.getuid?.() ?? 0;

function own(name: string): any {
  const f = path.join(dir, name);
  try {
    const s = fs.lstatSync(f);
    if (!s.isFile() || !trustedOwner(s, uid)) return null;
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
}

function fail(msg: string): never {
  console.error(`onereach: ${msg}`);
  process.exit(2);
}

function writeOwnFile(name: string, data: unknown) {
  const f = path.join(dir, name);
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, f);
}

const [cmd, key] = process.argv.slice(2);
const d = (() => {
  try {
    return fs.lstatSync(dir);
  } catch {
    return null;
  }
})();
if (!d || !d.isDirectory() || !trustedOwner(d, uid)) fail(`${dir} is not this user's Kriya One folder (run as the server's user: docker exec -u upa …)`);

if (cmd === 'plan') {
  const https = own('https.json') ?? { mode: 'off' };
  console.log(JSON.stringify({ https: { mode: https.mode ?? 'off', host: https.host ?? '' }, hooks: own('hooks.json') ?? { mode: 'off' } }));
} else if (cmd === 'report') {
  if (!key || !KEYS.has(key)) fail(`report what: ${[...KEYS].join(', ')}`);
  const text = fs.readFileSync(0, 'utf8');
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    fail('stdin is not JSON');
  }
  if (value !== null && (typeof value !== 'object' || Array.isArray(value))) fail('the value is an object or null');
  if (JSON.stringify(value).length > 16_384) fail('the value is too large');
  const all = own('reach-host.json') ?? {};
  if (value === null) delete all[key];
  else all[key] = { ...(value as object), at: new Date().toISOString() };
  writeOwnFile('reach-host.json', all);
  console.log('ok');
} else if (cmd === 'set-https') {
  // The installer's --https: the same choice as Kriya One settings → Devices → Open Kriya from other devices (tailscale or local; a domain needs
  // its DNS token, so only the settings page takes it). Writes https.json and the Caddyfile as the server would.
  const https = await import('./onehttps.ts');
  https.init({ read: own, write: (n, data) => writeOwnFile(n, data), dir: () => dir });
  let b: unknown;
  try {
    b = JSON.parse(key ?? '');
  } catch {
    fail('set-https \'{"mode":"local","host":"10.0.0.20"}\'');
  }
  if ((b as any)?.mode === 'domain') fail('the domain mode takes its DNS token in Kriya One settings → Devices → Open Kriya from other devices');
  try {
    await https.save(b);
  } catch (e) {
    fail((e as Error).message);
  }
  console.log(JSON.stringify(https.view()));
} else fail('usage: onereach-cli.ts plan | report <funnel|tailscale|caddy> (stdin: JSON) | set-https <json>');
