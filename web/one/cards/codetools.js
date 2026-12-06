// Kriya One settings → Code & files (workstream D): the Code tools card (Graphviz, Web DevTools, gortex: server/onecodetools.ts,
// /api/one/codetools*) and the File search card (server/onefilesearch.ts, /api/one/files*). Each card loads its own
// data and refreshes itself while something runs (a download, an index pass).
import { confirm } from '../../kit/kit.js';
import { api } from '../core.js';
import { patch } from '../../kit/live.js';
import { busy, h, live, msg, say } from '../ui.js';

// Workstream A's category for the services (Settings → Models & services): where the embedding service is set.
const MODELS_LINK = '#settings/models/services';

const mb = (n) => `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`;
const ago = (t) => {
  if (!t) return 'never';
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : new Date(t).toLocaleDateString();
};
const PHASE = { downloading: 'Downloading', verifying: 'Checking the download', unpacking: 'Unpacking', starting: 'Starting', ready: 'Ready', error: 'Failed', idle: '' };

/**
 * A self-refreshing card: load() → draw(data); faster while busy(data). Every draw goes through patch()
 * (web/kit/live.js): only what changed is touched (a progress bar's value, a pill, a new row), so the page keeps its
 * scroll position, the focus and the open "Advanced" while a download or an index pass runs. The handlers here read
 * only their own element and the row's data, and the message line is made once per card.
 */
function liveCard({ id, title, load, draw, busy: isBusy }) {
  const box = h('div', { class: 'card', id });
  let data = null;
  let timer = null;
  const tick = async () => {
    clearTimeout(timer);
    if (!box.isConnected && data) return;
    if (!document.hidden || !data) {
      try {
        data = await load();
        patch(box, draw(data, reload));
      } catch (e) {
        if (!data) patch(box, [h('h2', {}, title), h('p', { class: 'msg err' }, e.message)]);
      }
    }
    timer = setTimeout(tick, data && isBusy(data) ? 1500 : 15000);
  };
  const reload = (next) => {
    if (next) (data = next), patch(box, draw(data, reload));
    void tick();
  };
  patch(box, [h('h2', {}, title), h('p', { class: 'muted small' }, 'Loading…')]);
  live(box, tick);
  void tick();
  return box;
}

const choice = ({ name, checked, disabled, title, text, onchange }) =>
  h('label', { class: `choice${disabled ? ' off' : ''}` }, h('input', { type: 'checkbox', name, checked, disabled, onchange }), h('span', { style: 'display:grid;gap:2px' }, h('b', {}, title), h('span', { class: 'muted small', style: 'font-weight:400' }, text)));

