const $ = (id) => document.getElementById(id);
let events = [];
let view = 'month';

function draw() {
  $('month').replaceChildren(...Array.from({ length: 31 }, (_, i) => {
    const d = Object.assign(document.createElement('div'), { className: 'day', textContent: i + 1 });
    for (const e of events.filter((x) => Number(x.day) === i + 1)) d.append(Object.assign(document.createElement('span'), { className: 'event', textContent: e.title }));
    return d;
  }));
  $('list').replaceChildren(...events.map((e) => Object.assign(document.createElement('p'), { className: 'event', textContent: `${e.day}: ${e.title}` })));
  for (const v of ['month', 'list']) {
    $(v).hidden = v !== view;
    $(`b-${v}`).setAttribute('aria-pressed', String(v === view));
  }
}
async function load() {
  events = await (await fetch('api/events')).json();
  draw();
}
for (const b of document.querySelectorAll('[data-view]')) b.onclick = () => ((view = b.dataset.view), draw(), window.UPA?.setState({ view }));
$('add').onsubmit = async (e) => {
  e.preventDefault();
  await fetch('api/events', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(e.target))) });
  e.target.title.value = '';
  await load();
};
window.UPA?.onData(load);
window.UPA?.onState((s) => ((view = s.view ?? view), draw()));
window.UPA?.setState({ view });
load();
