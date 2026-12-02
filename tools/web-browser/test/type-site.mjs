// Fixture pages for the typing test (type-test.mjs): a Gmail-like compose form (To / Subject inputs, a
// contenteditable "Message Body" that already holds a reply, a Notes textarea, a "Forward" button, a password field and
// a vault-filled field) and a chat box (contenteditable) that sends its message on an Enter keydown.
//   node tools/web-browser/test/type-site.mjs     (look at it on a free port)
import http from 'node:http';

export const SECRET = 'hunter2-do-not-show';
export const VAULT_VALUE = 'vault-filled-9931';
export const BODY_START = 'Dear Sir,\n\nThank you for your mail.';

const page = (title, body, script = '') => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<style>body{font:15px system-ui,sans-serif;margin:0;padding:16px}label{display:block;margin:6px 0}input,textarea{width:500px}
.body{border:1px solid #999;min-height:160px;width:700px;padding:8px}.chat{border:1px solid #999;min-height:40px;width:500px;padding:6px}</style></head>
<body>${body}<div id="out">ready</div><script>const out = (t) => { document.getElementById('out').textContent = t; window.log = (window.log || []).concat(t); };${script}</script></body></html>`;

function compose() {
  return page('Compose', `<h1>New message</h1>
    <label>To <input id="to" aria-label="To recipients" value="seller@example.com"></label>
    <label>Subject <input id="subject" aria-label="Subject" value="Re: advance"></label>
    <div id="body" class="body" contenteditable="true" role="textbox" aria-label="Message Body" aria-multiline="true"><div dir="ltr">Dear Sir,<div><br></div><div>Thank you for your mail.</div></div></div>
    <label>Notes <textarea id="notes" aria-label="Notes" rows="4">first line</textarea></label>
    <label>Email <input id="email" type="email" aria-label="Your email" value="me@x.in"></label>
    <label>Password <input type="password" id="pw" value="${SECRET}"></label>
    <input id="vault" data-kriya-vault="1" aria-label="Account number" value="${VAULT_VALUE}">
    <p><button onclick="out('forward clicked')">Forward</button> <button onclick="out('send clicked')">Send</button> <span>Sent on 7 October</span> <span>in plans</span></p>`);
}

// Search fields: an input type=search, a role=searchbox input, a Google-like combobox textarea labelled Search (these
// replace by default), and a combobox that is not a search (a country picker: appends, as any other field).
function search() {
  return page('Search', `<h1>Shop</h1>
    <label>Products <input id="q" type="search" aria-label="Search products" value="old query"></label>
    <label>Site <input id="site" role="searchbox" aria-label="Site" value="old site"></label>
    <label>Web <textarea id="web" role="combobox" aria-label="Search" rows="1">old web</textarea></label>
    <label>Country <input id="country" role="combobox" aria-label="Country" value="Ind"></label>`);
}

function chat() {
  return page('Chat', `<h1>Chat</h1>
    <div id="chat" class="chat" contenteditable="true" role="textbox" aria-label="Type a message"></div><ul id="sent"></ul>`,
  `document.getElementById('chat').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault();
     const li = document.createElement('li'); li.textContent = e.target.innerText; document.getElementById('sent').appendChild(li); e.target.innerHTML = ''; out('sent'); } });`);
}

export function startSite() {
  const server = http.createServer((req, res) => {
    const html = (s) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(s);
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/compose') return html(compose());
    if (u.pathname === '/chat') return html(chat());
    if (u.pathname === '/search') return html(search());
    res.writeHead(404).end('not found');
  });
  return { server, listen: () => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port))) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const s = startSite();
  console.log(`http://127.0.0.1:${await s.listen()}/compose`);
}
