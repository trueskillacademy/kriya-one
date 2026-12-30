// The real server of the template, but clients describe themselves here and not on the internet. Tests only.
//   node serve.mjs <the server's folder> <the clients' descriptions, JSON>
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const at = (f) => import(pathToFileURL(path.join(process.argv[2], f)).href);
const docs = JSON.parse(process.argv[3]);
const [{ createServer }, { createClients }, { listener }, verbs] = await Promise.all(['index.mjs', 'server/client.mjs', 'server/http.mjs', 'verbs.mjs'].map(at));
const clients = createClients({ fetchDoc: async (u) => docs[u.href] ?? Promise.reject(Object.assign(new Error('This client’s description could not be reached.'), { client: true })) });
http.createServer(listener(createServer(process.env, { ...verbs, clients }))).listen(Number(process.env.PORT), '127.0.0.1', () => console.log('ready'));
