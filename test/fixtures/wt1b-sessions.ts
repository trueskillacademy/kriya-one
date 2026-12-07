// WT1b: two small synthetic worker sessions with the shapes the founder saw live on 0.4.15-dev.2 (no real paths: the
// folder is the test's own, ports and names made up).
// - "farmhouse v2" (a local-model worker changing a three.js page): the code graph still loading, looked up 7 times
//   between progress notes, waits and a placeholder echo; git -c … commit -am; npm install three 2>&1 | tail -5;
//   mkdir -p lib && cp … && ls -la lib (it worked); the same with a cp that failed; a server started with & then
//   checked with curl on one line; browser_network called with a wrong action.
// - "city park" (a worker checking a page in the test browser): DevTools new_page/navigate_page and 6 screenshots, a
//   server started in the background then stopped with kriya-jail stop :8123, a 45 s sleep.

type Call = { at: number; name: string; input: Record<string, unknown>; result: string | { text: string; error?: true }; resultAt?: number };

function lines(tag: string, task: string, start: number, calls: Call[]): string[] {
  const sec = (s: number) => new Date(start + s * 1000).toISOString();
  const out: unknown[] = [{ type: 'user', timestamp: sec(0), message: { role: 'user', content: task } }];
  calls.forEach((c, i) => {
    const id = `toolu_${tag}_${String(i + 1).padStart(2, '0')}`;
    out.push({ type: 'assistant', timestamp: sec(c.at), message: { id: `msg_${tag}_${i + 1}`, role: 'assistant', content: [{ type: 'tool_use', id, name: c.name, input: c.input }], usage: { input_tokens: 900, output_tokens: 60 } } });
    const r = typeof c.result === 'string' ? { text: c.result } : c.result;
    out.push({ type: 'user', timestamp: sec(c.resultAt ?? c.at + 1), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: r.text, ...(r.error ? { is_error: true } : {}) }] } });
  });
  return out.map((l) => JSON.stringify(l));
}

const LOADING = 'repository loading: farmhouse-v2 (parallel_parse, 15%)';
const graphFail = (at: number, tool: string, input: Record<string, unknown> = {}): Call => ({ at, name: `mcp__code-graph__${tool}`, input, result: { text: LOADING, error: true } });

export const FARMHOUSE_V2_COMMIT = 'Add windmill, pond with dock, and day/night toggle';

