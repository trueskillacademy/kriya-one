// The part of an app's Publish panel for AI agents (server/publishagents.ts): the address and what to do with it, or
// what is still missing. Only for an app that was made with the tick "AI agents can use this app".
import { icon } from '/ui/icons.js';
import { api } from '/ui/app/api.js';
import { h, toast } from '/ui/app/dom.js';

const plans = new Map(); // project → what Google said when it was asked here
export const agentsRev = (app) => (app.agents ? plans.get(app.projectId) : null);
export const agentsOnline = (app) => !!app.agents && app.deployTarget === 'firebase' && !!app.liveUrl && (app.agents.live ?? []).includes(app.currentVersion);
/** What the assistant has to do first. */
export const agentsFirst = (app) => (app.agents && app.agents.project !== app.projectId ? ` AI agents can use this app: first set up its server with publish_provision (app_id: ${app.id}, project_id: "${app.projectId}", enable_agents: true).` : '');

export function agentsPart(app, redraw) {
  if (!app.agents) return null;
  const head = h('b', { id: `ag-${app.id}` }, 'AI agents');
  const box = (...what) => h('section', { class: 'app-pub-agents small', 'data-app-agents': app.id, 'aria-labelledby': `ag-${app.id}` }, head, ...what);
  if (agentsOnline(app)) {
    const url = `${app.liveUrl.replace(/\/+$/, '')}/mcp`;
    return box(
      app.agents.problem ? h('p', { role: 'alert' }, app.agents.problem) : null,
      h('div', { class: 'row' }, h('code', {}, url), h('button', { type: 'button', class: 'ghost small', 'data-act': 'app-agents-copy', onclick: () => navigator.clipboard?.writeText(url).then(() => toast('Copied the address'), () => toast('Could not copy the address')) }, icon('copy'), 'Copy')),
      h('ol', {},
        h('li', {}, 'In Claude open ', h('a', { href: 'https://claude.ai/customize/connectors', target: '_blank', rel: 'noopener noreferrer' }, 'Connectors'), ', then Add, Add custom connector.'),
        h('li', {}, 'Paste the address and connect.'),
        h('li', {}, 'Sign in to the app and choose what Claude may do.')),
      h('p', { class: 'muted' }, 'Other AI agents that know MCP take the same address. ', h('a', { href: new URL('/oauth/access', url).href, target: '_blank', rel: 'noopener noreferrer' }, 'See or take back access')));
  }
  const plan = plans.get(app.projectId);
  const link = h('a', { href: `https://console.firebase.google.com/project/${encodeURIComponent(app.projectId)}/usage/details`, target: '_blank', rel: 'noopener noreferrer' }, 'Open the plan at Google');
  const check = async (e) => {
    e.currentTarget.disabled = true;
    try {
      plans.set(app.projectId, (await api(`/api/publish/apps/${encodeURIComponent(app.id)}/plan`, {})).plan);
    } catch (err) {
      toast(err.message);
    }
    redraw();
  };
  return box(
    h('p', {}, app.liveUrl ? 'This version is not open to AI agents yet. Publish again.' : 'They can use this app once it is online.'),
    plan === 'on'
      ? h('p', { role: 'status' }, 'The project is on the pay-as-you-go plan. Ready to publish.')
      : h('p', plan ? { role: 'status' } : {},
          plan === 'off' ? 'The project is not on Google’s pay-as-you-go plan (Blaze) yet, and that is needed. Switch it yourself and set a budget alert, for example $5 a month. Kriya never changes your billing. '
            : plan === 'unknown' ? 'Google does not say which plan the project has. It must be on pay-as-you-go (Blaze). Look yourself, and set a budget alert. '
              : 'That needs Google’s pay-as-you-go plan (Blaze). Set a budget alert there. ', app.projectId ? link : null),
    app.projectId && plan !== 'on' ? h('button', { type: 'button', 'data-act': 'app-agents-plan', onclick: check }, 'Check the plan') : null);
}
