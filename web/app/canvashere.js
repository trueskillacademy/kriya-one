// The canvas in Classic's panel: the parts of the panel it works with (canvasplace.js). Loaded before canvas.js.
import { place } from '/ui/app/canvasplace.js';
import { fitInput } from '/ui/app/composer.js';
import { sent } from '/ui/app/cues.js';
import { $input } from '/ui/app/dom.js';
import { markActive, watchFrame } from '/ui/app/idle.js';
import { canvasNews, reveal } from '/ui/app/layout.js';
import { blobOpen, renderBlob } from '/ui/app/status-dot.js';
import { stopListening, voice } from '/ui/voice.js';
import { talkToItem } from '/ui/app/talk.js';
import { $updates } from '/ui/app/updates.js';

Object.assign(place, {
  reveal,
  compose: (t) => (($input.value = t), fitInput(), reveal('chat'), $input.focus()),
  sent,
  active: markActive,
  watchFrame,
  dot: renderBlob,
  dotLabel: blobOpen,
  talk: () => (voice.state === 'rec' ? stopListening(true) : voice.state === 'idle' && talkToItem()),
  updates: $updates,
  news: canvasNews,
});
