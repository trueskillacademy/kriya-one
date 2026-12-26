// The sample that proves the shell on a new system: microphone and the computer's own sound as two files.
const $ = (id) => document.getElementById(id);
const say = (t) => ($('say').textContent = t);
const NAMES = { microphone: 'My voice', computer: 'The computer’s sound' };
let on = false;
let timer = 0;

async function list() {
  const all = await window.app.record.list();
  $('list').replaceChildren(...all.map(({ file, url }) => {
    const li = document.createElement('li');
    const audio = Object.assign(document.createElement('audio'), { controls: true, src: url });
    const del = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Delete' });
    del.onclick = () => window.app.record.remove(file).then(list, (e) => say(String(e)));
    li.append(file, audio, del);
    return li;
  }));
}
async function toggle() {
  $('rec').disabled = true;
  try {
    if (on) {
      const made = await window.app.record.stop();
      on = false;
      say(made.map((t) => `${NAMES[t.kind] ?? t.kind}: ${Math.round(t.seconds)} seconds${t.silent ? ', but nothing was heard' : ''}.`).join(' '));
      await list();
      window.app.notify('Voice notes', 'The recording is saved.').catch(() => {});
    } else {
      await window.app.record.start({ microphone: $('mic').checked, computer: $('pc').checked });
      on = true;
      say('Recording');
    }
  } catch (e) {
    say(String(e).replace(/^\w+: /, ''));
  }
  $('rec').disabled = false;
  $('rec').textContent = on ? 'Stop' : 'Record';
  $('rec').classList.toggle('on', on);
  clearInterval(timer);
  $('level').value = 0;
  if (on) timer = setInterval(async () => ($('level').value = Number(await window.app.record.level().catch(() => 0)) || 0), 150);
}
$('rec').onclick = toggle;
window.app.shortcut('Ctrl+Alt+R', toggle).catch(() => {});
window.app.tray([{ id: 'rec', text: 'Record or stop' }], toggle).catch(() => {});
list().catch((e) => say(String(e)));
