// Put into the pages of a review copy after the bridge (server/livereview.ts): tells the review window what the copy was kept
// from, how the page stands, and what looks different after a change. It only tells: the copy is shut off by the server.
(() => {
  const up = (m) => parent !== window && parent.postMessage(m, '*');
  const told = new Set();
  const held = (what) => what && !told.has(what) && told.size < 30 && (told.add(what), up({ upa: 'held', what }));
  const hostOf = (u) => {
    try {
      const x = new URL(u, location.href);
      return /^https?:|^wss?:/.test(x.protocol) ? (x.host === location.host ? '' : x.host) : /^(mailto|tel|sms):/.test(x.protocol) ? { 'mailto:': 'An e-mail', 'tel:': 'A phone call', 'sms:': 'A text message' }[x.protocol] : '';
    } catch {
      return '';
    }
  };
  addEventListener('securitypolicyviolation', (e) => held(hostOf(e.blockedURI)));
  window.open = (u) => (held(hostOf(u ?? '') || 'A new window'), null);
  addEventListener('click', (e) => {
    const a = e.target.closest?.('a[href]');
    const h = a && hostOf(a.href);
    if (h) e.preventDefault(), held(h);
    else if (a?.target === '_blank') e.preventDefault(), held('A new window');
  }, true);
  if (window.UPA) {
    const no = () => (held('A message to Kriya'), Promise.reject(new Error('Held back: this is a review copy.')));
    for (const k of ['send', 'decide']) {
      try {
        window.UPA[k] = no;
      } catch {}
    }
  }

  const path = (el) => {
    const out = [];
    for (let e = el; e && e !== document.body; e = e.parentElement) {
      if (e.id) return `#${CSS.escape(e.id)}${out.length ? ` > ${out.join(' > ')}` : ''}`;
      const tag = e.tagName.toLowerCase();
      out.unshift(`${CSS.escape(tag)}:nth-of-type(${[...(e.parentElement?.children ?? [])].filter((x) => x.tagName === e.tagName).indexOf(e) + 1})`);
    }
    return `body > ${out.join(' > ')}`;
  };
  const LOOK = ['color', 'backgroundColor', 'backgroundImage', 'fontSize', 'fontWeight', 'fontFamily', 'fontStyle', 'textAlign', 'textDecorationLine', 'textTransform', 'borderTopWidth', 'borderTopColor', 'borderTopLeftRadius', 'paddingTop', 'paddingLeft', 'boxShadow', 'opacity', 'flexDirection', 'gridTemplateColumns', 'gap', 'order'];
  /** Every visible element with its own words and look. */
  function looks() {
    const out = {};
    for (const el of [...document.body.querySelectorAll('*')].slice(0, 1500)) {
      if (/^(SCRIPT|STYLE|TEMPLATE|LINK|META)$/.test(el.tagName) || !el.getClientRects().length) continue;
      const s = getComputedStyle(el);
      out[path(el)] = [[...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data.trim()).join(' ').slice(0, 200), el.getAttribute('src'), el.getAttribute('placeholder'), ...LOOK.map((k) => (k === 'gridTemplateColumns' ? s[k].split(' ').length : s[k]))].join('|');
    }
    return out;
  }
  const find = (p) => {
    try {
      return document.querySelector(p);
    } catch {
      return null;
    }
  };
  addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== parent || typeof d?.id !== 'string') return;
    const answer = (m) => up({ upa: 'lr:answer', id: d.id, ...m });
    if (d.upa === 'lr:how') {
      const inner = [...document.body.querySelectorAll('*')].slice(0, 4000).filter((x) => x.scrollTop || x.scrollLeft).slice(0, 20).map((x) => [path(x), x.scrollTop, x.scrollLeft]);
      answer({ keep: { x: scrollX, y: scrollY, inner, hash: location.hash, focus: null }, state: window.UPA?.state ?? null, looks: looks(), at: location.pathname.replace(/^\/_c\/[\w-]+/, '') + location.search + location.hash });
    } else if (d.upa === 'lr:diff' && d.looks) {
      const now = looks();
      const other = Object.keys(now).filter((p) => now[p] !== d.looks[p]).map(find).filter(Boolean);
      const top = other.filter((x) => !other.some((y) => y !== x && y.contains(x)));
      answer({ rects: top.slice(0, 12).map((x) => x.getBoundingClientRect()).map((r) => ({ x: r.x, y: r.y, w: r.width, h: r.height })) });
    }
  });
})();
