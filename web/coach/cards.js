// MEET-CARDS1 · the cards of the Meeting Coach window and a card's details page. Made to be read at a glance beside a
// meeting: every card keeps its place and its size whatever arrives (what doesn't fit is counted, "+2 more", and is on
// the details page), new lines are marked, and an update never changes a details page while it is being read.
import { button } from '../kit/kit.js';
import { h } from '../kit/dom.js';
import { keyed } from '../kit/live.js';
import { icon } from '../icons.js';
import { Marked } from '/vendor/marked.js';
import { ageText, iconFor } from './cardslib.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
// The details are the coach's Markdown, made from what was said and from files: raw HTML shows as text, nothing is
// loaded from elsewhere, and a link is its words and address, not something to click by mistake in a meeting.
const marked = new Marked({ renderer: {
  html: (t) => esc(t.text ?? t.raw),
  image: (t) => esc(`[picture: ${t.text || 'not shown'}]`),
  link: (t) => esc(t.text === t.href ? t.href : `${t.text} (${t.href})`),
} });
const markdown = (s) => h('div', { class: 'coach-md', html: marked.parse(String(s ?? ''), { async: false }) });

const fromText = (from) => (from?.length ? `From ${from.join(', ')}` : '');

/** Why a card is not (all) up to date: it failed, or one of several places could not be read. */
const whyText = (c) => c?.why || (c?.state === 'error' ? 'This card could not be updated.' : '');

/** The words of a card with nothing to list. */
function quietText(state, ctx) {
  if (state) return 'Nothing to show right now';
  return ctx.changed ? 'Your change shows at the next update' : ctx.on ? 'Waiting for the first update' : 'Nothing came for this card';
}

/** The row of cards. onOpen(id). `.paint(layout, cards, ctx)`: ctx { on, changed: Set }; `.tick()`; `.focus(id)`. */
export function createDeck({ onOpen }) {
  const el = h('div', { class: 'coach-deck', 'data-coach-cards': '' });
  let last = null;

  const create = (def) => {
    const parts = {
      icon: h('span', { class: 'coach-card-icon', 'aria-hidden': 'true' }),
      open: h('button', { type: 'button', class: 'coach-card-open', 'data-act': 'open-card', onclick: () => onOpen(def.id) }),
      fresh: h('span', { class: 'coach-card-new', hidden: true }, 'New'),
      why: h('p', { class: 'coach-card-why', hidden: true }),
      quiet: h('p', { class: 'coach-card-quiet' }),
      items: h('ul', { class: 'coach-card-items' }),
      age: h('span', { 'data-coach-age': '' }),
      more: h('span', { class: 'coach-card-more' }),
    };
    const card = h('article', { class: 'coach-card', 'data-coach-card': def.id },
      h('div', { class: 'coach-card-head' }, parts.icon, h('h2', {}, parts.open), parts.fresh),
      parts.quiet, parts.items, parts.why,
      h('div', { class: 'coach-card-foot' }, parts.age, parts.more));
    card.parts = parts;
    sized.observe(parts.items);
    return card;
  };

  function update(card, def) {
    const { cards, ctx } = last;
    const c = cards[def.id];
    const p = card.parts;
    if (card.dataset.icon !== def.icon) (card.dataset.icon = def.icon), p.icon.replaceChildren(icon(iconFor(def.icon)));
    if (p.open.textContent !== def.title) p.open.textContent = def.title;
    card.dataset.state = c?.state ?? 'waiting';
    p.fresh.hidden = !c?.items.some((i) => i.fresh);
    p.why.textContent = whyText(c);
    p.why.hidden = !p.why.textContent;
    p.quiet.hidden = !!c?.items.length || c?.state === 'error';
    p.quiet.textContent = quietText(c?.state, { on: ctx.on, changed: ctx.changed.has(def.id) });
    keyed(p.items, c?.items ?? [], {
      key: (i) => i.text,
      create: (i) => h('li', {}, h('span', { class: 'coach-item-text' }, i.text), h('span', { class: 'coach-item-note' })),
      update: () => {},
    });
    (c?.items ?? []).forEach((i, n) => {
      const li = p.items.children[n];
      if (!li) return;
      li.toggleAttribute('data-fresh', i.fresh);
      li.lastChild.textContent = i.note;
    });
    age(card);
    fit(card);
  }

  const age = (card) => {
    const c = last.cards[card.dataset.coachCard];
    const t = c ? ageText(c.at) : '';
    if (card.parts.age.textContent !== t) card.parts.age.textContent = t;
  };

  /** Show the lines that fit whole; the first always shows (cut at the bottom if it must be). */
  function fit(card) {
    const { items, more } = card.parts;
    const lis = [...items.children];
    for (const li of lis) li.hidden = false;
    const room = items.clientHeight;
    let left = 0;
    if (room) {
      const line = parseFloat(getComputedStyle(items).lineHeight) || 24;
      items.style.setProperty('--lines', String(Math.max(1, Math.floor(room / line))));
      const top = items.getBoundingClientRect().top;
      for (const li of lis.slice(1)) if (li.getBoundingClientRect().bottom - top > room + 1) li.hidden = true;
      // Never a later line without the one before it: the order is the coach's.
      const cut = lis.findIndex((li) => li.hidden);
      if (cut > 0) for (const li of lis.slice(cut)) (li.hidden = true), left++;
    }
    more.textContent = left ? `+${left} more` : last.cards[card.dataset.coachCard]?.detail ? 'Details' : '';
  }
  const sized = new ResizeObserver((es) => es.forEach((e) => e.target.isConnected && last && fit(e.target.closest('.coach-card'))));

  el.paint = (layout, cards, ctx) => {
    last = { cards, ctx };
    el.dataset.count = String(layout.cards.length);
    keyed(el, layout.cards, { key: (c) => c.id, create: (c) => create(c), update: () => {} });
    layout.cards.forEach((def) => update(el.querySelector(`[data-coach-card="${def.id}"]`), def));
  };
  el.tick = () => last && [...el.children].forEach(age);
  el.focus = (id) => el.querySelector(`[data-coach-card="${id}"] button`)?.focus();
  return el;
}

