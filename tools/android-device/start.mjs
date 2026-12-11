#!/usr/bin/env node
// Cross-OS canvas app entrypoint for android-device (X2): invoked with process.execPath and $PORT set.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.chdir(path.dirname(fileURLToPath(import.meta.url)));
await import('./server.mjs');
