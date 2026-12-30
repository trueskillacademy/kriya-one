// The switch for "AI agents can use this app" (web/help/offered.js) in the other position, for everything a process loads:
//   node --import ./test/fixtures/agents-switch.mjs …     with AGENTS_OFFERED=true or false. Tests only.
import { registerHooks } from 'node:module';
registerHooks({
  load(url, context, next) {
    if (!url.endsWith('/web/help/offered.js')) return next(url, context);
    return { format: 'module', shortCircuit: true, source: `export const OFFERED = ${process.env.AGENTS_OFFERED === 'true'};` };
  },
});
