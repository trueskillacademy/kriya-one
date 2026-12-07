// WT1: a synthetic worker session with the shape of the founder's "qwen-farmhouse" worker (a local-model worker that
// built a three.js farmhouse page): 43 tool calls in Claude Code's .jsonl format. npm install three, index.html
// written, node --check, python's http.server on 8471, the browser opened and a screenshot taken, Reads denied in the
// browser's own folder (tool-data/web-browser), a kill refused with EPERM, finish twice (the first refused). No real
// paths or secrets: the folder is the test's own, one fake key shows that the timeline redacts.

export const FARMHOUSE_TOOL_CALLS = 43;
export const FARMHOUSE_SECRET = 'zq7-FARM-secret-value-9931';

type Call = { at: number; name: string; input: Record<string, unknown>; result: string | { text: string; error?: true }; resultAt?: number };

/**
 * The session's lines (JSON strings). `folder`: the worker's folder; `start`: when it started (ms); `shot`: the name of
 * the screenshot copy in <folder>/.screenshots/ (the caller writes the file, or not).
 */
export function farmhouseLines(folder: string, start: number, shot = 'shot-2026-12-07T10-14-02-000Z-farm.png'): string[] {
  const sec = (s: number) => new Date(start + s * 1000).toISOString();
  const browserDir = '/agent/tool-data/web-browser';
  const calls: Call[] = [
    { at: 8, name: 'mcp__upa__progress', input: { text: 'Setting up: npm and three.js' }, result: 'ok' },
    { at: 12, name: 'TodoWrite', input: { todos: [{ content: 'Install three', status: 'pending' }, { content: 'Write the scene', status: 'pending' }, { content: 'Check it in the browser', status: 'pending' }] }, result: 'Todos have been modified successfully.' },
    { at: 20, name: 'Bash', input: { command: 'ls -la', description: 'List the folder' }, result: 'total 8\ndrwxr-xr-x 2 worker worker 4096 .\n' },
    { at: 24, name: 'Bash', input: { command: 'node --version && npm --version' }, result: 'v24.11.0\n11.6.1' },
    { at: 31, name: 'Bash', input: { command: `cd ${folder} && npm init -y`, description: 'Create package.json' }, result: `Wrote to ${folder}/package.json` },
    { at: 40, name: 'Bash', input: { command: 'npm install three', description: 'Install three.js' }, result: 'added 1 package, and audited 2 packages in 3s\nfound 0 vulnerabilities', resultAt: 52 },
    { at: 60, name: 'Glob', input: { pattern: 'node_modules/three/examples/jsm/controls/*.js' }, result: `${folder}/node_modules/three/examples/jsm/controls/OrbitControls.js` },
    { at: 66, name: 'Read', input: { file_path: `${folder}/node_modules/three/package.json` }, result: '{ "name": "three", "version": "0.181.0" … }' },
    { at: 71, name: 'Read', input: { file_path: `${folder}/node_modules/three/examples/jsm/controls/OrbitControls.js` }, result: 'import { … } from "three"; …' },
    { at: 75, name: 'Read', input: { file_path: `${folder}/node_modules/three/examples/jsm/loaders/GLTFLoader.js` }, result: 'class GLTFLoader extends Loader { … }' },
    { at: 90, name: 'mcp__upa__progress', input: { text: 'Writing the scene' }, result: 'ok' },
    // A pause: the model wrote the page (4 minutes).
    { at: 330, name: 'Write', input: { file_path: `${folder}/index.html`, content: '<!doctype html>\n<html>…<script type="importmap">…</script><script type="module" src="main.js"></script>…' }, result: `File created successfully at: ${folder}/index.html` },
    { at: 352, name: 'Write', input: { file_path: `${folder}/main.js`, content: "import * as THREE from 'three';\n// the farmhouse, the barn, the fence, the field…" }, result: `File created successfully at: ${folder}/main.js` },
    { at: 360, name: 'Write', input: { file_path: `${folder}/style.css`, content: 'html, body { margin: 0; height: 100%; }' }, result: `File created successfully at: ${folder}/style.css` },
    { at: 381, name: 'Edit', input: { file_path: `${folder}/main.js`, old_string: 'const barn', new_string: 'const barnRoof' }, result: `The file ${folder}/main.js has been updated.` },
    { at: 388, name: 'Edit', input: { file_path: `${folder}/main.js`, old_string: 'fence(', new_string: 'buildFence(' }, result: `The file ${folder}/main.js has been updated.` },
    { at: 395, name: 'Edit', input: { file_path: `${folder}/main.js`, old_string: 'scene.add(sun)', new_string: 'scene.add(sun, hemi)' }, result: `The file ${folder}/main.js has been updated.` },
    { at: 402, name: 'Bash', input: { command: 'node --check main.js', description: 'Check the syntax' }, result: '' },
    { at: 410, name: 'Bash', input: { command: 'python3 -m http.server 8471', run_in_background: true, description: 'Serve the page' }, result: 'Command running in background with ID: bash_1' },
    { at: 414, name: 'Bash', input: { command: 'sleep 2' }, result: '' },
    { at: 418, name: 'Bash', input: { command: 'curl -s -o /dev/null -w "%{http_code}" http://localhost:8471/' }, result: '200' },
    { at: 422, name: 'Bash', input: { command: `curl -sI -H "Authorization: Bearer ${FARMHOUSE_SECRET}" http://localhost:8471/main.js` }, result: 'HTTP/1.0 200 OK\nContent-type: text/javascript' },
    { at: 430, name: 'mcp__upa__progress', input: { text: 'Checking it in the browser' }, result: 'ok' },
    { at: 436, name: 'mcp__web-browser__browser_open', input: { url: 'http://localhost:8471/', session: 'farm' }, result: 'http://localhost:8471/ — Farmhouse' },
    { at: 442, name: 'mcp__web-browser__browser_screenshot', input: { session: 'farm' }, result: `${folder}/.screenshots/${shot} (also inline below; Read the file to look again)` },
    { at: 450, name: 'Read', input: { file_path: `${browserDir}/screenshots/${shot}` }, result: { text: 'File is in a directory that is denied by your permission settings.', error: true } },
    { at: 455, name: 'Read', input: { file_path: `${browserDir}/screenshots` }, result: { text: 'File is in a directory that is denied by your permission settings.', error: true } },
    { at: 461, name: 'Read', input: { file_path: `${browserDir}/console.log` }, result: { text: 'File is in a directory that is denied by your permission settings.', error: true } },
    { at: 466, name: 'Bash', input: { command: `ls ${browserDir}/` }, result: { text: `ls: cannot open directory '${browserDir}/': Permission denied`, error: true } },
    { at: 480, name: 'mcp__web-browser__browser_read', input: { session: 'farm' }, result: 'Farmhouse — a canvas (1280×720); no text' },
    { at: 486, name: 'mcp__web-browser__browser_console', input: { session: 'farm' }, result: "warning: THREE.WebGLRenderer: Texture marked for update but no image data found." },
    { at: 520, name: 'Edit', input: { file_path: `${folder}/main.js`, old_string: 'new THREE.TextureLoader().load(', new_string: 'loadTexture(' }, result: `The file ${folder}/main.js has been updated.` },
    { at: 527, name: 'Edit', input: { file_path: `${folder}/main.js`, old_string: 'tex.needsUpdate = true', new_string: '' }, result: `The file ${folder}/main.js has been updated.` },
    { at: 533, name: 'Bash', input: { command: 'node --check main.js' }, result: '' },
    { at: 540, name: 'mcp__web-browser__browser_open', input: { url: 'http://localhost:8471/', session: 'farm' }, result: 'http://localhost:8471/ — Farmhouse' },
    { at: 546, name: 'mcp__web-browser__browser_screenshot', input: { session: 'farm' }, result: `${folder}/.screenshots/${shot} (also inline below; Read the file to look again)` },
    { at: 552, name: 'Read', input: { file_path: `${folder}/.screenshots/${shot}` }, result: '[image]' },
    { at: 570, name: 'mcp__upa__progress', input: { text: 'Wrapping up' }, result: 'ok' },
    { at: 575, name: 'Bash', input: { command: 'ps aux | grep http.server' }, result: 'worker  4242  python3 -m http.server 8471' },
    { at: 580, name: 'Bash', input: { command: 'kill 4242' }, result: { text: 'Exit code 1\nbash: line 1: kill: (4242) - Operation not permitted (EPERM)', error: true } },
    { at: 596, name: 'Bash', input: { command: 'git init -q && git add -A && git commit -qm "Farmhouse scene with three.js"', description: 'Commit the page' }, result: '[main (root-commit) 1a2b3c4] Farmhouse scene with three.js' },
    { at: 610, name: 'mcp__upa__finish', input: { status: 'done', summary: 'The farmhouse scene renders.', verification: 'Screenshot', outputs: ['index.html'] }, result: { text: 'outputs must be absolute paths: index.html', error: true } },
    { at: 618, name: 'mcp__upa__finish', input: { status: 'done', summary: 'The farmhouse scene renders.', verification: 'Screenshot in the browser', outputs: [`${folder}/index.html`] }, result: 'ok' },
  ];
  const lines: unknown[] = [
    { type: 'user', timestamp: sec(0), message: { role: 'user', content: 'Build a three.js farmhouse scene (farmhouse, barn, fence, field) in index.html, serve it, and check it in the browser.' } },
  ];
  calls.forEach((c, i) => {
    const id = `toolu_farm_${String(i + 1).padStart(2, '0')}`;
    lines.push({ type: 'assistant', timestamp: sec(c.at), message: { id: `msg_${i + 1}`, role: 'assistant', content: [{ type: 'tool_use', id, name: c.name, input: c.input }], usage: { input_tokens: 1200 + i * 40, output_tokens: 90 + (i % 5) * 30 } } });
    const r = typeof c.result === 'string' ? { text: c.result } : c.result;
    lines.push({ type: 'user', timestamp: sec(c.resultAt ?? c.at + 1), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: r.text, ...(r.error ? { is_error: true } : {}) }] } });
    // The master's message, between the two halves (it arrives as a prompt).
    if (c.name === 'mcp__web-browser__browser_console') lines.push({ type: 'user', timestamp: sec(500), message: { role: 'user', content: 'Message from the master: the texture warning matters, fix it before you finish.' } });
  });
  lines.push({ type: 'assistant', timestamp: sec(620), message: { id: 'msg_end', role: 'assistant', content: [{ type: 'text', text: 'Done: the farmhouse scene renders.' }], usage: { input_tokens: 3100, output_tokens: 40 } } });
  return lines.map((l) => JSON.stringify(l));
}
