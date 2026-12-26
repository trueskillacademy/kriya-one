// The OS view's wallpapers: four scenes, each by day and by night. Kriya's own, drawn by code; nothing is loaded.
//   SCENES                        id → { name, draw }
//   paintWall(canvas, scene, night, w, h, dpr)
const rng = (s) => () => ((s = Math.imul(s ^ (s >>> 15), 2246822519) + 0x9E3779B9 | 0) >>> 0) / 4294967296;
const lerp = (a, b, t) => a + (b - a) * t;
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mix = (a, b, t) => { const [x, y] = [hex(a), hex(b)]; return `#${x.map((v, i) => Math.round(lerp(v, y[i], t)).toString(16).padStart(2, '0')).join('')}`; };
const ramp = (cs, t) => { const p = Math.max(0, Math.min(.9999, t)) * (cs.length - 1), i = Math.floor(p); return mix(cs[i], cs[i + 1], p - i); };
const fade = (g, cs) => { cs.forEach(([o, c]) => g.addColorStop(o, c)); return g; };
function glow(x, cx, cy, r, c, a) {
  const [R, G, B] = hex(c);
  x.fillStyle = fade(x.createRadialGradient(cx, cy, 0, cx, cy, r), [[0, `rgba(${R},${G},${B},${a})`], [.35, `rgba(${R},${G},${B},${a * .45})`], [1, `rgba(${R},${G},${B},0)`]]);
  x.fillRect(cx - r, cy - r, r * 2, r * 2);
}
function grain(x, w, h, a) { // a fine grain, so that large soft gradients show no bands
  const t = document.createElement('canvas'); t.width = t.height = 160;
  const c = t.getContext('2d'), d = c.createImageData(160, 160), r = rng(7);
  for (let i = 0; i < d.data.length; i += 4) { d.data[i] = d.data[i + 1] = d.data[i + 2] = r() * 255; d.data[i + 3] = a * 255; }
  c.putImageData(d, 0, 0);
  x.save(); x.globalCompositeOperation = 'overlay'; x.fillStyle = x.createPattern(t, 'repeat'); x.fillRect(0, 0, w, h); x.restore();
}
const ridgeLine = (seed, rough) => { const r = rng(seed), p = Array.from({ length: 7 }, (_, i) => [r() * 6.28, (.9 + r() * .5) * 1.9 ** i, .52 ** i * (i > 3 ? rough : 1)]); return (t) => p.reduce((s, [o, f, a]) => s + Math.sin(o + t * f * 2.4) * a, 0) / 1.9; };

