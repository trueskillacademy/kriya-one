import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { brandFile, brandSection, loadBrand, publicBrand, renderIndex, renderLogin } from '../server/brand.ts';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// Brand packs: the token contract with web/style.css, loading and the four layers (agent override, business brand,
// theme, neutral), the rendered index and sign-in page, and all of it on a real server.

const REPO = path.resolve(import.meta.dirname, '..');
// A brand folder that doesn't exist (no override), private to this run.
const NO_OVERRIDE = path.join(tmpDir('upa-brand-test-'), 'no-override');
const PACKS = fs.readdirSync(path.join(REPO, 'brands')).filter((d) => fs.existsSync(path.join(REPO, 'brands', d, 'brand.json')));

// ---- a small CSS reader: which custom properties each theme situation defines ----

type Situation = 'light' | 'dark' | 'darkSystem';

/** Top-level rules as {selector, body, media}; @media blocks are opened one level. */
function rules(css: string, media = ''): { selector: string; body: string; media: string }[] {
  css = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out: { selector: string; body: string; media: string }[] = [];
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf('{', i);
    if (open < 0) break;
    let depth = 1;
    let j = open + 1;
    for (; j < css.length && depth; j++) {
      if (css[j] === '{') depth++;
      else if (css[j] === '}') depth--;
    }
    const head = css.slice(i, open).trim();
    const body = css.slice(open + 1, j - 1);
    if (head.startsWith('@media')) out.push(...rules(body, head));
    else out.push({ selector: head, body, media });
    i = j;
  }
  return out;
}

/** Custom properties defined for :root in each theme situation (explicit light, explicit dark, OS dark). */
function definedVars(css: string): Record<Situation, Set<string>> {
  const sets: Record<Situation, Set<string>> = { light: new Set(), dark: new Set(), darkSystem: new Set() };
  for (const r of rules(css)) {
    const names = [...r.body.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]);
    if (!names.length) continue;
    const sels = r.selector.split(',').map((s) => s.replace(/:where\((.*)\)$/, '$1').replace(/\s+/g, ''));
    const applies = new Set<Situation>();
    for (const s of sels) {
      if (r.media.includes('prefers-color-scheme: dark')) {
        if (s === ':root:not([data-theme="light"])') applies.add('darkSystem');
      } else if (r.media === '') {
        if (s === ':root') ['light', 'dark', 'darkSystem'].forEach((x) => applies.add(x as Situation));
        if (s === ':root[data-theme="light"]') applies.add('light');
        if (s === ':root[data-theme="dark"]') applies.add('dark');
      }
    }
    for (const sit of applies) for (const n of names) sets[sit].add(n);
  }
  return sets;
}

/** Names overridden only for dark (explicit or OS), i.e. declared in a dark block. */
function darkOverrides(css: string, which: 'dark' | 'darkSystem') {
  const out = new Set<string>();
  for (const r of rules(css)) {
    const s = r.selector.replace(/\s+/g, '');
    const hit = which === 'dark' ? r.media === '' && s === ':root[data-theme="dark"]' : r.media.includes('prefers-color-scheme: dark') && s === ':root:not([data-theme="light"])';
    if (hit) for (const m of r.body.matchAll(/(--[\w-]+)\s*:/g)) out.add(m[1]);
  }
  return out;
}

const styleCss = fs.readFileSync(path.join(REPO, 'web', 'style.css'), 'utf8');
const usedTs = [...new Set([...styleCss.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/var\((--ts-[\w-]+)/g)].map((m) => m[1]))].sort();

test('style.css uses a known set of --ts-* tokens', () => {
  assert.ok(usedTs.length > 40, `found ${usedTs.length}`);
  assert.ok(usedTs.includes('--ts-primary') && usedTs.includes('--ts-navy-800'));
});

