export interface StartEngine { id: string; label: string; ready: boolean; why?: string; models: { id: string; label: string }[]; efforts: string[] }
export interface StartChoice { engine: string; model: string; effort: string; auto: boolean }
export interface StartData { engines: StartEngine[]; last: (Omit<StartChoice, 'auto'> & { auto?: boolean; label?: string; why?: string }) | null }
export interface StartSource { engines(): Promise<StartData>; save(c: StartChoice, o?: { starting: boolean }): Promise<void>; start(c: StartChoice): Promise<void> }
export declare const COUNT_S: number;
export declare function effortFor(model: { efforts?: string[] } | null | undefined, want: string | null | undefined): string;
export declare function countdown(o: { seconds?: number; tick: (left: number) => void; go: () => void; every?: (f: () => void) => unknown; clear?: (t: any) => void }): { stop(): void; running(): boolean };
export declare function beginWith(d: StartData | null): StartChoice & { mode: 'soon' | 'first' | 'hold' | 'gone' | 'none'; why: string };
export declare class KriyaStart extends HTMLElement {
  source: StartSource | null;
  readonly choice: StartChoice;
  open(o?: { wait?: boolean; why?: string }): Promise<void>;
  hold(): void;
  pick(engine: string): boolean;
}
