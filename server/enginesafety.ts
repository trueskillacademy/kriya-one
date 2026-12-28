// STUB, to be replaced by the sdk-start stream's file of the same name and shape. May an engine be used where outside
// content reaches a worker? Fail closed: only what is proven by tests against the real program is ok.

export type SafeUse = 'companion' | 'meeting' | 'sdk-app';

export function safeFor(harness: string, _use: SafeUse): { ok: boolean; why?: string } {
  if (harness === 'claude' || harness === 'local') return { ok: true };
  return { ok: false, why: 'Not available for apps yet: Kriya has not proven that it can be kept to the app’s own tools.' };
}