export const SCENES = {
  valley: { name: 'First light', draw(x, w, h, night) {
    x.fillStyle = fade(x.createLinearGradient(0, 0, 0, h * .72), (night
      ? [[0, '#050A26'], [.35, '#11205E'], [.62, '#3A3486'], [.82, '#8A4C86'], [1, '#E58A5C']]
      : [[0, '#1F55D6'], [.3, '#5A8DF5'], [.52, '#A9B4FB'], [.68, '#F3BFDA'], [.8, '#FFC2A0'], [1, '#FFAA55']]));
    x.fillRect(0, 0, w, h);
    const sx = w * .4, sy = h * .47, r = rng(11);
    if (night) for (let i = 0; i < 260; i++) { const y = r() ** 1.5 * h * .5; x.globalAlpha = (.25 + r() * .75) * (1 - y / (h * .55)); x.fillStyle = r() > .85 ? '#FFE3B0' : '#fff'; x.beginPath(); x.arc(r() * w, y, (.4 + r() ** 4 * 1.3) * w / 1500, 0, 7); x.fill(); }
    x.globalAlpha = 1;
    glow(x, sx, sy, w * (night ? .42 : .3), night ? '#FF9A6C' : '#FFF0CF', night ? .5 : .8);
    x.fillStyle = night ? '#FFD9A0' : '#FFF6DF'; x.beginPath(); x.arc(sx, sy, w * .021, 0, 7); x.fill();
    for (let i = 0; i < 15; i++) { // long thin clouds
      const cy = h * (.2 + r() * .3), cx = r() * w, cw = w * (.09 + r() * .2);
      x.save(); x.translate(cx, cy); x.scale(1, .055 + r() * .03); glow(x, 0, 0, cw, night ? '#E58AA0' : '#FFFFFF', night ? .3 : .6); x.restore();
    }
    const far = night ? '#7A5594' : '#A5A6F0', near = night ? '#050818' : '#0B1B5E', mist = night ? '#B5688A' : '#FFC9C4';
    for (let i = 0; i < 7; i++) {
      const t = i / 6, f = ridgeLine(31 + i * 7, .55 + t * .5), base = h * lerp(.6, .94, t ** 1.15), amp = h * lerp(.085, .07, t), sc = lerp(2.4, 1.1, t);
      const top = (px) => base - amp * (f(px / w * sc + i) + .35);
      const g = x.createLinearGradient(0, base - amp * 1.5, 0, base + h * .16), c = mix(far, near, t ** .8);
      fade(g, [[0, c], [1, mix(c, mist, .5 * (1 - t) ** 1.2)]]);
      x.fillStyle = g; x.beginPath(); x.moveTo(0, h);
      for (let px = 0; px <= w + 4; px += 4) x.lineTo(px, top(px));
      x.lineTo(w, h); x.fill();
      if (i >= 4) for (let k = 0, n = [0, 0, 0, 0, 150, 120, 80][i]; k < n; k++) { // pines, denser to the sides
        const u = r(), px = (u < .5 ? u * u * 2 : 1 - (1 - u) ** 2 * 2) * w, s = h * lerp(.006, .042, (i - 4) / 2) * (.6 + r() * .7), py = top(px) + s * .2;
        x.fillStyle = mix(c, near, .35);
        x.beginPath(); for (let j = 0; j < 3; j++) { const y = py - s * (.25 + j * .32), hw = s * (.36 - j * .09); x.moveTo(px - hw, y); x.lineTo(px, y - s * .52); x.lineTo(px + hw, y); } x.fill();
      }
      if (i === 4) { // one lit window: someone is at work
        const hx = w * .345, hy = top(hx), s = h * .017;
        x.fillStyle = near; x.fillRect(hx - s, hy - s * .9, s * 2, s * 1.4); x.beginPath(); x.moveTo(hx - s * 1.35, hy - s * .85); x.lineTo(hx, hy - s * 2); x.lineTo(hx + s * 1.35, hy - s * .85); x.fill();
        glow(x, hx, hy - s * .3, s * 5, '#FFB347', night ? .75 : .45); x.fillStyle = '#FFD27A'; x.fillRect(hx - s * .35, hy - s * .65, s * .7, s * .7);
      }
    }
  } },
  blocks: { name: 'City of blocks', draw(x, w, h, night) {
    x.fillStyle = fade(x.createLinearGradient(0, 0, w, h), night ? [[0, '#141B45'], [1, '#04060F']] : [[0, '#EAF0FF'], [1, '#A9BEF5']]); x.fillRect(0, 0, w, h);
    const s = w / 38, dx = s * .866, dy = s * .5, r = rng(5), f = ridgeLine(3, .8), g = ridgeLine(9, .8);
    const tops = night ? ['#0E1638', '#1B2C78', '#2F4FC4', '#5E86F0'] : ['#C5D3FA', '#E1E9FF', '#F7F9FF', '#FFFFFF'];
    for (let row = -2; row < h / dy + 16; row++) for (let col = -1; col < w / (2 * dx) + 1; col++) {
      const cx = col * 2 * dx + (row % 2 ? dx : 0), cy = row * dy, u = cx / w, v = cy / h;
      const n = (f(u * 1.5 + v) + g(v * 1.7 - u)) / 2, H = Math.max(0, n * .9 + .5 + (r() - .5) * .35), z = H * s * 4.200, y = cy - z + s * 2, lit = !(Math.floor(r() * (night ? 34 : 46)));
      const c = lit ? (night ? '#FFB43D' : '#F9B53F') : ramp(tops, H * .7 + (1 - v) * .25), deep = night ? '#03050F' : '#5C7AD6';
      const poly = (p, c2) => { x.fillStyle = c2; x.beginPath(); p.forEach(([a, b]) => x.lineTo(a, b)); x.closePath(); x.fill(); };
      const left = x.createLinearGradient(0, y, 0, y + s * 4), right = x.createLinearGradient(0, y, 0, y + s * 4);
      fade(left, [[0, mix(c, deep, .28)], [1, mix(c, deep, .75)]]); fade(right, [[0, mix(c, deep, .52)], [1, mix(c, deep, .95)]]);
      poly([[cx - dx, y], [cx, y + dy], [cx, y + s * 5], [cx - dx, y + s * 5]], left); poly([[cx + dx, y], [cx, y + dy], [cx, y + s * 5], [cx + dx, y + s * 5]], right);
      poly([[cx, y - dy], [cx + dx + .5, y], [cx, y + dy + .5], [cx - dx - .5, y]], c);
      if (lit && night) glow(x, cx, y, s * 3, '#FFB43D', .3);
    }
    glow(x, w * .25, 0, w * .7, night ? '#4868DA' : '#FFFFFF', night ? .3 : .55);
  } },
  paper: { name: 'Cut paper', draw(x, w, h, night) {
    const cs = night ? ['#1B1147', '#3A1B63', '#6B2368', '#A63A5E', '#0F5E6B', '#0A3A52', '#07172E'] : ['#FFF1D6', '#FFD59A', '#FFAE7A', '#F57F6C', '#7CC9C3', '#3C97B8', '#24509E'];
    x.fillStyle = cs[0]; x.fillRect(0, 0, w, h);
    glow(x, w * .62, h * .3, w * .4, night ? '#8A4BD6' : '#FFFFFF', .6);
    x.save(); x.shadowColor = 'rgba(20,10,50,.35)'; x.shadowBlur = w * .016; x.shadowOffsetY = w * .004;
    x.fillStyle = night ? '#FFD9A0' : '#FFFBF0'; x.beginPath(); x.arc(w * .62, h * .33, h * .115, 0, 7); x.fill(); x.restore();
    for (let i = 1; i < cs.length; i++) {
      const r = rng(i * 13), t = i / (cs.length - 1), o = r() * 6, base = h * lerp(.36, .93, t), a = h * lerp(.13, .05, t);
      x.save(); x.shadowColor = `rgba(20,10,50,${night ? .6 : .38})`; x.shadowBlur = w * .02; x.shadowOffsetY = -w * .004;
      x.fillStyle = fade(x.createLinearGradient(0, base - a, w * .3, h), [[0, mix(cs[i], '#FFFFFF', night ? .08 : .14)], [1, mix(cs[i], '#120A3A', .16)]]);
      x.beginPath(); x.moveTo(-60, h + 60);
      for (let px = -60; px <= w + 60; px += 6) x.lineTo(px, base + Math.sin(px / w * (3.600 + i * .5) + o) * a + Math.sin(px / w * 9 + o * 2) * a * .22);
      x.lineTo(w + 60, h + 60); x.fill(); x.restore();
    }
  } },
  threads: { name: 'Woven light', draw(x, w, h, night) {
    x.fillStyle = fade(x.createLinearGradient(0, 0, w * .6, h), night ? [[0, '#070B22'], [.6, '#0A1238'], [1, '#04050F']] : [[0, '#F4F7FF'], [.6, '#E3EAFE'], [1, '#FFF1DD']]); x.fillRect(0, 0, w, h);
    glow(x, w * .7, h * .5, w * .5, night ? '#2B46C4' : '#FFFFFF', night ? .5 : .8);
    x.globalCompositeOperation = night ? 'lighter' : 'multiply';
    [[night ? ['#1C3EBA', '#48C6FF', '#7A5CFF'] : ['#9DB6FF', '#4F7BFF', '#8E6BFF'], .56, .2, 0], [night ? ['#FF6A3D', '#F5A524', '#E2397C'] : ['#FFC98A', '#FF9E57', '#F56C93'], .64, .15, 2.400]].forEach(([cs, y0, amp, o]) => {
      for (let i = 0; i < 95; i++) {
        const t = i / 94, g = x.createLinearGradient(0, 0, w, 0); cs.forEach((c, k) => g.addColorStop(k / 2, c));
        x.strokeStyle = g; x.globalAlpha = (night ? .5 : .5) * Math.sin(t * Math.PI) ** .7 + .03; x.lineWidth = w / 1300;
        x.beginPath();
        for (let px = 0; px <= w; px += 10) { const u = px / w; x.lineTo(px, h * (y0 + Math.sin(u * 5 + o + t * 1.600) * amp + Math.sin(u * 2.600 + o + t * 2.800) * amp * .8 + (t - .5) * .26 * Math.sin(u * 3.300 + o))); }
        x.stroke();
      }
    });
    x.globalAlpha = 1; x.globalCompositeOperation = 'source-over';
  } },
};
export function paintWall(cv, scene, night, w = cv.clientWidth, h = cv.clientHeight, dpr = Math.min(devicePixelRatio || 1, 2)) {
  if (!w || !h) return;
  cv.width = w * dpr; cv.height = h * dpr;
  const x = cv.getContext('2d'); x.scale(dpr, dpr);
  SCENES[scene].draw(x, w, h, night); grain(x, w, h, .028);
}
