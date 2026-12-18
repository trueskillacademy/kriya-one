// NAT-DICTATE1: the dictation shortcut in Settings → Voice → Dictation and on the pill. Pure (tested in node).

/** A keydown → an Electron accelerator ("CommandOrControl+Shift+Space"), or '' while only modifiers are held. */
export function hotkeyFromEvent(e, platform = 'linux') {
  const named = { ' ': 'Space', Spacebar: 'Space', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', '+': 'Plus' };
  if (['Control', 'Shift', 'Alt', 'Meta', 'OS', 'AltGraph'].includes(e.key)) return '';
  let key = named[e.key] ?? e.key;
  // The physical key for letters and digits (Alt+letter types another character on a Mac).
  const code = String(e.code ?? '');
  if (/^Key[A-Z]$/.test(code)) key = code.slice(3);
  else if (/^Digit\d$/.test(code)) key = code.slice(5);
  else if (code === 'Space') key = 'Space';
  if (key.length === 1) key = key.toUpperCase();
  const mods = [];
  const mac = platform === 'darwin';
  // Cmd on a Mac and Ctrl elsewhere are the same "CommandOrControl", so a saved shortcut works on either.
  if (mac ? e.metaKey : e.ctrlKey) mods.push('CommandOrControl');
  if (mac && e.ctrlKey) mods.push('Control');
  if (!mac && e.metaKey) mods.push('Super');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  return [...mods, key].join('+');
}

/** "CommandOrControl+Shift+Space" → "Ctrl+Shift+Space" (or "⌘⇧Space" on a Mac). */
export function hotkeyLabel(accel, platform = 'linux') {
  const mac = platform === 'darwin';
  const words = mac
    ? { CommandOrControl: '⌘', Command: '⌘', Control: '⌃', Ctrl: '⌃', Alt: '⌥', Option: '⌥', Shift: '⇧', Super: '⌘', Meta: '⌘' }
    : { CommandOrControl: 'Ctrl', Command: 'Ctrl', Control: 'Ctrl', Ctrl: 'Ctrl', Alt: 'Alt', Option: 'Alt', Shift: 'Shift', Super: 'Win', Meta: 'Win' };
  const parts = String(accel ?? '').split('+').filter(Boolean).map((p) => words[p] ?? p);
  return mac ? parts.join('') : parts.join('+');
}
