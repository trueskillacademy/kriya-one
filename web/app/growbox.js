// The message box, in Classic and in the OS view: it grows with its text, and Enter sends.

// It grows by CSS where the browser can (field-sizing: content, in the page's own styles, with its max-height), by this
// script elsewhere, with .is-scrollable gating overflow-y so no scrollbar ever shows at rest or short text.
const CSS_SIZED = typeof CSS !== 'undefined' && CSS.supports?.('field-sizing', 'content');

/** Returns fit(), for when the text was changed by a script. */
export function growBox(input) {
  const fit = () => {
    const maxH = parseFloat(getComputedStyle(input).maxHeight) || 180;
    if (!CSS_SIZED) {
      input.style.height = 'auto';
      if (input.value.length > 0) input.style.height = `${Math.min(input.scrollHeight, maxH)}px`;
    }
    const needsScroll = input.value.length > 0 && input.scrollHeight > maxH + 2;
    input.classList.toggle('is-scrollable', needsScroll);
  };
  input.addEventListener('input', fit);
  window.addEventListener('resize', fit);
  fit();
  return fit;
}

/** Enter sends, Shift+Enter is a new line. */
export function enterSends(input, form) {
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
}
