// Fixture pages for scrolling (items 102 + 103; scroll.browser.mjs; `node test/scroll-site.mjs` to look at them on a
// free port). Every page has a floating "Scroll to Top" button that counts its clicks (window.topClicks), as a shop
// has: a scroll must never click it.
//   /shop                a long shop page; "Open cart" (or ?openCart=true) opens a cart drawer over it: fixed on the
//                        right, a backdrop behind it, its items in an inner overflow:auto list, "Subtotal" in its
//                        footer. ?lock=1: the page behind is scroll-locked (body overflow hidden), as many shops do.
//   /modal               a long page with a modal dialog ("Choose a store") whose list scrolls inside it
//   /nested              a long page with a panel that scrolls, and a list that scrolls inside the panel
//   /app                 a full-height app: the document doesn't scroll, its <main> does
import http from 'node:http';

const TOP = `<button id="totop" class="scroll-to-top" aria-label="Scroll to Top" onclick="window.topClicks = (window.topClicks || 0) + 1; scrollTo(0, 0)">↑ Scroll to Top</button>`;
const page = (title, body, script = '', css = '') => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<style>body{font:16px system-ui,sans-serif;margin:0}h1{margin:0;padding:16px}.row{height:100px;border-bottom:1px solid #ccd;padding:8px 16px;box-sizing:border-box}
#totop{position:fixed;right:24px;bottom:24px;z-index:50;padding:12px 16px;border-radius:24px;background:#222;color:#fff;border:0;font:inherit}${css}</style></head>
<body>${body}${TOP}<script>window.topClicks = 0;${script}</script></body></html>`;
const rows = (n, label) => Array.from({ length: n }, (_, i) => `<div class="row">${label} ${i + 1}</div>`).join('');

const SHOP_CSS = `.backdrop{position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:20;display:none}
.cart-drawer{position:fixed;top:0;right:0;width:420px;height:100vh;background:#fff;z-index:30;display:none;flex-direction:column;box-shadow:-4px 0 16px rgba(0,0,0,.3)}
.open .backdrop{display:block}.open .cart-drawer{display:flex}.lock.open{overflow:hidden}
.cart-drawer h2{margin:0;padding:16px;border-bottom:1px solid #ccd}.cart-items{flex:1;overflow-y:auto}.cart-item{height:90px;padding:8px 16px;border-bottom:1px solid #eee;box-sizing:border-box}
.cart-foot{padding:16px;border-top:1px solid #ccd}`;
const SHOP = (q) => page('Goat shop', `<h1>Goat shop</h1><p style="padding:0 16px"><button id="open" onclick="openCart()">Open cart</button></p>${rows(40, 'Product')}
<div class="backdrop" onclick="closeCart()"></div>
<aside id="cart" class="cart-drawer" role="dialog" aria-label="Your cart"><h2>Your cart</h2>
<div class="cart-items" id="items">${Array.from({ length: 30 }, (_, i) => `<div class="cart-item">Item ${i + 1} · Goat milk soap ×1 · ₹150</div>`).join('')}</div>
<div class="cart-foot">Subtotal ₹4,500 <button onclick="window.checkout = 1">Checkout</button></div></aside>`,
`function openCart() { document.body.classList.add('open'); } function closeCart() { document.body.classList.remove('open'); }
 ${q.get('lock') === '1' ? "document.body.classList.add('lock');" : ''}${q.get('openCart') === 'true' ? 'openCart();' : ''}`, SHOP_CSS);

const MODAL = page('Stores', `<h1>Stores</h1>${rows(30, 'Section')}
<div style="position:fixed;inset:0;background:rgba(0,0,0,.4);z-index:20"></div>
<div role="dialog" aria-modal="true" aria-labelledby="mt" style="position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:480px;background:#fff;z-index:30;padding:16px">
<h2 id="mt">Choose a store</h2><ul id="stores" style="height:300px;overflow:auto;margin:0;padding:0;list-style:none">${Array.from({ length: 40 }, (_, i) => `<li style="height:60px;border-bottom:1px solid #eee">Store ${i + 1}</li>`).join('')}</ul></div>`);

const NESTED = page('Nested', `<h1>Nested</h1>${rows(3, 'Intro')}
<div id="outer" class="panel" style="height:400px;overflow:auto;margin:16px;border:2px solid #889"><h3>Outer panel</h3>${rows(1, 'Outer')}
<ul id="inner" aria-label="Inner list" style="height:150px;overflow:auto;border:2px solid #a88;margin:8px;padding:0;list-style:none">${Array.from({ length: 20 }, (_, i) => `<li style="height:40px">Inner ${i + 1}</li>`).join('')}</ul>${rows(6, 'Outer more')}</div>${rows(30, 'Below')}`);

const APP = page('App', `<div style="display:flex;flex-direction:column;height:100%"><header style="height:60px;border-bottom:1px solid #ccd"><h1 style="padding:12px">App</h1></header>
<main id="main" style="flex:1;overflow:auto">${rows(50, 'Message')}</main></div>`, '', 'html,body{height:100%;overflow:hidden}');

/** The site: { server, listen() → port }. */
export function startScrollSite() {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const html = (s) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(s);
    if (u.pathname === '/shop') return html(SHOP(u.searchParams));
    if (u.pathname === '/modal') return html(MODAL);
    if (u.pathname === '/nested') return html(NESTED);
    if (u.pathname === '/app') return html(APP);
    if (u.pathname === '/') return html(page('Scroll fixtures', ['shop', 'shop?openCart=true', 'modal', 'nested', 'app'].map((p) => `<a href="/${p}">${p}</a>`).join(' · ')));
    res.writeHead(404).end();
  });
  return { server, listen: () => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port))) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const s = startScrollSite();
  console.log(`scroll fixtures on http://127.0.0.1:${await s.listen()}/`);
}
