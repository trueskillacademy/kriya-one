import { readVerbs } from './server/verbs.mjs';
import { verbs } from './verbs.mjs';

// `node check.mjs`: says whether verbs.mjs can be read, and what agents will see. It calls no verb. Without the packages
// (npm ci) the inputs are not looked at: a stand-in takes every zod word.
const any = new Proxy(() => {}, { get: (_, k) => (k === Symbol.toPrimitive ? () => '' : any), apply: () => any });
const z = await import('zod').catch(() => any);
for (const v of readVerbs(verbs, z)) console.log(`${v.name}  (${v.scope}${v.annotations.destructiveHint ? ', changes or deletes' : ''})  ${v.title}: ${v.description}`);
