// Types for filestate.js (test/sec1-fileperms.test.ts imports it).
export interface FilesState {
  state: 'on' | 'off';
  label: string;
  tone: 'ok' | 'down';
  line: string;
}
export function filesState(f: { state: 'on' | 'off' | 'unknown'; open: string[]; volumes: boolean } | undefined): FilesState | null;
