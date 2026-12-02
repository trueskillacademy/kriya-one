// device_act: a step in plain words, grounded on the screen. "tap the Login button", "type 'hello' into the search
// field and press enter", "scroll down 3 times", "swipe left", "press back", "open WhatsApp", "long press the photo",
// "wait 2". Steps can be joined with "then" / "and then" / ", then".
// Grounding: the vision service on a fresh screenshot (lib/vision.mjs, as the browser), the UI dump's text as the
// fallback (lib/ui.mjs). A tap whose step or target sends, posts or pays needs an approved approval (lib/ui.mjs
// isOutward): the caller passes `approve(target)`, which throws unless it is approved.
import fs from 'node:fs';
import path from 'node:path';
import { STATE } from './device.mjs';
import { findByText, isOutward, label, tapElement, words } from './ui.mjs';

const ICONISH = /\b(icon|image|picture|photo|avatar|logo|arrow|symbol|thumbnail|first|second|third|last|top|bottom|left|right|corner|plus|\+|x|cross|dots|hamburger|kebab|gear|cog)\b/i;
import { locate, resolve, visionReady } from './vision.mjs';

export const clip = (s, n) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));

// Which device the verbs act on now (mcp.mjs sets it before each verb): the live view shows a marker only on its own.
let markDevice = 'emulator';
export const setMarkDevice = (key) => { markDevice = key || 'emulator'; };

/** A marker for the live view (state/event.json): what the agent did and where (x, y, box as 0..1 of the screen). */
export function mark(ev, size) {
  const e = { ...ev, device: markDevice, at: Date.now() };
  if (size && e.x != null) { e.x /= size.w; e.y /= size.h; }
  if (size && e.box) e.box = [e.box[0] / size.w, e.box[1] / size.h, e.box[2] / size.w, e.box[3] / size.h];
  try {
    const f = path.join(STATE, 'event.json');
    fs.writeFileSync(`${f}.tmp`, JSON.stringify(e));
    fs.renameSync(`${f}.tmp`, f);
  } catch {}
}

/** Split an instruction into steps. */
export function steps(instruction) {
  return String(instruction).split(/\s*(?:,\s*then|;\s*|\bthen\b|\band then\b|\band (?=(?:press|tap|click|type|scroll|swipe|wait|go|open|long)\b))\s*/i).map((s) => s.trim()).filter(Boolean);
}