for (const id of PACKS) {
  test(`brand pack "${id}" defines every --ts-* token style.css uses, light and dark`, () => {
    const b = loadBrand({ brand: id, dir: NO_OVERRIDE });
    assert.equal(b.id, id);
    const tokens = brandFile(b, b.tokens);
    assert.ok(tokens, `${id}: tokens file ${b.tokens} is missing`);
    const css = fs.readFileSync(tokens!, 'utf8') + (b.kitCss ? fs.readFileSync(brandFile(b, b.kitCss)!, 'utf8') : '');
    const sets = definedVars(css);
    for (const sit of ['light', 'dark', 'darkSystem'] as Situation[]) {
      const missing = usedTs.filter((v) => !sets[sit].has(v));
      assert.deepEqual(missing, [], `${id} (${sit}) leaves these undefined`);
    }
    // [data-theme="dark"] and the OS dark media query must override the same things.
    assert.deepEqual([...darkOverrides(css, 'dark')].sort(), [...darkOverrides(css, 'darkSystem')].sort(), `${id}: the two dark blocks differ`);
  });

  test(`brand pack "${id}" is complete: every asset it names exists`, () => {
    const raw = JSON.parse(fs.readFileSync(path.join(REPO, 'brands', id, 'brand.json'), 'utf8'));
    const files = [raw.favicon, raw.tokens, raw.kitCss, raw.kitJs, raw.guidelines, ...Object.values(raw.logo ?? {}), ...Object.values(raw.icons ?? {})].filter(Boolean);
    for (const f of files) assert.ok(fs.existsSync(path.join(REPO, 'brands', id, f as string)), `${id}: ${f} is missing`);
    assert.ok(raw.tokens && raw.guidelines, `${id}: tokens and guidelines`);
    // The fallback carries the identity every layer above may leave out; a theme carries none of its own.
    if (id === 'neutral') assert.ok(raw.name && raw.logo?.mark && raw.logo?.markDark && raw.favicon && raw.icons?.['180'] && raw.icons?.['512']);
    else assert.ok(!raw.name && !raw.org && !raw.logo && !raw.favicon && !raw.icons, `${id}: a theme has no name, organisation or logo`);
  });
}

// A business brand as the launchpad writes it (launchpad/server/brandstore.ts packJson; its test checks the contract).
const LOGO = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"><rect width="120" height="40" fill="#0F766E"/></svg>';
function businessDir(extra: Record<string, unknown> = {}) {
  const dir = fs.mkdirSync(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'upa-brand-biz-')), 'brand'), { recursive: true })!;
  fs.writeFileSync(path.join(dir, 'logo-abc123.svg'), LOGO);
  fs.copyFileSync(path.join(REPO, 'brands', 'neutral', 'icon-180.png'), path.join(dir, 'icon180-abc123.png'));
  fs.writeFileSync(path.join(dir, 'accent-0f766e.css'), ':root { --ts-primary: #0F766E; }');
  const pack = { org: 'Acme Bakery', name: 'not used', logo: { mark: 'logo-abc123.svg', markDark: 'logo-abc123.svg', lockup: null, lockupDark: null }, logoChip: true, favicon: 'logo-abc123.svg', icons: { '180': 'icon180-abc123.png' }, accentCss: 'accent-0f766e.css', kriya: { accent: '#0F766E' }, ...extra };
  fs.writeFileSync(path.join(dir, 'brand.json'), JSON.stringify(pack));
  return dir;
}
const rmBiz = (dir: string) => fs.rmSync(path.dirname(dir), { recursive: true, force: true });

test('loadBrand: the theme by default, neutral for unknown ids, the Kriya name without a business', () => {
  const saved = process.env.UPA_BRAND;
  delete process.env.UPA_BRAND;
  try {
    assert.equal(loadBrand({ dir: NO_OVERRIDE, business: '', agentName: '' }).id, 'kriya');
  } finally {
    if (saved !== undefined) process.env.UPA_BRAND = saved;
  }
  const theme = loadBrand({ brand: 'kriya', dir: NO_OVERRIDE, business: '', agentName: '' });
  assert.equal(theme.id, 'kriya');
  assert.equal(theme.org, null);
  assert.equal(theme.name, 'Kriya');
  assert.equal(theme.logo.mark, 'mark.svg'); // the neutral Kriya mark
  assert.equal(theme.tokens, 'tokens.css');
  assert.equal(brandFile(theme, theme.tokens), path.join(REPO, 'brands', 'kriya', 'tokens.css'));
  assert.deepEqual(theme.voiceKeywords, []);
  assert.equal(theme.suggestions.length, 3);
  assert.ok(theme.suggestions.every((s) => s.label && s.prompt));
  assert.equal(loadBrand({ brand: 'nope', dir: NO_OVERRIDE, business: '' }).id, 'neutral');
  assert.equal(loadBrand({ brand: '../kriya', dir: NO_OVERRIDE, business: '' }).id, 'neutral');
  // The agent's own name, when it has one.
  assert.equal(loadBrand({ dir: NO_OVERRIDE, business: '', agentName: 'Sales' }).name, 'Sales');
  // Neutral suggestions are plain strings in brand.json: label = prompt.
  assert.deepEqual(loadBrand({ brand: 'neutral', dir: NO_OVERRIDE, business: '' }).suggestions[0], { label: 'Plan my week', prompt: 'Plan my week' });
});

