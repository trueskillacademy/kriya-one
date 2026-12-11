import fs from 'node:fs';
import type http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { kriyaBaseDir, userHomeDir } from './runtime.ts';

// U4 · Legacy Docker → Kriya Native migration helper.
// Detects legacy Docker `kriya-one.env` / data layouts (e.g. ~/.kriya-one/<name>/ or KRIYA_LEGACY_DIR),
// checks whether port 8810 (or the configured port) is already occupied so a running Docker container is never
// clobbered, rewrites `host.docker.internal` URLs to `127.0.0.1`, and copies portable data non-destructively
// into the target native instance folder (`~/Kriya/<name>`).

export class MigrationError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export type LegacyEnvParsed = {
  envFile: string;
  legacyDir: string;
  isDocker: boolean;
  name: string;
  port: number;
  bind: string;
  image: string | null;
  agentDir: string | null;
  sharedDir: string | null;
  shares: string[];
  raw: Record<string, string>;
};

export type LegacyDetection = {
  found: boolean;
  instances: (LegacyEnvParsed & { portInUse: boolean; recommendedPort: number })[];
};

export type MigrationResult = {
  ok: true;
  sourceDir: string;
  targetDir: string;
  name: string;
  port: number;
  canvasPort: number;
  portShifted: boolean;
  copied: string[];
  rewrittenUrls: number;
  receiptFile: string;
};

/** Parse a shell-style `KEY=VALUE` env file safely (handling single/double quotes). */
export function parseEnvFile(filePath: string): Record<string, string> {
  const out: Record<string, string> = {};
  const text = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith("'") && val.endsWith("'")) || (val.startsWith('"') && val.endsWith('"'))) {
      val = val.slice(1, -1).replace(/'\\''/g, "'");
    }
    out[key] = val;
  }
  return out;
}

/** True when a parsed kriya-one.env describes a legacy Docker/container install rather than Kriya Native. */
export function isLegacyDockerEnv(vars: Record<string, string>): boolean {
  if (vars.KRIYA_RUNTIME === 'native') return false;
  return !!(
    vars.KRIYA_ONE_IMAGE ||
    vars.KRIYA_ONE_CONTAINER === '1' ||
    vars.KRIYA_ONE_CONTAINER_NAME ||
    vars.KRIYA_ONE_DOCKER ||
    vars.UPA_HOME === '/agent' ||
    vars.KRIYA_ONE_DATA_VOLUME ||
    Object.values(vars).some((v) => v.includes('host.docker.internal'))
  );
}

/** Probe whether a TCP port is currently free on `host`. */
export function isTcpPortFree(port: number, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => {
      srv.close(() => resolve(true));
    });
    srv.listen(port, host);
  });
}

/** Pick the first free `(port, port + 100)` pair starting at `preferredPort`. */
export async function pickFreePortPair(
  preferredPort: number,
  host = '127.0.0.1',
  probe: (p: number, h: string) => Promise<boolean> = isTcpPortFree,
  maxAttempts = 50,
): Promise<{ port: number; canvasPort: number; shifted: boolean }> {
  const base = Number.isInteger(preferredPort) && preferredPort >= 1024 && preferredPort <= 64900 ? preferredPort : 8810;
  for (let i = 0; i < maxAttempts; i++) {
    const cand = base + i;
    const canvas = cand + 100;
    if (canvas > 65535) break;
    if ((await probe(cand, host)) && (await probe(canvas, host))) {
      return { port: cand, canvasPort: canvas, shifted: cand !== base };
    }
  }
  throw new MigrationError(`could not find a free port pair starting at ${base}`, 409);
}

function inspectLegacyDir(dir: string): LegacyEnvParsed | null {
  const envFile = path.join(dir, 'kriya-one.env');
  if (!fs.existsSync(envFile)) return null;
  let vars: Record<string, string>;
  try {
    vars = parseEnvFile(envFile);
  } catch {
    return null;
  }
  if (!isLegacyDockerEnv(vars)) return null;
  const name = (vars.KRIYA_ONE_NAME || path.basename(dir) || 'assistant').replace(/[^a-z0-9-]/gi, '-').toLowerCase();
  const portNum = Number(vars.KRIYA_ONE_PORT || vars.UPA_PORT || 8810);
  const port = Number.isInteger(portNum) && portNum >= 1024 && portNum <= 65000 ? portNum : 8810;
  const bind = vars.KRIYA_ONE_BIND || vars.UPA_HOST || '127.0.0.1';
  const agentCand = path.join(dir, 'agent');
  const sharedCand = path.join(dir, 'shared');
  return {
    envFile,
    legacyDir: dir,
    isDocker: true,
    name,
    port,
    bind,
    image: vars.KRIYA_ONE_IMAGE || null,
    agentDir: fs.existsSync(agentCand) ? agentCand : null,
    sharedDir: fs.existsSync(sharedCand) ? sharedCand : null,
    shares: (vars.KRIYA_ONE_SHARES || '').split('|').map((s) => s.trim()).filter(Boolean),
    raw: vars,
  };
}

