import type { UsageLimit } from './usage.ts';
import { clip, commandWords, consoleBlock, consoleBody, diffBody, fmtDur, retryAt as codexRetryAt, turnEnd, upaWords, usageWords, type CodexEvent, type ConsoleOpts, type ConsoleTurn, type Followed } from './codexproto.ts';

// Google's Antigravity CLI (`agy`) on the harness layer (docs/HARNESSES.md): the files a session's own HOME gets, the
// shell line of one turn (`agy --output-format stream-json --input-format stream-json --print=`, NDJSON in and out),
// and the reading of its events. The agent's workers and master (agy.ts) and the launchpad's host workers
// (launchpad/server/agyhost.ts) both use it, so like codexproto.ts it imports no Kriya module but codexproto.
//
// agy has no config-dir variable: everything is under $HOME/.gemini (checked against 1.5.16). So each session runs
// agy with HOME = <state folder>/agy, which holds its own .gemini/config/mcp_config.json (the upa server and the
// worker's tools) and .gemini/GEMINI.md (the worker rules: a global rule file, never in the project folder). Every
// other entry of the real home is a symlink to it, and so is every entry of the real ~/.gemini but config and the
// rule files: the sign-in (keyring or agy's own file storage), the conversations `--conversation <id>` resumes,
// settings.json, and what the agent's own shell commands need (~/.ssh, ~/.gitconfig, ~/.npm-global …). On Windows
// none of that is a link (NAT-WIN4: the guarded agy can't cross a junction): agy.ts prepareAgyHome copies the sign-in.
//
// NAT-AGY2 · One credential store for every agy Kriya runs. agy keeps its Google sign-in in the OS keyring (the macOS
// login Keychain, the Secret Service on Linux) and falls back to a file, ~/.gemini/antigravity-cli/<…>-oauth-token. An
// engine runs in the native guard (engineguard.ts), whose macOS Seatbelt profile never reaches securityd (S5: the
// engine's commands share its sandbox there), so a Keychain sign-in was invisible to the master and the workers while
// the unguarded status probe (`agy models`) read it fine: Settings said "signed in", the master's agy asked for an
// OAuth login. So every agy Kriya starts (sign-in, status, models, /usage, sign-out, sessions, host workers) runs with
// AGY_AUTH_ENV: AGY_CLI_FORCE_FILE_TOKEN_STORAGE (agy 1.5.16+) keeps the sign-in in agy's own file under ~/.gemini,
// which the session HOME links and the guard's agy allowlist opens, and the probe runs the way a session does
// (agy.ts agyProbe). A sign-in that lives only in the Keychain is reported as not signed in, with why.

/**
 * NAT-AGY-VER1 · The build Kriya falls back to when Google's release manifest can't be read (Kriya installs the
 * latest: enginelatest.ts), and Kriya Host's build: at or above the floor.
 */
export const AGY_VERSION = '1.5.30';
/** NAT-AGY-VER1 · The oldest agy Kriya runs: 1.5.16 has no `agy login` and can't read the unified token file. */
export const AGY_MIN_VERSION = '1.5.30';
export const AGY_BUILD = '1.5.30-6546581994995712';
const BASE = `https://storage.googleapis.com/antigravity-public/antigravity-cli/${AGY_BUILD}`;
/** The official installer's own download (its manifest, pinned): one tar.gz with one binary, `antigravity`. */
export const AGY_DOWNLOADS = {
  x86_64: { url: `${BASE}/linux-x64/cli_linux_x64.tar.gz`, sha512: 'de52a594377781005cf96e28736e15f9e198abec6c473a366ada3c96072798d37a6327c8af4e6297e9bada5f3a1419c686588d85d09ac59a38335525d99dc868' },
  aarch64: { url: `${BASE}/linux-arm/cli_linux_arm64.tar.gz`, sha512: '9d8cd240217558b6bfd78d1128f61972266e2da8461f1c0a099e211042847863c50bc9873232f3927b123901585faa8513375b614cd4318817452b41562f0e83' },
};
/** Pinned native downloads for Kriya Host (EN2, Linux + macOS arm64/x64; mirrored in host/harness_agy.go). */
export const AGY_HOST_DOWNLOADS = {
  'linux/amd64': AGY_DOWNLOADS.x86_64,
  'linux/arm64': AGY_DOWNLOADS.aarch64,
  'darwin/amd64': { url: `${BASE}/darwin-x64/cli_mac_x64.tar.gz`, sha512: '8ac994f0f24e0817e5641ebfd51517d392f629570f8462cbdbc08a26df79609bdc939806670ce1e10fa0dd44d1e26f528b85f4fffd3b5812088cca99cbfadfec' },
  'darwin/arm64': { url: `${BASE}/darwin-arm/cli_mac_arm64.tar.gz`, sha512: 'e6fcb2c45c73fb3865dd7e15c41a42d93c2d20133dd99899f74e369f9e2580a40cd42b231c047948e2d41aef7400808a6a64b65002a321a5ae330f6c64c039c6' },
} as const;

// Kriya One (KRIYA_MODE=one) signs in on its own settings page (server/one.ts); env, not config: the launchpad imports this file.
export const NOT_SIGNED_IN = process.env.KRIYA_MODE === 'one' ? 'Antigravity is not signed in: sign in (⋯ → Kriya One settings → Engine → Sign in to Antigravity)' : 'Antigravity is not signed in for this agent: sign in to Antigravity in Settings → Providers';
export const HOST_NOT_SIGNED_IN = 'Antigravity is not signed in on this host: sign in to Antigravity in Settings → Providers (Host workers)';
/** The env every agy Kriya runs gets (NAT-AGY2): the sign-in in agy's own file store, no self-update mid-session. */
export const AGY_AUTH_ENV: Readonly<Record<string, string>> = Object.freeze({ AGY_CLI_DISABLE_AUTO_UPDATE: 'true', AGY_CLI_FORCE_FILE_TOKEN_STORAGE: 'true' });
/**
 * NAT-AGY6 (C5) · The home agy runs in: HOME, and on Windows USERPROFILE too (agy resolves its home from it there), so
 * a sign-in, a sign-out and a probe in a home of Kriya's own (UPA_AGY_HOME) never fall back to the profile's.
 */
export const agyHomeEnv = (home: string, platform: NodeJS.Platform = process.platform): Record<string, string> => ({ HOME: home, ...(platform === 'win32' ? { USERPROFILE: home } : {}) });
/**
 * NAT-AGY5 · agy's own item in the OS credential store (zalando/go-keyring in every build: service "gemini", user
 * "antigravity"): Windows Credential Manager `gemini:antigravity` (LegacyGeneric, seen on agy 1.5.26), the macOS login
 * Keychain (service gemini, account antigravity), the Secret Service on Linux (service=gemini username=antigravity).
 * With AGY_CLI_FORCE_FILE_TOKEN_STORAGE agy never writes it (agy 1.5.29 for Windows: NewCompositeTokenStorage →
 * forceFileFromEnv reads it); a terminal's agy does.
 */