test('an override pack merges field by field; invalid fields fall back; its files win', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-brand-over-'));
  try {
    fs.writeFileSync(path.join(dir, 'brand.json'), JSON.stringify({ name: 'Jarvis', themeColor: { light: '#123456' }, logo: { mark: 'my-mark.svg' }, favicon: '../../etc/passwd', suggestions: 'not a list' }));
    fs.writeFileSync(path.join(dir, 'my-mark.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>');
    const b = loadBrand({ brand: 'kriya', dir, business: '', agentName: 'Sales' });
    assert.equal(b.name, 'Jarvis'); // the override's name wins over the agent's
    assert.deepEqual(b.themeColor, { light: '#123456', dark: '#0D1C54' });
    assert.equal(b.logo.mark, 'my-mark.svg');
    assert.equal(b.logo.markDark, 'mark-dark.svg'); // from neutral
    assert.equal(b.favicon, 'favicon.svg'); // the bad path was dropped
    assert.equal(b.suggestions.length, 3);
    assert.equal(brandFile(b, 'my-mark.svg'), path.join(dir, 'my-mark.svg'));
    assert.equal(brandFile(b, '../brand.json'), null);
    assert.equal(publicBrand(b).logo.mark, '/brand/my-mark.svg');
    // Broken JSON is ignored as a whole.
    fs.writeFileSync(path.join(dir, 'brand.json'), '{ nope');
    assert.equal(loadBrand({ brand: 'neutral', dir, business: '', agentName: '' }).name, 'Kriya');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the business layer: its name and logo over the theme, under the agent override; never its name or theme', () => {
  const biz = businessDir();
  try {
    const b = loadBrand({ brand: 'kriya', dir: NO_OVERRIDE, business: biz, agentName: 'Sales' });
    assert.equal(b.name, 'Sales'); // the agent's name, not the business layer's "name"
    assert.equal(b.org, 'Acme Bakery');
    assert.equal(b.title, 'Sales · Acme Bakery');
    assert.equal(b.sub, 'Acme Bakery');
    assert.deepEqual(b.logo, { mark: 'logo-abc123.svg', markDark: 'logo-abc123.svg', lockup: null, lockupDark: null });
    assert.equal(b.logoChip, true);
    assert.equal(b.tokens, 'tokens.css');
    assert.equal(brandFile(b, b.tokens), path.join(REPO, 'brands', 'kriya', 'tokens.css'));
    assert.equal(brandFile(b, b.icons['180']), path.join(biz, 'icon180-abc123.png'));
    assert.equal(b.icons['512'], 'icon-512.png'); // the rest from neutral
    const html = renderIndex(b);
    assert.match(html, /<title>Sales · Acme Bakery<\/title>/);
    assert.match(html, /<img class="brand-mark solo on-tile" src="\/brand\/logo-abc123\.svg" alt="Acme Bakery" width="90" height="30">/);
    assert.match(html, /<span class="brand-name">Sales<\/span>/);
    assert.match(html, /<span class="brand-sub">Acme Bakery<\/span>/);
    assert.match(html, /<link rel="stylesheet" href="\/brand\/kit\.css">\n<link rel="stylesheet" href="\/brand\/accent-0f766e\.css">/);
    assert.match(html, /<link rel="icon" type="image\/svg\+xml" href="\/brand\/logo-abc123\.svg">/);
    assert.equal(publicBrand(b).accentCss, '/brand/accent-0f766e.css');
    assert.match(brandSection(b), /The panel presents you as \*\*Sales\*\* for \*\*Acme Bakery\*\*/);
    // An agent override still wins.
    const over = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-brand-over-'));
    fs.writeFileSync(path.join(over, 'brand.json'), JSON.stringify({ org: 'Acme Labs', sub: 'research' }));
    const o = loadBrand({ brand: 'kriya', dir: over, business: biz, agentName: 'Sales' });
    assert.equal(o.org, 'Acme Labs');
    assert.equal(o.sub, 'research');
    assert.equal(o.logo.mark, 'logo-abc123.svg');
    fs.rmSync(over, { recursive: true, force: true });
  } finally {
    rmBiz(biz);
  }
});

test('the agent sign-in page: the business logo and name, the password field, the fixed Powered-by line', () => {
  const biz = businessDir();
  try {
    const html = renderLogin(loadBrand({ brand: 'kriya', dir: NO_OVERRIDE, business: biz, agentName: 'Sales' }));
    assert.doesNotMatch(html, /\{\{\w+\}\}/);
    assert.match(html, /<title>Sign in · Sales · Acme Bakery<\/title>/);
    assert.match(html, /<img class="login-mark ts-on-light" src="\/brand\/logo-abc123\.svg"/);
    assert.match(html, /<img class="login-mark ts-on-dark on-tile" src="\/brand\/logo-abc123\.svg"/);
    assert.match(html, /<h1>Acme Bakery<\/h1>/);
    assert.match(html, /Sign in to Sales/);
    assert.match(html, /<input type="password" name="password"/);
    assert.match(html, /href="\/brand\/accent-0f766e\.css"/);
    assert.doesNotMatch(html, /Powered by/);
    assert.doesNotMatch(html, /not right/);
    assert.match(renderLogin(loadBrand({ brand: 'kriya', dir: NO_OVERRIDE, business: biz }), true), /That password is not right/);
  } finally {
    rmBiz(biz);
  }
  // No business brand: Kriya, its mark.
  const plain = renderLogin(loadBrand({ brand: 'kriya', dir: NO_OVERRIDE, business: '', agentName: '' }));
  assert.match(plain, /<h1>Kriya<\/h1>/);
  assert.match(plain, /src="\/brand\/mark\.svg"/);
  assert.match(plain, /src="\/brand\/mark-dark\.svg"/);
  assert.doesNotMatch(plain, /Powered by/);
});

const OTHER_BRAND_RE = /academy/i;

test('no other organisation\'s name or asset in the panel', () => {
  for (const id of ['neutral', 'kriya']) {
    const b = loadBrand({ brand: id, dir: NO_OVERRIDE, business: '', agentName: '' });
    const html = renderIndex(b);
    assert.doesNotMatch(html, /\{\{\w+\}\}/, 'every placeholder is filled');
    assert.doesNotMatch(html, /href=""/, 'no empty links (no kit CSS ⇒ the line is dropped)');
    const { poweredBy, ...pub } = publicBrand(b);
    assert.equal(poweredBy, null);
    const served: [string, string][] = [[`${id} index.html`, html], [`${id} /api/brand`, JSON.stringify(pub)], [`${id} CLAUDE.md`, brandSection(b)]];
    const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
    for (const f of walk(path.join(REPO, 'web'))) if (/\.(html|css|js)$/.test(f) && !f.endsWith('index.html')) served.push([f, fs.readFileSync(f, 'utf8')]);
    for (const f of walk(path.join(REPO, 'brands', 'neutral'))) if (/\.(css|js|svg|json|md)$/.test(f)) served.push([f, fs.readFileSync(f, 'utf8')]);
    for (const f of ['brand.json', 'guidelines.md', 'kit.css']) served.push([f, fs.readFileSync(path.join(REPO, 'brands', 'kriya', f), 'utf8')]);
    const hits = served.filter(([, text]) => OTHER_BRAND_RE.test(text)).map(([f]) => f);
    assert.deepEqual(hits, []);
    assert.match(html, /<title>Kriya<\/title>/);
    assert.match(html, /class="brand-mark solo" src="\/brand\/mark-dark\.svg"/);
  }
  assert.deepEqual(fs.readdirSync(path.join(REPO, 'brands', 'kriya')).filter((f) => /\.(svg|png)$/.test(f)), []);
  assert.ok(!fs.existsSync(path.join(REPO, 'brands', '_product')));
});

test('the kriya theme renders the theme: fonts, tokens, kit and navy bars', () => {
  const html = renderIndex(loadBrand({ brand: 'kriya', dir: NO_OVERRIDE, business: '', agentName: '' }));
  assert.match(html, /<link rel="stylesheet" href="\/brand\/tokens\.css">\n<link rel="stylesheet" href="\/brand\/kit\.css">/);
  assert.match(html, /family=IBM\+Plex\+Mono:wght@400;500&amp;family=IBM\+Plex\+Sans/);
  assert.match(html, /content="#0D1C54"/);
  assert.doesNotMatch(html, /accent-/);
  const neutral = renderIndex(loadBrand({ brand: 'neutral', dir: NO_OVERRIDE, business: '' }));
  assert.doesNotMatch(neutral, /fonts\.googleapis/);
});

test('CLAUDE.md "## Brand" section points at the guidelines and tokens', () => {
  const theme = brandSection(loadBrand({ brand: 'kriya', dir: NO_OVERRIDE, business: '', agentName: '' }));
  assert.match(theme, /^## Brand\n/);
  assert.match(theme, /\*\*Kriya\*\*, an assistant \(no business brand set\)/);
  assert.ok(theme.includes(`Follow \`${path.join(REPO, 'brands', 'kriya', 'guidelines.md')}\` when you design`));
  assert.ok(theme.includes(path.join(REPO, 'brands', 'kriya', 'tokens.css')));
  const neutral = brandSection(loadBrand({ brand: 'neutral', dir: NO_OVERRIDE, business: '' }));
  assert.ok(neutral.includes(path.join(REPO, 'brands', 'neutral', 'guidelines.md')));
  assert.doesNotMatch(neutral, OTHER_BRAND_RE);
});

// ---- on a real server: UPA_BRAND + the business brand + the $UPA_HOME/brand override ----

const HOME = tmpDir('upa-brand-test-');
const BIZ = businessDir();
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
let server: ChildProcess;

before(async () => {
  fs.mkdirSync(path.join(HOME, 'brand'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'brand', 'brand.json'), JSON.stringify({ name: 'Jarvis', sub: 'home lab', voiceKeywords: ['Jarvis'] }));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: 'pw', UPA_BRAND: 'kriya', UPA_BRAND_DIR: '', UPA_BUSINESS_BRAND_DIR: BIZ, UPA_AGENT_NAME: 'Sales', UPA_TMUX_SOCKET: `upa-brand-test-${PORT}` },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
});

after(() => {
  server?.kill();
  spawnSync('tmux', ['-L', `upa-brand-test-${PORT}`, 'kill-server']);
  rmBiz(BIZ);
});

test('server: /api/brand, /brand/* and the sign-in page are public; the layers merge in order', async () => {
  const b = (await (await fetch(`${BASE}/api/brand`)).json()) as any;
  assert.equal(b.id, 'kriya');
  assert.equal(b.name, 'Jarvis');
  assert.equal(b.sub, 'home lab');
  assert.equal(b.org, 'Acme Bakery');
  assert.equal(b.logo.markDark, '/brand/logo-abc123.svg');
  assert.equal(b.poweredBy, null);
  const css = await fetch(`${BASE}${b.tokens}`);
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type') ?? '', /text\/css/);
  const icon = await fetch(`${BASE}/brand/icon/180`);
  assert.equal(icon.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await icon.arrayBuffer()), fs.readFileSync(path.join(BIZ, 'icon180-abc123.png')));
  assert.equal((await fetch(`${BASE}/brand/icon/512`)).status, 200);
  const dark = await fetch(`${BASE}/brand/logo/dark`);
  assert.equal(await dark.text(), LOGO);
  // Old /ui/brand/ links still resolve to the active pack.
  assert.equal((await fetch(`${BASE}/ui/brand/kit.js`)).status, 200);
  assert.equal((await fetch(`${BASE}/brand/..%2F..%2Fpackage.json`)).status, 404);
  assert.equal((await fetch(`${BASE}/brand/nope.svg`)).status, 404);
  // The sign-in page wears the brand; a wrong password comes back to it with a message.
  const page = await (await fetch(`${BASE}/login`)).text();
  assert.match(page, /<h1>Acme Bakery<\/h1>/);
  assert.doesNotMatch(page, /Powered by/);
  const wrong = await fetch(`${BASE}/login`, { method: 'POST', body: new URLSearchParams({ password: 'nope' }), redirect: 'manual' });
  assert.equal(wrong.headers.get('location'), '/login?failed=1');
  assert.match(await (await fetch(`${BASE}/login?failed=1`)).text(), /That password is not right/);
  // The panel itself still needs the login; once in, it wears the merged brand.
  assert.equal((await fetch(`${BASE}/`, { redirect: 'manual' })).status, 303);
  const login = await fetch(`${BASE}/login`, { method: 'POST', body: new URLSearchParams({ password: 'pw' }), redirect: 'manual' });
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
  const html = await (await fetch(`${BASE}/`, { headers: { cookie } })).text();
  assert.match(html, /<span class="brand-name">Jarvis<\/span>/);
  assert.match(html, /src="\/brand\/logo-abc123\.svg"/);
  assert.match(fs.readFileSync(path.join(HOME, 'master', 'CLAUDE.md'), 'utf8'), /## Brand\n\nThe panel presents you as \*\*Jarvis\*\* for \*\*Acme Bakery\*\*/);
});
