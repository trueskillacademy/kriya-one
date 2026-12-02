// The Memory view: the assistant's memory files and skills, with a plain editor.
import { confirm } from '/ui/kit/kit.js';
import { api } from '/ui/app/api.js';
import { registerView } from '/ui/app/canvas.js';
import { $body, h } from '/ui/app/dom.js';
import { S } from '/ui/app/state.js';

// ---------------- memory ----------------

async function renderMemory() {
  const { files } = await api('/api/memory');
  const sel = S.memoryPath ?? files.find((f) => f.path === 'memory/MEMORY.md')?.path ?? files[0]?.path;
  S.memoryPath = sel;
  const editor = h('textarea', { class: 'mem-editor', spellcheck: 'false' });
  const readOnly = sel === 'CLAUDE.md' || sel?.startsWith('workflows/');
  const status = h('span', { class: 'small muted' });
  const save = async () => {
    await api(`/api/memory/file?path=${encodeURIComponent(sel)}`, { text: editor.value }, 'PUT');
    status.textContent = 'Saved';
  };
  const newFile = async () => {
    const name = prompt('New file (memory/<name>.md, or skills/<name>/SKILL.md for a new skill)', 'memory/');
    if (!name) return;
    // A new skill starts from its frontmatter (skills.ts: name = the folder, description = what it does and when).
    const skill = name.match(/^skills\/([a-z0-9-]+)\/SKILL\.md$/);
    const text = skill ? `---\nname: ${skill[1]}\ndescription: \nmetadata:\n  kriya-source: user\n---\n\n# ${skill[1]}\n\n` : '---\nname: \ndescription: \ntype: \n---\n\n';
    await api(`/api/memory/file?path=${encodeURIComponent(name)}`, { text }, 'PUT').catch((e) => alert(e.message));
    S.memoryPath = name;
    renderMemory();
  };
  const entry = (f, label) => h('button', { class: `entry${f.path === sel ? ' active' : ''}`, onclick: () => ((S.memoryPath = f.path), renderMemory()) }, label);
  const heading = (label) => h('div', { class: 'small muted', style: 'margin-top:8px' }, label);
  // Skills: one entry per folder (its SKILL.md), its other .md files under it.
  const skills = files.filter((f) => f.path.startsWith('skills/'));
  const workflows = files.filter((f) => f.path.startsWith('workflows/'));
  const list = h('div', { class: 'list' },
    h('button', { onclick: newFile }, '+ New file'),
    heading('Memory'),
    files.filter((f) => f.path.startsWith('memory/')).map((f) => entry(f, f.path.slice(7))),
    heading('Skills'),
    skills.length ? skills.map((f) => {
      const [, name, file] = f.path.split('/');
      return file === 'SKILL.md' ? entry(f, name) : entry(f, `  ${name}/${file}`);
    }) : h('div', { class: 'small muted' }, 'None yet'),
    // An older install's workflows, until the next start makes them skills.
    workflows.length ? [heading('Workflows (become skills on the next start)'), workflows.map((f) => entry(f, f.path.slice(10)))] : null,
    h('div', { class: 'small muted', style: 'margin-top:8px' }, 'Platform'),
    h('button', { class: `entry${sel === 'CLAUDE.md' ? ' active' : ''}`, onclick: () => ((S.memoryPath = 'CLAUDE.md'), renderMemory()) }, 'CLAUDE.md (generated)'));
  const detail = h('div', { class: 'detail' },
    h('div', { class: 'row' }, h('b', { style: 'flex:1' }, sel ?? ''), status,
      !readOnly ? h('button', { class: 'danger', onclick: async () => { if (await confirm({ title: `Delete ${sel}?`, message: 'The memory file is deleted. This can’t be undone.', ok: 'Delete', danger: true })) { await api(`/api/memory/file?path=${encodeURIComponent(sel)}`, undefined, 'DELETE'); S.memoryPath = null; renderMemory(); } } }, 'Delete') : null,
      !readOnly ? h('button', { class: 'primary', onclick: save }, 'Save') : null),
    editor);
  if (readOnly) editor.readOnly = true;
  editor.addEventListener('input', () => (status.textContent = 'Unsaved'));
  editor.addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); if (!readOnly) save(); } });
  if (S.view !== 'memory') return;
  $body.replaceChildren(h('div', { class: 'view mem-view' }, h('div', { class: 'split' }, list, detail)));
  if (sel) editor.value = (await api(`/api/memory/file?path=${encodeURIComponent(sel)}`).catch(() => ({ text: '' }))).text;
}
// A repaint of the canvas while the view is open (a reconnect, new state) leaves it alone: redrawing it would throw
// away what is being typed in the editor. Picking a file, New, Save and Delete redraw it themselves.
registerView('memory', () => ($body.querySelector(':scope > .mem-view') ? undefined : renderMemory()));
