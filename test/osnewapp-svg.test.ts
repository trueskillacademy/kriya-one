import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { resize } from '../server/osnewappicon.ts';
import { withWebIcon } from '../server/osnewapprules.ts';
import { drawIcon, SVG_MAX } from '../server/osnewappsvg.ts';

// The icon a worker draws: what is refused, and what the picture is that Kriya makes from a good one.

const svg = (inner: string, box = '0 0 64 64') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}">${inner}</svg>`;
const GOOD = '<rect width="64" height="64" fill="#157A4A"/><circle cx="32" cy="32" r="20" fill="#ffffff"/>';
const at = (p: { size: number; data: Buffer }, x: number, y: number) => [...p.data.subarray(4 * (Math.floor((y * p.size) / 64) * p.size + Math.floor((x * p.size) / 64)))].slice(0, 4);
const near = (a: number[], b: number[], by = 12) => assert.ok(a.every((v, i) => Math.abs(v - b[i]!) <= by), `${a} is not ${b}`);

describe('a drawing that is not trusted', () => {
  const BAD: [string, string][] = [
    ['a script', svg(`${GOOD}<script>alert(1)</script>`)],
    ['a script in another case', svg(`${GOOD}<SCRIPT>alert(1)</SCRIPT>`)],
    ['an event', svg(`${GOOD}<circle r="9" onload="alert(1)"/>`)],
    ['an event on the root', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" onload="alert(1)">${GOOD}</svg>`],
    ['foreignObject', svg(`${GOOD}<foreignObject><p>x</p></foreignObject>`)],
    ['a link', svg(`<a href="https://example.com">${GOOD}</a>`)],
    ['an outside picture', svg(`${GOOD}<image href="https://example.com/a.png" width="64" height="64"/>`)],
    ['an embedded picture', svg(`${GOOD}<image href="data:image/png;base64,AAAA" width="64" height="64"/>`)],
    ['use', svg(`${GOOD}<use href="#a"/>`)],
    ['xlink', svg(`${GOOD}<circle r="9" xlink:href="#a"/>`)],
    ['an outside fill', svg(`${GOOD}<circle r="9" fill="url(https://example.com/#a)"/>`)],
    ['an outside fill, hidden', svg(`${GOOD}<circle r="9" fill="url(//example.com)"/>`)],
    ['a style', svg(`${GOOD}<circle r="9" style="fill:url(https://example.com)"/>`)],
    ['a style sheet', svg(`<style>@import 'https://example.com'</style>${GOOD}`)],
    ['a class', svg(`${GOOD}<circle r="9" class="x"/>`)],
    ['a filter', svg(`<filter id="f"/>${GOOD}`)],
    ['animation', svg(`<circle r="9"><animate attributeName="r" to="30"/></circle>`)],
    ['letters', svg(`${GOOD}<text x="9" y="30">A</text>`)],
    ['loose words', svg(`${GOOD} hello`)],
    ['an entity', `<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]>${svg(GOOD)}`],
    ['a reference', svg(`${GOOD}<title>&x;</title>`)],
    ['CDATA', svg(`${GOOD}<![CDATA[<script/>]]>`)],
    ['a processing instruction', `<?xml-stylesheet href="https://example.com"?>${svg(GOOD)}`],
    ['another namespace', `<svg xmlns="http://www.w3.org/1999/xhtml" viewBox="0 0 64 64">${GOOD}</svg>`],
    ['a prefix', `<svg xmlns:x="http://www.w3.org/1999/xhtml" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${GOOD}<x:script/></svg>`],
    ['HTML', '<!doctype html><h1>Hi</h1>'],
    ['nothing', ''],
    ['not closed', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><g>'],
    ['closed wrongly', svg('<g><circle r="9"></g></circle>')],
    ['an attribute without quotes', svg('<circle r=9 />')],
    ['the same attribute twice', svg('<circle r="9" r="10"/>')],
    ['two drawings', svg(GOOD) + svg(GOOD)],
    ['a path that is broken', svg(`${GOOD}<path d="M0 0 L 5"/>`)],
    ['a number that is none', svg(`${GOOD}<circle r="1e999"/>`)],
    ['not square', svg(GOOD, '0 0 64 20')],
    ['empty', svg('')],
    ['only the tile', svg('<rect width="64" height="64" fill="#157A4A"/>')],
    ['not to be seen', svg('<rect width="64" height="64" fill="#157A4A"/><circle cx="32" cy="32" r="20" fill="#157A4A" fill-opacity=".1"/>')],
    ['a gradient that is not there', svg(`<circle cx="32" cy="32" r="20" fill="url(#no)"/>`)],
    ['too large', svg(`${GOOD}<!--${'x'.repeat(SVG_MAX)}-->`)],
    ['too many parts', svg('<circle cx="32" cy="32" r="20"/>'.repeat(400))],
    ['too deep', svg(`${'<g>'.repeat(40)}<circle r="9"/>${'</g>'.repeat(40)}`)],
  ];
  for (const [what, s] of BAD) test(what, () => assert.throws(() => drawIcon(s, undefined, 64), { code: 'icon' }));

  test('one that is made to keep Kriya busy ends soon', () => {
    const zig = Array.from({ length: 1900 }, (_, i) => `${i % 64} ${i % 2 ? 64 : 0}`).join(' ');
    const t = performance.now();
    try {
      drawIcon(svg(`<polyline points="${zig}" stroke="#fff" fill="#000"/>`.repeat(2)));
    } catch (e) {
      assert.equal((e as any).code, 'icon');
    }
    assert.ok(performance.now() - t < 8000, 'it ends');
  });
});

describe('a good drawing', () => {
  test('on Kriya’s tile: rounded, see-through corners, the drawing’s own colour, the symbol where it was drawn', () => {
    const p = drawIcon(svg(GOOD));
    assert.equal(p.size, 512);
    for (const [x, y] of [[0.5, 0.5], [63.5, 0.5], [0.5, 63.5], [63.5, 63.5]]) assert.equal(at(p, x!, y!)[3], 0, 'a corner');
    near(at(p, 32, 32), [255, 255, 255, 255]);
    near(at(p, 57, 40), [21, 122, 74, 255], 20);
    assert.equal(at(p, 32, 1)[3], 255);
  });
  test('without a tile of its own it stands on Kriya’s', () => near(at(drawIcon(svg('<circle cx="32" cy="32" r="20" fill="#fff"/>'), ['#ff0000', '#ff0000']), 57, 45), [255, 0, 0, 255], 25));
  test('too small, too large or beside the middle: brought to the size of the ready-made ones', () => {
    for (const c of ['cx="8" cy="8" r="3"', 'cx="32" cy="32" r="60"', 'cx="50" cy="20" r="18"']) {
      const p = drawIcon(svg(`<rect width="64" height="64" fill="#157A4A"/><circle ${c} fill="#fff"/>`), undefined, 256);
      const white = (x: number, y: number) => at(p, x, y).slice(0, 3).every((v) => v > 245);
      assert.ok(white(32, 32), c);
      assert.ok(!white(5, 32) && !white(59, 32) && !white(32, 59), `${c}: room around it`);
    }
  });
  test('gradients, strokes, arcs written close together, holes, transforms, another box', () => {
    const p = drawIcon(svg('<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#ff0000"/><stop offset="100%" stop-color="#0000ff"/></linearGradient></defs><rect width="24" height="24" fill="#101010"/><path fill="url(#g)" fill-rule="evenodd" d="M4 4h16v16H4zM9 9h6v6H9z"/>', '0 0 24 24'), undefined, 256);
    const left = at(p, 13, 32);
    const right = at(p, 51, 32);
    assert.ok(left[0]! > 180 && left[2]! < 90, `${left}`);
    assert.ok(right[2]! > 180 && right[0]! < 90, `${right}`);
    assert.ok(at(p, 32, 34).slice(0, 3).every((v) => v < 90), 'the hole');
    const ring = drawIcon(svg('<g transform="rotate(90 12 12)" fill="none" stroke="#fff" stroke-width="3"><path d="M4 12a8 8 0 1016 0 8 8 0 00-16 0z"/></g>', '0 0 24 24'), ['#101010', '#101010'], 256);
    near(at(ring, 32, 10.7), [255, 255, 255, 255], 20);
    assert.ok(at(ring, 32, 34)[0]! < 90, 'open in the middle');
  });
  test('at 16 pixels the symbol is still there', () => {
    const s = resize(drawIcon(svg(GOOD)), 16);
    assert.ok(at(s, 32, 32)[0]! > 230 && at(s, 57, 45)[0]! < 90);
  });
});

test('a web app’s page gets Kriya’s picture as its icon, once, in place of any other', () => {
  const a = withWebIcon('<!doctype html><html><head lang="en">\n<link rel="icon" href="x.svg">\n<link href="a.css" rel="stylesheet"><link rel=\'shortcut icon\' href=b><link rel=apple-touch-icon href=c>\n</head><body></body></html>');
  assert.equal(a.match(/app-icon\.png/g)!.length, 2);
  assert.ok(!/x\.svg|href=b|href=c/.test(a) && a.includes('a.css'));
  assert.equal(withWebIcon(a), a);
  assert.equal(withWebIcon('<h1>Hi</h1>'), '<h1>Hi</h1>');
  assert.equal(withWebIcon('<header>x</header>'), '<header>x</header>');
});