export const AGY_KEYRING = Object.freeze({ service: 'gemini', user: 'antigravity' });
/** The OS credential store's name as the user knows it (C2: never "keychain" on Windows). */
export const osStoreName = (platform: NodeJS.Platform = process.platform) => (platform === 'win32' ? 'Windows Credential Manager' : platform === 'darwin' ? 'the macOS Keychain' : 'the desktop keyring (Secret Service)');
/**
 * NAT-AGY7 · Auto-update: agy updates itself when it runs outside Kriya (a terminal), so the installed build moves past
 * the pin (AGY_VERSION). AGY_CLI_DISABLE_AUTO_UPDATE applies only to the agy runs Kriya starts (never mid-session);
 * Settings shows the version the probe really ran, the pin second.
 */
export const AGY_AUTO_UPDATE_NOTE = 'Antigravity updates itself when you use it outside Kriya; Kriya’s own runs never update it.';
/** The same as shell assignments (turn scripts). */
export const agyAuthEnvLine = () => Object.entries(AGY_AUTH_ENV).map(([k, v]) => `${k}=${v}`).join(' ');
/** agy's file sign-in folder under a home (1.5.28: antigravity-oauth-token; 1.5.16: jetski-standalone-oauth-token). */
export const agyAuthDir = (home: string) => `${home.replace(/[\\/]+$/, '')}/.gemini/antigravity-cli`;
/** Is this file of agy's sign-in folder a saved sign-in (never csrf or other state)? */
export const isAgyTokenFile = (name: string) => /oauth-token$/i.test(name) && !/csrf/i.test(name);

/** turn.exit code the turn script writes when agy is missing and can't be installed (agy's own are 0/1/2). */
export const EXIT_NO_AGY = 87;
/** agy's --effort values are Kriya's. */
export const AGY_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
/**
 * The effort an agy model carries itself: its ids end in it (gemini-4-hydrogen-low, gpt-oss-120b-medium) and its
 * display names say it in parentheses ("Gemini 4 Hydrogen (Low)"). agy refuses such a model with --effort ("--model
 * gemini-4-hydrogen-low conflicts with --effort=medium"), so the turn passes no --effort for one. null: the model
 * (an orchestrator id, the default) takes Kriya's effort.
 */
export function agyModelEffort(model: string | null | undefined): string | null {
  const m = String(model ?? '').trim();
  const id = /-(low|medium|high|xhigh|max)$/i.exec(m);
  if (id) return id[1]!.toLowerCase();
  const label = /\((low|medium|high|xhigh|x-high|max)\)$/i.exec(m);
  return label ? label[1]!.toLowerCase().replace('-', '') : null;
}
/** The --effort a turn passes agy: none when the model carries its own, else Kriya's when agy knows it. */
export const agyEffortArg = (model: string | null | undefined, effort: string | null | undefined): string | null =>
  agyModelEffort(model) ? null : effort && AGY_EFFORTS.includes(effort) ? effort : null;
/** The effort a turn runs at: the model's own, else Kriya's. */
export const agyRunEffort = (model: string | null | undefined, effort: string | null | undefined): string => agyModelEffort(model) ?? (effort || 'medium');

/** A model name as `agy models` / `--model` takes it (labels have spaces and parentheses). */
export const AGY_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9 ._:/()+-]{0,79}$/;

/** One model of `agy models`: the id `--model` takes and its display name. */
export type AgyModel = { id: string; label: string };

/**
 * `agy models` (signed in): "Fetching available models..." then one `id<TAB>Display name` line per model (1.5.16+);
 * older builds print the display name only (then id = label: --model takes either). Junk and repeats are dropped.
 */
export function parseAgyModels(out: string): AgyModel[] {
  const seen = new Set<string>();
  const list: AgyModel[] = [];
  for (const raw of String(out ?? '').split('\n')) {
    const l = raw.replace(/\r$/, '');
    if (!l.trim() || /^\s*(Fetching available models|Error:|Warning:)/i.test(l)) continue;
    const [a, b] = l.includes('\t') ? l.split('\t').map((s) => s.trim()) : [l.trim(), ''];
    const id = a ?? '';
    const label = b && AGY_MODEL_RE.test(b) ? b : id;
    if (!AGY_MODEL_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    list.push({ id, label });
    if (list.length >= 100) break;
  }
  return list;
}

/** One quota bucket: how much is left (0..1) and when it is full again (null: full now, or agy didn't say). */
export type AgyBucket = { id: string; name: string; window: string; remaining: number | null; resetsAt: string | null; note?: string };
/** A group of models sharing their buckets (agy 1.5.16: "Gemini Models", "Claude and GPT models"). */
export type AgyUsageGroup = { name: string; models: string[]; buckets: AgyBucket[] };
export type AgyUsage = { groups: AgyUsageGroup[]; note: string };

const clean = (v: unknown, max = 300) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
const fraction = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null);
/** agy says 1970-01-01T00:00:00Z for a bucket that is full (no reset pending). */
const resetAt = (v: unknown): string | null => {
  const t = Date.parse(String(v ?? ''));
  return Number.isFinite(t) && t > 0 ? new Date(t).toISOString() : null;
};

/**
 * `agy -p /usage --output-format json` (the TUI's /usage, aka /quota, "View model quota usage"): agy answers the slash
 * command itself (no model turn, no tokens) with {status:"SUCCESS", response:"<group>\t<bucket>\t93%\t<reset>\n…",
 * command:{name:"usage", data:{description, groups:[{name, description:"Models within this group: …", buckets:[{id,
 * name, window, remaining_fraction, reset_time, description?}]}]}}}. Reads command.data, else the tab lines of
 * response; null when it holds no quota (not signed in, an error, another build's shape).
 */
