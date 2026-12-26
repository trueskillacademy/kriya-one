import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { kriyaOne } from './universe-one.ts';

// The OS view's own calls (server/os.ts, osdesk.ts) on a whole throwaway Kriya, and the `desk` object (web/universe/desk.js)
// that every part of the page gets.

describe('The OS view: its calls and the desk object', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  let p: Page;
  before(async () => {
    k = await kriyaOne({ on: false });
    p = await k.page('/');
  });
  after(async () => {
    await k?.close();
  });
  const api = (path: string, body?: unknown) => p.evaluate(async ([at, b]) => {
    const { panelFetch } = await import('/ui/panelauth.js' as any);
    const r = await panelFetch(at, b === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
    return { status: r.status, body: await r.json().catch(() => null) };
  }, [path, body] as const);

  test('off: nothing answers but the question at the end of setup; answered once, it is on and remembered', async () => {
    assert.deepEqual([(await api('/api/os/desk/state')).status, (await api('/api/os/desk/state')).body.code], [404, 'off']);
    assert.equal((await k.ctx.request.get(`${k.base}/api/os/desk/state`)).status(), 403, 'without the panel’s token');
    const yes = await api('/api/os/choice', { view: 'os' });
    assert.deepEqual([yes.status, yes.body], [200, { view: 'os' }]);
    assert.equal((await api('/api/os/choice', { view: 'classic' })).status, 409);
    const s = (await api('/api/os/desk/state')).body;
    assert.equal(s.view, 'os');
    assert.deepEqual((await api('/api/os/desk/view', { view: 'classic' })).body, { view: 'classic' });
    assert.equal((await api('/api/os/files/list')).status, 404, 'a part that is not there');
  });

  test('places are kept on the server; the widgets tell what this Kriya has, and leave out what it hasn’t', async () => {
    await api('/api/os/desk/layout', { scene: 'paper', icons: { sheet: [240, 100] } });
    const { layout } = (await api('/api/os/desk/state')).body;
    assert.deepEqual([layout.scene, layout.icons], ['paper', { sheet: [240, 100] }]);
    const w = (await api('/api/os/desk/widgets')).body;
    assert.equal(w.workers.working, 0);
    assert.ok(w.workers.list.length > 0 && w.workers.list.length <= 4);
    assert.deepEqual(w.approvals, { count: 0, list: [] });
    assert.equal('playing' in w, false, 'no music is open');
    assert.equal('usage' in w, false, 'no engine, so no limits');
  });

  test('the desk object: news, icons, errors as {error, code}, a menu by keyboard, a dialog', async () => {
    const got = await p.evaluate(async () => {
      const { makeDesk } = await import('/ui/universe/desk.js' as any);
      const seen: string[] = [];
      let front: any = null;
      const D = makeDesk({ apps: () => [{ id: 'a', front: !!front }], open() {}, close() {}, desktop() {}, front: () => front, say() {} });
      const { desk } = D;
      desk.on('front', () => { throw new Error('one part’s mistake'); });
      const off = desk.on('front', (f: any) => seen.push(`front:${f?.id}`));
      desk.on('apps', () => seen.push('apps'));
      desk.on('room', (r: any) => seen.push(`room:${JSON.stringify(r.over)}`));
      D.news();
      seen.length = 0;
      front = { id: 'a' };
      D.news();
      D.news(); // nothing new
      off();
      front = null;
      D.news();
      desk.addIcon({ id: 'n', name: 'New', icon: 'new:box:sea', kind: 'app', building: 0 });
      desk.updateIcon('n', { building: 0.5, id: 'other' });
      const icon = desk.icons()[0];
      desk.setKriya({ form: 'float', width: 314, rect: { x: 1, y: 2, w: 3, h: 4 } });
      desk.setKriya({ form: 'right', width: 348 });
      const right = document.body.style.getPropertyValue('--kriya-right');
      const err = await desk.api('/api/os/desk/nothing').catch((e: any) => ({ error: e.error, code: e.code }));
      let ran = '';
      (document.activeElement as HTMLElement)?.blur();
      desk.menu(10, 10, [{ label: 'One', run: () => (ran = 'one') }, null, { label: 'Two', run: () => (ran = 'two') }]);
      const key = (k: string) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
      key('ArrowDown');
      (document.activeElement as HTMLElement).click();
      const menus = document.querySelectorAll('.os-menu').length;
      const close = desk.dialog(document.createElement('p'), { title: 'A title' });
      const shown = document.querySelector('.os-dialog h2')!.textContent;
      close();
      await new Promise((r) => setTimeout(r, 50));
      return { seen, icon, right, err, ran, menus, shown, dialogs: document.querySelectorAll('.os-dialog').length };
    });
    assert.deepEqual(got.seen, ['front:a', 'apps', 'apps', 'apps', 'apps', 'room:{"x":1,"y":2,"w":3,"h":4}', 'room:null']);
    assert.deepEqual(got.icon, { id: 'n', name: 'New', icon: 'new:box:sea', kind: 'app', building: 0.5 });
    assert.equal(got.right, '348px');
    assert.deepEqual(got.err, { error: 'not found', code: 'not_found' });
    assert.deepEqual([got.ran, got.menus, got.shown, got.dialogs], ['two', 0, 'A title', 0]);
  });
});