export function codeToolsCard() {
  const $m = msg();
  // A switch: its result shows right under it (say → web/one/feedback.js).
  const set = (body) => (e) => {
    const input = e.target;
    return busy(input, async () => {
      try {
        const r = await api('/api/one/codetools', body(input.checked));
        reloadRef(r.state);
        say($m, r.notes.join(' ') || 'Saved.', 'ok');
      } catch (err) {
        say($m, err.message, 'err');
        input.checked = !input.checked;
      }
    });
  };
  let reloadRef = () => {};
  const act = (path, body, done) => (e) => busy(e.target, async () => {
    try {
      reloadRef(await api(path, body));
      if (done) say($m, done, 'ok');
    } catch (err) {
      say($m, err.message, 'err');
    }
  });
  return liveCard({
    id: 'codetools',
    title: 'Code tools',
    load: () => api('/api/one/codetools'),
    busy: (d) => ['downloading', 'verifying', 'unpacking', 'starting'].includes(d.gortex.install.phase),
    draw: (d, reload) => {
      reloadRef = reload;
      const g = d.gortex;
      const ph = g.install.phase;
      const progress =
        ph === 'downloading'
          ? h('div', { class: 'small', 'data-gortex': 'progress' }, h('progress', { max: g.install.total || 1, value: g.install.bytes, style: 'width:100%' }), `Downloading gortex ${g.version}: ${mb(g.install.bytes)}${g.install.total ? ` of ${mb(g.install.total)}` : ''}`)
          : ph && ph !== 'idle' && ph !== 'ready'
            ? h('p', { class: `small ${ph === 'error' ? 'msg err' : ''}`, 'data-gortex': 'progress' }, ph === 'error' ? `gortex: ${g.install.error}` : `${PHASE[ph]}…`)
            : null;
      const repos = g.on
        ? [
            h('h3', {}, 'Tracked repos'),
            g.repos.length
              ? h('ul', { class: 'list', 'aria-label': 'Tracked repos' }, g.repos.map((r) => h('li', { 'data-key': r.path }, h('span', { style: 'display:grid;gap:2px;min-width:0' }, h('span', {}, h('b', {}, r.name), ' ', h('span', { class: `pill${r.indexed && !r.stale ? ' ok' : ''}` }, r.indexed ? (r.stale ? 'indexed, behind HEAD' : 'indexed') : 'indexing')), h('code', { class: 'small', style: 'overflow-wrap:anywhere' }, r.path)), h('button', { type: 'button', name: 'untrack', onclick: act('/api/one/codetools/untrack', { folder: r.path }, `Untracked ${r.name}.`) }, 'Untrack'))))
              : h('p', { class: 'muted small' }, 'None yet: the assistant tracks a repo (code_graph_track) before a coding task in it.'),
          ]
        : [];
      return [
        h('h2', {}, 'Code tools'),
        h('p', { class: 'muted small' }, 'Tools the assistant and its workers use for code and diagrams. Each is a setting: on, Kriya installs it and the assistant uses it.'),
        choice({ name: 'graphviz', checked: d.graphviz.on, title: 'Diagrams with Graphviz', text: `${d.graphviz.ok ? `Graphviz ${d.graphviz.version ?? ''} is installed.` : 'Graphviz is not in this image.'} The assistant draws architecture, flow and dependency diagrams with dot (SVG in /shared/Outputs or on the canvas).`, onchange: set((on) => ({ graphviz: on })) }),
        choice({
          name: 'gortex',
          checked: g.on,
          disabled: !g.supported,
          title: 'Code knowledge graph (gortex)',
          text: `${g.supported ? '' : 'No build for this machine. '}Downloads gortex ${g.version} (Apache-2.0, about 55 MB, checksum-verified) and gives the assistant and workers a graph of how the code in their repos is organised: symbols, callers, impact, so they read fewer files. Read-only tools, no hooks; runs in this container.`,
          onchange: set((on) => ({ gortex: on })),
        }),
        progress,
        choice({
          name: 'devtools',
          checked: d.devtools?.mode === 'workers',
          title: 'Web DevTools for workers',
          text: `Workers building or checking a web app get Chrome DevTools on a clean test browser of its own: chrome-devtools-mcp ${d.devtools?.version ?? ''} (Google, Apache-2.0), in this image. Performance traces (LCP, CLS), console errors, network requests, Lighthouse, slow CPU, network and phone emulation, on pages of this machine only (their dev server). It has no logins, never sees your web browser, its profile or the vault, and runs as its own user in the command jail. Workers only, never the master (its ~30 tools would cost every chat tokens).`,
          onchange: set((on) => ({ devtools: on ? 'workers' : 'off' })),
        }),
        g.on && g.installed ? h('p', { class: 'small', 'data-gortex': 'status' }, h('span', { class: `pill${g.daemon ? ' ok' : ''}` }, g.daemon ? 'running' : 'stopped'), ` gortex ${g.version} · ${g.arch} · tools: ${g.tools}`) : null,
        ...repos,
        g.on
          ? choice({ name: 'gortex-embeddings', checked: g.embeddings.on, disabled: !g.embeddings.service && !g.embeddings.on, title: 'Use my embedding service for code search', text: g.embeddings.service ? `gortex sends code snippets to ${g.embeddings.service.label} (${g.embeddings.service.model}) instead of its built-in word vectors.` : 'Needs an embedding service (Models & services).', onchange: set((on) => ({ gortexEmbeddings: on })) })
          : null,
        !g.on && g.installed ? h('div', { class: 'row' }, h('button', { type: 'button', name: 'remove-download', onclick: async (e) => (await confirm({ title: 'Remove the gortex download?', message: 'About 55 MB is freed. Turning gortex on again downloads it again.', ok: 'Remove', danger: true })) && act('/api/one/codetools/remove-download', {}, 'The gortex download is deleted.')(e) }, 'Remove download')) : null,
        $m,
      ];
    },
  });
}

