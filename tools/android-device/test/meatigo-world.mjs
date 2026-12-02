// Kriya b21 (faster macro runs): a scripted Meatigo app for the timing tests (test/macro-timing-test.mjs), shaped
// after the user's real runs (failures.jsonl screens): a promo pop-up over the home screen after a fresh start, an
// auto-scrolling banner (the home screen never reads the same twice, so "read until two reads agree" never ends
// early there; bannerEvery: n moves it every n-th read), the bottom bar's "Cart" / "Cart, N", the cart page (YOUR CART, Clear Cart or START SHOPPING) and the
// search page's Previously Bought Items with a "+" per product and "N, <name>" once it is in the cart. It answers the
// bridge's act like test/macro-world.mjs (stale check on taps, one observation at the end unless observe:false), so
// the same driver (macro-world.mjs driver) runs the user's saved macros (fixtures/macros/meatigo-saved.json) on it.
export const MEATIGO = 'com.urbanpiper.meatigo';
const lab = (n) => n.text || n.desc || n.hint || '';
const inside = (n, x, y) => x >= n.b[0] && x <= n.b[2] && y >= n.b[1] && y <= n.b[3];
const area = (n) => (n.b[2] - n.b[0]) * (n.b[3] - n.b[1]);
const node = (text, b, extra = {}) => ({ text, desc: '', hint: '', id: '', cls: 'android.widget.TextView', pkg: MEATIGO, depth: 2, b, ...extra });
const PRODUCTS = [
  { key: 'fish', name: 'White Basa Fillet', full: 'White Basa Fillet, 1 Pc | 240 g', price: 240 },
  { key: 'chicken', name: 'Chicken Drumstick with Skin (Frozen)', full: 'Chicken Drumstick with Skin (Frozen), 280 g', price: 239 },
];

export function meatigoWorld(o = {}) {
  const st = {
    fg: o.fg ?? 'com.android.launcher',
    screen: 'home', popup: true, banner: 0, bannerEvery: o.bannerEvery ?? 1,
    cart: { ...(o.cart ?? { fish: 1 }) },
    taps: [], acted: [], reads: 0,
  };
  const count = () => Object.values(st.cart).filter((q) => q > 0).length;

  function raw() {
    if (st.fg !== MEATIGO) return [node('Home', [0, 0, 1080, 2400], { pkg: st.fg, cls: 'android.widget.FrameLayout', depth: 0 })];
    const out = [node('', [0, 0, 1080, 2400], { cls: 'android.widget.FrameLayout', depth: 0 })];
    if (st.screen === 'home' && st.popup) {
      out.push(node('Flat 20% off on your first order', [100, 600, 980, 1500]), node('Order now', [300, 1350, 780, 1450], { click: true }));
      return out;
    }
    const nav = node(count() ? `Cart, ${count()}` : 'Cart', [700, 2250, 1000, 2380], { click: true, cls: 'android.widget.Button' });
    if (st.screen === 'home') {
      st.banner++;
      out.push(node('Search', [40, 200, 1040, 300], { click: true }), node(`Fresh catch ${Math.floor(st.banner / st.bannerEvery) % 4 + 1}/4`, [40, 350, 1040, 800]), nav);
    } else if (st.screen === 'cart') {
      out.push(node('', [20, 200, 130, 300], { click: true, cls: 'android.widget.Button' }), node('YOUR CART', [200, 200, 500, 300]));
      const items = PRODUCTS.filter((p) => st.cart[p.key] > 0);
      if (!items.length) out.push(node('Your cart is empty', [200, 900, 880, 1000]), node('START SHOPPING', [300, 1100, 780, 1200], { click: true }));
      items.forEach((p, i) => out.push(node(p.name, [40, 400 + i * 200, 1040, 480 + i * 200]), node(`₹${p.price} x ${st.cart[p.key]}`, [40, 480 + i * 200, 600, 560 + i * 200])));
      if (items.length) out.push(node('Clear Cart', [600, 1900, 1040, 2000], { click: true }));
    } else if (st.screen === 'search') {
      out.push(node('Previously Bought Items', [40, 200, 1040, 280]));
      PRODUCTS.forEach((p, i) => {
        const y = 320 + i * 360;
        out.push(node(`${p.full}, ₹${p.price}`, [40, y, 1040, y + 320], { cls: 'android.view.ViewGroup' }));
        if (st.cart[p.key] > 0) out.push(node(`${st.cart[p.key]}, ${p.name}`, [60, y + 220, 600, y + 300]));
        out.push(node('+', [900, y + 220, 1000, y + 300], { click: true, cls: 'android.widget.Button', _plus: p.key }));
      });
      out.push(nav);
    }
    return out;
  }
  const strip = (n) => Object.fromEntries(Object.entries(n).filter(([k]) => !k.startsWith('_')));
  function nodes() { st.reads++; return raw().map(strip); }

  function tap(x, y) {
    const ns = raw();
    const el = ns.filter((n) => inside(n, x, y) && n.click).sort((a, b) => area(a) - area(b))[0];
    st.taps.push({ x, y, label: el ? lab(el) : '', app: st.fg });
    if (!el || st.fg !== MEATIGO) return;
    const t = lab(el);
    if (el._plus) st.cart[el._plus] = (st.cart[el._plus] ?? 0) + 1;
    else if (t === 'Search') st.screen = 'search';
    else if (/^Cart/.test(t)) st.screen = 'cart';
    else if (t === 'Clear Cart') st.cart = {};
    else if (t === 'START SHOPPING' || t === '') st.screen = 'home';
  }
  function back() {
    if (st.fg !== MEATIGO) return;
    if (st.screen === 'home' && st.popup) st.popup = false;
    else if (st.screen !== 'home') st.screen = 'home';
    else st.fg = 'com.android.launcher';
  }
  const sameEl = (e) => raw().some((n) => n.b.every((v, k) => Math.abs(v - e.b[k]) <= 12) && (!e.label || lab(n) === e.label));

  function act(steps, approved = false, observe = true) {
    const done = [];
    let failed = null;
    for (const [i, s] of steps.entries()) {
      st.acted.push({ ...s });
      let f = null;
      switch (s.op) {
        case 'tap': case 'long_press':
          if (s.expect && !sameEl(s.expect)) f = { code: 'stale', message: 'the screen changed since it was read' };
          else tap(s.x, s.y);
          break;
        case 'open': if (st.fg !== MEATIGO) { st.fg = MEATIGO; st.screen = 'home'; } break;
        case 'close': if (s.pkg === MEATIGO) { st.popup = true; st.screen = 'home'; if (st.fg === MEATIGO) st.fg = 'com.android.launcher'; } break;
        case 'back': back(); break;
        case 'home': st.fg = 'com.android.launcher'; break;
        default: break;
      }
      if (f) { failed = { i, op: s.op, ...f }; break; }
      done.push({ op: s.op, ms: 20 });
    }
    return { steps: done, ...(failed ? { failed } : {}), pkg: st.fg, ...(observe ? { nodes: nodes() } : {}) };
  }
  return { state: st, nodes, act };
}
