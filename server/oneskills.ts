import type http from 'node:http';
import { registerOneSetting } from './onesettingsreg.ts';
import * as skills from './skills.ts';

// Kriya One → Settings → Work → Skills (web/one/cards/skills.js): the skills (skills.ts) with an on/off switch each, Open
// (the panel's memory browser), Delete, and "Let Kriya write new skills as it learns". The preferences live in the
// server's own $UPA_HOME/.one/skills.json (one.ts readOwn / writeOwn: the sessions can't read or plant it).
// Routes (one.ts delegates /api/one/skills…; a change carries the page's panel token, checked there):
//   GET    /api/one/skills                         { autolearn, skills: [{ name, description, source, updated, enabled, ok, errors, path }] }
//   POST   /api/one/skills/<name>/enable|disable
//   DELETE /api/one/skills/<name>
//   POST   /api/one/skills/autolearn  { on }
// Settings the assistant can change itself (item 8, onesettingsreg.ts): skills.autolearn and skills.enabled.

type Json = (res: http.ServerResponse, status: number, body: unknown) => void;
type Ctx = { json: Json; readJson: (req: http.IncomingMessage, limit?: number) => Promise<any> };
type Files = { read: <T>(name: string) => T | null; write: (name: string, data: unknown) => void };

export function init(files: Files) {
  skills.setPrefsStore(files);
}

export function list() {
  return {
    autolearn: skills.prefs().autolearn,
    skills: skills.listSkills().map((s) => ({ name: s.name, description: s.description, source: s.source, updated: s.updated, enabled: s.enabled, ok: s.ok, errors: s.errors, warnings: s.warnings, path: s.path, tools: s.tools })),
  };
}

/** For /api/one/state (the Work tile's hint). */
export function view() {
  const all = skills.listSkills();
  return { count: all.length, enabled: all.filter((s) => s.enabled).length, broken: all.filter((s) => !s.ok).length, autolearn: skills.prefs().autolearn };
}

const onOff = (v: unknown): boolean => {
  if (v === true || v === 'on' || v === 'true') return true;
  if (v === false || v === 'off' || v === 'false') return false;
  throw new skills.SkillError('the value is on or off');
};

export async function route(req: http.IncomingMessage, res: http.ServerResponse, p: string, method: string, ctx: Ctx): Promise<boolean> {
  try {
    if (p === '/api/one/skills' && method === 'GET') return ctx.json(res, 200, list()), true;
    if (p === '/api/one/skills/autolearn' && method === 'POST') {
      skills.setAutolearn(onOff((await ctx.readJson(req)).on));
      return ctx.json(res, 200, list()), true;
    }
    const m = p.match(/^\/api\/one\/skills\/([^/]+)(?:\/(enable|disable))?$/);
    if (m && m[2] && method === 'POST') {
      skills.setEnabled(decodeURIComponent(m[1]!), m[2] === 'enable');
      return ctx.json(res, 200, list()), true;
    }
    if (m && !m[2] && method === 'DELETE') {
      skills.deleteSkill(decodeURIComponent(m[1]!));
      return ctx.json(res, 200, list()), true;
    }
    return false;
  } catch (e) {
    if (e instanceof skills.SkillError) return ctx.json(res, e.status, { error: e.message }), true;
    if (e instanceof URIError) return ctx.json(res, 404, { error: 'no such skill' }), true;
    throw e;
  }
}

registerOneSetting({
  key: 'skills.autolearn',
  category: 'work',
  title: 'Let Kriya write new skills as it learns',
  shape: 'on | off',
  approval: 'none',
  get: () => skills.prefs().autolearn,
  set: (v) => (skills.setAutolearn(onOff(v)), {}),
});

registerOneSetting({
  key: 'skills.enabled',
  category: 'work',
  title: 'A skill on or off',
  shape: '{ name, on }',
  approval: 'none',
  get: () => skills.listSkills().map((s) => ({ name: s.name, on: s.enabled })),
  set: (v) => {
    const o = v as { name?: unknown; on?: unknown } | null;
    if (!o || typeof o !== 'object' || typeof o.name !== 'string' || typeof o.on !== 'boolean') throw new skills.SkillError('the value is { name, on } (on: true or false)');
    skills.setEnabled(o.name, o.on);
    return {};
  },
});
