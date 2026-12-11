// T3 · Cross-OS media probing & thumbnail generation with graceful missing-ffmpeg fallback.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const defaultRun = promisify(execFile);

export const FFMPEG_MISSING_NOTE =
  'Video thumbnail preview unavailable (ffmpeg is optional and not installed; file download works normally).';

/** Cross-OS split for UPA_FILE_ROOTS (preserves Windows drive letters like C:\...). */
export function splitFileRoots(raw, platform = process.platform) {
  const s = String(raw || '').trim();
  if (!s) return [];
  const delim = platform === 'win32' || s.includes(';') ? ';' : ':';
  return s.split(delim).map((x) => x.trim()).filter(Boolean);
}

/** Probe audio/video/image metadata via ffprobe; never fails if ffprobe is missing. */
export async function probeMedia(file, runner = defaultRun) {
  try {
    const { stdout } = await runner(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height', '-of', 'json', file],
      { timeout: 15_000, windowsHide: true },
    );
    const j = JSON.parse(stdout);
    const v = (j.streams ?? []).find((s) => s.codec_type === 'video' && s.width);
    const d = Number(j.format?.duration);
    return {
      duration_s: Number.isFinite(d) && d > 0 ? +d.toFixed(2) : null,
      width: v?.width ?? null,
      height: v?.height ?? null,
      has_video: !!v,
      ffprobeMissing: false,
    };
  } catch (e) {
    const missing = e?.code === 'ENOENT';
    return { duration_s: null, width: null, height: null, has_video: false, ffprobeMissing: missing };
  }
}

/** Generate a video poster thumbnail via ffmpeg; returns a clear note instead of failing when ffmpeg is absent. */
export async function generatePoster(file, st, duration, thumbsDir, runner = defaultRun) {
  const out = path.join(thumbsDir, `${crypto.createHash('sha1').update(`${file}:${st.mtimeMs}`).digest('hex').slice(0, 16)}.jpg`);
  if (fs.existsSync(out)) return { poster: out, ffmpegMissing: false, previewNote: null };
  fs.mkdirSync(thumbsDir, { recursive: true });
  const at = duration ? Math.min(1, duration / 3) : 0;
  try {
    await runner(
      'ffmpeg',
      ['-v', 'error', '-y', '-ss', String(at), '-i', file, '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '4', out],
      { timeout: 20_000, windowsHide: true },
    );
    return { poster: fs.existsSync(out) ? out : null, ffmpegMissing: false, previewNote: null };
  } catch (e) {
    const missing = e?.code === 'ENOENT';
    return {
      poster: null,
      ffmpegMissing: missing,
      previewNote: missing ? FFMPEG_MISSING_NOTE : null,
    };
  }
}
