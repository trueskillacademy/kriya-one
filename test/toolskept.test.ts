import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { deliveryRig, sleep } from './deliveryrig.ts';

// WORKERTOOL1 with COMPACT-STUCK1 and NOTIF1: a worker keeps the tools it was started with over a compaction, a stop, a
// resume and a restart; and a tool that is broken after a restart does not end a turn that goes on. The real worker loop
// on a fake Claude Code in real tmux.

const rig = deliveryRig('toolskept');
const TOOLS = path.join(rig.root, 'home', 'tools');
const file = (slug: string) => path.join(TOOLS, slug, 'mcp.mjs');
const tool = (slug: string, whole = true) => {
  fs.mkdirSync(path.join(TOOLS, slug), { recursive: true });
  fs.writeFileSync(path.join(TOOLS, slug, 'manifest.json'), JSON.stringify({ name: slug, description: slug, mcp: { command: 'node', args: ['mcp.mjs'] } }));
  if (whole) fs.writeFileSync(file(slug), '');
};
/** The user's tools in the configuration its session was started with last. */
const given = (id: string) => Object.keys(JSON.parse(fs.readFileSync(path.join(rig.root, 'home', 'state', 'sessions', `w-${id}`, 'conf', 'mcp.json'), 'utf8')).mcpServers).filter((s) => fs.existsSync(path.join(TOOLS, s)));
const restart = async () => {
  await rig.call('flush');
  await rig.crash();
  await rig.start();
};

before(async () => {
  tool('good');
  tool('bad', false);
  await rig.start();
});
after(() => rig.end());

test('started without a broken tool: so it stays over a compaction, a stop, a resume and a restart, and is said once', { timeout: 90_000 }, async () => {
  await rig.call('taskTools', ['good', 'bad']);
  const r = await rig.call('spawn', { name: 'kept', kind: 'mechanical', task: 'Write the kept report.', folder: path.join(rig.root, 'ws', 'kept') });
  const id = r.worker_id;
  rig.modes(id, 'hold:86', 'reply:86', 'hold:3', 'hold:3');
  assert.deepEqual(r.tools, ['good']);
  assert.match(r.tools_left_out.join(), /"bad".*mcp\.mjs.*missing/);
  const same = async (when: string) => {
    const v = await rig.call('view', id);
    assert.deepEqual([v.tools, v.toolsLeftOut, given(id)], [['good'], r.tools_left_out, ['good']], when);
  };
  await rig.until('the brief turn runs', () => rig.prompts(id).length === 1);
  await same('at the start');
  // It is whole again: a worker that has begun without it doesn't get it in the middle of its work.
  tool('bad');
  await rig.call('reloadTools');

  await rig.call('message', id, 'Also add a chart.');
  rig.release(id);
  await rig.until('the first prompt after the compaction', () => rig.prompts(id).length === 3);
  assert.notEqual(rig.prompts(id)[2]!.sid, rig.prompts(id)[0]!.sid, 'a fresh session');
  await same('after the compaction');

  await rig.call('message', id, 'And a table.');
  await rig.call('stop', id);
  assert.equal((await rig.call('message', id, 'Go on.')).delivery, 'resumed');
  await rig.until('resumed', () => rig.prompts(id).length === 4);
  await same('after the stop and the resume');

  await restart();
  await same('after the restart');
  await rig.call('finish', id, 'all done');
  rig.release(id);
  await rig.until('its report', async () => (await rig.finished(id)).length === 1);
  await sleep(1000);
  assert.equal((await rig.finished(id)).length, 1);
  assert.equal((await rig.about(id)).length, 1, 'nothing else about it');
});

test('a restart in the middle of a turn, and a tool named by hand is broken by then: the turn goes on, the reason is told', { timeout: 90_000 }, async () => {
  tool('named');
  await rig.call('reloadTools');
  const { worker_id: id } = await rig.call('spawn', { name: 'hand', tools: ['named'], task: 'Write the hand report.', folder: path.join(rig.root, 'ws', 'hand') });
  rig.modes(id, 'hold', 'hold');
  await rig.until('the brief turn runs', () => rig.prompts(id).length === 1);
  await rig.call('flush');
  await rig.crash();
  fs.rmSync(file('named'));
  await rig.start();
  await rig.until('the reason', async () => (await rig.about(id)).some((i) => /"named".*mcp\.mjs.*missing/.test(i.text)));
  await sleep(1000);
  assert.equal((await rig.call('view', id)).status, 'working', 'its turn goes on');
  await rig.call('finish', id, 'done after all');
  rig.release(id);
  await rig.until('its report', async () => (await rig.finished(id)).length === 1);
  assert.equal((await rig.call('view', id)).status, 'done');
  assert.equal(rig.prompts(id).length, 1, 'nothing was sent twice');
  assert.equal((await rig.about(id)).filter((i) => /"named"/.test(i.text)).length, 1, 'told once');

  // A new turn needs a new start with the tool: that one waits until it is repaired, and the message is kept.
  await rig.call('message', id, 'One more thing.');
  await rig.until('stalled, with the reason', async () => (await rig.about(id)).some((i) => /stalled/.test(i.from) && /"named".*missing/.test(i.text)));
  assert.equal((await rig.call('view', id)).queued, 1);
  tool('named');
  await rig.call('message', id, 'It is repaired.');
  await rig.until('both messages', () => rig.prompts(id).length === 2);
  assert.match(rig.prompts(id)[1]!.text, /One more thing\.[\s\S]*It is repaired\./);
});
