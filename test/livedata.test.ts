import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { bus } from '../server/bus.ts';
import * as livedata from '../server/livedata.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'livedata-'));
const file = path.join(dir, 'items.json');
const heard: any[] = [];
bus.on('event', (e: any) => e.type === 'app.data' && heard.push(e));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A request of the app's page; → its end. */
const ask = (method: string, page?: string) => {
  const res = new EventEmitter();
  const req: any = { method, headers: page ? { 'x-upa-page': page } : {} };
  livedata.served({ tool: 'x' }, [dir], req, res as any);
  assert.equal(req.headers['x-upa-page'], undefined, 'not for the app');
  return () => void res.emit('close');
};
after(() => (livedata._reset(), fs.rmSync(dir, { recursive: true, force: true })));

test('a change by somebody else is told once; a page’s own carries its name; noise is not told', async () => {
  ask('GET')();
  await wait(300);
  for (let i = 0; i < 5; i++) fs.writeFileSync(file, `${i}`);
  await wait(250);
  assert.deepEqual(heard.splice(0), [{ type: 'app.data', tool: 'x' }]);
  const end = ask('POST', 'page-one-1234');
  fs.writeFileSync(file, 'mine');
  end();
  await wait(400);
  assert.deepEqual(heard.splice(0), [{ type: 'app.data', tool: 'x', page: 'page-one-1234' }]);
  for (const n of ['a.log', 'db-shm', 'items.json.tmp', '.lock']) fs.writeFileSync(path.join(dir, n), 'x');
  await wait(300);
  assert.deepEqual(heard.splice(0), []);
  fs.mkdirSync(path.join(dir, 'days'));
  await wait(200);
  heard.splice(0);
  fs.writeFileSync(path.join(dir, 'days', 'monday.json'), '1'); // a folder it made later
  await wait(250);
  assert.equal(heard.splice(0).length, 1);
});

test('an app that writes whenever it is read does not go round in circles; a row of changes is not slowed', async () => {
  let rounds = 0;
  const loop = (e: any) => {
    if (e.type !== 'app.data') return;
    rounds++;
    const end = ask('GET');
    fs.writeFileSync(file, String(Math.random()));
    end();
  };
  bus.on('event', loop);
  fs.writeFileSync(file, 'start');
  await wait(1100);
  assert.ok(rounds >= 6, `the first ones come at once: ${rounds}`);
  await wait(4000);
  bus.off('event', loop);
  assert.ok(rounds < 20, `then it slows down: ${rounds}`);
});
