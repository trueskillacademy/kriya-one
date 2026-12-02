// Kriya item 84: the phone-macro verbs (docs/PHONE-MACROS.md): device_macro_run runs a whole macro on the user's
// phone through the phone bridge in one call (lib/macros.mjs, no model in the loop), device_macro_list /
// device_macro_show / device_macro_save read and grow the library (lib/macrostore.mjs). Hooked into mcp.mjs with one
// line, like the quick actions (lib/actions.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { clip, mark } from './act.mjs';
import { STATE } from './device.mjs';
import { macroId, runMacro } from './macros.mjs';
import { MacroStore } from './macrostore.mjs';
import { elements } from './observe.mjs';
import { wrapRead } from './untrusted.mjs';

const q = (s) => String(s ?? '').replace(/"/g, "'");

/** The runner's driver over a phone-bridge device (lib/phone.mjs PhoneDevice). */
export function bridgeDriver(d, upa) {
  return {
    dump: async () => { const nodes = await d.dev.dump(); return { nodes, pkg: d.dev.last?.pkg ?? '' }; },
    act: async (steps, { approved = false, observe = true } = {}) => {
      const r = await d.dev.run(steps, { approved, observe }); // observe:false: no settled read after it (b21)
      return { steps: r.steps, failed: r.failed, nodes: r.uiNodes ?? null, pkg: r.pkg ?? '', sensitive: r.sensitive ?? null };
    },
    screenshot: async () => {
      const dir = path.join(STATE, 'screenshots');
      fs.mkdirSync(dir, { recursive: true });
      const r = await d.dev.screenshotJpeg(0.5);
      const file = path.join(dir, `${d.key}-macro-${new Date().toISOString().replace(/[:.]/g, '-')}.${r.jpeg ? 'jpg' : 'png'}`);
      fs.writeFileSync(file, r.jpeg ?? r.png);
      for (const f of fs.readdirSync(dir).sort().slice(0, -50)) fs.rmSync(path.join(dir, f), { force: true });
      return file;
    },
    // the same check as device_tap's send guard: android-device.send on the app's package
    outwardCheck: (approvalId, target) => upa('outward_check', { approval_id: approvalId, action: 'android-device.send', tool: 'android-device', target }),
    resolvePackage: (name) => d.dev.resolvePackage(name),
  };
}

/** Does the macro (or one it calls) have a send gate? */
function gated(store, m, depth = 0) {
  if (!m || depth > 4) return false;
  return m.steps.some((s) => s.gate === 'send' || (s.call && gated(store, store.get(s.call), depth + 1)) || (s.wait_new && gated(store, store.get(s.wait_new.macro), depth + 1)));
}
const paramList = (m) => Object.entries(m.params ?? {}).map(([k, p]) => (p?.required ? k : `${k}?`)).join(', ');

/** The agent's line for a run's result (screen text wrapped as untrusted). */
export async function runLine(r, { upa, label, store }) {
  const head = `${r.macro} v${r.version}`;
  const secs = `${(r.ms / 1000).toFixed(1)} s`;
  const did = r.did.length ? r.did.map((x) => clip(x, 60)).join(' → ') : 'nothing';
  const outs = Object.entries(r.outputs ?? {}).filter(([, v]) => v !== '').map(([k, v]) => `${k}="${clip(v, 120)}"`).join(', ');
  if (r.status === 'done') return `${head}: done in ${secs} (${did})${outs ? ` · returns ${outs}` : ''}`;
  const at = `step ${r.step.i + 1}/${r.step.n}${r.step.id ? ` "${r.step.id}"` : ''} (${r.step.what})${r.step.via ? ` in ${r.step.via}` : ''}`;
  if (r.status === 'ready_to_send') {
    const v = r.vars ?? {};
    const what = v.text && v.contact ? `'${clip(q(v.text), 200)}' to ${q(v.contact)}` : '<what will be sent, to whom>';
    return `${head}: ready to send, nothing sent: stopped before ${at} in ${secs}${outs ? ` · ${outs}` : ''} · did: ${did} · screenshot: ${r.screenshot ?? '(none)'}. ` +
      `Ask the user first: request_approval({title: "Send in ${q(r.target)}${v.contact ? ` to ${q(v.contact)}` : ''}", details: "${what}", action: "android-device.send", target: "${q(r.target)}"}), end your turn, ` +
      'then device_macro_run again with the same macro, params and approval_id (it picks up at the Send button when the screen is still ready, else runs it again from the start).';
  }
  if (r.status === 'refused') return `${head}: ${r.reason}`;
  const listing = elements(r.nodes ?? [], { max: 1200 }).text;
  const w = await wrapRead(upa, `${label}'s screen (${r.pkg || 'unknown app'})`, listing);
  store.logFailure(r, listing);
  const hand = r.status === 'hand_to_user' ? ' Hand it to the user: ask them to finish it on the phone.' : ' Carry on by hand from here (device_read numbers this screen).';
  return `${head}: ${r.status === 'hand_to_user' ? 'handed to the user' : 'stopped'} at ${at} after ${secs}: ${r.reason} · in front: ${r.pkg || '?'} · screenshot: ${r.screenshot ?? '(none)'} · did: ${did} · logged for fixing (device_macro_show ${r.macro}).${hand}\n${w.text}`;
}

export function registerMacroVerbs({ server, z, serial, on, text, upa, DEVICE, APPROVAL, note, setNoteKey, observe }) {
  const store = new MacroStore(STATE);

  server.registerTool('device_macro_run', {
    description: 'Run a phone macro on the user\'s phone (phone bridge) in ONE call, with no model in the loop: a fixed script per app whose every step waits for the expected next screen. It stops at the first expectation that fails and says where (the step, the screen, a screenshot) so you carry on by hand. A send gate ("ready to send", nothing sent) stops before Send unless approval_id is an APPROVED request_approval({action: "android-device.send", target: <the app package>}); then it taps Send and checks the sent bubble. Built in: whatsapp.open_chat({contact}), whatsapp.send_message({contact, text}) (gated), messages.latest_otp({sender_prefix, newer_than?}) (the code from the newest SMS, without opening other chats), otp_relay({sender_prefix, contact, wait_s?}) (waits for a code not seen before, then whatsapp.send_message, gated). device_macro_list shows all.',
    inputSchema: {
      macro: z.string().max(80).describe('"app.name", like "whatsapp.send_message"'),
      params: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
      approval_id: APPROVAL, device: DEVICE,
    },
  }, serial(async (a) => {
    const d = await on(a); setNoteKey(d.key);
    if (d.kind !== 'phone' || !d.dev.fast) return text(`not on ${d.label}: macros run on the user's phone through a phone bridge (Kriya Host b15 or later); use device_act steps here`);
    const m = store.get(a.macro);
    if (!m) return text(`no macro "${clip(a.macro, 60)}": device_macro_list shows them`);
    mark({ kind: 'status', text: `macro ${macroId(m)}` });
    const r = await runMacro({ drv: bridgeDriver(d, upa), store: store.kv(), approvalId: a.approval_id ?? null, lookup: (id) => store.get(id) }, m, Object.fromEntries(Object.entries(a.params ?? {}).map(([k, v]) => [k, String(v)])));
    if (r.nodes?.length && observe) { try { observe(d, r.nodes, r.pkg); } catch {} }
    mark({ kind: 'status', text: `macro ${macroId(m)}: ${r.status.replace(/_/g, ' ')}` });
    return text(`${await runLine(r, { upa, label: d.label, store })}${note()}`, 3500);
  }));

  server.registerTool('device_macro_list', {
    description: 'The phone macros: built in and the ones you saved (device_macro_save), one line each: id, version, params (? = optional), gated (stops at Send for an approval), what it does.',
    inputSchema: { app: z.string().max(40).optional() },
  }, serial(async (a) => {
    const rows = [];
    for (const [id, raw] of store.all()) {
      if (a.app && raw.app !== a.app.toLowerCase()) continue;
      let m;
      try { m = store.get(id); } catch (e) { rows.push(`${id} v${raw.version ?? '?'} (${raw.source}): not valid: ${clip(e.message.split('\n')[1] ?? e.message, 100)}`); continue; }
      rows.push(`${id}${m.aliases?.length ? ` (also ${m.aliases.join(', ')})` : ''} v${m.version} · ${raw.source}${raw.shadows ? ' (over the built-in)' : ''} · (${paramList(m)})${gated(store, m) ? ' · gated' : ''}${m.description ? ` · ${clip(m.description, 160)}` : ''}`);
    }
    return text(rows.length ? rows.join('\n') : 'no macros', 4000);
  }));

  server.registerTool('device_macro_show', {
    description: 'One phone macro in full (its JSON: params, steps, expectations, gates) and its last failures (step, reason, screen, screenshot), to fix it with device_macro_save.',
    inputSchema: { macro: z.string().max(80) },
  }, serial(async (a) => {
    let m;
    try { m = store.get(a.macro); } catch (e) { return text(e.message, 2000); }
    if (!m) return text(`no macro "${clip(a.macro, 60)}": device_macro_list shows them`);
    const { source, shadows, ...body } = m;
    const fails = store.failures(macroId(m), 3).map((f) => `${f.at} v${f.version} ${f.status} at step ${f.step} "${f.stepId}" (${f.what})${f.via ? ` in ${f.via}` : ''}: ${f.reason}${f.screenshot ? ` · ${f.screenshot}` : ''}`);
    return text(`${macroId(m)} v${m.version} (${source ?? 'saved'})\n${JSON.stringify(body, null, 1)}${fails.length ? `\nlast failures:\n${fails.join('\n')}` : '\nno failures logged'}`, 6000);
  }));

  server.registerTool('device_macro_save', {
    description: 'Save a phone macro of your own (kept in the tool\'s state, versioned: saving again makes v+1 and keeps the old one), to call later with device_macro_run. Steps use the device_act batch\'s steps, aimed at elements by text or resource id, never coordinates: {open: "{package}"}, {close}, {tap: {text|id|desc|any: [...]}}, {type: "{param}", into: {id}}, {wait_for}, {scroll_to}, {back: true}, {back_until: {…}}, {key}, {wait}, {hide_keyboard: true}, {read: {id}, as: "name", extract?: "otp"}, {call: "app.name", with: {…}}; each with expect: {visible|gone|focused|field + equals|last + equals|app}, timeout_s. A tap on Send / Pay is always gated; mark it {gate: "send", ready: [expectations]}. A built-in is only replaced with replace: true. docs/PHONE-MACROS.md has the format.',
    inputSchema: {
      app: z.string().max(40), name: z.string().max(40),
      steps: z.array(z.object({}).passthrough()).min(1).max(40),
      params: z.record(z.string(), z.object({}).passthrough()).optional(),
      description: z.string().max(500).optional(), package: z.string().max(200).optional(),
      returns: z.array(z.string().max(40)).max(10).optional(), replace: z.boolean().optional(),
    },
  }, serial(async (a) => {
    const m = store.save(a);
    return text(`saved ${macroId(m)} v${m.version}${m.replaced === 'built-in' ? ' (over the built-in)' : m.replaced ? ' (the old version is kept)' : ''} · (${paramList(m)})${gated(store, m) ? ' · gated' : ''} · device_macro_run({macro: "${macroId(m)}", params}) runs it`);
  }));
}
