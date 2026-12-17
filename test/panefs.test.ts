import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
// @ts-expect-error: plain JS module of the panel
import { PANE_FS_KEY, applyPaneFsPhrase, chatClickerScrollDir, loadPaneFs, nextPaneFs, normalizePaneFs, parsePaneFsPhrase, savePaneFs } from '../web/panefs.js';

// NAT-CHATFS1: unit tests for pane full-screen state, session persistence, voice phrases,
// and the clicker LEFT/RIGHT -> chat scroll UP/DOWN remap scoped to chat full-screen.

function memStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => { m.set(k, String(v)); },
    removeItem: (k: string) => { m.delete(k); },
  };
}

describe('pane full-screen state & session persistence', () => {
  test('normalizePaneFs accepts chat, canvas, none and falls back to none', () => {
    assert.equal(normalizePaneFs('chat'), 'chat');
    assert.equal(normalizePaneFs('canvas'), 'canvas');
    assert.equal(normalizePaneFs('none'), 'none');
    assert.equal(normalizePaneFs(''), 'none');
    assert.equal(normalizePaneFs(null), 'none');
    assert.equal(normalizePaneFs('review'), 'none');
  });

  test('nextPaneFs toggles each pane independently and switches mutually exclusively', () => {
    assert.equal(nextPaneFs('none', 'chat'), 'chat');
    assert.equal(nextPaneFs('chat', 'chat'), 'none');
    assert.equal(nextPaneFs('none', 'canvas'), 'canvas');
    assert.equal(nextPaneFs('canvas', 'canvas'), 'none');
    assert.equal(nextPaneFs('chat', 'canvas'), 'canvas');
    assert.equal(nextPaneFs('canvas', 'chat'), 'chat');
  });

  test('savePaneFs and loadPaneFs remember state per session', () => {
    const s = memStorage();
    assert.equal(loadPaneFs(s), 'none');
    savePaneFs(s, 'chat');
    assert.equal(s.getItem(PANE_FS_KEY), 'chat');
    assert.equal(loadPaneFs(s), 'chat');
    savePaneFs(s, 'canvas');
    assert.equal(s.getItem(PANE_FS_KEY), 'canvas');
    assert.equal(loadPaneFs(s), 'canvas');
    savePaneFs(s, 'none');
    assert.equal(s.getItem(PANE_FS_KEY), null);
    assert.equal(loadPaneFs(s), 'none');
  });
});

describe('parsePaneFsPhrase & applyPaneFsPhrase', () => {
  test('chat full-screen phrases', () => {
    for (const p of [
      'full screen chat',
      'Fullscreen chat.',
      'chat full screen',
      'expand chat',
      'maximize chat',
      'maximise chat',
      'please open full screen chat',
      'show full screen chat please',
    ]) {
      assert.deepEqual(parsePaneFsPhrase(p), { action: 'set', target: 'chat' }, p);
    }
    assert.deepEqual(parsePaneFsPhrase('toggle chat full screen'), { action: 'toggle', target: 'chat' });
    assert.deepEqual(parsePaneFsPhrase('toggle full screen chat'), { action: 'toggle', target: 'chat' });
  });

  test('canvas full-screen phrases', () => {
    for (const p of [
      'full screen canvas',
      'Fullscreen canvas!',
      'canvas full screen',
      'expand canvas',
      'maximize canvas',
      'maximise canvas',
      'enter full screen canvas',
    ]) {
      assert.deepEqual(parsePaneFsPhrase(p), { action: 'set', target: 'canvas' }, p);
    }
    assert.deepEqual(parsePaneFsPhrase('toggle canvas full screen'), { action: 'toggle', target: 'canvas' });
  });

  test('exit / restore phrases', () => {
    for (const p of ['exit full screen', 'leave fullscreen', 'close full screen', 'split view', 'normal view', 'show both']) {
      assert.deepEqual(parsePaneFsPhrase(p), { action: 'exit', target: 'any' }, p);
    }
    for (const p of ['exit chat full screen', 'exit full screen chat', 'minimize chat', 'restore chat', 'shrink chat']) {
      assert.deepEqual(parsePaneFsPhrase(p), { action: 'exit', target: 'chat' }, p);
    }
    for (const p of ['exit canvas full screen', 'exit full screen canvas', 'minimize canvas', 'restore canvas', 'shrink canvas']) {
      assert.deepEqual(parsePaneFsPhrase(p), { action: 'exit', target: 'canvas' }, p);
    }
  });

  test('ordinary sentences do not trigger pane full-screen', () => {
    for (const p of [
      '',
      'can you add a full screen chat button to the app',
      'I want to discuss the canvas layout',
      'please review this draft',
      'approve',
      'scroll down',
    ]) {
      assert.equal(parsePaneFsPhrase(p), null, p);
    }
  });

  test('applyPaneFsPhrase transitions cleanly and ignores generic exit when already split', () => {
    assert.deepEqual(applyPaneFsPhrase('none', parsePaneFsPhrase('full screen chat')), {
      mode: 'chat',
      changed: true,
      status: 'Chat full screen on',
    });
    assert.deepEqual(applyPaneFsPhrase('chat', parsePaneFsPhrase('toggle chat full screen')), {
      mode: 'none',
      changed: true,
      status: 'Split view restored',
    });
    assert.deepEqual(applyPaneFsPhrase('chat', parsePaneFsPhrase('full screen canvas')), {
      mode: 'canvas',
      changed: true,
      status: 'Canvas full screen on',
    });
    assert.deepEqual(applyPaneFsPhrase('canvas', parsePaneFsPhrase('exit full screen')), {
      mode: 'none',
      changed: true,
      status: 'Split view restored',
    });
    assert.equal(applyPaneFsPhrase('none', parsePaneFsPhrase('exit full screen')), null);
  });
});

