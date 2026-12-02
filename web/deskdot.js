// Kriya Desktop's dot (kriya-desktop docs/DOT.md, item 79): while Kriya is tucked away as a small dot, a short caption
// next to it shows what the assistant says (and approvals waiting), then fades. The dot's state (listening, thinking,
// speaking) Kriya Desktop reads from the panel's status dot itself. Elsewhere (a browser, the phone) this does nothing.

/** Markdown and links down to one plain line. */
export function plainLine(text) {
  return String(text ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_~#>|]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A new message for the caption: the assistant's reply (its spoken form if it has one), or an approval waiting. */
export function captionOf(m) {
  if (!m) return '';
  if (m.role === 'assistant') return plainLine(m.meta?.say || m.text).slice(0, 300);
  if (m.meta?.kind === 'approval' && m.meta.approval?.status === 'pending') return plainLine(`Approval needed: ${m.meta.approval.title}`).slice(0, 300);
  return '';
}

/** Hand a new message to the dot's caption (Kriya Desktop only). True when sent. */
export function deskCaption(m, w = globalThis.window) {
  const dot = w?.UPADesk?.dot;
  const text = captionOf(m);
  if (!text || typeof dot?.caption !== 'function') return false;
  try {
    dot.caption(text);
    return true;
  } catch {
    return false;
  }
}
