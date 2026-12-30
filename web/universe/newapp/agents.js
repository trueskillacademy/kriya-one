// The tick box "AI agents can use this app" in the form for a publishable web app. What it does: server/publishagents.ts.

/** The one switch: false takes it out of the form and the guide. An app that was made with it goes on. */
export const OFFERED = true;

export const tick = (kind, on, offered = OFFERED) => (offered && kind === 'web' ? `<label class="na-tick"><input type="checkbox" data-agents${on ? ' checked' : ''}><span>AI agents can use this app (MCP)<small>People sign in and agree first. Going online then needs Google’s pay-as-you-go plan.</small></span></label>` : '');
export function wireTick(el, pick) {
  const t = el.querySelector('[data-agents]');
  if (t) t.onchange = () => void (pick.agents = t.checked);
}