describe('chatClickerScrollDir (clicker LEFT/RIGHT remap in chat full-screen)', () => {
  const on = { chatFullscreen: true, voiceIdle: true, typing: false, capturing: false, dictating: false };
  const off = { ...on, chatFullscreen: false };

  test('remaps ArrowLeft/KEY_LEFT to -1 (up) and ArrowRight/KEY_RIGHT to +1 (down) when chat full-screen is ON', () => {
    assert.equal(chatClickerScrollDir({ key: 'ArrowLeft' }, on), -1);
    assert.equal(chatClickerScrollDir({ key: 'ArrowRight' }, on), 1);
    assert.equal(chatClickerScrollDir({ code: 'KEY_LEFT', fromBridge: true }, on), -1);
    assert.equal(chatClickerScrollDir({ code: 'KEY_RIGHT', fromBridge: true }, on), 1);
  });

  test('keeps UP/DOWN (PageUp, PageDown, ArrowUp, ArrowDown) untouched even when chat full-screen is ON', () => {
    for (const ev of [
      { key: 'PageUp', code: 'KEY_PAGEUP' },
      { key: 'PageDown', code: 'KEY_PAGEDOWN' },
      { key: 'ArrowUp', code: 'KEY_UP' },
      { key: 'ArrowDown', code: 'KEY_DOWN' },
      { key: 'Tab' },
      { key: 'F5' },
    ]) {
      assert.equal(chatClickerScrollDir(ev, on), 0, JSON.stringify(ev));
    }
  });

  test('is OFF when chat full-screen is OFF (including during canvas full-screen)', () => {
    assert.equal(chatClickerScrollDir({ key: 'ArrowLeft' }, off), 0);
    assert.equal(chatClickerScrollDir({ key: 'ArrowRight' }, off), 0);
    assert.equal(chatClickerScrollDir({ code: 'KEY_LEFT', fromBridge: true }, off), 0);
    assert.equal(chatClickerScrollDir({ code: 'KEY_RIGHT', fromBridge: true }, off), 0);
  });

  test('respects modifiers, voice recording, key capture, dictation, and typing fields (except bridge)', () => {
    assert.equal(chatClickerScrollDir({ key: 'ArrowLeft', ctrlKey: true }, on), 0);
    assert.equal(chatClickerScrollDir({ key: 'ArrowRight', altKey: true }, on), 0);
    assert.equal(chatClickerScrollDir({ key: 'ArrowLeft', metaKey: true }, on), 0);
    assert.equal(chatClickerScrollDir({ key: 'ArrowLeft' }, { ...on, voiceIdle: false }), 0);
    assert.equal(chatClickerScrollDir({ key: 'ArrowLeft' }, { ...on, capturing: true }), 0);
    assert.equal(chatClickerScrollDir({ key: 'ArrowLeft' }, { ...on, dictating: true }), 0);
    // Keyboard ArrowLeft while typing in the composer moves cursor instead of scrolling
    assert.equal(chatClickerScrollDir({ key: 'ArrowLeft' }, { ...on, typing: true }), 0);
    // Physical clicker via bridge still scrolls even if focus is in the composer
    assert.equal(chatClickerScrollDir({ key: 'ArrowLeft', code: 'KEY_LEFT', fromBridge: true }, { ...on, typing: true }), -1);
  });
});
