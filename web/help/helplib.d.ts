// Types for web/help/helplib.js (plain JS, shared by the panel and server/help.ts).
export type HelpSection = { id: string; title: string; level: 2 | 3; parent: string; body: string };
export type HelpStep = { id: string; title: string; text: string; keys?: string[]; prompt: string; more?: string; alt: string };
export type HelpEntry = { kind: 'step' | 'guide'; id: string; n?: number; title: string; extra?: string; text: string };
export type HelpHit = HelpEntry & { score: number; all: boolean };
export function slug(s: string): string;
/** `offered`: with what the guide says of AI agents (universe/newapp/agents.js, OFFERED). */
export function parseGuide(md: string, offered?: boolean): HelpSection[];
export function tocOf(sections: HelpSection[]): { id: string; title: string; parts: { id: string; title: string }[] }[];
export function plain(md: string): string;
export function searchHelp(entries: HelpEntry[], q: string, limit?: number): HelpHit[];
export function helpEntries(steps: HelpStep[], sections: HelpSection[]): HelpEntry[];
export function excerpt(text: string, q: string, n?: number): string;
export function parseHelpHref(href: string | null | undefined): { view: 'steps' | 'guide'; id: string } | null;
export function helpHighlighted(book: unknown, user: string): boolean;
export function markHelpSeen(book: unknown, user: string, now?: Date): Record<string, string>;
