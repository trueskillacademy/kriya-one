import { readVerbs } from './server/mcp.mjs';
import { verbs } from './verbs.mjs';

// `node check.mjs`: says whether verbs.mjs can be read, and what agents will see. It calls no verb and needs no network.
for (const v of readVerbs(verbs)) console.log(`${v.name}  (${v.scope}${v.annotations.destructiveHint ? ', changes or deletes' : ''})  ${v.title}: ${v.description}`);
