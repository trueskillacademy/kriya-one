import type { Page } from 'playwright-core';

/** The end of a new installation's setup: it asks Classic or OS view (/welcome) once. Answers Classic, and waits for the chat. */
export async function useClassic(p: Page, timeout = 15_000) {
  await p.waitForURL((u) => u.pathname === '/welcome', { timeout });
  await p.click('[data-pick="classic"]');
  await p.waitForURL((u) => u.pathname === '/', { timeout });
}
