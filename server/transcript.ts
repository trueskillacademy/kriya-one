import fs from 'node:fs/promises';

// Follows a Claude Code session transcript (~/.claude/projects/<cwd>/<session>.jsonl) and turns new lines into
// activity: tool calls, tool results and assistant text.

export type TranscriptEvent =
  | { kind: 'text'; text: string }
  | { kind: 'tool'; id: string; name: string; summary: string; /** The whole path of a file call (the summary is cut). */ path?: string }
  | { kind: 'tool_result'; id: string; name: string; ok: boolean; summary: string };

/** mcp__upa__canvas_show → upa.canvas_show ; Bash → Bash */
export function prettyToolName(name: string) {
  const m = name.match(/^mcp__(.+?)__(.+)$/);
  return m ? `${m[1]}.${m[2]}` : name;
}

function short(v: unknown, n: number) {
  const s = typeof v === 'string' ? v : JSON.stringify(v ?? '');
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1) + '…' : one;
}

export function summarizeTool(name: string, input: any): string {
  if (!input || typeof input !== 'object') return prettyToolName(name);
  switch (name) {
    case 'Bash':
    case 'PowerShell':
      return `$ ${short(input.description || input.command, 100)}`;
    case 'Read':
    case 'Write':
    case 'Edit':
      return `${name} ${short(input.file_path, 100)}`;
    case 'Glob':
    case 'Grep':
      return `${name} ${short(input.pattern, 80)}`;
    case 'WebFetch':
      return `Fetch ${short(input.url, 100)}`;
    case 'WebSearch':
      return `Search ${short(input.query, 100)}`;
    case 'TodoWrite':
      return 'Planning steps';
    case 'Task':
    case 'Agent':
      return `Subagent: ${short(input.description, 80)}`;
    case 'mcp__upa__say':
      return 'Message';
    case 'mcp__upa__canvas_show':
      return `Canvas: ${short(input.title, 80)}`;
    case 'mcp__upa__canvas_open_tool':
      return `Canvas: ${short(input.tool, 40)} ${short(input.title ?? '', 60)}`;
    case 'mcp__upa__request_approval':
      return `Approval: ${short(input.title, 80)}`;
    case 'mcp__upa__decide_approval_by_voice':
      return `Approval decided by voice: ${short(input.quote, 80)}`;
    case 'mcp__upa__spawn_worker':
      return `Worker "${short(input.name, 40)}" (${input.model ?? 'default'}/${input.effort ?? 'default'})`;
    case 'mcp__upa__progress':
      return `Progress: ${short(input.text, 80)}`;
    case 'mcp__upa__finish':
      return `Finish: ${short(input.status, 20)}`;
  }
  return `${prettyToolName(name)} ${short(input, 80)}`;
}

export class TranscriptParser {
  private names = new Map<string, string>();
  lastText = '';

  feed(line: string): TranscriptEvent[] {
    let ev: any;
    try {
      ev = JSON.parse(line);
    } catch {
      return [];
    }
    const out: TranscriptEvent[] = [];
    // Subagent chatter isn't the session's own voice.
    if (ev.isSidechain || ev.parent_tool_use_id) return out;
    if (ev.type === 'assistant') {
      for (const c of ev.message?.content ?? []) {
        if (c.type === 'text' && c.text?.trim()) {
          this.lastText = c.text;
          out.push({ kind: 'text', text: c.text });
        } else if (c.type === 'tool_use') {
          this.names.set(c.id, c.name);
          const file = c.input?.file_path ?? c.input?.notebook_path;
          out.push({ kind: 'tool', id: c.id, name: c.name, summary: summarizeTool(c.name, c.input), ...(typeof file === 'string' ? { path: file } : {}) });
        }
      }
    } else if (ev.type === 'user' && Array.isArray(ev.message?.content)) {
      for (const c of ev.message.content) {
        if (c.type !== 'tool_result') continue;
        const text = Array.isArray(c.content) ? c.content.map((x: any) => x.text ?? '').join(' ') : c.content;
        out.push({ kind: 'tool_result', id: c.tool_use_id, name: this.names.get(c.tool_use_id) ?? 'tool', ok: !c.is_error, summary: short(text, 160) });
      }
    }
    return out;
  }
}

/** Reads lines appended to a file since `offset`. */
export class Tail {
  private carry = '';
  file: string | null;
  offset: number;
  constructor(file: string | null, offset: number) {
    this.file = file;
    this.offset = offset;
  }

  /** Where the next whole line begins: to go on from here later. */
  get next() {
    return this.offset - Buffer.byteLength(this.carry);
  }

  async read(): Promise<string[]> {
    if (!this.file) return [];
    const fh = await fs.open(this.file, 'r').catch(() => null);
    if (!fh) return [];
    try {
      const st = await fh.stat();
      if (st.size < this.offset) this.offset = 0;
      if (st.size === this.offset) return [];
      const buf = Buffer.alloc(st.size - this.offset);
      await fh.read(buf, 0, buf.length, this.offset);
      this.offset = st.size;
      const parts = (this.carry + buf.toString('utf8')).split('\n');
      this.carry = parts.pop() ?? '';
      return parts.filter((l) => l.trim());
    } finally {
      await fh.close();
    }
  }
}