/** Detect legacy Docker Kriya One installations under candidate roots without modifying anything. */
export async function detectLegacyDockerInstalls(opts: {
  searchRoots?: string[];
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  probePort?: (port: number, host: string) => Promise<boolean>;
} = {}): Promise<LegacyDetection> {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const home = userHomeDir(env, platform);
  const roots = opts.searchRoots ?? [
    ...(env.KRIYA_LEGACY_DIR ? [env.KRIYA_LEGACY_DIR] : []),
    path.join(home, '.kriya-one'),
    path.join(home, '.local', 'share', 'kriya-one'),
    kriyaBaseDir(env, platform),
  ];

  const seen = new Set<string>();
  const found: LegacyEnvParsed[] = [];
  const checkDir = (d: string) => {
    const abs = path.resolve(d);
    if (seen.has(abs)) return;
    seen.add(abs);
    const parsed = inspectLegacyDir(abs);
    if (parsed) found.push(parsed);
  };

  for (const r of roots) {
    if (!r || !fs.existsSync(r)) continue;
    checkDir(r);
    try {
      for (const ent of fs.readdirSync(r, { withFileTypes: true })) {
        if (ent.isDirectory()) checkDir(path.join(r, ent.name));
      }
    } catch {}
  }

  const probe = opts.probePort ?? isTcpPortFree;
  const instances = [];
  for (const inst of found) {
    const free = (await probe(inst.port, inst.bind)) && (await probe(inst.port + 100, inst.bind));
    let recommendedPort = inst.port;
    if (!free) {
      const picked = await pickFreePortPair(inst.port + 1, inst.bind, probe).catch(() => ({ port: inst.port + 1, canvasPort: inst.port + 101, shifted: true }));
      recommendedPort = picked.port;
    }
    instances.push({ ...inst, portInUse: !free, recommendedPort });
  }
  return { found: instances.length > 0, instances };
}

/** Rewrite Docker bridge hostnames (`host.docker.internal`, etc.) inside JSON config files to `127.0.0.1`. */
function rewriteDockerUrlsInJsonFile(filePath: string): number {
  if (!fs.existsSync(filePath)) return 0;
  try {
    const text = fs.readFileSync(filePath, 'utf8');
    let count = 0;
    const replaced = text.replace(/\b(host\.docker\.internal|host\.containers\.internal|gateway\.docker\.internal)\b/gi, () => {
      count++;
      return '127.0.0.1';
    });
    if (count > 0) {
      JSON.parse(replaced); // ensure valid JSON before writing
      fs.writeFileSync(filePath, replaced, { mode: 0o600 });
    }
    return count;
  } catch {
    return 0;
  }
}

/**
 * Migrate a legacy Docker Kriya One instance cleanly to a native directory layout without clobbering
 * port 8810 (if occupied) and without modifying or deleting the legacy Docker folder.
 */
