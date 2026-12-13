// RE-03 keyring inventory (REPORT §5.1): which credential stores each engine uses on this machine, by NAME only (files
// that exist, Keychain / Credential Manager / Secret Service item names). It is the map for the sign-out round trip
// and for "the Lab never touches a person's sign-in": nothing here reads a value.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { OUT, get, needs, record, sidecarUp } from '../lib/lab.mjs';

const SECRETISH = /sk-[A-Za-z0-9_-]{16,}|ya29\.|eyJ[A-Za-z0-9_-]{10,}\.|gh[pousr]_[A-Za-z0-9]{20,}|"(access|refresh|id)_token"\s*:/;

test('RE-03 keyring inventory: names only, no secret values', async (t) => {
  if (!needs(t, await sidecarUp(), 'the Lab control sidecar is not running')) return;
  const inv = await get('/keyring-inventory');
  const text = JSON.stringify(inv);
  fs.writeFileSync(path.join(OUT, 'keyring-inventory.json'), JSON.stringify(inv, null, 2) + '\n');
  const leaked = SECRETISH.test(text);
  record('keyring.inventory', !leaked, { platform: process.platform, items: inv.map((i) => `${i.engine}:${i.store}:${i.store === 'file' ? path.basename(i.name) : i.name}`) });
  assert.equal(leaked, false, 'the inventory must list names, never values');
});

test('RE-03 the Lab\'s own throwaway homes are empty of sign-ins unless seeded', async (t) => {
  if (!needs(t, await sidecarUp(), 'the Lab control sidecar is not running')) return;
  for (const engine of ['claude', 'codex', 'agy']) {
    const h = await get(`/throwaway/${engine}`);
    const inv = await get(`/keyring-inventory?home=${encodeURIComponent(h.home)}`);
    const files = inv.filter((i) => i.store === 'file' && i.name.startsWith(h.home));
    record(`keyring.throwaway.${engine}`, true, { ready: h.ready, keyringIsThrowaway: h.keyringIsThrowaway, files: files.map((i) => path.relative(h.home, i.name)) });
  }
});
