// node vault-read.mjs <app folder>: reads the entry saved by block 2 the way Kriya does before it types it. Prints no value.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const at = (f) => import(pathToFileURL(path.join(process.argv[2], 'server', f)).href);
const one = await at('one.ts');
one.init();
const v = await at('onevault.ts');
const r = v.reveal({ entry: 'Click shop', field: 'Password', host: 'shop.example.com', session: 'master', browser_session: 'main' });
console.log(r.value === 'S3cret-click-0516' ? 'RESULT same' : 'RESULT different');
process.exit(0);
