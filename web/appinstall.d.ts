// Types for web/appinstall.js (the install-as-app dialog), whose pure parts test/appinstall.test.ts imports.

export type Os = 'windows' | 'mac' | 'linux' | 'chromeos' | 'android' | 'ios' | 'other';
export type Browser = 'chrome' | 'edge' | 'safari' | 'firefox' | 'samsung' | 'opera' | 'other';
export function appWindow(): boolean;
export function platformOf(o?: { ua?: string; touch?: number }): { os: Os; browser: Browser };
export function whereText(os: string): string;
export function installHelp(p: { os: string; browser: string }, secure?: boolean): { steps: string[]; note?: string };
export function illustration(os: string, o?: { name?: string; icon?: string }): SVGSVGElement;
export function openInstallDialog(o?: { first?: boolean }): Promise<void>;
export function installMenuItem(): { id: string; icon: string; label: string; sub: string; run: () => void } | null;
export function shouldAsk(): Promise<boolean>;
export function initAppInstall(o?: { call?: (path: string, init?: RequestInit) => Promise<Response>; auto?: boolean }): void;
/** Inside the Kriya One desktop app (Electron): window.kriyaDesktop.isElectron or an Electron user agent (NAT-UX6). */
export function desktopShell(w?: { kriyaDesktop?: { isElectron?: boolean; mode?: string }; navigator?: { userAgent?: string } }): boolean;
