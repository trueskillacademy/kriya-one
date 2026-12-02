// A throwaway agent home for the file-downloader tests, generated with ffmpeg: master/drafts/music/*.m4a (neon-drive
// 5:02, as the tests expect), master/drafts/voice-ab/*.mp4 (1920 wide, > 30 s) + a 1280-wide still, and a state/ file the
// tool must refuse. Import it FIRST: it sets UPA_HOME and FD_STATE_DIR, which the stub and the MCP read at load.
// UPA_HOME set by the caller wins (to run against a real agent home on purpose).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ff = (...args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { stdio: ['ignore', 'ignore', 'inherit'] });

if (!process.env.UPA_HOME) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-home-'));
  const music = path.join(home, 'master/drafts/music');
  const vab = path.join(home, 'master/drafts/voice-ab');
  fs.mkdirSync(music, { recursive: true });
  fs.mkdirSync(vab, { recursive: true });
  fs.mkdirSync(path.join(home, 'state'));
  fs.writeFileSync(path.join(home, 'state', 'state.json'), '{}\n');
  for (const [name, seconds, hz] of [['neon-drive', 302, 440], ['solar-flare', 200, 523], ['yaman-rising', 180, 330]]) {
    ff('-f', 'lavfi', '-i', `sine=frequency=${hz}:duration=${seconds}`, '-c:a', 'aac', '-b:a', '24k', '-movflags', '+faststart', path.join(music, `${name}.m4a`));
  }
  ff('-f', 'lavfi', '-i', 'color=c=navy:s=1920x1080:r=1:d=31', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=31', '-shortest', '-c:v', 'mpeg4', '-q:v', '20', '-c:a', 'aac', '-b:a', '24k', '-movflags', '+faststart', path.join(vab, 'binary-search-ryan.mp4'));
  ff('-f', 'lavfi', '-i', 'color=c=orange:s=1280x720', '-frames:v', '1', path.join(vab, 'binary-search-ryan-frame.jpg'));
  process.env.UPA_HOME = home;
  process.on('exit', () => fs.rmSync(home, { recursive: true, force: true }));
}
process.env.FD_STATE_DIR ||= path.join(process.env.UPA_HOME, 'tool-data', 'file-downloader');
export const HOME = path.resolve(process.env.UPA_HOME);
export const STATE = path.resolve(process.env.FD_STATE_DIR);