/**
 * A card's details page. `.show(def, card, ctx)` draws it; `.offer(card)`: a newer version came while it is open; it
 * waits behind "Show the update", so nothing moves under the reader's eyes. onBack().
 */
export function createDetail({ onBack }) {
  let now = null; // { def, card, ctx }
  let next = null;
  const $back = button({ label: 'Back to the cards', icon: 'arrow-left', attrs: { 'data-act': 'back' }, onClick: () => onBack() });
  const $new = button({ label: 'Show the update', variant: 'primary', size: 'sm', icon: 'refresh-cw', attrs: { 'data-act': 'show-update', hidden: true }, onClick: () => (el.show(now.def, next, now.ctx), $title.focus()) });
  const $title = h('h2', { tabindex: '-1' });
  const $age = h('span', { 'data-coach-age': '' });
  const $body = h('div', { class: 'coach-detail-body' });
  const el = h('section', { class: 'coach-detail', 'data-coach-detail': '', 'aria-label': 'Card details', hidden: true },
    h('div', { class: 'coach-detail-top' }, $back, $new), $title, $body);

  el.show = (def, card, ctx) => {
    now = { def, card, ctx };
    next = null;
    $new.hidden = true;
    $title.replaceChildren(icon(iconFor(def.icon)), def.title);
    $body.replaceChildren(...[
      h('p', { class: 'coach-detail-meta' }, $age, card?.from?.length ? h('span', { 'data-coach-from': '' }, fromText(card.from)) : null),
      card?.items.length ? h('ul', { class: 'coach-detail-items' }, card.items.map((i) => h('li', {}, h('span', {}, i.text), i.note ? h('span', { class: 'coach-item-note' }, i.note) : null))) : card?.state === 'error' ? null : h('p', { class: 'coach-card-quiet' }, quietText(card?.state, ctx)),
      whyText(card) ? h('p', { class: 'coach-card-why' }, whyText(card), card.state === 'error' && card.items.length ? ' The lines above are from before.' : '') : null,
      card?.detail ? markdown(card.detail) : null,
    ].filter(Boolean));
    el.tick();
  };
  el.offer = (card) => {
    if (!now) return;
    if (!now.card) return el.show(now.def, card, now.ctx); // it was still empty: nothing to lose
    next = card;
    $new.hidden = false;
  };
  el.tick = () => ($age.textContent = now?.card ? ageText(now.card.at) : '');
  el.focusBack = () => $back.focus();
  el.close = () => ((now = null), (next = null));
  return el;
}
