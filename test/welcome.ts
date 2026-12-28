import fs from 'node:fs';
import path from 'node:path';
import type { Page } from 'playwright-core';

/** After setup Kriya opens in the OS view. Goes to Classic from there, as a person does, and waits for the chat. */
export async function useClassic(p: Page, timeout = 15_000) {
  await p.waitForURL((u) => u.pathname === '/universe', { timeout });
  await p.locator('#back').click({ timeout });
  await p.waitForURL((u) => u.pathname === '/', { timeout });
}
/** For a test about Classic: a home whose owner chose it. Before its Kriya starts. */
export function chooseClassic(home: string) {
  fs.mkdirSync(path.join(home, '.one'), { recursive: true });
  fs.writeFileSync(path.join(home, '.one', 'osdesk.json'), JSON.stringify({ chosen: 'classic' }));
}
