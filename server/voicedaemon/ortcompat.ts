import fs from 'node:fs';

// NAT-MACX64-ONNX · Intel Macs run onnxruntime-node 1.19.2 (server/voiceengineinstall.ts: the newest release whose
// darwin/x64 binaries load on macOS 12). @huggingface/transformers 4.x reads `session.inputMetadata` /
// `session.outputMetadata` (name, type, shape with symbolic dims), which onnxruntime-node gained after 1.19, to size
// the decoder's past-key-value cache (Moonshine, Whisper). On a runtime without them, InferenceSession.create is wrapped
// so each new session gets both, read from the model's own graph (ModelProto.graph.input / output). 1.31.1 is untouched.

export interface OrtValueMetadata {
  name: string;
  isTensor: boolean;
  /** onnxruntime-common's tensor type: 'float32', 'int64', 'float16', ... */
  type: string;
  /** Fixed dims as numbers, symbolic dims by name ('batch_size'), unknown dims as ''. */
  shape: Array<number | string>;
}

/** TensorProto.DataType → onnxruntime-common's Tensor.Type. */
const ELEM_TYPES: Record<number, string> = {
  1: 'float32',
  2: 'uint8',
  3: 'int8',
  4: 'uint16',
  5: 'int16',
  6: 'int32',
  7: 'int64',
  8: 'string',
  9: 'bool',
  10: 'float16',
  11: 'float64',
  12: 'uint32',
  13: 'uint64',
  16: 'bfloat16',
};

interface Field {
  no: number;
  wire: number;
  /** varint value (wire 0) */
  num: number;
  /** [start, end) of a length-delimited body (wire 2) */
  start: number;
  end: number;
}

/** A protobuf message's top-level fields between start and end (bodies are not copied, only located). */
function* fields(buf: Uint8Array, start: number, end: number): Generator<Field> {
  let p = start;
  const varint = (): number => {
    let v = 0;
    let mul = 1;
    for (let i = 0; i < 10; i++) {
      if (p >= end) throw new Error('truncated ONNX model (varint)');
      const b = buf[p++]!;
      v += (b & 0x7f) * mul;
      if (!(b & 0x80)) return v;
      mul *= 128;
    }
    throw new Error('bad varint in ONNX model');
  };
  while (p < end) {
    const key = varint();
    const no = Math.floor(key / 8);
    const wire = key & 7;
    if (wire === 0) {
      yield { no, wire, num: varint(), start: 0, end: 0 };
    } else if (wire === 2) {
      const len = varint();
      if (p + len > end) throw new Error('truncated ONNX model (field)');
      yield { no, wire, num: 0, start: p, end: p + len };
      p += len;
    } else if (wire === 1) {
      p += 8;
    } else if (wire === 5) {
      p += 4;
    } else {
      throw new Error(`unsupported protobuf wire type ${wire} in ONNX model`);
    }
  }
}

const utf8 = new TextDecoder();

/** ValueInfoProto { name = 1; type = 2 (TypeProto { tensor_type = 1 { elem_type = 1; shape = 2 { dim = 1 } } }) }. */
function valueInfo(buf: Uint8Array, start: number, end: number): OrtValueMetadata {
  const out: OrtValueMetadata = { name: '', isTensor: false, type: '', shape: [] };
  for (const f of fields(buf, start, end)) {
    if (f.no === 1 && f.wire === 2) out.name = utf8.decode(buf.subarray(f.start, f.end));
    if (f.no !== 2 || f.wire !== 2) continue;
    for (const t of fields(buf, f.start, f.end)) {
      if (t.no !== 1 || t.wire !== 2) continue; // only tensor_type
      out.isTensor = true;
      for (const tt of fields(buf, t.start, t.end)) {
        if (tt.no === 1 && tt.wire === 0) out.type = ELEM_TYPES[tt.num] ?? `type${tt.num}`;
        if (tt.no !== 2 || tt.wire !== 2) continue;
        for (const d of fields(buf, tt.start, tt.end)) {
          if (d.no !== 1 || d.wire !== 2) continue;
          let dim: number | string = '';
          for (const dv of fields(buf, d.start, d.end)) {
            if (dv.no === 1 && dv.wire === 0) dim = dv.num;
            if (dv.no === 2 && dv.wire === 2) dim = utf8.decode(buf.subarray(dv.start, dv.end));
          }
          out.shape.push(dim);
        }
      }
    }
  }
  return out;
}