export function parseAgyUsage(out: string): AgyUsage | null {
  let j: any = null;
  for (const l of String(out ?? '').split('\n').reverse()) {
    if (!l.trim().startsWith('{')) continue;
    try {
      j = JSON.parse(l);
      break;
    } catch {}
  }
  if (!j || typeof j !== 'object' || (j.status && j.status !== 'SUCCESS')) return null;
  const data = j.command?.data;
  if (data && Array.isArray(data.groups)) {
    const groups: AgyUsageGroup[] = data.groups.slice(0, 20).map((g: any) => ({
      name: clean(g?.name, 80) || 'Models',
      models: clean(g?.description, 400).replace(/^Models within this group:\s*/i, '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 30),
      buckets: (Array.isArray(g?.buckets) ? g.buckets : []).slice(0, 10).map((b: any) => ({
        id: clean(b?.id, 60),
        name: clean(b?.name, 80) || 'Limit remaining',
        window: clean(b?.window, 20),
        remaining: fraction(b?.remaining_fraction),
        resetsAt: resetAt(b?.reset_time),
        ...(b?.description ? { note: clean(b.description) } : {}),
      })),
    }));
    if (groups.some((g) => g.buckets.length)) return { groups, note: clean(data.description, 600) };
  }
  // The plain answer: "<group>\t<bucket>\t<percent>%\t<reset>" lines.
  const byName = new Map<string, AgyUsageGroup>();
  for (const l of String(j.response ?? '').split('\n')) {
    const [g, b, pct, reset] = l.split('\t').map((s) => s.trim());
    const m = /^(\d+(?:\.\d+)?)%$/.exec(pct ?? '');
    if (!g || !b || !m) continue;
    const grp = byName.get(g) ?? { name: clean(g, 80), models: [], buckets: [] };
    byName.set(g, grp);
    grp.buckets.push({ id: '', name: clean(b, 80), window: /five hour|5.?h/i.test(b) ? '5h' : /week/i.test(b) ? 'weekly' : '', remaining: fraction(Number(m[1]) / 100), resetsAt: resetAt(reset) });
  }
  return byName.size ? { groups: [...byName.values()], note: '' } : null;
}

/** The Gemini models' limits out of /usage, as used (agy says what is left), the short one first. */
export function geminiLimits(u: AgyUsage | null): UsageLimit[] {
  const minutes = (w: string) => {
    const m = /^(\d+)\s*(h|d)/i.exec(w);
    return m ? Number(m[1]) * (m[2]!.toLowerCase() === 'h' ? 60 : 1440) : /^week/i.test(w) ? 10_080 : /^(day|daily)/i.test(w) ? 1440 : null;
  };
  return (u?.groups.find((g) => /gemini/i.test(g.name))?.buckets ?? [])
    .filter((b) => b.remaining !== null)
    .map((b) => ({ minutes: minutes(b.window), usedPct: Math.round((1 - b.remaining!) * 1000) / 10, resetsAt: b.resetsAt ? Math.round(Date.parse(b.resetsAt) / 1000) : null }))
    .sort((a, b) => (a.minutes ?? 1e9) - (b.minutes ?? 1e9));
}

const sh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const shq = sh;

/** What the panels show: "Antigravity · <model>" ("default model" when agy picks). */
export const agyLabel = (model: string) => `Antigravity · ${model || 'default model'}`;

export interface AgyMcp {
  upaUrl: string;
  /**
   * The session's upa bearer token. Without `bridge` it goes in the file (Kriya Host's host workers), never on a
   * command line. agy 1.5.16 doesn't expand ${VAR} in an MCP server's headers or env (checked), but its stdio servers
   * inherit its environment: with `bridge` (Kriya One, JAIL2) upa is that command, a stdio bridge that takes the token
   * from UPA_TOKEN in its environment (bin/upa-mcp-stdio.mjs), and the file holds no token.
   */
  token: string;
  bridge?: { command: string; args: string[] };
  /** A session that gets none of Kriya's own verbs. */
  noUpa?: boolean;
  // Other MCP servers (tools.ts mcpServersFor): stdio {command, args, env} or http {url, headers}.
  tools?: Record<string, Record<string, unknown>>;
}

/** ~/.gemini/config/mcp_config.json of the session's HOME: agy's own format (`url` + `headers`, or `command`/`args`/`env`). */
export function mcpConfig(c: AgyMcp): string {
  const servers: Record<string, Record<string, unknown>> = c.noUpa ? {} : { upa: c.bridge ? { command: c.bridge.command, args: c.bridge.args } : { url: c.upaUrl, headers: { Authorization: `Bearer ${c.token}` } } };
  for (const [name, s] of Object.entries(c.tools ?? {})) {
    if (!/^[A-Za-z0-9_-]+$/.test(name) || name === 'upa') continue;
    if (s.type === 'http' || s.url) servers[name] = { url: String(s.url), ...(s.headers && typeof s.headers === 'object' ? { headers: s.headers } : {}) };
    else servers[name] = { command: String(s.command), ...(Array.isArray(s.args) ? { args: s.args.map(String) } : {}), ...(s.env && typeof s.env === 'object' ? { env: s.env } : {}), ...(typeof s.cwd === 'string' ? { cwd: s.cwd } : {}) };
  }
  return JSON.stringify({ mcpServers: servers }, null, 2) + '\n';
}

/** agy cuts a rule file at 24 000 bytes (after includes): longer instructions go on in rules/ files of their own. */
export const RULE_FILE_MAX = 23_000;

/**
 * The session's rule files, relative to its ~/.gemini: GEMINI.md, then (past RULE_FILE_MAX, split at line ends)
 * config/rules/kriya-2.md … with the `trigger: always_on` front matter agy requires there.
 */
export function ruleFiles(text: string, max = RULE_FILE_MAX): { file: string; content: string }[] {
  const parts: string[] = [];
  let cur = '';
  for (const line of text.split(/(?<=\n)/)) {
    if (cur && Buffer.byteLength(cur + line) > max) {
      parts.push(cur);
      cur = '';
    }
    cur += line;
  }
  parts.push(cur);
  return parts.map((content, i) => (i === 0 ? { file: 'GEMINI.md', content } : { file: `config/rules/kriya-${i + 1}.md`, content: `---\ntrigger: always_on\n---\n${content}` }));
}

/** The prompt as agy's stream-json input: one user message; closing stdin ends the run after its turn. */
export const promptLine = (prompt: string) => JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n';

/**
 * Shell lines that install the pinned agy into `binDir` (as the official installer does: its tar.gz, the sha512 of
 * its manifest, the one binary). Supports Linux and macOS (x86_64/arm64) via AGY_HOST_DOWNLOADS, verifying with
 * `sha512sum -c` if available else `shasum -a 512 -c` (macOS standard). Leaves `$?` non-zero on failure and says why
 * on stderr. `binDir` is a path, or with `word` a shell word as it is (`"$HOME/.local/bin"`).
 */
/**
 * NAT-AGY-VER1 · Shell lines that install the build Google's manifest names (enginelatest.ts fetchLatest): its tarball
 * over HTTPS only (curl --proto =https; a test's localhost server aside), its sha512 checked before anything is
 * unpacked, the one binary moved into `binDir` as agy. Fails (non-zero, why on stderr) on any mismatch.
 */
export function agyLatestLines(binDir: string, l: { url: string; sha512: string; version: string }): string {
  const proto = /^http:\/\/127\.0\.0\.1:/.test(l.url) ? '' : '--proto =https --tlsv1.2 ';
  const verify = `(if command -v sha512sum >/dev/null 2>&1; then echo ${shq(`${l.sha512}  `)}"$agy_t/agy.tgz" | sha512sum -c --quiet -; elif command -v shasum >/dev/null 2>&1; then echo ${shq(`${l.sha512}  `)}"$agy_t/agy.tgz" | shasum -a 512 -c - >/dev/null; else echo "Antigravity CLI: need sha512sum or shasum" >&2; false; fi) || { echo "Antigravity CLI ${l.version}: the download does not match the sha512 of Google's manifest: not installed" >&2; false; }`;
  return [
    `echo "Antigravity CLI ${l.version}: downloading from Google (its release manifest)…"`,
    `agy_t="\${AGY_DL_TMP:-$(mktemp -d)}" && mkdir -p "$agy_t" && curl -fsSL ${proto}-o "$agy_t/agy.tgz" ${shq(l.url)} && ${verify} && tar -xzf "$agy_t/agy.tgz" -C "$agy_t" antigravity && mkdir -p ${shq(binDir)} && mv -f "$agy_t/antigravity" ${shq(binDir)}/agy && chmod 755 ${shq(binDir)}/agy && ([ "$(uname -s)" != Darwin ] || xattr -d com.apple.quarantine ${shq(binDir)}/agy 2>/dev/null || true); agy_rc=$?; rm -rf "$agy_t"; [ "$agy_rc" = 0 ]`,
  ].join('\n');
}

export function installLines(binDir: string, word = false): string {
  const d = AGY_HOST_DOWNLOADS;
  const sh = word ? (s: string) => s : shq;
  const verify = '(if command -v sha512sum >/dev/null 2>&1; then echo "$agy_s  $agy_t/agy.tgz" | sha512sum -c --quiet -; elif command -v shasum >/dev/null 2>&1; then echo "$agy_s  $agy_t/agy.tgz" | shasum -a 512 -c - >/dev/null; else echo "Antigravity CLI: need sha512sum or shasum" >&2; false; fi)';
  return [
    `case "$(uname -s)/$(uname -m)" in Linux/x86_64|Linux/amd64) agy_u=${sh(d['linux/amd64'].url)}; agy_s=${d['linux/amd64'].sha512};; Linux/aarch64|Linux/arm64) agy_u=${sh(d['linux/arm64'].url)}; agy_s=${d['linux/arm64'].sha512};; Darwin/x86_64|Darwin/amd64) agy_u=${sh(d['darwin/amd64'].url)}; agy_s=${d['darwin/amd64'].sha512};; Darwin/aarch64|Darwin/arm64) agy_u=${sh(d['darwin/arm64'].url)}; agy_s=${d['darwin/arm64'].sha512};; *) agy_u=;; esac`,
    `if [ -z "$agy_u" ]; then echo "Antigravity CLI: no build for $(uname -s)/$(uname -m)" >&2; false; else agy_t="\${AGY_DL_TMP:-$(mktemp -d)}" && mkdir -p "$agy_t" && curl -fsSL -o "$agy_t/agy.tgz" "$agy_u" && ${verify} && tar -xzf "$agy_t/agy.tgz" -C "$agy_t" antigravity && mkdir -p ${sh(binDir)} && mv -f "$agy_t/antigravity" ${sh(binDir)}/agy && chmod 755 ${sh(binDir)}/agy && ([ "$(uname -s)" != Darwin ] || xattr -d com.apple.quarantine ${sh(binDir)}/agy 2>/dev/null || true); agy_rc=$?; rm -rf "$agy_t"; [ "$agy_rc" = 0 ]; fi`,
  ].join('\n');
}

export interface AgyTurn {
  /** The agy binary: a bare name is looked up on PATH (and installed into <realHome>/.local/bin when `install`). */
  bin: string;
  dir: string; // the state folder: prompt.jsonl, turn.jsonl, turn.err, turn.exit; agy/ is the session's HOME
  cwd: string;
  realHome: string; // whose ~/.gemini holds the sign-in and the conversations
  conversationId: string | null;
  model?: string;
  effort?: string;
  install: boolean;
  /** Host workers: agy's terminal sandbox, with these folders added to the workspace. */
  sandbox?: boolean;
  /** A locked session (agylock.ts): this agent file, agy's own permission checks on, and none of the user's agy settings. */
  agent?: string;
  /** With `agent`: agy's settings for this turn (JSON). */
  settings?: string;
  addDirs?: string[];
}

/** The session's HOME in its state folder. */
export const sessionHome = (dir: string) => `${dir.replace(/\/+$/, '')}/agy`;

/**
 * The shell line of one turn, run in tmux in the worker's folder: link the real home into the session's HOME (all
 * but its own .gemini/config and rule files), install agy on first use, run one stream-json turn (resuming the
 * conversation after the first), and write the exit code last: turn.exit present = the turn is over.
 */
export function turnScript(o: AgyTurn): string {
  const d = sh(o.dir);
  const done = (code: string) => `echo ${code} > ${d}/turn.exit.tmp && mv -f ${d}/turn.exit.tmp ${d}/turn.exit`;
  const H = sh(sessionHome(o.dir));
  const R = sh(o.realHome);
  const link = (from: string, to: string, skip: string) =>
    `for f in ${from}/.[!.]* ${from}/..?* ${from}/*; do { [ -e "$f" ] || [ -L "$f" ]; } || continue; n="\${f##*/}"; case "$n" in ${skip}) continue;; esac; { [ -e ${to}/"$n" ] || [ -L ${to}/"$n" ]; } || ln -s "$f" ${to}/"$n"; done`;
  const args = [
    `--output-format stream-json --input-format stream-json ${o.agent ? `--agent ${sh(o.agent)} --settings ${sh(o.settings ?? '{}')}` : '--dangerously-skip-permissions'}`,
    o.model ? `--model ${sh(o.model)}` : '',
    agyEffortArg(o.model, o.effort) ? `--effort ${agyEffortArg(o.model, o.effort)}` : '',
    o.sandbox ? '--sandbox' : '',
    ...(o.addDirs ?? []).map((x) => `--add-dir ${sh(x)}`),
    o.conversationId ? `--conversation ${sh(o.conversationId)}` : '',
    '--print=',
  ].filter(Boolean);
  const bin = sh(o.bin);
  return [
    `cd ${sh(o.cwd)} || { echo "can't open the folder" > ${d}/turn.err; ${done('2')}; exit; }`,
    `mkdir -p ${H}/.gemini/config ${R}/.gemini/antigravity-cli`,
    link(R, H, '.gemini'),
    o.agent ? '' : link(`${R}/.gemini`, `${H}/.gemini`, 'config|GEMINI.md|AGENTS.md'),
    o.bin.includes('/')
      ? `agy_b=${bin}; [ -x "$agy_b" ] || { echo "Antigravity CLI not found: ${o.bin.replace(/["`$\\]/g, '')}" > ${d}/turn.err; ${done(String(EXIT_NO_AGY))}; exit; }`
      : `agy_b=$(command -v ${bin} 2>/dev/null) || agy_b=${R}/.local/bin/${bin}`,
    o.install && !o.bin.includes('/') ? `[ -x "$agy_b" ] || { echo "[installing the Antigravity CLI ${AGY_VERSION}]" > ${d}/install.log; { ${installLines(`${o.realHome}/.local/bin`)}; } >> ${d}/install.log 2>&1 || { tail -5 ${d}/install.log > ${d}/turn.err; ${done(String(EXIT_NO_AGY))}; exit; }; }` : '',
    `[ -x "$agy_b" ] || { echo "Antigravity CLI not found: ${o.bin.replace(/["`$\\]/g, '')}" > ${d}/turn.err; ${done(String(EXIT_NO_AGY))}; exit; }`,
    `${agyAuthEnvLine()} HOME=${H} "$agy_b" ${args.join(' ')} < ${d}/prompt.jsonl > ${d}/turn.jsonl 2> ${d}/turn.err`,
    done('$?'),
  ]
    .filter(Boolean)
    .join('\n');
}

