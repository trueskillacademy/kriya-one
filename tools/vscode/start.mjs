#!/usr/bin/env node
// Cross-OS canvas app entrypoint for VS Code / code-server (X2): pure Node replacement for start.sh.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const homeDir = (process.platform === 'win32' ? process.env.USERPROFILE || process.env.HOME : process.env.HOME) || os.homedir();
const root = process.env.KRIYA_CODE_SERVER_DIR || '/opt/code-server';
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