/**
 * The graph inputs (without initializers listed as inputs, as ONNX Runtime does) and outputs of an ONNX model.
 * ModelProto.graph = 7; GraphProto.initializer = 5, input = 11, output = 12. Weight bodies are skipped, never copied.
 */
export function onnxGraphIo(model: Uint8Array): { inputs: OrtValueMetadata[]; outputs: OrtValueMetadata[] } {
  const inputs: OrtValueMetadata[] = [];
  const outputs: OrtValueMetadata[] = [];
  const initNames = new Set<string>();
  for (const f of fields(model, 0, model.length)) {
    if (f.no !== 7 || f.wire !== 2) continue;
    for (const g of fields(model, f.start, f.end)) {
      if (g.wire !== 2) continue;
      if (g.no === 11) inputs.push(valueInfo(model, g.start, g.end));
      else if (g.no === 12) outputs.push(valueInfo(model, g.start, g.end));
      else if (g.no === 5) {
        // TensorProto.name = 8
        for (const t of fields(model, g.start, g.end)) if (t.no === 8 && t.wire === 2) initNames.add(utf8.decode(model.subarray(t.start, t.end)));
      }
    }
  }
  return { inputs: inputs.filter((i) => !initNames.has(i.name)), outputs };
}

/** Does this onnxruntime-node give sessions inputMetadata (1.22+)? */
export const ortHasMetadata = (ort: any): boolean => {
  const proto = ort?.InferenceSession?.prototype;
  return !!proto && ('inputMetadata' in proto || 'outputMetadata' in proto);
};

const PATCHED = Symbol.for('kriya.ortcompat.metadata');

/**
 * Give sessions of an older onnxruntime-node (1.19.2 on Intel Macs) inputMetadata / outputMetadata, ordered as the
 * session's inputNames / outputNames. Returns true when it patched (false: not needed, or already done).
 */
export function patchOrtSessionMetadata(ort: any, readFile: (p: string) => Uint8Array = (p) => fs.readFileSync(p)): boolean {
  const IS = ort?.InferenceSession;
  if (!IS || typeof IS.create !== 'function' || ortHasMetadata(ort) || IS[PATCHED]) return false;
  const create = IS.create;
  IS.create = async function (arg0: unknown, ...rest: unknown[]) {
    const session = await create.call(this, arg0, ...rest);
    let io: ReturnType<typeof onnxGraphIo> | null = null;
    try {
      if (typeof arg0 === 'string') io = onnxGraphIo(readFile(arg0));
      else if (arg0 instanceof Uint8Array) io = onnxGraphIo(arg0);
      else if (arg0 instanceof ArrayBuffer) {
        // create(buffer, byteOffset?, byteLength?, options?)
        const off = typeof rest[0] === 'number' ? rest[0] : 0;
        const len = typeof rest[1] === 'number' ? rest[1] : arg0.byteLength - off;
        io = onnxGraphIo(new Uint8Array(arg0, off, len));
      }
    } catch {
      io = null; // an unreadable graph: the session still works for models that never ask
    }
    if (io && session && !('inputMetadata' in session)) {
      const order = (names: readonly string[] | undefined, list: OrtValueMetadata[]) =>
        (names ?? list.map((m) => m.name)).map((n) => list.find((m) => m.name === n) ?? { name: n, isTensor: true, type: 'float32', shape: [] });
      const inputMetadata = order(session.inputNames, io.inputs);
      const outputMetadata = order(session.outputNames, io.outputs);
      Object.defineProperty(session, 'inputMetadata', { value: inputMetadata, enumerable: false });
      Object.defineProperty(session, 'outputMetadata', { value: outputMetadata, enumerable: false });
    }
    return session;
  };
  IS[PATCHED] = true;
  return true;
}
