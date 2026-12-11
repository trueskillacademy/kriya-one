import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

// Pure-JS WAV/PCM decode, 16 kHz resampler, and PCM -> WAV encoder for server/voicedaemon.
// Falls back to ffmpeg only for compressed uploads (WebM/Opus, Ogg, MP4/AAC, MP3).

const execFileP = promisify(execFile);

export class AudioDecodeError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export interface DecodedWav {
  samples: Float32Array;
  sampleRate: number;
  channels: number;
}

/**
 * Parse a RIFF/WAVE buffer (8/16/24/32-bit integer PCM or 32-bit IEEE float, mono or multi-channel)
 * into mono Float32Array samples in [-1, 1] at the file's original sample rate. Returns null if not a WAV.
 */
export function parseWav(buf: Buffer): DecodedWav | null {
  if (buf.length < 12) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;

  let format = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataStart = -1;
  let dataLen = 0;

  for (let off = 12; off + 8 <= buf.length; ) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === 'fmt ' && body + 16 <= buf.length) {
      format = buf.readUInt16LE(body);
      channels = buf.readUInt16LE(body + 2);
      sampleRate = buf.readUInt32LE(body + 4);
      bitsPerSample = buf.readUInt16LE(body + 14);
      // WAVE_FORMAT_EXTENSIBLE (0xFFFE): subformat GUID first 2 bytes tell PCM (1) or IEEE float (3).
      if (format === 0xfffe && size >= 40 && body + 26 <= buf.length) {
        format = buf.readUInt16LE(body + 24);
      }
    } else if (id === 'data') {
      dataStart = body;
      dataLen = size === 0 || body + size > buf.length ? buf.length - body : size;
      break;
    }
    const step = size + (size & 1);
    if (step < 0 || body + step <= off) break;
    off = body + step;
  }

  if (dataStart < 0 || !channels || !sampleRate || !bitsPerSample) return null;
  const bytesPerSample = bitsPerSample >> 3;
  if (!bytesPerSample || (format !== 1 && format !== 3)) return null;

  const frameSize = bytesPerSample * channels;
  const frames = Math.floor(dataLen / frameSize);
  const out = new Float32Array(frames);

  for (let i = 0; i < frames; i++) {
    let sum = 0;
    const base = dataStart + i * frameSize;
    for (let ch = 0; ch < channels; ch++) {
      const p = base + ch * bytesPerSample;
      let v = 0;
      if (format === 3 && bitsPerSample === 32) {
        v = buf.readFloatLE(p);
      } else if (format === 1 && bitsPerSample === 16) {
        v = buf.readInt16LE(p) / 32768;
      } else if (format === 1 && bitsPerSample === 8) {
        v = (buf.readUInt8(p) - 128) / 128;
      } else if (format === 1 && bitsPerSample === 24) {
        const b0 = buf[p]!;
        const b1 = buf[p + 1]!;
        const b2 = buf[p + 2]!;
        let n = b0 | (b1 << 8) | (b2 << 16);
        if (n & 0x800000) n |= ~0xffffff;
        v = n / 8_388_608;
      } else if (format === 1 && bitsPerSample === 32) {
        v = buf.readInt32LE(p) / 2_147_483_648;
      } else {
        return null;
      }
      sum += v;
    }
    out[i] = Math.max(-1, Math.min(1, sum / channels));
  }
  return { samples: out, sampleRate, channels };
}

