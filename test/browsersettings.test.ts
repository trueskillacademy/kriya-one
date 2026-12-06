import assert from 'node:assert/strict';
import { test } from 'node:test';
import { combine } from '../server/browsersettings.ts';

// The web-browser tool's settings (browser_settings): the launchpad's organisation settings, this agent's own display.

test('the org settings, with the agent\'s own display winning', () => {
  const org = { browserAudio: true, browserDisplay: 'virtual', browserDisplaySites: ['x.example.test'] };
  assert.deepEqual(combine(org, {}), { audio: true, agentAudio: true, display: 'virtual', displaySites: ['x.example.test'], gpu: false, gpuMemMb: null, popups: true, popupTabs: false });
  assert.equal(combine(org, { KRIYA_BROWSER_DISPLAY: 'headless' }).display, 'headless');
  assert.equal(combine({ ...org, browserDisplay: 'headless' }, { KRIYA_BROWSER_DISPLAY: 'virtual' }).display, 'virtual');
  assert.equal(combine({}, {}).audio, false, 'audio is off by default');
  assert.equal(combine({}, {}).agentAudio, true, '"Agents may turn on browser sound" is on by default');
  assert.equal(combine({ browserAudioAgents: false }, {}).agentAudio, false);
  assert.equal(combine({ browserPopups: false }, {}).popups, false, 'pop-up handling can be turned off');
});

test('the GPU and its cap come from the container\'s environment (gpu.ts)', () => {
  assert.deepEqual(combine({}, { KRIYA_GPU: '1', KRIYA_GPU_MEM_MB: '8192' }).gpu, true);
  assert.equal(combine({}, { KRIYA_GPU: '1', KRIYA_GPU_MEM_MB: '8192' }).gpuMemMb, 8192);
  assert.equal(combine({}, {}).gpuMemMb, null);
});

test('standalone (no launchpad): env', () => {
  assert.deepEqual(combine(null, { KRIYA_BROWSER_AUDIO: '1', KRIYA_BROWSER_DISPLAY_SITES: 'a.example.test, *.b.example.test' }), { audio: true, agentAudio: true, display: 'headless', displaySites: ['a.example.test', '*.b.example.test'], gpu: false, gpuMemMb: null, popups: true, popupTabs: false });
  assert.equal(combine(null, { KRIYA_BROWSER_AGENT_AUDIO: '0' }).agentAudio, false);
  assert.equal(combine(null, { KRIYA_BROWSER_POPUPS: '0' }).popups, false);
});

// BR3 (0.4.14): each pop-up / new tab as its own canvas tab: off by default; the org setting or KRIYA_BROWSER_POPUP_TABS=1.
test('popupTabs: off by default, on by the org setting or the env', () => {
  assert.equal(combine({}, {}).popupTabs, false);
  assert.equal(combine(null, {}).popupTabs, false);
  assert.equal(combine({ browserPopupTabs: true }, {}).popupTabs, true);
  assert.equal(combine({ browserPopupTabs: 'yes' }, {}).popupTabs, false, 'only true turns it on');
  assert.equal(combine(null, { KRIYA_BROWSER_POPUP_TABS: '1' }).popupTabs, true);
});
