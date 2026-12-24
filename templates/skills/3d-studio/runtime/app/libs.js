// Loads a library from vendor/. In the browser it takes the .gz copy (about a quarter of the size),
// because the page may be served without compression. Anything unexpected falls back to the plain file.
import { fetchPacked } from './pack.js';
export async function library(name) {
  const plain = () => import(`../vendor/${name}.js`);
  if (typeof process !== 'undefined' && process.versions?.node) return plain();
  if (typeof DecompressionStream === 'undefined') return plain();
  let url = '';
  try {
    const code = await fetchPacked(new URL(`../vendor/${name}.js.gz`, import.meta.url));
    url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' })); return await import(url);
  } catch (e) { console.info(`Using the plain copy of ${name}:`, e.message); return plain(); } finally { if (url) URL.revokeObjectURL(url); }
}
