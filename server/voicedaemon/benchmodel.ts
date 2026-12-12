// NAT-VOX2: the voice micro-benchmark's fixed workload, built in memory (no file to download or ship): a small ONNX
// graph shaped like one second of a speech encoder (REF frames of REF_DIM features through REF_LAYERS feed-forward
// blocks: MatMul → Relu → MatMul → residual Add). Its weights are a fixed pseudo-random sequence, so every computer
// runs exactly the same bytes and the same arithmetic. One run = one "reference second" of audio: the time of one run
// in seconds is the reference real-time factor (RTF) that server/voiceselect.ts scales per model.
//
// The ONNX file is written with a minimal protobuf encoder (only the fields the graph needs: onnx.proto3 ModelProto,
// GraphProto, NodeProto, TensorProto, ValueInfoProto).

export const REF_FRAMES = 100; // 10 ms hop: one second of audio
export const REF_DIM = 256;
export const REF_FF = 1024;
export const REF_LAYERS = 6;
/** Floating-point operations of one run (2 MatMuls per layer, 2·m·k·n each; the Adds and Relus are noise). */
export const REF_FLOPS = REF_LAYERS * 2 * 2 * REF_FRAMES * REF_DIM * REF_FF;
/** Bytes of weights (float32): ~12.6 MB, so the whole test stays far under 200 MB even on a 3.5 GB computer. */
export const REF_WEIGHT_BYTES = REF_LAYERS * 2 * REF_DIM * REF_FF * 4;

// ---------------------------------------------------------------- protobuf wire format

function varint(n: number | bigint): number[] {
  let v = BigInt(n);
  const out: number[] = [];
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) b |= 0x80;
    out.push(b);
  } while (v > 0n);
  return out;
}
const key = (field: number, wire: number) => varint((field << 3) | wire);
const vInt = (field: number, n: number) => [...key(field, 0), ...varint(n)];
function vBytes(field: number, bytes: Uint8Array | number[]): number[] {
  const arr = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
  return [...key(field, 2), ...varint(arr.length), ...arr];
}
const vStr = (field: number, s: string) => vBytes(field, new TextEncoder().encode(s));

/** Large byte fields (the weights) go as separate chunks, so no multi-MB number[] is ever built. */
type Chunk = Uint8Array | number[];
function msg(field: number, parts: Chunk[]): Chunk[] {
  const len = parts.reduce((s, p) => s + p.length, 0);
  return [[...key(field, 2), ...varint(len)], ...parts];
}
const flat = (chunks: Chunk[]): Uint8Array => {
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
};

const FLOAT = 1;

function tensor(field: number, name: string, dims: number[], data: Float32Array): Chunk[] {
  const raw = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  const head = [...dims.flatMap((d) => vInt(1, d)), ...vInt(2, FLOAT), ...vStr(8, name)];
  return msg(field, [head, [...key(9, 2), ...varint(raw.length)], raw]);
}

function valueInfo(field: number, name: string, dims: number[]): Chunk[] {
  const shape = dims.flatMap((d) => [...key(1, 2), ...varint(vInt(1, d).length), ...vInt(1, d)]);
  const tensorType = [...vInt(1, FLOAT), ...vBytes(2, shape)];
  const typeProto = vBytes(1, tensorType);
  return msg(field, [[...vStr(1, name), ...vBytes(2, typeProto)]]);
}

function node(op: string, inputs: string[], outputs: string[], name: string): Chunk[] {
  return msg(1, [[...inputs.flatMap((i) => vStr(1, i)), ...outputs.flatMap((o) => vStr(2, o)), ...vStr(3, name), ...vStr(4, op)]]);
}

/** Deterministic weights in [-a, a] (a xorshift32 sequence from a fixed seed). */
function weights(n: number, seed: number, a: number): Float32Array {
  const w = new Float32Array(n);
  let x = seed >>> 0 || 1;
  for (let i = 0; i < n; i++) {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    w[i] = ((x / 0xffffffff) * 2 - 1) * a;
  }
  return w;
}

/** The benchmark model's ONNX bytes (ir_version 8, opset 17). Input "x" [1, REF_FRAMES, REF_DIM] → output "y". */
export function buildBenchModel(): Uint8Array {
  const graph: Chunk[] = [];
  const inits: Chunk[] = [];
  let cur = 'x';
  for (let l = 0; l < REF_LAYERS; l++) {
    const w1 = `w1_${l}`;
    const w2 = `w2_${l}`;
    inits.push(...tensor(5, w1, [REF_DIM, REF_FF], weights(REF_DIM * REF_FF, 0x9e3779b9 + l * 2, 1 / Math.sqrt(REF_DIM))));
    inits.push(...tensor(5, w2, [REF_FF, REF_DIM], weights(REF_FF * REF_DIM, 0x9e3779b9 + l * 2 + 1, 1 / Math.sqrt(REF_FF))));
    const next = l === REF_LAYERS - 1 ? 'y' : `h${l}`;
    graph.push(...node('MatMul', [cur, w1], [`a${l}`], `mm1_${l}`));
    graph.push(...node('Relu', [`a${l}`], [`r${l}`], `relu_${l}`));
    graph.push(...node('MatMul', [`r${l}`, w2], [`b${l}`], `mm2_${l}`));
    graph.push(...node('Add', [`b${l}`, cur], [next], `add_${l}`));
    cur = next;
  }
  const g = [...graph, vStr(2, 'kriya_voice_bench'), ...inits, ...valueInfo(11, 'x', [1, REF_FRAMES, REF_DIM]), ...valueInfo(12, 'y', [1, REF_FRAMES, REF_DIM])];
  const model: Chunk[] = [vInt(1, 8), vStr(2, 'kriya-voice-bench'), ...msg(7, g), ...msg(8, [[...vStr(1, ''), ...vInt(2, 17)]])];
  return flat(model);
}

/** The fixed input of one run (the same on every computer). */
export const benchInput = () => weights(REF_FRAMES * REF_DIM, 0x1234567, 1);
