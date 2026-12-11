#!/usr/bin/env node
// Cross-OS canvas app entrypoint for VS Code / code-server (X2, T4): pure Node replacement for start.sh.
// Falls back cleanly to launching native desktop VS Code (`code` / Visual Studio Code.app / code.cmd) when
// `/opt/code-server` is absent.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Discover native desktop VS Code CLI binary across macOS, Windows, and Linux (T4). */
export function findDesktopVsCodeBin(env = process.env, platform = process.platform, exists = fs.existsSync) {
  const pm = platform === 'win32' ? path.win32 : path;
  const homeDir = (platform === 'win32' ? env.USERPROFILE || env.HOME : env.HOME) || os.homedir();
  const cands = [];
  if (env.KRIYA_VSCODE_BIN?.trim()) cands.push(env.KRIYA_VSCODE_BIN.trim());
  if (platform === 'darwin') {
    cands.push(
      '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
      path.posix.join(homeDir, 'Applications/Visual Studio Code.app/Contents/Resources/app/bin/code'),
      '/usr/local/bin/code',
      '/opt/homebrew/bin/code',
    );
  } else if (platform === 'win32') {
    const local = env.LOCALAPPDATA || pm.join(homeDir, 'AppData', 'Local');
    const pf = env.ProgramFiles || 'C:\\Program Files';
    const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    cands.push(
      pm.join(local, 'Programs', 'Microsoft VS Code', 'bin', 'code.cmd'),
      pm.join(pf, 'Microsoft VS Code', 'bin', 'code.cmd'),
      pm.join(pf86, 'Microsoft VS Code', 'bin', 'code.cmd'),
    );
  } else {
    cands.push('/usr/bin/code', '/usr/local/bin/code', '/snap/bin/code');
  }
  for (const c of cands) {
    if (c && exists(c)) return c;
  }
  const delim = platform === 'win32' ? ';' : ':';
  const pathVar = platform === 'win32' ? env.PATH || env.Path || '' : env.PATH || '';
  const names = platform === 'win32' ? ['code.cmd', 'code.exe'] : ['code'];
  for (const dir of pathVar.split(delim)) {
    const clean = dir.trim().replace(/^"|"$/g, '');
    if (!clean) continue;
    for (const n of names) {
      const full = pm.join(clean, n);
      if (exists(full)) return full;
    }
  }
  return null;
}

function main() {
  const homeDir = (process.platform === 'win32' ? process.env.USERPROFILE || process.env.HOME : process.env.HOME) || os.homedir();
  const root = process.env.KRIYA_CODE_SERVER_DIR || '/opt/code-server';
  const hasCodeServer = fs.existsSync(path.join(root, 'out', 'node', 'entry.js'));

  if (!hasCodeServer) {
    const desktopBin = findDesktopVsCodeBin();
    const targetFolder = process.env.KRIYA_VSCODE_FOLDER || process.argv[2] || '';
    if (desktopBin && targetFolder) {
      const child = spawn(desktopBin, [targetFolder], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        shell: process.platform === 'win32' && /\.cmd$/i.test(desktopBin),
      });
      child.unref();
      console.log(`vscode: opened ${targetFolder} in native desktop VS Code (${desktopBin})`);
      process.exit(0);
    }
    console.error(
      desktopBin
        ? `vscode: code-server not installed at ${root}; native desktop VS Code is available at ${desktopBin} (use code_open to open a folder directly in desktop VS Code)`
        : `vscode: code-server not installed at ${root} and no desktop VS Code binary found (install Visual Studio Code or set KRIYA_VSCODE_BIN)`,
    );
    process.exit(1);
  }

  const data = process.env.KRIYA_VSCODE_DATA || path.join(homeDir, '.local', 'share', 'code-server');
  const port = process.env.PORT || '8080';

  const userDir = path.join(data, 'User');
  const extDir = path.join(data, 'extensions');
  fs.mkdirSync(userDir, { recursive: true });
  fs.mkdirSync(extDir, { recursive: true });

  const settingsPath = path.join(userDir, 'settings.json');
  if (!fs.existsSync(settingsPath)) {
    fs.copyFileSync(path.join(here, 'settings.json'), settingsPath);
  }

  execFileSync(process.execPath, [path.join(here, 'enforce-settings.mjs'), settingsPath], {
    stdio: 'inherit',
    windowsHide: true,
  });

  const configYaml = path.join(data, 'config.yaml');
  if (!fs.existsSync(configYaml)) {
    fs.writeFileSync(configYaml, '', 'utf8');
  }

  const env = {
    ...process.env,
    EXTENSIONS_GALLERY: JSON.stringify({
      serviceUrl: 'https://open-vsx.org/vscode/gallery',
      itemUrl: 'https://open-vsx.org/vscode/item',
      resourceUrlTemplate: 'https://open-vsx.org/vscode/unpkg/{publisher}/{name}/{version}/{path}',
    }),
  };

  const child = spawn(
    process.execPath,
    [
      root,
      '--bind-addr', `127.0.0.1:${port}`,
      '--auth', 'none',
      '--config', configYaml,
      '--user-data-dir', data,
      '--extensions-dir', extDir,
      '--disable-telemetry',
      '--disable-update-check',
      '--disable-getting-started-override',
      '--disable-proxy',
    ],
    { env, stdio: 'inherit', windowsHide: true },
  );

  for (const sig of ['SIGTERM', 'SIGINT']) {
    process.on(sig, () => {
      try {
        child.kill(sig);
      } catch {}
    });
  }

  child.on('exit', (code, sig) => process.exit(code ?? (sig ? 128 : 0)));
  child.on('error', (err) => {
    console.error(`vscode start.mjs: ${err.message}`);
    process.exit(1);
  });
}

const isMain = () => {
  if (!process.argv[1]) return false;
  try {
    const a = fs.realpathSync(process.argv[1]);
    const b = fs.realpathSync(fileURLToPath(import.meta.url));
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
};

if (isMain()) main();
