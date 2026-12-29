import fs from 'node:fs';
import path from 'node:path';
import type { SessionSpec } from '../server/session.ts';

// A stand-in for the AI worker of a Live review (server/livereview.ts), for tests: no model. What the person says is what it
// does: "replace FILE | old | new", "write FILE | text", "delete FILE", "ask QUESTION", "slow MS then …", "nothing"; several
// joined with " && ". After an edit that did not run it does what stands behind " or else ", or the same again.

export const said = { prompts: [] as string[], specs: [] as SessionSpec[], awake: 0, kills: 0, warms: 0 };
export interface Hooks {
  call: (name: string, args: unknown) => Promise<{ ok: boolean; text: string }>;
}
const text = (s: string) => JSON.parse(s) as string;

export function standIn(hooks: () => Hooks | null) {
  let last = '';
  let on = false;
  let cut: (() => void) | null = null;
  const act = async (cwd: string, what: string): Promise<string> => {
    for (const part of what.split(' && ')) {
      const slow = /^slow (\d+) then /.exec(part);
      if (slow) await new Promise((r) => setTimeout(r, Number(slow[1])));
      const p = slow ? part.slice(slow[0].length) : part;
      const [head, ...rest] = p.split(' | ');
      const [verb, ...f] = head!.split(' ');
      const file = path.join(cwd, f.join(' '));
      if (verb === 'replace') {
        const t = fs.readFileSync(file, 'utf8');
        if (!t.includes(rest[0]!)) throw new Error(`${file} has no ${rest[0]}`);
        fs.writeFileSync(file, t.replaceAll(rest[0]!, rest[1]!));
      } else if (verb === 'write') fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, rest.join(' | '));
      else if (verb === 'delete') fs.rmSync(file);
      else if (verb === 'ask') return await hooks()!.call('ask', { question: f.join(' ') }), 'I asked.';
      else if (verb === 'data') await hooks()!.call('data_change', { why: f.join(' ') });
    }
    return `Done: ${what.slice(0, 60)}`;
  };
  return {
    harness: 'claude',
    tmuxName: 'no-such-session',
    async warm() {
      said.warms++;
      on = true;
      said.awake++;
    },
    async view() {
      return { status: 'idle' };
    },
    status: () => null,
    async runTurn(spec: SessionSpec, prompt: string) {
      on = true;
      said.prompts.push(prompt);
      said.specs.push(spec);
      const m = /^(?:The person says|The person answers): (".*")$/m.exec(prompt);
      if (m) last = text(m[1]!);
      const [first, second] = last.split(' or else ');
      const over = new Promise<'over'>((ok) => (cut = () => ok('over')));
      const r = await Promise.race([act(spec.cwd, m ? first! : (second ?? first!)).catch((e) => `It did not work: ${e.message}`), over]);
      return r === 'over' ? { ok: false, sent: true, text: '', reason: 'exited' } : { ok: true, sent: true, text: r, reason: 'done' };
    },
    async reset() {},
    async kill() {
      if (on) said.kills++;
      on = false;
      cut?.();
    },
  } as any;
}