/** One step → {op, ...}. */
export function parseStep(s) {
  let m;
  const t = s.trim().replace(/[.!]+$/, '');
  if ((m = /^wait\s+(\d+(?:\.\d+)?)\s*(?:s|sec|secs|seconds?)?$/i.exec(t))) return { op: 'wait', secs: Math.min(30, Number(m[1])) };
  if ((m = /^(?:go\s+)?(back|home)$/i.exec(t)) || (m = /^press\s+(?:the\s+)?(back|home|enter|recents|app switch|delete|backspace|tab|escape|search|menu|power|volume up|volume down)(?:\s+(?:key|button))?$/i.exec(t))) return { op: 'key', key: m[1].toLowerCase() };
  if ((m = /^(?:type|enter|write|input)\s+["“'‘](.+?)["”'’]\s*(?:(?:in|into|on|in the|into the)\s+(.+))?$/i.exec(t))) return { op: 'type', text: m[1], target: m[2] ?? null };
  if ((m = /^(?:search for|search)\s+["“'‘]?(.+?)["”'’]?$/i.exec(t))) return { op: 'search', text: m[1] };
  if ((m = /^scroll\s+(up|down|left|right)(?:\s+(\d+)\s*times?)?$/i.exec(t))) return { op: 'scroll', dir: m[1].toLowerCase(), times: Math.min(20, Number(m[2] ?? 1)) };
  if ((m = /^swipe\s+(up|down|left|right)(?:\s+(\d+)\s*times?)?$/i.exec(t))) return { op: 'swipe', dir: m[1].toLowerCase(), times: Math.min(20, Number(m[2] ?? 1)) };
  // "scroll (down) until X is visible", "scroll to X", "scroll to the top": scroll_to, which never taps
  if ((m = /^scroll\s+(?:(up|down)\s+)?(?:to\s+the\s+)?(top|bottom)$/i.exec(t))) return { op: 'scroll_to', text: '', dir: m[2].toLowerCase() === 'top' ? 'up' : 'down' };
  if ((m = /^(?:scroll|swipe)\s+(?:(up|down)\s+)?(?:until|till|to|for)\s+(?:you\s+see\s+)?["“'‘]?(.+?)["”'’]?(?:\s+(?:is|are)\s+(?:visible|shown|on screen|in view))?$/i.exec(t))) return { op: 'scroll_to', text: m[2], dir: (m[1] ?? 'down').toLowerCase() };
  if (/^(?:scroll|swipe)\b/i.test(t)) return { op: 'fail', why: `"${t.slice(0, 60)}": say scroll up/down/left/right [N times], or scroll to "<text>" (a scroll never taps)` };
  if ((m = /^open\s+(?:the\s+)?(.+?)(?:\s+app)?$/i.exec(t)) && !/\b(menu|tab|drawer|settings of|link)\b/i.test(m[1])) return { op: 'open', app: m[1] };
  if ((m = /^(?:long[- ]press|press and hold|long tap)\s+(.+)$/i.exec(t))) return { op: 'long', target: m[1] };
  if ((m = /^(?:tap|click|press|select|choose|hit|touch|toggle|check|uncheck)\s+(?:on\s+)?(.+)$/i.exec(t))) return { op: 'tap', target: m[1] };
  return { op: 'tap', target: t };
}

/**
 * Find a target on the screen: {x, y, box, via, el (the UI element there), size} or null.
 * The UI dump runs beside the vision call (it names what is under the point, for the result and the approval check).
 */
export async function find(dev, target, { wantEdit = false, ref = null } = {}) {
  // "[12]": that element of the last device_read (refused when it is not there any more)
  if (ref) { const r = await ref(target); if (r) return r; }
  const size = await dev.screenSize();
  const g = resolve();
  const dumpP = dev.dump().catch(() => []);
  let hit = null;
  if (g.svc) {
    const png = await dev.screenshot();
    const found = await locate(png, target);
    if (found?.length) hit = { ...found[0], via: g.name };
  }
  const nodes = await dumpP;
  const best = findByText(nodes, target, { wantEdit })[0];
  if (hit) {
    ({ el: hit.el, names: hit.judge } = tapElement(nodes, hit.x, hit.y));
    const want = words(target);
    const shares = (n) => n && want.some((w) => words(label(n)).includes(w));
    const inside = (n, p) => p.x >= n.b[0] && p.x <= n.b[2] && p.y >= n.b[1] && p.y <= n.b[3];
    // The screen's text names the target exactly and the model pointed elsewhere, at something else: trust the text.
    if (best && best.score >= 5 && !inside(best.node, hit) && !shares(hit.el)) { const te = tapElement(nodes, best.node.x, best.node.y); hit = { x: best.node.x, y: best.node.y, box: best.node.b, via: `UI text (${hit.via} pointed elsewhere)`, el: te.el ?? best.node, judge: te.names }; }
    // The target is named by words (not "the icon at the top"), nothing on screen has them, and the model pointed at an
    // element whose text has none of them: most likely the target isn't there.
    else if (!best && hit.el && label(hit.el) && !shares(hit.el) && !ICONISH.test(target)) hit.mismatch = label(hit.el);
  } else if (best) { const te = tapElement(nodes, best.node.x, best.node.y); hit = { x: best.node.x, y: best.node.y, box: best.node.b, via: 'UI text', el: te.el ?? best.node, judge: te.names }; }
  if (!hit) return null;
  hit.size = size;
  hit.pkg = nodes.find((n) => n.pkg && n.pkg !== 'com.android.systemui')?.pkg ?? '';
  return hit;
}

const where = (h) => `${h.el && label(h.el) ? `"${clip(label(h.el), 50)}"` : 'element'} at (${Math.round(h.x)},${Math.round(h.y)}) [${h.via}]`;

/**
 * Run an instruction. approve({what, target, pkg}) is called before an outward tap and must throw when it may not
 * happen. Returns one line.
 */
/**
 * Scroll until an element with `text` is on screen, or to the top / bottom (text ""). NEVER taps: on a phone bridge
 * the bridge does it (one request, drags with a hold, wheel-free); elsewhere swipes and reads here.
 * Returns {line, failed, found}.
 */
export async function scrollTo(dev, text, { dir = 'down', max = 8 } = {}) {
  const what = text ? `"${clip(text, 50)}"` : dir === 'up' ? 'the top' : 'the bottom';
  // b16: with a vision service, look at each step's screenshot too (a web view's "Add to cart" may not be in the UI
  // tree: the tree-only scroll went past it to the end of the page)
  if (dev.fast && text && (await visionReady())) return scrollToSeeing(dev, text, { dir, max });
  if (dev.fast) {
    const r = await dev.run([{ op: 'scroll_to', text, dir, max }]);
    if (r.failed) return { failed: true, line: `FAILED: ${r.failed.message}`, r };
    const s = r.steps?.[0] ?? {};
    mark({ kind: 'status', text: `scrolled to ${what}` });
    return { line: s.found ? `scrolled to "${clip(s.found.label, 50)}" at (${s.found.x},${s.found.y}) after ${s.scrolls} scrolls (not tapped)` : `scrolled to ${what} (${s.scrolls} scrolls)`, found: s.found, r };
  }
  const q = String(text).toLowerCase();
  const sig = (nodes) => nodes.map((n) => `${label(n)}@${n.b}`).sort().join('|');
  let prev = '';
  const { h } = await dev.screenSize();
  for (let i = 0; i <= max; i++) {
    const nodes = await dev.dump();
    if (q) {
      const n = nodes.find((x) => label(x).toLowerCase().includes(q) && x.b[1] >= h / 30 && x.b[3] <= h - h / 30);
      if (n) return { line: `scrolled to "${clip(label(n), 50)}" at (${n.x},${n.y}) after ${i} scrolls (not tapped)`, found: { label: label(n), x: n.x, y: n.y, b: n.b } };
    }
    const s = sig(nodes);
    if (s === prev) return q ? { failed: true, line: `FAILED: ${what} is not on this screen (scrolled ${dir} to the end)` } : { line: `scrolled to ${what} (${i - 1} scrolls)` };
    prev = s;
    if (i < max) await dev.swipeDir(dir === 'down' ? 'up' : dir === 'up' ? 'down' : dir === 'left' ? 'right' : 'left', 0.6);
  }
  return q ? { failed: true, line: `FAILED: ${what} did not come into view after ${max} scrolls` } : { line: `scrolled toward ${what} (${max} scrolls)` };
}

const GENERIC_LABEL = /^(submit|button|image|img|link|input|unlabeled|unlabelled|null|view)$/i;

/**
 * scroll_to on a phone bridge when a vision service answers: steps of about half a screen; at each one the UI tree
 * first (fast), then the screenshot through the grounding service (LocateAnything: it only finds, nothing is ever
 * tapped). Stops on the first match and returns where it is (screen pixels), or at the end of the page.
 * A vision box on an element whose own text names something else is not taken (the model points somewhere even when
 * the target isn't there); a generic web label ("Submit") or no label does not count against it.
 */
export async function scrollToSeeing(dev, text, { dir = 'down', max = 8 } = {}) {
  const q = String(text).toLowerCase();
  const want = words(text);
  const steps = Math.max(2, Math.min(25, max * 2)); // half-screen steps: about the distance of `max` scrolls
  let prevSig = '', prevShot = '', looked = 0;
  for (let i = 0; i <= steps; i++) {
    const nodes = await dev.dump();
    const { w, h } = await dev.screenSize();
    const onScreen = (b) => b[1] >= h / 30 && b[3] <= h - h / 30 && b[0] >= 0 && b[2] <= w;
    const n = nodes.find((x) => label(x).toLowerCase().includes(q) && onScreen(x.b));
    if (n) { mark({ kind: 'status', text: `scrolled to "${clip(text, 40)}"` }); return { line: `scrolled to "${clip(label(n), 50)}" at (${n.x},${n.y}) after ${i} scrolls (not tapped)`, found: { label: label(n), x: n.x, y: n.y, b: n.b, via: 'UI text' } }; }
    const sig = nodes.map((x) => `${label(x)}@${x.b}`).sort().join('|');
    const shot = await dev.screenshotJpeg(0.5);
    const img = shot.jpeg ?? shot.png;
    const imgSig = `${img.length}:${img.subarray(0, 4096).toString('base64')}:${img.subarray(-4096).toString('base64')}`;
    if (i > 0 && sig === prevSig && imgSig === prevShot) {
      return { failed: true, line: `FAILED: "${clip(text, 50)}" is not on this page: scrolled ${dir} to the end (${i - 1} scrolls; the UI text and ${looked} screenshots checked)` };
    }
    prevSig = sig; prevShot = imgSig;
    const k = shot.w ? w / shot.w : 2;
    const hits = await locate(img, text, process.env, { mime: shot.jpeg ? 'image/jpeg' : 'image/png' });
    looked++;
    for (const hit of hits ?? []) {
      const x = Math.round(hit.x * k), y = Math.round(hit.y * k);
      const b = hit.box ? hit.box.map((v) => Math.round(v * k)) : [x, y, x, y];
      if (!onScreen(b)) continue;
      const { el } = tapElement(nodes, x, y);
      const own = el ? label(el) : '';
      if (own && !GENERIC_LABEL.test(own.trim()) && want.length && !want.some((wd) => words(own).includes(wd))) continue;
      mark({ kind: 'status', text: `scrolled to "${clip(text, 40)}" (vision)` });
      return { line: `scrolled to "${clip(text, 50)}" at (${x},${y}) after ${i} scrolls (found on the screenshot by ${resolve().name}, not in the UI tree; not tapped)`, found: { label: text, x, y, b, via: 'vision' } };
    }
    if (i === steps) break;
    const r = await dev.run([{ op: 'scroll', dir, amount: 0.5 }], { observe: false });
    if (r.failed) return { failed: true, line: `FAILED: ${r.failed.message}`, r };
    await new Promise((res) => setTimeout(res, 250));
  }
  return { failed: true, line: `FAILED: "${clip(text, 50)}" did not come into view after ${steps} half-screen scrolls ${dir} (the UI text and ${looked} screenshots checked)` };
}

export async function act(dev, instruction, { approve = async () => {}, ref = null } = {}) {
  const done = [];
  for (const raw of steps(instruction)) {
    const st = parseStep(raw);
    if (st.op === 'fail') { done.push(`FAILED: ${st.why}`); break; }
    if (st.op === 'scroll_to') {
      const r = await scrollTo(dev, st.text, { dir: st.dir });
      done.push(r.line);
      if (r.failed) break;
      continue;
    }
    if (st.op === 'wait') { await new Promise((r) => setTimeout(r, st.secs * 1000)); done.push(`waited ${st.secs}s`); continue; }
    if (st.op === 'key') { await dev.key(st.key === 'app switch' ? 'recents' : st.key); mark({ kind: 'status', text: `pressed ${st.key}` }); done.push(`pressed ${st.key}`); continue; }
    if (st.op === 'scroll' || st.op === 'swipe') {
      // "scroll down" moves the content down the page: the finger swipes up.
      const dir = st.op === 'scroll' ? { down: 'up', up: 'down', left: 'right', right: 'left' }[st.dir] : st.dir;
      if (dev.fast) {
        // the bridge: real drags with a hold at the end (the content moves by the finger's distance, no fling)
        const content = { up: 'down', down: 'up', left: 'right', right: 'left' }[dir];
        const r = await dev.run([{ op: 'scroll', dir: content, times: st.times }], { observe: false });
        if (r.failed) { done.push(`FAILED: ${r.failed.message}`); break; }
      } else for (let i = 0; i < st.times; i++) await dev.swipeDir(dir, 0.5);
      mark({ kind: 'status', text: `${st.op} ${st.dir}${st.times > 1 ? ` ×${st.times}` : ''}` });
      done.push(`${st.op === 'scroll' ? 'scrolled' : 'swiped'} ${st.dir}${st.times > 1 ? ` ${st.times} times` : ''}`);
      continue;
    }
    if (st.op === 'open') {
      const pkg = await dev.resolvePackage(st.app);
      await dev.open(pkg);
      mark({ kind: 'status', text: `opened ${pkg}` });
      done.push(`opened ${pkg}`);
      continue;
    }
    if (st.op === 'search') {
      const h = await find(dev, 'the search field', { wantEdit: true });
      if (h) await dev.tap(h.x, h.y);
      await new Promise((r) => setTimeout(r, 400));
      await dev.text(st.text);
      await dev.key('enter');
      done.push(`searched "${clip(st.text, 40)}"${h ? ` in ${where(h)}` : ''}`);
      continue;
    }
    if (st.op === 'type') {
      let h = null;
      if (st.target) {
        h = await find(dev, st.target, { wantEdit: true, ref });
        if (!h) { done.push(`FAILED: not found: "${clip(st.target, 60)}"`); break; }
        mark({ kind: 'click', text: `type into ${st.target}`, x: h.x, y: h.y, box: h.box, via: h.via }, h.size);
        await dev.tap(h.x, h.y);
        await new Promise((r) => setTimeout(r, 400));
      }
      await dev.text(st.text);
      done.push(`typed "${clip(st.text, 40)}"${h ? ` into ${where(h)}` : ''}`);
      continue;
    }
    // tap / long press
    const h = await find(dev, st.target, { ref });
    if (!h) { done.push(`FAILED: not found on screen: "${clip(st.target, 60)}" (device_read lists what is there)`); break; }
    if (h.mismatch) { done.push(`FAILED: "${clip(st.target, 60)}" is not on screen (${h.via} pointed at "${clip(h.mismatch, 40)}"); not tapped (device_read lists what is there)`); break; }
    const what = label(h.el ?? {}) || '';
    // the element's own name(s) (a chat row: its title, not the preview inside it), and the agent's words; b22: the
    // words without the element's name ("tap C&C Payment Approvals Request" opens a chat; a row that only navigates
    // judges no name of its own, [] → just the words)
    const said = what ? raw.replace(new RegExp(what.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'), 'ig'), ' ') : raw;
    if ((Array.isArray(h.judge) ? (h.judge.length ? h.judge : ['']) : [what]).some((j) => isOutward(said, j))) await approve({ what: raw, target: what, pkg: h.pkg });
    mark({ kind: 'click', text: st.target, x: h.x, y: h.y, box: h.box, via: h.via }, h.size);
    if (st.op === 'long') await dev.longPress(h.x, h.y);
    else await dev.tap(h.x, h.y);
    done.push(`${st.op === 'long' ? 'long-pressed' : 'tapped'} ${where(h)}`);
  }
  return done.join('; ');
}