/** Resample mono Float32Array to targetRate using anti-aliased box-average downsampling or linear interpolation. */
export function resampleMono(samples: Float32Array, fromRate: number, toRate = 16000): Float32Array {
  if (!samples.length || fromRate === toRate) return samples;
  const ratio = fromRate / toRate;
  const outLen = Math.max(1, Math.round(samples.length / ratio));
  const out = new Float32Array(outLen);
  if (ratio > 1) {
    // Box-filter downsample for clean decimation (e.g. 48/44.1/24 kHz -> 16 kHz)
    for (let i = 0; i < outLen; i++) {
      const a = Math.floor(i * ratio);
      const b = Math.min(samples.length, Math.max(a + 1, Math.floor((i + 1) * ratio)));
      let s = 0;
      for (let j = a; j < b; j++) s += samples[j]!;
      out[i] = s / (b - a);
    }
  } else {
    // Linear interpolation for upsampling
    for (let i = 0; i < outLen; i++) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const s0 = samples[idx] ?? 0;
      const s1 = samples[Math.min(samples.length - 1, idx + 1)] ?? s0;
      out[i] = s0 + (s1 - s0) * frac;
    }
  }
  return out;
}

/** Encode mono Float32Array samples in [-1, 1] into a standard 16-bit PCM RIFF/WAVE Buffer. */
export function encodeWav(samples: Float32Array, sampleRate: number): Buffer {
  const dataSize = samples.length * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16); // PCM header size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28); // byte rate
  buf.writeUInt16LE(2, 32); // block align
  buf.writeUInt16LE(16, 34); // bits per sample
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]!));
    buf.writeInt16LE(v < 0 ? Math.round(v * 32768) : Math.round(v * 32767), 44 + i * 2);
  }
  return buf;
}

const SUPPORTED_EXTS: Record<string, string> = {
  'audio/wav': 'wav',
  'audio/wave': 'wav',
  'audio/x-wav': 'wav',
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'mp4',
  'audio/x-m4a': 'm4a',
  'audio/m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
};

export function inferAudioExt(contentType = '', filename = ''): string | null {
  const base = contentType.split(';')[0]!.trim().toLowerCase();
  if (base && SUPPORTED_EXTS[base]) return SUPPORTED_EXTS[base]!;
  const ext = path.extname(filename).toLowerCase().replace(/^\./, '');
  if (['wav', 'webm', 'ogg', 'mp4', 'm4a', 'aac', 'mp3'].includes(ext)) return ext;
  if (!base || base === 'application/octet-stream') return null;
  return null;
}

/** Decode any supported audio buffer (pure-JS for WAV, ffmpeg fallback for WebM/Ogg/MP4/MP3) to 16 kHz mono Float32Array. */
export async function decodeTo16k(audio: Buffer, contentType = '', filename = ''): Promise<Float32Array> {
  if (!audio.length) throw new AudioDecodeError('empty audio payload', 400);

  // Fast path: RIFF/WAVE handled purely in JS (zero subprocesses, zero ffmpeg required).
  const wav = parseWav(audio);
  if (wav) return resampleMono(wav.samples, wav.sampleRate, 16000);

  const ext = inferAudioExt(contentType, filename);
  if (!ext) {
    throw new AudioDecodeError(
      `unsupported audio format (${contentType || filename || 'unknown'}): send audio/wav, audio/webm, audio/ogg, audio/mp4, or audio/mpeg`,
      415,
    );
  }
  if (ext === 'wav') {
    throw new AudioDecodeError('invalid or unsupported WAV header', 400);
  }

  // Compressed audio fallback: decode via ffmpeg into 16 kHz mono s16le WAV.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-voiced-'));
  try {
    const src = path.join(dir, `in.${ext}`);
    const out = path.join(dir, 'out.wav');
    fs.writeFileSync(src, audio);
    await execFileP(
      'ffmpeg',
      ['-v', 'error', '-nostdin', '-y', '-i', src, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', out],
      { timeout: 120_000 },
    );
    const decoded = parseWav(fs.readFileSync(out));
    if (!decoded) throw new AudioDecodeError('ffmpeg produced unreadable WAV output', 500);
    return decoded.samples;
  } catch (e) {
    if (e instanceof AudioDecodeError) throw e;
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      throw new AudioDecodeError(`compressed ${ext} upload requires ffmpeg on PATH (or upload audio/wav)`, 415);
    }
    throw new AudioDecodeError(`could not decode ${ext} audio: ${(e as Error).message}`, 400);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
