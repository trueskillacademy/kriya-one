// The Tools view: every tool the assistant has (its MCP server, its canvas app, the secrets it needs).
import { sync } from '/ui/kit/live.js';
import { registerView } from '/ui/app/canvas.js';
import { $body, h } from '/ui/app/dom.js';
import { S } from '/ui/app/state.js';

// ---------------- tools ----------------

/** Working in the user's apps is a part of Companion (its card in Settings), not a tool of its own here. */
const listed = (tools) => tools.filter((t) => t.slug !== 'desktop');

export function renderTools() {
  const view = h('div', { class: 'view tools-view' },
    h('h3', {}, 'Tools'),
    h('p', { class: 'muted' }, 'A tool bundles processing (an MCP server the assistant calls) with a view (an app on the canvas). The assistant can make new ones; they live in ', h('code', {}, `${S.config.home}/tools`), '.'),
    h('div', { class: 'grid' }, listed(S.tools).map((t) =>
      h('div', { class: 'section' },
        h('div', { class: 'row' }, h('b', { style: 'flex:1' }, t.name), h('span', { class: 'status-chip' }, t.source)),
        h('div', { class: 'small muted' }, t.slug, t.version ? ` · v${t.version}` : ''),
        t.error ? h('div', { class: 'small', style: 'color:var(--bad)' }, t.error) : h('p', {}, t.description),
        h('div', { class: 'small muted' }, [t.hasMcp && 'MCP server', t.hasApp && 'canvas app', t.workers && 'given to workers'].filter(Boolean).join(' · ')),
        t.secrets.length ? h('div', { class: 'small' }, 'Secrets: ', t.secrets.map((s) => h('span', { class: `status-chip ${s.set ? 'done' : 'changes'}`, style: 'margin-right:4px' }, s.name))) : null,
      ))),
    S.mode === 'one'
      ? h('p', { class: 'small muted' }, 'Add the secrets a tool needs in Kriya One settings → Security & logins → Secrets (kept in ', h('code', {}, '.one/secrets.json'), ').')
      : h('p', { class: 'small muted' }, 'Secrets are read from ', h('code', {}, `${S.config.home}/state/secrets.env`), ' (KEY=value).'),
  );
  // A repaint of the canvas while the view is open (a reconnect, new state) keeps what is on screen when nothing in it
  // changed, and otherwise patches it (web/kit/live.js): no flicker, the scroll position stays.
  const had = $body.querySelector(':scope > .tools-view');
  if (had) sync(had, view);
  else $body.replaceChildren(view);
}
registerView('tools', renderTools);