export function farmhouseV2Lines(folder: string, start: number): string[] {
  return lines('fv2', 'Add a windmill, a pond with a dock and a day/night toggle to the farmhouse scene.', start, [
    graphFail(5, 'explore', { task: 'the farmhouse scene', max_symbols: 12 }),
    { at: 8, name: 'mcp__upa__progress', input: { text: 'Starting: exploring index.html via code-graph before editing.' }, result: 'ok' },
    graphFail(12, 'explore', { task: 'the farmhouse scene', max_symbols: 12 }),
    { at: 15, name: 'Bash', input: { command: 'git -c safe.directory=$PWD log --oneline -3 && ls -la && wc -l index.html lib/*.js', description: 'Show git log and file sizes' }, result: 'bf99a31 Farmhouse v1' },
    graphFail(20, 'explore', { task: 'the farmhouse scene', max_symbols: 12 }),
    { at: 22, name: 'Bash', input: { command: 'sleep 30 && echo waited', description: 'Wait 30 seconds for code graph indexing', run_in_background: true }, result: 'Command running in background with ID: b1' },
    { at: 24, name: 'Bash', input: { command: 'echo idle-check', description: 'Placeholder while waiting for indexer' }, result: 'idle-check' },
    graphFail(60, 'get_file_summary', { path: 'index.html' }),
    graphFail(62, 'graph_stats'),
    graphFail(64, 'explore', { task: 'the farmhouse scene structure', max_symbols: 12 }),
    graphFail(66, 'get_repo_outline'),
    { at: 70, name: 'Bash', input: { command: 'npm install three 2>&1 | tail -5', description: 'Install three.js' }, result: 'added 1 package in 2s' },
    { at: 80, name: 'Bash', input: { command: 'mkdir -p lib && cp node_modules/three/build/three.module.js lib/ && ls -la lib', description: 'Copy three into lib' }, result: 'total 1300\n-rw-r--r-- 1 worker worker 1290000 three.module.js' },
    { at: 84, name: 'Bash', input: { command: 'mkdir -p vendor && cp node_modules/three/examples/jsm/controls/OrbitControls.js vendor/ && ls -la vendor' }, result: { text: "Exit code 1\ncp: cannot stat 'node_modules/three/examples/jsm/controls/OrbitControls.js': No such file or directory", error: true } },
    { at: 90, name: 'Edit', input: { file_path: `${folder}/index.html`, old_string: 'a', new_string: 'b' }, result: 'ok' },
    { at: 100, name: 'Bash', input: { command: 'timeout 420 python3 -m http.server 8472 --bind 127.0.0.1 >/tmp/http8472.log 2>&1 &\nsleep 1; curl -s -o /dev/null -w "%{http_code}\\n" http://127.0.0.1:8472/index.html', description: 'Start a time-limited HTTP server on port 8472 and check it responds' }, result: '200' },
    { at: 104, name: 'mcp__web-browser__browser_network', input: { action: 'record', session: 'farmhouse-v2' }, result: { text: 'MCP error -32602: Invalid arguments for tool browser_network: [\n  {\n    "code": "invalid_value",\n    "values": ["start", "list", "get", "stop"],\n    "path": ["action"],\n    "message": "Invalid option"\n  }\n]', error: true } },
    { at: 106, name: 'mcp__web-browser__browser_network', input: { action: 'start', session: 'farmhouse-v2' }, result: 'recording the network of session "farmhouse-v2"' },
    { at: 120, name: 'Bash', input: { command: `git -c safe.directory=$PWD -c user.name=Worker -c user.email=worker@localhost commit -am "${FARMHOUSE_V2_COMMIT}\n\n- Windmill near the barn.\n- Pond (east side) with a dock; day/night toggle (N)."`, description: 'Commit the changes' }, result: `[master 0b03832] ${FARMHOUSE_V2_COMMIT}` },
    { at: 130, name: 'mcp__upa__finish', input: { status: 'done', summary: 'Windmill, pond and day/night toggle added.', verification: 'Served and checked', outputs: [`${folder}/index.html`] }, result: 'ok' },
  ]);
}

export function cityParkLines(folder: string, start: number): string[] {
  const shot = (at: number): Call => ({ at, name: 'mcp__web-devtools__take_screenshot', input: { filePath: `${folder}/shots/park-${at}.png` }, result: `Took a screenshot of the current page's viewport. Saved to ${folder}/shots/park-${at}.png.` });
  return lines('cp', 'Build a city park page (paths, a pond, benches) and check it in the test browser.', start, [
    { at: 5, name: 'Write', input: { file_path: `${folder}/index.html`, content: '<!doctype html>' }, result: 'ok' },
    { at: 10, name: 'Bash', input: { command: 'cd site && npm install && (python3 -m http.server 8123 --bind 127.0.0.1 > /tmp/park.log 2>&1 &) && sleep 1 && curl -sf http://127.0.0.1:8123/ | head -3', description: 'Install, serve the park page and check it' }, result: '<!doctype html>' },
    { at: 14, name: 'mcp__web-devtools__new_page', input: { url: 'http://127.0.0.1:8123/' }, result: 'Pages: 1 http://127.0.0.1:8123/ [selected]' },
    shot(16), shot(20), shot(24),
    { at: 30, name: 'mcp__web-devtools__navigate_page', input: { type: 'url', url: 'http://127.0.0.1:8123/night.html' }, result: 'Navigated' },
    shot(32), shot(36), shot(40),
    { at: 45, name: 'Bash', input: { command: 'sleep 45', description: 'Placeholder: let the animation run' }, result: '', resultAt: 90 },
    { at: 95, name: 'Bash', input: { command: 'npx playwright test --reporter=line; /opt/upa/jail/kriya-jail stop :8123', description: 'Run the tests and stop the test server' }, result: '3 passed (4.1s)\nstopped 1 process (port 8123)' },
    { at: 100, name: 'mcp__upa__finish', input: { status: 'done', summary: 'The park renders by day and night.', verification: '6 screenshots', outputs: [`${folder}/index.html`] }, result: 'ok' },
  ]);
}