export async function migrateLegacyInstall(opts: {
  sourceDir: string;
  targetBaseDir?: string;
  targetName?: string;
  force?: boolean;
  env?: NodeJS.ProcessEnv;
  probePort?: (port: number, host: string) => Promise<boolean>;
}): Promise<MigrationResult> {
  const sourceDir = path.resolve(opts.sourceDir);
  const parsed = inspectLegacyDir(sourceDir);
  if (!parsed) {
    throw new MigrationError(`no legacy Docker kriya-one.env found in ${sourceDir}`, 404); // native-copy: allow (moving data over from the old setup)
  }

  const baseDir = path.resolve(opts.targetBaseDir || kriyaBaseDir(opts.env));
  const name = (opts.targetName || parsed.name || 'assistant').replace(/[^a-z0-9-]/gi, '-').toLowerCase();
  const targetDir = path.join(baseDir, name);

  if (path.resolve(targetDir) === sourceDir) {
    throw new MigrationError('target native directory must differ from legacy Docker directory (non-destructive migration)', 400); // native-copy: allow (moving data over from the old setup)
  }

  const probe = opts.probePort ?? isTcpPortFree;
  const picked = await pickFreePortPair(parsed.port, parsed.bind, probe);

  const agentTarget = path.join(targetDir, 'agent');
  const sharedTarget = path.join(targetDir, 'shared');
  const logsTarget = path.join(targetDir, 'logs');
  fs.mkdirSync(agentTarget, { recursive: true, mode: 0o750 });
  fs.mkdirSync(path.join(agentTarget, '.one'), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(agentTarget, 'state'), { recursive: true, mode: 0o700 });
  fs.mkdirSync(sharedTarget, { recursive: true, mode: 0o755 });
  fs.mkdirSync(logsTarget, { recursive: true, mode: 0o750 });

  const copied: string[] = [];
  const copyIfPresent = (src: string, dst: string, label: string) => {
    if (!fs.existsSync(src)) return;
    if (fs.existsSync(dst) && !opts.force) {
      // Merge directory contents without overwriting existing native files
      if (fs.statSync(src).isDirectory()) {
        fs.cpSync(src, dst, { recursive: true, force: false, errorOnExist: false });
        copied.push(label);
      }
      return;
    }
    fs.cpSync(src, dst, { recursive: true, force: !!opts.force });
    copied.push(label);
  };

  if (parsed.agentDir) {
    for (const sub of ['.one', 'master', 'skills', 'state', 'canvas']) {
      copyIfPresent(path.join(parsed.agentDir, sub), path.join(agentTarget, sub), `agent/${sub}`);
    }
  }
  if (parsed.sharedDir) {
    copyIfPresent(parsed.sharedDir, sharedTarget, 'shared');
  }

  let rewrittenUrls = 0;
  for (const cfgName of ['one.json', 'services.json']) {
    rewrittenUrls += rewriteDockerUrlsInJsonFile(path.join(agentTarget, '.one', cfgName));
  }

  // Write clean native kriya-one.env (never clobbering port 8810 if occupied).
  const envLines = [
    `# Kriya One Native "${name}" — migrated from Docker (${sourceDir}) on ${new Date().toISOString()}`, // native-copy: allow (moving data over from the old setup)
    'KRIYA_RUNTIME=native',
    'KRIYA_MODE=one',
    `KRIYA_ONE_NAME=${name}`,
    `KRIYA_ONE_PORT=${picked.port}`,
    `KRIYA_ONE_CANVAS_PORT=${picked.canvasPort}`,
    `KRIYA_ONE_BIND=${parsed.bind}`,
    'KRIYA_ONE_NETWORK=host',
    `KRIYA_DIR=${baseDir}`,
    `KRIYA_AGENT_ROOT=${agentTarget}`,
    `UPA_HOME=${agentTarget}`,
    `KRIYA_SHARED_ROOT=${sharedTarget}`,
    `UPA_SHARED_DIR=${sharedTarget}`,
    `UPA_HOST=${parsed.bind}`,
    `UPA_PORT=${picked.port}`,
    `UPA_CANVAS_PORT=${picked.canvasPort}`,
    ...(parsed.shares.length ? [`KRIYA_ONE_SHARES=${parsed.shares.join('|')}`] : []),
  ];
  fs.writeFileSync(path.join(targetDir, 'kriya-one.env'), envLines.join('\n') + '\n', { mode: 0o600 });

  const receiptFile = path.join(targetDir, 'migration.json');
  const receipt = {
    migratedAt: new Date().toISOString(),
    sourceDir,
    targetDir,
    name,
    originalPort: parsed.port,
    port: picked.port,
    canvasPort: picked.canvasPort,
    portShifted: picked.shifted,
    copied,
    rewrittenUrls,
  };
  fs.writeFileSync(receiptFile, JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600 });

  return {
    ok: true,
    sourceDir,
    targetDir,
    name,
    port: picked.port,
    canvasPort: picked.canvasPort,
    portShifted: picked.shifted,
    copied,
    rewrittenUrls,
    receiptFile,
  };
}

type RouteCtx = {
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
  readJson: (req: http.IncomingMessage, limit?: number) => Promise<any>;
};

export async function route(req: http.IncomingMessage, res: http.ServerResponse, p: string, method: string, ctx: RouteCtx): Promise<boolean> {
  if (p === '/api/one/migrate/detect' && method === 'GET') {
    return ctx.json(res, 200, await detectLegacyDockerInstalls()), true;
  }
  if (p === '/api/one/migrate/apply' && method === 'POST') {
    const b = (await ctx.readJson(req).catch(() => ({}))) ?? {};
    if (typeof b.sourceDir !== 'string' || !b.sourceDir.trim()) {
      throw new MigrationError('sourceDir is required');
    }
    const result = await migrateLegacyInstall({
      sourceDir: b.sourceDir.trim(),
      targetBaseDir: typeof b.targetBaseDir === 'string' && b.targetBaseDir.trim() ? b.targetBaseDir.trim() : undefined,
      targetName: typeof b.targetName === 'string' && b.targetName.trim() ? b.targetName.trim() : undefined,
      force: b.force === true,
    });
    return ctx.json(res, 200, result), true;
  }
  return false;
}
