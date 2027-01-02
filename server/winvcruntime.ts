// Windows: the native voice engine (onnxruntime-node) needs Microsoft's Visual C++ runtime, which a new Windows does not
// have. Kriya neither carries nor downloads it: the user installs it from Microsoft (web/one/runtimecard.js).
import fs from 'node:fs';
import path from 'node:path';

/** What onnxruntime.dll and onnxruntime_binding.node 1.31.1 import. */
export const VC_RUNTIME_DLLS = ['msvcp140.dll', 'msvcp140_1.dll', 'msvcp140_atomic_wait.dll', 'vcruntime140.dll', 'vcruntime140_1.dll'];

export interface MissingRuntime {
  component: string;
  /** Microsoft's own, always the newest. */
  download: string;
}

/** The runtime Windows lacks, or null. Looked up each time, so an install is seen without a restart. KRIYA_VC_RUNTIME=1 / 0: taken as there / missing. */
export function vcRuntimeMissing(o: { platform?: NodeJS.Platform; arch?: string; env?: NodeJS.ProcessEnv } = {}): MissingRuntime | null {
  const env = o.env ?? process.env;
  if ((o.platform ?? process.platform) !== 'win32' || env.KRIYA_VC_RUNTIME === '1') return null;
  const system = path.join(env.SystemRoot || 'C:\\Windows', 'System32');
  if (env.KRIYA_VC_RUNTIME !== '0' && VC_RUNTIME_DLLS.every((f) => fs.existsSync(path.join(system, f)))) return null;
  const arch = (o.arch ?? process.arch) === 'arm64' ? 'arm64' : 'x64';
  return { component: `Microsoft Visual C++ Redistributable (${arch})`, download: `https://aka.ms/vs/17/release/vc_redist.${arch}.exe` };
}