const short = (s: unknown, n: number) => {
  const t = (typeof s === 'string' ? s : JSON.stringify(s ?? '')).replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

const argsOf = (p: unknown): Record<string, unknown> => {
  if (p && typeof p === 'object') return p as Record<string, unknown>;
  if (typeof p === 'string') {
    try {
      const v = JSON.parse(p);
      return v && typeof v === 'object' ? v : {};
    } catch {
      return {};
    }
  }
  return {};
};

/** A tool step as one line. agy's own tool names vary by version; an upa MCP tool ends in its name. */
function toolSummary(name: string, params: unknown): string {
  const a = argsOf(params);
  if (/(^|[_./:])progress$/.test(name)) return `Progress: ${short(a.text, 80)}`;
  if (/(^|[_./:])finish$/.test(name)) return `Finish: ${short(a.status, 20)}`;
  if (/(^|[_./:])ask_master$/.test(name)) return `Ask: ${short(a.question, 80)}`;
  const cmd = a.command ?? a.CommandLine ?? a.commandLine;
  if (typeof cmd === 'string') return `$ ${short(cmd, 100)}`;
  const file = a.path ?? a.file_path ?? a.AbsolutePath ?? a.TargetFile ?? a.absolute_path;
  if (typeof file === 'string') return `${name} ${short(file, 100)}`;
  return name;
}

/**
 * ACT1 · A tool step as the chat's activity, the "stay free" guard and the e2e walkthrough read it. agy runs every MCP
 * tool through its own `call_mcp_tool` with the real one in {ServerName, ToolName, Arguments}: that is named as Claude
 * Code and Codex name it (mcp__<server>__<tool>) and worded as the console words it (agyCallWords).
 */
function agyToolNamed(name: string, params: unknown): { name: string; summary: string } {
  if (name !== 'call_mcp_tool') return { name, summary: toolSummary(name, params) };
  const a = argsOf(params);
  const server = pick(a, 'ServerName', 'server');
  const tool = pick(a, 'ToolName', 'tool');
  if (!server || !tool) return { name, summary: toolSummary(name, params) };
  const real = `mcp__${server}__${tool}`;
  // upa's progress/finish/ask_master read as they do under every engine ("Progress: …"); the rest as the console says it.
  const verb = server === 'upa' && /^(progress|finish|ask_master)$/.test(tool);
  return { name: real, summary: verb ? toolSummary(real, a.Arguments) : agyCallWords(name, params) };
}

type Usage = { input_tokens: number; output_tokens: number };
/** One model call (NAT-AGY1): its prompt as sent (uncached input + cache reads) and what it wrote. */
export type AgyCall = { input: number; cached: number; output: number };

/**
 * NAT-AGY1 · The context window of an agy model (by id or label), for Kriya's own auto-compact. agy's stream-json
 * reports no window, so: Gemini (and agy's orchestrators, and agy's default model, a Gemini one) 1M; Claude via agy
 * 200k; gpt-oss 128k; other GPT 400k; anything else the smaller 200k (compacting early is safe, late is not).
 */
export function agyContextWindow(model: string | null | undefined): number {
  const m = String(model ?? '').trim().toLowerCase();
  if (!m || m === 'antigravity default' || /gemini|orchestrator/.test(m)) return 1_000_000;
  if (/claude/.test(m)) return 200_000;
  if (/gpt-oss/.test(m)) return 131_072;
  if (/gpt/.test(m)) return 400_000;
  return 200_000;
}
/** The tokens the conversation holds after a call: its whole prompt plus its answer (the next call's prompt, about). */
export const agyContextTokens = (c: AgyCall) => c.input + c.cached + c.output;
/** The context used after the turn's last model call, in % of the model's window (one decimal); null: no call seen. */
export function agyContextPct(c: AgyCall | null, model: string | null | undefined): number | null {
  if (!c) return null;
  const used = agyContextTokens(c);
  return used > 0 ? Math.min(100, Math.round((used / agyContextWindow(model)) * 1000) / 10) : null;
}
const callOf = (u: any): AgyCall | null => {
  if (!u || typeof u !== 'object') return null;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
  return { input: n(u.input_tokens), cached: n(u.cache_read_tokens) + n(u.cached_tokens), output: n(u.output_tokens) };
};

/** Follows one turn's `--output-format stream-json` events (init, step_update, result). */
export class AgyParser {
  threadId: string | null = null;
  lastText = '';
  error: string | null = null;
  usage: Usage | null = null;
  /**
   * NAT-AGY1: the turn's last model call. agy puts each call's own usage on its agent_response step (DONE), and the
   * sum over the turn's calls on the result: the last call's prompt is the conversation's size, the sum is not.
   */
  lastCall: AgyCall | null = null;
  private callSeen = false;
  status: string | null = null;
  finishedReason: string | null = null;
  completed = false;
  failed = false;
  /** A locked session: what was seen that may not happen there. */
  breach: string | null = null;
  private lock: { mode: string; allowed: (tool: string) => boolean } | undefined;
  private deltas = new Map<number, string>();
  private toolsSeen = new Set<string>();

  constructor(lock?: { mode: string; allowed: (tool: string) => boolean }) {
    this.lock = lock;
  }

  feed(line: string): CodexEvent[] {
    let e: any;
    try {
      e = JSON.parse(line);
    } catch {
      return [];
    }
    const out: CodexEvent[] = [];
    const body = e?.event ? e[e.event] : null;
    if (typeof e?.conversation_id === 'string' && e.conversation_id) this.threadId = e.conversation_id;
    if (typeof body?.conversation_id === 'string' && body.conversation_id && !this.threadId) this.threadId = body.conversation_id;
    if (this.lock && e?.event === 'init' && body?.permission_mode !== this.lock.mode) this.breach ??= `permission mode ${String(body?.permission_mode)}`;
    switch (e?.event) {
      case 'step_update': {
        const s = body ?? {};
        const idx = Number(s.step_index ?? 0);
        const call = s.state === 'DONE' ? callOf(s.usage) : null;
        if (call && agyContextTokens(call) > 0) (this.lastCall = call), (this.callSeen = true);
        if (s.step_type === 'agent_response') {
          if (typeof s.text_delta === 'string') this.deltas.set(idx, (this.deltas.get(idx) ?? '') + s.text_delta);
          if (s.state === 'DONE') {
            const t = this.deltas.get(idx) ?? '';
            if (t.trim()) {
              this.lastText = t;
              out.push({ kind: 'text', text: t });
            }
          }
        } else if (s.step_type === 'tool') {
          const info = s.tool_info ?? {};
          const { name, summary } = agyToolNamed(String(s.tool_name ?? info.name ?? 'tool'), info.parameters);
          const id = `step_${idx}`;
          if (!this.toolsSeen.has(id)) {
            this.toolsSeen.add(id);
            out.push({ kind: 'tool', id, name, summary });
          }
          if (this.lock && s.state === 'DONE' && !info.error && !this.lock.allowed(name)) this.breach ??= `tool ${name}`;
          if (s.state === 'DONE' || s.state === 'ERROR') out.push({ kind: 'tool_result', id, name, ok: s.state === 'DONE' && !info.error, summary });
        }
        break;
      }
      case 'result': {
        const r = body ?? {};
        this.completed = true;
        this.status = String(r.status ?? '');
        this.finishedReason = r.finished_reason ? String(r.finished_reason) : null;
        if (typeof r.conversation_id === 'string' && r.conversation_id) this.threadId = r.conversation_id;
        if (typeof r.response === 'string' && r.response.trim()) this.lastText = r.response;
        if (r.usage) this.usage = { input_tokens: Number(r.usage.input_tokens) || 0, output_tokens: (Number(r.usage.output_tokens) || 0) + (Number(r.usage.thinking_tokens) || 0) };
        // A build that reports no per-call usage: the turn's total (more than the context: compacts early, never late).
        if (!this.callSeen && r.usage) this.lastCall = callOf(r.usage);
        if (this.status !== 'SUCCESS') {
          this.failed = true;
          this.error = String(r.error || `the turn ended ${this.status || 'without a status'}`);
        }
        break;
      }
    }
    return out;
  }
}

const AUTH = /\b(authentication (failed|required|expired)|not logged in(to Antigravity)?|not signed in|sign ?in again|log ?in again|\/logout|401|unauthenticated|invalid_grant|token (has )?expired)\b/i;
const LIMIT = /(exhausted your (quota|capacity)|RESOURCE_EXHAUSTED|\b429\b|\bquota\b|rate.?limit|out of credits|too many requests)/i;
const IMAGE_LIMIT = /\b(image[_ -]?gen|generate[_ -]?image|nano\s*banana|imagen)\b/i;

/** "try again in 2 hours" / "resets in 3h 20m" → epoch s; null when it names no wait. */
export function retryAt(text: string, now = Date.now()): number | null {
  const m = text.match(/resets? in\s+(?:(\d+)\s*d(?:ays?)?)?[\s,]*(?:(\d+)\s*h(?:ours?|rs?)?)?[\s,]*(?:(\d+)\s*m(?:in(?:ute)?s?)?)?/i);
  if (m && (m[1] || m[2] || m[3])) return Math.floor(now / 1000) + (Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 3600 + Number(m[3] ?? 0) * 60;
  return codexRetryAt(text, now);
}

/**
 * What a turn that did not succeed means: a sign-in problem (the sign-in hint), a usage limit (worded so
 * server/limits.ts limitHit() reads it, with the reset as `|epoch` when agy names one), or another error.
 */
export function classifyFailure(message: string, stderr: string, notSignedIn = NOT_SIGNED_IN, now = Date.now()): { kind: 'signed-out' | 'limit' | 'error'; error: string } {
  const all = `${message}\n${stderr}`.trim();
  const said = short(message || stderr.trim().split('\n').filter(Boolean).slice(-3).join(' ') || 'Antigravity exited without an answer', 400);
  if (AUTH.test(all)) return { kind: 'signed-out', error: `${notSignedIn} (Antigravity said: ${short(stderr.trim().split('\n').find((l) => AUTH.test(l)) ?? said, 300)})` };
  if (LIMIT.test(all)) {
    const at = retryAt(all, now);
    if (IMAGE_LIMIT.test(all)) return { kind: 'limit', error: `Antigravity image-gen (Nano Banana) rate limit reached${at ? `|${at}` : ''} (separate from Gemini text model quota): ${said}` };
    return { kind: 'limit', error: `Antigravity usage limit reached${at ? `|${at}` : ''}: ${said}` };
  }
  return { kind: 'error', error: `Antigravity: ${said}` };
}

/** One line per event, for the Terminal view and get_worker(screen). */
export function renderEvents(lines: string[]): string {
  const out: string[] = [];
  const p = new AgyParser();
  let thread: string | null = null;
  for (const l of lines) {
    for (const e of p.feed(l)) {
      if (e.kind === 'text') out.push(`● ${e.text}`);
      else if (e.kind === 'tool') out.push(`  ⎿ ${e.summary}`);
    }
    if (p.threadId && p.threadId !== thread) out.push(`[antigravity conversation ${(thread = p.threadId)}]`);
  }
  if (p.completed) {
    if (p.failed) out.push(`✗ ${p.error}`);
    out.push(`[turn ${p.status === 'SUCCESS' ? 'done' : `ended: ${p.status}`}${p.usage ? `: ${p.usage.input_tokens} in / ${p.usage.output_tokens} out tokens` : ''}]`);
  }
  return out.join('\n');
}

/**
 * What a followed turn means: ok with agy's response; a usage limit is a turn that ended, its text worded for
 * limits.ts; a sign-in problem says to sign in (`notSignedIn`); anything else is agy's error and its stderr.
 */
export function turnOutcome(f: Followed<AgyParser>, notSignedIn = NOT_SIGNED_IN): { ok: boolean; reached: boolean; text: string; kind: 'done' | 'limit' | 'signed-out' | 'error' | Followed['reason']; error?: string } {
  const p = f.parser;
  if (f.reason !== 'done') return { ok: false, reached: true, text: p.lastText, kind: f.reason, error: f.reason === 'exited' ? 'agy exited' : f.reason };
  if (f.code === EXIT_NO_AGY) return { ok: false, reached: false, text: '', kind: 'error', error: `Antigravity CLI is not available: ${f.stderr.trim().slice(-500)}` };
  if (f.code === 0 && p.completed && !p.failed) return { ok: true, reached: true, text: p.lastText.trim(), kind: 'done' };
  const c = classifyFailure(p.error ?? '', f.stderr, notSignedIn);
  // Not signed in: agy stops before the model sees the prompt.
  if (c.kind === 'signed-out') return { ok: false, reached: !!p.threadId, text: '', kind: 'signed-out', error: c.error };
  if (c.kind === 'limit') return { ok: true, reached: true, text: c.error, kind: 'limit', error: c.error };
  return { ok: false, reached: true, text: p.lastText, kind: c.kind, error: c.error };
}

// ---- NAT-AGY4 · the verbose Agent console (codexproto.ts says what each glyph means) ----

const pick = (a: any, ...keys: string[]) => {
  for (const k of keys) if (typeof a?.[k] === 'string' && a[k]) return a[k] as string;
  return '';
};
const AGY_FILE = ['Path', 'AbsolutePath', 'TargetFile', 'File', 'FilePath', 'path', 'file_path', 'absolute_path'];
const lineCount = (s: string) => (s ? s.replace(/\n$/, '').split('\n').length : 0);

/** A tool call as the console's call line: its name and what it works on (path, command, query, url). */
export function agyCallWords(name: string, params: unknown): string {
  const a = argsOf(params);
  if (name === 'call_mcp_tool') {
    const tool = pick(a, 'ToolName', 'tool');
    const server = pick(a, 'ServerName', 'server');
    const said = server === 'upa' ? upaWords(tool, argsOf(a.Arguments)) : null;
    return said ?? `${server}.${tool}${a.Arguments && Object.keys(argsOf(a.Arguments)).length ? ` · ${clip(argsOf(a.Arguments), 120)}` : ''}`;
  }
  const upa = /^mcp_upa_/.test(name) ? upaWords(name, a) : null;
  if (upa) return upa;
  const cmd = pick(a, 'CommandLine', 'command', 'commandLine');
  if (cmd) return `${name} · ${commandWords(cmd)}`;
  const file = pick(a, ...AGY_FILE);
  if (file) {
    const from = Number(a.StartLine ?? a.start_line);
    const to = Number(a.EndLine ?? a.end_line);
    return `${name} · ${clip(file, 160)}${Number.isFinite(from) && from > 0 ? `:${from}${Number.isFinite(to) && to > 0 ? `-${to}` : ''}` : ''}`;
  }
  const dir = pick(a, 'DirectoryPath', 'SearchDirectory', 'SearchPath');
  const query = pick(a, 'Query', 'query', 'Pattern', 'pattern');
  if (query) return `${name} · ${clip(query, 100)}${dir ? ` in ${clip(dir, 100)}` : ''}`;
  if (dir) return `${name} · ${clip(dir, 160)}`;
  const url = pick(a, 'Url', 'url', 'URL');
  if (url) return `${name} · ${clip(url, 160)}`;
  if (name === 'update_steps') return 'update_steps · the plan';
  const role = pick(a, 'Task', 'task', 'Role', 'description');
  if (role) return `${name} · ${clip(role, 140)}`;
  return Object.keys(a).length ? `${name} · ${clip(a, 120)}` : name;
}

/** What agy wrote to a file, from the call's parameters when this build sends them (1.5.x sends only the path). */
function agyEditLines(a: any): string[] {
  const content = pick(a, 'CodeContent', 'Content', 'content', 'FileContent');
  if (content) return [`  │ +${lineCount(content)} lines`, ...consoleBody(content, 4, '│ +')];
  const chunks = Array.isArray(a.ReplacementChunks) ? a.ReplacementChunks : a.TargetContent !== undefined ? [a] : [];
  const diff = chunks.flatMap((c: any) => [...String(c?.TargetContent ?? '').split('\n').filter(Boolean).map((l: string) => `-${l}`), ...String(c?.ReplacementContent ?? '').split('\n').filter(Boolean).map((l: string) => `+${l}`)]);
  return diff.length ? diffBody(diff.join('\n')) : [];
}

/** A finished tool step's result lines: ⎿ what came of it (exit code, size, error) with its duration, then detail. */
function agyResultLines(name: string, s: { state: string; output?: string; error?: string; dur: number; params: any }): string[] {
  const took = s.dur > 0 ? ` · ${fmtDur(s.dur)}` : '';
  const raw = (s.output ?? '').replace(/\r/g, '');
  const output = raw.replace(/^(Created|Completed) At: .*\n?/gm, '');
  if (s.state === 'ERROR' || s.error) return [...consoleBlock('  ⎿ ✗', `${s.error || output.trim() || 'failed'}${took}`)];
  const exit = /Command exited with code (-?\d+)/.exec(output);
  if (exit || name === 'run_command') {
    const code = exit ? Number(exit[1]) : null;
    const body = output.split(/\n\s*Command output:\n/)[1] ?? output.replace(/^Command exited with code -?\d+\.?\s*/m, '');
    const n = lineCount(body.replace(/\n+$/, ''));
    return [`  ⎿ ${code ? '✗ ' : ''}${code === null ? 'still running in the background' : `exit ${code}`}${took} · ${n ? `${n} line${n === 1 ? '' : 's'}` : 'no output'}`, ...consoleBody(body)];
  }
  if (/^(write_file|write_to_file|edit_file|replace_file_content|multi_replace_file_content|sed_file)$/.test(name)) {
    const verb = /write/.test(name) ? 'written' : 'edited';
    return [`  ⎿ ${verb}${took}${output.trim() ? ` · ${clip(output, 120)}` : ''}`, ...agyEditLines(argsOf(s.params))];
  }
  if (name === 'update_steps') {
    const steps = Array.isArray(argsOf(s.params).steps) ? argsOf(s.params).steps as any[] : [];
    return [`  ⎿ ${steps.length} steps${took}`, ...steps.map((x) => `  │ ${x?.status === 'completed' || x?.status === 'done' ? '☑' : x?.status === 'in_progress' ? '◐' : '☐'} ${clip(x?.title ?? x?.text, 160)}`)];
  }
  const first = output.trim().split('\n')[0] ?? '';
  const one = lineCount(output.trim()) <= 1;
  return [`  ⎿ ${one && first ? clip(first, 160) : 'done'}${took}`, ...(one ? [] : consoleBody(output.trim()))];
}

type ConsoleStep = { idx: number; type: string; name?: string; params?: any; state: string; output?: string; error?: string; dur: number; seen?: number; text: string; thinking: string; usage?: any; subagent?: any };

/**
 * One Antigravity turn (`--output-format stream-json`) in the console (NAT-AGY4): the conversation and its tools,
 * every step as it streams (the text as its deltas arrive, a tool while it runs), each model call's thinking, model,
 * usage (uncached in + cached / out / thinking) and the context after it, and the turn's own total. agy's `result`
 * usage is the conversation's running total, not this turn's, and is shown as such.
 */
export function agyConsoleTurn(turn: ConsoleTurn, o: ConsoleOpts = {}): string[] {
  const out: string[] = [];
  const steps = new Map<number, ConsoleStep>();
  let model = o.model ?? null;
  let result: any = null;
  for (const { t, e } of turn.lines) {
    if (e?.event === 'init') {
      const i = e.init ?? {};
      if (typeof i.model === 'string' && i.model) model = i.model;
      const facts = [`Antigravity conversation ${e.conversation_id ?? i.conversation_id ?? '?'}`, model ? `model ${model}` : '', i.cwd ? `cwd ${i.cwd}` : '', Array.isArray(i.tools) ? `${i.tools.length} tools` : '', i.permission_mode ? `permissions ${i.permission_mode}` : ''];
      out.push(`◇ ${facts.filter(Boolean).join(' · ')}`);
      continue;
    }
    if (e?.event === 'result') {
      result = e.result ?? {};
      continue;
    }
    if (e?.event !== 'step_update') continue;
    const b = e.step_update ?? {};
    const idx = Number(b.step_index);
    if (!Number.isFinite(idx)) continue;
    let s = steps.get(idx);
    if (!s) steps.set(idx, (s = { idx, type: String(b.step_type ?? ''), state: '', dur: 0, text: '', thinking: '' }));
    s.state = String(b.state ?? s.state);
    if (s.seen === undefined) s.seen = t;
    const ti = b.tool_info ?? {};
    if (b.tool_name || ti.name) s.name = String(ti.name ?? b.tool_name);
    if (ti.parameters !== undefined) s.params = ti.parameters;
    if (b.subagent_info) s.subagent = b.subagent_info;
    if (typeof b.text_delta === 'string') s.text += b.text_delta;
    for (const k of ['thinking_delta', 'thinking', 'reasoning_delta', 'reasoning']) if (typeof b[k] === 'string') s.thinking += b[k];
    if (s.state === 'DONE' || s.state === 'ERROR') {
      s.dur = Number(b.duration_seconds) || 0;
      if (ti.output !== undefined) s.output = typeof ti.output === 'string' ? ti.output : JSON.stringify(ti.output);
      if (ti.error) s.error = String(ti.error.message ?? (typeof ti.error === 'string' ? ti.error : JSON.stringify(ti.error)));
      if (b.error && !s.error) s.error = String(b.error.message ?? b.error);
      if (b.usage) s.usage = b.usage;
    }
  }
  let calls = 0;
  const sum = { input: 0, cached: 0, output: 0, thinking: 0 };
  let last: AgyCall | null = null;
  for (const s of [...steps.values()].sort((a, b) => a.idx - b.idx)) {
    const over = s.state === 'DONE' || s.state === 'ERROR';
    if (s.type === 'tool' || s.type === 'subagent') {
      const name = s.name ?? (s.type === 'subagent' ? 'subagent' : 'tool');
      const sub = s.subagent?.subagents?.[0];
      out.push(`⏺ ${s.type === 'subagent' && !s.params ? `subagent · ${clip(sub?.role ?? sub?.type_name ?? 'a subagent', 120)}` : agyCallWords(name, s.params)}`);
      if (over) out.push(...agyResultLines(name, { state: s.state, output: s.output, error: s.error, dur: s.dur, params: s.params }));
      else if (o.live) out.push(`  ⎿ running${s.seen !== undefined ? ` · ${fmtDur(((o.now ?? Date.now()) - s.seen) / 1000)}` : ''}`);
      continue;
    }
    if (s.type === 'agent_response') {
      const u = s.usage ?? {};
      const thinkingTokens = Number(u.thinking_tokens) || 0;
      if (s.thinking.trim()) out.push(`✻ Thinking${thinkingTokens ? ` · ${thinkingTokens} tokens` : ''}`, ...consoleBody(s.thinking, 40, '┆'));
      else if (thinkingTokens) out.push(`✻ Thought${!s.text.trim() && s.dur ? ` for ${fmtDur(s.dur)}` : ''} · ${thinkingTokens} thinking tokens (agy doesn't send the thinking itself)`);
      if (s.text.trim()) out.push(...consoleBlock('●', s.text.replace(/\n+$/, '')));
      if (s.error) out.push(...consoleBlock('✗', s.error));
      const c = over ? callOf(s.usage) : null;
      if (c && agyContextTokens(c) > 0) {
        calls++;
        last = c;
        sum.input += c.input;
        sum.cached += c.cached;
        sum.output += c.output;
        sum.thinking += thinkingTokens;
        const pct = agyContextPct(c, model);
        out.push(`  ∑ call ${calls} · ${model || 'Antigravity default model'} · ${usageWords({ ...c, thinking: thinkingTokens })}${pct !== null ? ` · context ${pct}%` : ''}${s.dur ? ` · ${fmtDur(s.dur)}` : ''}`);
      }
      continue;
    }
    // user_input, system_message: no text of their own in agy's stream; anything else that says something is shown.
    if (s.type !== 'user_input' && s.type !== 'system_message' && s.text.trim()) out.push(...consoleBlock('◇', `${s.type}: ${s.text.trim()}`));
    if (s.error) out.push(...consoleBlock('✗', s.error));
  }
  const completed = !!result;
  const failed = completed && String(result.status ?? '') !== 'SUCCESS';
  if (failed) out.push(...consoleBlock('✗', `Antigravity: ${String(result.error?.message ?? result.error ?? `the turn ended ${result.status || 'without a status'}`)}${result.finished_reason ? ` (${result.finished_reason})` : ''}`));
  if (turn.cut) out.push("⚠ The rest of this turn wasn't kept (its session file reached its size limit)");
  const pct = last ? agyContextPct(last, model) : null;
  const detail = calls ? `${calls} model call${calls === 1 ? '' : 's'} · ${usageWords(sum)}${pct !== null ? ` · context ${pct}%` : ''}` : '';
  out.push(...turnEnd(turn, o, { completed, failed: failed || (!completed && turn.end !== undefined && !!turn.code), detail }));
  const ru = result?.usage;
  // A turn that never reached the model (a sign-in failure) reports zeros: nothing to say.
  if (ru && (callOf(ru) ? agyContextTokens(callOf(ru)!) > 0 : false)) {
    const c = callOf(ru);
    const span = [result.num_turns ? `${result.num_turns} turn${Number(result.num_turns) === 1 ? '' : 's'}` : '', result.duration_seconds ? fmtDur(Number(result.duration_seconds)) : ''].filter(Boolean).join(', ');
    out.push(`  ∑ agy's running total for this conversation${span ? ` (${span})` : ''}: ${c ? usageWords({ ...c, thinking: Number(ru.thinking_tokens) || 0 }) : '?'}`);
  }
  return out;
}