export function fileSearchCard() {
  const $m = msg();
  let reloadRef = () => {};
  // Every control saves at once; its result shows right at it.
  const post = (el, body, okText = 'Saved.') => busy(el, async () => {
    try {
      reloadRef(await api('/api/one/files', body));
      say($m, okText, 'ok');
    } catch (err) {
      say($m, err.message, 'err');
      reloadRef();
    }
  });
  return liveCard({
    id: 'filesearch',
    title: 'File search',
    load: () => api('/api/one/files'),
    busy: (d) => d.index.running,
    draw: (d, reload) => {
      reloadRef = reload;
      const ix = d.index;
      const last = ix.lastPass;
      const svc = d.service;
      return [
        h('h2', {}, 'File search'),
        h('p', { class: 'muted small' }, 'Lets the assistant find your files by what they are about (“the invoice from March”), through your own embedding service, e.g. EmbeddingGemma 2. The models aren’t shipped: point Kriya at a service you run.'),
        h('p', { class: 'note small', 'data-files': 'privacy' }, 'Privacy: the text of the files in the folders below goes to the embedding service you chose (on your network), and nowhere else. The index stays in this assistant’s folder.'),
        choice({ name: 'files-on', checked: d.on, title: 'File search', text: d.on ? 'On: the folders are indexed now and every 30 minutes.' : svc ? 'Off.' : 'Off until there is an embedding service.', onchange: (e) => post(e.target, { on: e.target.checked }, e.target.checked ? 'File search is on: indexing starts now.' : 'File search is off.') }),
        h('p', { class: 'small', 'data-files': 'service' }, svc ? ['Embedding service: ', h('b', {}, svc.label), ` (${svc.model}) · `, h('a', { href: MODELS_LINK }, 'Models & services')] : ['No embedding service yet: add one (an OpenAI-compatible /v1/embeddings, e.g. Ollama with embeddinggemma-2) in ', h('a', { href: MODELS_LINK }, 'Models & services'), '.']),
        h('h3', {}, 'Folders'),
        d.folders.length
          ? h('div', { style: 'display:grid;gap:6px' }, d.folders.map((f) => h('label', { class: 'switch' }, h('input', { type: 'checkbox', name: 'folder', value: f.path, checked: f.on, onchange: (e) => post(e.target, { folders: { [f.path]: e.target.checked } }, e.target.checked ? 'This folder is indexed.' : 'This folder is left out.') }), h('code', { style: 'overflow-wrap:anywhere' }, f.path))))
          : h('p', { class: 'muted small' }, 'No folders to index (UPA_FILE_ROOTS is empty).'),
        h('h3', {}, 'Index'),
        h('p', { class: 'small', 'data-files': 'status' }, ix.running ? h('span', { class: 'pill' }, 'indexing…') : null, ` ${ix.files} files · ${ix.chunks} chunks${ix.dims ? ` · ${ix.dims} dimensions` : ''} · last pass ${ago(last?.at)}${last && !last.error ? ` (${last.embedded} embedded, ${last.removed} removed, ${(last.ms / 1000).toFixed(1)} s)` : ''}`),
        last?.error || d.lastError ? h('p', { class: 'msg err small' }, last?.error || d.lastError) : null,
        ix.errorCount ? h('details', {}, h('summary', { class: 'small' }, `${ix.errorCount} file${ix.errorCount === 1 ? '' : 's'} not indexed`), h('ul', { class: 'list small' }, ix.errors.map((e) => h('li', {}, h('code', { style: 'overflow-wrap:anywhere' }, e.path), h('span', { class: 'muted' }, e.error))))) : null,
        h('div', { class: 'row' },
          h('button', { type: 'button', name: 'reindex', disabled: !d.on || !svc || ix.running, onclick: (e) => busy(e.target, async () => { try { reloadRef((await api('/api/one/files/reindex', {})).state); say($m, 'Indexing: only new and changed files are embedded.', 'ok'); } catch (err) { say($m, err.message, 'err'); } }) }, 'Reindex now')),
        h('details', {}, h('summary', { class: 'small' }, 'Advanced'),
          h('div', { class: 'row', style: 'margin-top:8px' },
            h('label', {}, 'Prompt style', h('select', { name: 'prompt-style', onchange: (e) => post(e.target, { promptStyle: e.target.value }, 'Saved: the index is rebuilt.') }, [['auto', 'Auto (EmbeddingGemma prefixes for an EmbeddingGemma model)'], ['embeddinggemma', 'EmbeddingGemma prefixes'], ['none', 'None']].map(([v, t]) => h('option', { value: v, selected: d.promptStyle === v }, t)))),
            h('label', {}, 'Dimensions', h('select', { name: 'dims', onchange: (e) => post(e.target, { dims: e.target.value === 'auto' ? 'auto' : Number(e.target.value) }, 'Saved: the index is rebuilt.') }, [['auto', 'Auto (what the service gives)'], ['512', '512'], ['256', '256'], ['128', '128']].map(([v, t]) => h('option', { value: v, selected: String(d.dims) === v }, t))))),
          h('p', { class: 'muted small' }, 'Fewer dimensions (Matryoshka) make the index smaller; EmbeddingGemma 2 is close to lossless down to 256. A change rebuilds the index.')),
        $m,
      ];
    },
  });
}
