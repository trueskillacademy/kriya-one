// Runs the CAD engine away from the page, so typing stays smooth.
import { handle } from './cad-service.js';
self.onmessage = e => handle(e.data, (m, move) => self.postMessage(m, move || []));
self.postMessage({ type: 'ready' });
