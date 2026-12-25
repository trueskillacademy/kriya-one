import type { ChatMessage } from './bus.ts';

// Compacting the conversation: the master saves what matters to memory and summarises the conversation; the chat
// keeps its last few messages (and pending approval cards); the master continues in a new conversation that starts
// from the summary plus those messages.

export const KEEP = 3;

export const COMPACT_PROMPT = `[upa · housekeeping]
The user asked to compact the conversation. This turn is housekeeping only: don't use the canvas, don't ask for
approvals, don't start workers, don't message the user with say.

1. Save to memory anything from this conversation that's worth keeping and isn't saved yet: facts about the user,
   preferences, decisions, corrections, projects, references (memory/*.md plus the pointer in memory/MEMORY.md).
   Update or remove stale memories. If a task here could recur (and learning skills is on), write or improve its
   skill: skills/<name>/SKILL.md in the home folder (the write-a-skill skill has the format); no secrets in it.
2. Then reply with only a summary of the conversation for your future self, who will continue from it in a fresh
   conversation (with the memory index loaded and the last few messages quoted after the summary). Cover: what the
   user is working on, what was done and decided, open threads, pending approvals (ids and items), workers still
   running (ids), files and canvas items that matter (ids and paths), and anything promised but not done.
   The whole chat is archived as it is and memory_search finds it later, so leave out details you can look up.
   Plain Markdown, at most 400 words. No preamble.`;

/** The messages that stay in the chat: the last KEEP user/assistant messages, plus approval cards still pending. */
export function keptMessages(chat: ChatMessage[], keep = KEEP): ChatMessage[] {
  const talk = chat.filter((m) => (m.role === 'user' || m.role === 'assistant') && !m.meta?.progress);
  const lastIds = new Set(talk.slice(-keep).map((m) => m.id));
  return chat.filter((m) => lastIds.has(m.id) || (m.meta?.kind === 'approval' && (m.meta.approval as { status?: string })?.status === 'pending'));
}

/** What the new conversation starts from: the summary and the kept messages, verbatim. */
export function carryOverText(summary: string, kept: ChatMessage[]): string {
  const quoted = kept
    .map((m) => {
      if (m.meta?.kind === 'approval') {
        const a = m.meta.approval as { id: string; title: string; itemId: string | null; version: number | null };
        return `[pending approval ${a.id}] ${a.title}${a.itemId ? ` (canvas item ${a.itemId} v${a.version})` : ''}`;
      }
      const who = m.role === 'user' ? (m.meta?.kind === 'canvas' ? `you, from the canvas "${m.meta.title}"` : m.meta?.companion ? 'you, to Companion (a helper of its own)' : m.meta?.universe ? 'you, to the apps on the full screen (with workers of their own)' : 'you') : 'assistant';
      const text = m.text.length > 4000 ? m.text.slice(0, 4000) + ' …' : m.text;
      return `[${who} · ${m.ts.slice(11, 16)}]\n${text}`;
    })
    .join('\n\n');
  return `[upa · conversation compacted]
The earlier conversation was compacted to save context. Summary written by you before the compaction:

${summary.trim()}

The most recent messages, verbatim:

${quoted || '(none)'}

[end of the compacted context; the new inbox follows]`;
}
