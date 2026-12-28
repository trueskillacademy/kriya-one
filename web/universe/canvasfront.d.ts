export const TYPING_MS: number;
type Line = { value?: unknown };
export function typingWatch(o?: { now?: () => number; active?: () => unknown }): { typed(el: Line): void; done(): void; on(): boolean };
type Item = { id: string; title?: string };
type Page = { busy(): boolean; ready(): boolean; seen(): boolean; front(item: Item): void; notice(item: Item, n: number): void };
export function canvasFront(page: Page): { look(): void; heard(e: { items: Item[]; shown?: { id: string; n: number; front: boolean } }): void; readonly waits: string | null };
