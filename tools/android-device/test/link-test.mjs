// b20 (item 86 b, d): how device_status / device_list name a phone bridge's link, and the per-step timing line.
// The real Pixel on USB was listed as "over Wi-Fi (Wireless debugging)": the label was fixed text for every bridge.
// Usage: node test/link-test.mjs
import assert from 'node:assert/strict';
import { bridgeMessage, linkLine, phoneLine, stepTiming } from '../lib/phone.mjs';

let failed = 0;
const check = (what, fn) => { try { fn(); console.log(`PASS ${what}`); } catch (e) { failed++; console.log(`FAIL ${what}\n  ${e.stack}`); } };
const bridgePhone = (bridge) => ({ id: 'dd14f15f4', name: 'Phone via desk', online: true, agentMode: true, kind: 'bridge', model: 'Google Pixel 10', android: '17', bridge });

check('USB is named USB (not Wi-Fi)', () => {
  const l = phoneLine(bridgePhone({ state: 'connected', transport: { kind: 'usb', addr: '57311FDCR005QZ', path: 'usb' } }));
  assert.match(l, /· online · phone bridge over USB · connected · Google Pixel 10/);
  assert.doesNotMatch(l, /Wi-Fi/);
});
check('the LAN is Wi-Fi (Wireless debugging)', () => {
  assert.equal(linkLine({ transport: { kind: 'lan', addr: '10.0.0.22:43203', path: 'direct (LAN)' } }), 'phone bridge over Wi-Fi (Wireless debugging)');
});
check('Tailscale says whether it is relayed', () => {
  assert.equal(linkLine({ transport: { kind: 'tailscale', path: 'DERP(blr) (relayed: slow)' } }), 'phone bridge over Tailscale (Wireless debugging, relayed through DERP: slow)');
  assert.equal(linkLine({ transport: { kind: 'tailscale', path: 'direct 10.0.0.22:41641' } }), 'phone bridge over Tailscale (Wireless debugging, direct 10.0.0.22:41641)');
  assert.equal(linkLine({ transport: { kind: 'tailscale', path: 'checking…' } }), 'phone bridge over Tailscale (Wireless debugging)');
});
check('not connected: no link claimed', () => {
  const l = phoneLine({ ...bridgePhone({ state: 'unreachable', line: "Wi-Fi debugging isn't reachable" }), agentMode: false });
  assert.match(l, /· online · phone bridge · not connected: Wi-Fi debugging isn't reachable/);
});
check('unreachable with USB plugged in but not allowed: the agent is told what to ask', () => {
  const m = bridgeMessage('your phone · desk', { state: 'unreachable', link: { usbLine: 'USB: the phone is plugged into desk but hasn\'t allowed it: on the phone, tap Allow on "Allow USB debugging?"' } });
  assert.match(m, /plug it into the bridge's computer by USB/);
  assert.match(m, /Allow USB debugging/);
});
check('a step with its parts and the number of UI reads', () => {
  assert.equal(stepTiming({ op: 'act', ms: 1703, parts: { hier: 1551, reads: 2, power: 151, input: 0 } }), 'act 1703 ms (hier 1551 in 2 reads, power 151, input 0)');
  assert.equal(stepTiming({ op: 'video_start', ms: 2400, parts: { push: 20, server: 300, socket: 900, meta: 10, config: 1170 } }), 'video_start 2400 ms (push 20, server 300, socket 900, meta 10, config 1170)');
  assert.equal(stepTiming({ op: 'timings', ms: 0 }), 'timings 0 ms');
  assert.equal(stepTiming(null), '');
});

console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
