// Windows: the native voice engine (onnxruntime-node) needs Microsoft's Visual C++ runtime, which a new Windows does not
// have. The package carries those DLLs (scripts/bundle-vcruntime.mjs); they are put beside the engine, where Windows
// looks first. Without them in the app (a source checkout) the runtime in Windows itself will do.
import fs from 'node:fs';
import path from 'node:path';

/** What onnxruntime.dll and onnxruntime_binding.node 1.31.1 import (scripts/win-missing-dlls.mjs shows it). */
export const VC_RUNTIME_DLLS = ['msvcp140.dll', 'msvcp140_1.dll', 'msvcp140_atomic_wait.dll', 'vcruntime140.dll', 'vcruntime140_1.dll'];
export const VC_RUNTIME_MISSING =
  'Voice on this PC needs the "Microsoft Visual C++ Redistributable (x64)", which Windows does not have yet. Install it from https://aka.ms/vs/17/release/vc_redist.x64.exe and set up voice again.';

export interface VcRuntimePlaces {
  from?: string;
  system?: string;
}

/** The DLLs the app carries, or null when it has not all of them. */
function carried(from = path.resolve(import.meta.dirname, '..', 'vendor', 'vcruntime')): string | null {
  return VC_RUNTIME_DLLS.every((f) => fs.existsSync(path.join(from, f))) ? from : null;
}

/** Why the voice engine could not start here ('' when it can): asked before anything is downloaded. */
export function vcRuntimeProblem(p: VcRuntimePlaces = {}): string {
  const system = p.system ?? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
  return carried(p.from) || VC_RUNTIME_DLLS.every((f) => fs.existsSync(path.join(system, f))) ? '' : VC_RUNTIME_MISSING;
}

/** Before a process loads the engine in `nodeModules`: one set up by an older Kriya does not have the DLLs yet. */
export function readyVcRuntime(nodeModules: string): void {
  if (process.platform === 'win32') placeVcRuntime(path.join(nodeModules, 'onnxruntime-node', 'bin', 'napi-v6', 'win32', process.arch));
}

/** Put the DLLs beside the engine's own in `dir`; the same files there are left alone (a running engine holds them). */
export function placeVcRuntime(dir: string, p: VcRuntimePlaces = {}): void {
  const from = carried(p.from);
  if (from) {
    for (const f of VC_RUNTIME_DLLS) {
      const src = path.join(from, f);
      const dst = path.join(dir, f);
      if (!fs.existsSync(dst) || !fs.readFileSync(src).equals(fs.readFileSync(dst))) fs.copyFileSync(src, dst);
    }
    return;
  }
  if (VC_RUNTIME_DLLS.every((f) => fs.existsSync(path.join(dir, f)))) return;
  const problem = vcRuntimeProblem(p);
  if (problem) throw new Error(problem);
}
