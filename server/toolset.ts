// NAT-SHELL1 (0.5.4/0.5.5): a worker's toolset, the tools its model is given (docs/HARNESSES.md "Worker toolset").
//   full       what every harness gives today (the default).
//   shell-web  ("Shell + image + web", legacy alias "shell"): a shell, ONE image-viewing tool when the model sees
//              images (the service's probed `vision`; off for text-only models), web search + fetch where the harness
//              has them, and Kriya's worker essentials (progress / finish / ask_master): nothing else in the model's
//              tool list. File, skill, subagent and other MCP tools are reached through the shell or left out.
//   custom     a list of Kriya's generic tool names (TOOL_NAMES), mapped per harness, plus the essentials.
// Set per engine (Settings → Assistant → Engines: an open-source engine, or Claude Code's own card) and per worker
// (`spawn_worker({…, toolset: "shell-web"})`, `spawn_host_worker` too; legacy `"shell"` resolves to `"shell-web"`),
// stored with the worker, shown on its card. Only harnesses whose CLI takes a tool allow-list honour it (SHELL_SUPPORT);
// the others run with their full tools and say so plainly ("shell toolset not supported"). Pure: no I/O, so every side
// (container, hosts) can use it.
import { withPowerShell } from './claudecode.ts';

export type Toolset = 'full' | 'shell-web' | 'shell' | string[];
/** Canonical internal value for the "Shell + image + web" preset (legacy `"shell"` resolves here). */
export const SHELL_WEB_PRESET = 'shell-web' as const;
export const isShellWebPreset = (v: unknown): v is 'shell-web' | 'shell' => v === 'shell-web' || v === 'shell';
/** Kriya's generic tool names for a custom list (each harness maps them to its own tools). */
export const TOOL_NAMES = ['shell', 'image', 'read', 'edit', 'write', 'search', 'web'] as const;
export type ToolName = (typeof TOOL_NAMES)[number];
/** Kriya's worker essentials: the only upa tools a non-full toolset declares to the model. */
export const ESSENTIALS = ['progress', 'finish', 'ask_master'] as const;

/**
 * NAT-SHELL1 × kriya-tool: the one-paragraph instruction telling a slim-toolset worker how to report
 * (`kriya progress|ask|finish`) and call Kriya's other tools (`kriya-tool list/help/call`) from its shell
 * (re-exported by kriyatool.ts; defined here so toolset.ts stays pure with zero config/I/O imports).
 */
export const SHELL_TOOLSET_SNIPPET =
  'Reach Kriya\'s reporting and other tools from your shell. Report with `kriya progress "<one line>"` at milestones, `kriya ask "<question>"` only when blocked on a decision you can\'t make (it waits for the master\'s answer and prints it), and `kriya finish --status done|blocked|failed --summary "…" --verification "…" [--outputs /abs/a,/abs/b]` exactly once at the end (`--summary-file f` for a long one). Other tools: `kriya-tool list`, then `kriya-tool help <server.tool>` and `kriya-tool call <server.tool> --arg value …` (or `--json \'{…}\'`). Approvals work as for any tool: a tool that needs one says so; ask for it, end your turn, and call it again with the approval_id.';

export const SHELL_TOOLSET_CODE_GRAPH =
  'This repo is in the code graph (gortex): ask it before reading files one by one, e.g. `kriya-tool call code-graph.search_symbols --query X` or `kriya-tool call code-graph.get_callers --symbol X` (`kriya-tool list --server code-graph` for the rest; `kriya-tool help` shows their arguments).';

/** The slim toolset's paragraph for a worker: with the code-graph line only when it has the code graph. */
export const shellToolsetPrompt = (o: { codeGraph?: boolean } = {}) => (o.codeGraph ? `${SHELL_TOOLSET_SNIPPET}\n\n${SHELL_TOOLSET_CODE_GRAPH}` : SHELL_TOOLSET_SNIPPET);

export const KRIYA_TOOL_HINT = SHELL_TOOLSET_SNIPPET;

type Harness = 'claude' | 'local' | 'codex' | 'agy' | 'opencode' | 'pi' | 'qwen';
const LABEL: Record<Harness, string> = { claude: 'Claude Code', local: 'Claude Code', codex: 'Codex', agy: 'Antigravity', opencode: 'OpenCode', pi: 'Pi', qwen: 'Qwen Code' };

/**
 * Which harnesses honour a toolset (checked against the pinned CLIs, 16 Dec 2026):
 *   claude/local  `--tools <list>` (Claude Code 2.1.322 and 2.1.348 `claude --help`).
 *   pi            `--tools <list>` (pi 1.8.0 `pi --help`, docs/cli.md#tool-options) and `defaultTools` in settings.json.
 *   qwen          `tools.core` in settings.json (Qwen Code 0.29.4: the core-tool allow-list; `--core-tools` too).
 *   codex         no allow-list (0.166: built-ins are toggled one by one by feature flags): not supported.
 *   agy           no tool flag or setting (`agy --help` 1.5.x): not supported.
 *   opencode      V2 (2.4.5) has permission rules but no tool allow-list for `run`: not supported.
 */
export const SHELL_SUPPORT: Record<Harness, boolean> = { claude: true, local: true, pi: true, qwen: true, codex: false, agy: false, opencode: false };
export const NOT_SUPPORTED = 'shell toolset not supported';

/** NAT-SHELL2: soft steering for engines that cannot hard-restrict tools (Codex, Antigravity, OpenCode). */
const SHELL_CAPABILITIES = 'read, edit, write, search files';
export const SOFT_SHELL_INSTRUCTION =
  `Shell-first preference (soft): Prefer to work with only shell + reading images + web (reading images only for vision models); reach any other capability (${SHELL_CAPABILITIES}) through the shell; avoid using other built-in tools.`;
export const SOFT_SHELL_BADGE = 'shell-first (soft)';

/** True when a harness cannot hard-restrict tools and therefore offers NAT-SHELL2's opt-in soft steering. */
export function softShellSupported(harness: string | undefined): boolean {
  const h = ((harness as Harness) in LABEL ? harness : 'claude') as Harness;
  return !SHELL_SUPPORT[h];
}

export class ToolsetError extends Error {
  status = 400;
}

/**
 * A toolset as given (spawn_worker, the engine settings, a saved record): 'full' | 'shell-web' (legacy 'shell'
 * migrates to 'shell-web') | a list (an array, or a comma/space separated string of TOOL_NAMES).
 * undefined / null / '' → undefined (not set: the engine's, else full).
 */
export function parseToolset(v: unknown): Toolset | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (v === 'full') return 'full';
  if (v === 'shell-web' || v === 'shell') return 'shell-web';
  const fromArray = Array.isArray(v);
  const list = fromArray ? v.map((x) => String(x).trim().toLowerCase()) : typeof v === 'string' ? v.split(/[\s,]+/).map((x) => x.trim().toLowerCase()) : null;
  if (!list) throw new ToolsetError('toolset is "full", "shell-web" (or "shell") or a list of tools');
  const items = [...new Set(list.filter(Boolean))];
  if (items.length === 1 && items[0] === 'full') return 'full';
  if (items.length === 1 && (items[0] === 'shell-web' || (!fromArray && items[0] === 'shell'))) return 'shell-web';
  const bad = items.filter((x) => !(TOOL_NAMES as readonly string[]).includes(x));
  if (bad.length) throw new ToolsetError(`toolset: unknown tool ${bad.map((b) => `"${b}"`).join(', ')}: the tools are ${TOOL_NAMES.join(', ')} (or "full", "shell-web")`);
  if (!items.length) throw new ToolsetError(`toolset: name at least one of ${TOOL_NAMES.join(', ')} (or "full", "shell-web")`);
  return TOOL_NAMES.filter((t) => items.includes(t));
}

/** A saved toolset read back leniently (a bad one is full, never a throw at start-up). */
export function savedToolset(v: unknown): Toolset | undefined {
  try {
    return parseToolset(v);
  } catch {
    return undefined;
  }
}

export const toolsetText = (t: Toolset | undefined) => (!t || t === 'full' ? 'full' : isShellWebPreset(t) ? 'shell + image + web' : t.join(', '));

/** What a worker runs with, worked out once (stored nowhere: from the toolset, the harness and the model's vision). */
export type Resolved = {
  /** What was asked for. */
  asked: 'full' | 'shell-web' | 'custom';
  /** What the harness runs with: an unsupported harness falls back to full. */
  mode: 'full' | 'shell-web' | 'custom';
  /** The generic tools given (empty for full: the harness's own set). */
  tools: ToolName[];
  vision: boolean;
  /** The harness this was resolved for (used by shellRulesLine for harness-specific web-tool notes). */
  harness?: Harness;
  /** "shell toolset not supported on Codex: it runs with its full tools", when it fell back. */
  note?: string;
  /** NAT-SHELL2: opt-in soft system-instruction steering on unsupported harnesses (tools stay present). */
  shellSoft?: boolean;
};

export const FULL: Resolved = { asked: 'full', mode: 'full', tools: [], vision: false };

export function resolveToolset(t: Toolset | undefined, harness: string | undefined, vision: boolean, opts: { shellSoft?: boolean } = {}): Resolved {
  const h = ((harness as Harness) in LABEL ? harness : 'claude') as Harness;
  const soft = !SHELL_SUPPORT[h] && opts.shellSoft === true ? { shellSoft: true as const } : {};
  if (!t || t === 'full') return { ...FULL, vision, harness: h, ...soft };
  const preset = isShellWebPreset(t);
  const asked = preset ? 'shell-web' : 'custom';
  if (!SHELL_SUPPORT[h]) return { asked, mode: 'full', tools: [], vision, harness: h, note: `${NOT_SUPPORTED} on ${LABEL[h]}: it runs with its full tools`, ...soft };
  // The image tool only for a model that sees images; a text-only model gets none (its bytes would be noise).
  const tools: ToolName[] = preset
    ? ['shell', ...(vision ? (['image'] as ToolName[]) : []), 'web']
    : (t as string[]).filter((x): x is ToolName => (TOOL_NAMES as readonly string[]).includes(x) && (x !== 'image' || vision));
  return { asked, mode: asked, tools, vision, harness: h };
}

/** Not full: the model gets only the essentials of Kriya's tools, and none of the worker's other MCP servers. */
export const slim = (r: Resolved | null | undefined) => !!r && r.mode !== 'full';

// ---------------------------------------------------------------- per harness

/** Claude Code's built-in tool names for the generic ones (Read is the image viewer: it shows image files). */
const CLAUDE: Record<ToolName, string[]> = { shell: ['Bash'], image: ['Read'], read: ['Read'], edit: ['Edit'], write: ['Write'], search: ['Glob', 'Grep'], web: ['WebSearch', 'WebFetch'] };
/** Pi 1.8.0 has no built-in web search/fetch tool (built-ins: read, bash, edit, write, grep, find, ls). */
const PI: Record<ToolName, string[]> = { shell: ['bash'], image: ['read'], read: ['read'], edit: ['edit'], write: ['write'], search: ['grep', 'find', 'ls'], web: [] };
/** Qwen Code 0.29.4 core tool names (`web_fetch` is built-in; `web_search` is allowed when configured). */
const QWEN: Record<ToolName, string[]> = { shell: ['run_shell_command'], image: ['read_file'], read: ['read_file'], edit: ['edit'], write: ['write_file'], search: ['grep_search', 'glob', 'list_directory'], web: ['web_search', 'web_fetch'] };
const names = (m: Record<ToolName, string[]>, r: Resolved) => [...new Set(r.tools.flatMap((t) => m[t]))];

export const claudeToolNames = (r: Resolved) => names(CLAUDE, r);
export const piToolNames = (r: Resolved) => names(PI, r);
export const qwenToolNames = (r: Resolved) => names(QWEN, r);

/** Claude Code's `--tools` value: "Bash,Read,WebSearch,WebFetch" or "Bash,WebSearch,WebFetch" for shell-web. null: full (no flag). */
export const claudeToolsArg = (r: Resolved, windows = false): string | null => (slim(r) ? (windows ? withPowerShell(claudeToolNames(r)) : claudeToolNames(r)).join(',') : null);

/**
 * The environment of a Claude Code worker on a non-full toolset (each checked in Claude Code 2.1.322 and 2.1.348: the
 * names are in the binary, and in the docs' environment-variables page):
 *   CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT=1        the short system prompt and tool descriptions.
 *   CLAUDE_CODE_DISABLE_BUNDLED_SKILLS=1      no bundled skills or workflows in the model's context.
 *   CLAUDE_CODE_DISABLE_EXPLORE_PLAN_AGENTS=1 no Explore / Plan subagents.
 *   CLAUDE_CODE_DISABLE_CLAUDE_MDS=1          no CLAUDE.md auto-discovery (the worker rules come by --append-system-prompt).
 * Not `--bare`: it reads only ANTHROPIC_API_KEY / apiKeyHelper, so a subscription (OAuth) sign-in would stop working.
 */
export const CLAUDE_SLIM_ENV: Readonly<Record<string, string>> = {
  CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT: '1',
  CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: '1',
  CLAUDE_CODE_DISABLE_EXPLORE_PLAN_AGENTS: '1',
  CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
};

/** Claude Code permission rules for the essentials (the upa server lists only those for such a worker anyway). */
export const claudeEssentialAllow = () => ESSENTIALS.map((e) => `mcp__upa__${e}`);

/** Pi's `--tools` entries (the essentials of upa named, which keeps only them of the MCP tools: docs/cli.md#mcp-tools). */
export const piToolsArg = (r: Resolved): string | null => (slim(r) ? [...piToolNames(r), ...ESSENTIALS.map((e) => `mcp__upa__${e}`)].join(',') : null);

// ---------------------------------------------------------------- what the card and the rules say

const SHOWN: Record<ToolName, string> = { shell: 'shell', image: 'image viewer', read: 'file reader', edit: 'file editor', write: 'file writer', search: 'file search', web: 'web' };

/** The card's "Tools the model got": e.g. "shell + image + web: shell (Bash), image viewer (Read), web (WebSearch, WebFetch) + Kriya: progress, finish, ask_master". */
export function toolsShown(r: Resolved, harness: string | undefined): string {
  const h = ((harness as Harness) in LABEL ? harness : 'claude') as Harness;
  if (r.mode === 'full') return r.note ? `full (${r.note})` : `full: ${LABEL[h]}'s own tools and the worker's tools`;
  const per = h === 'pi' ? PI : h === 'qwen' ? QWEN : CLAUDE;
  const list = r.tools.map((t) => `${SHOWN[t]} (${per[t].join(', ') || 'none in this harness'})`).join(', ');
  return `${r.mode === 'shell-web' ? 'shell + image + web' : 'custom'}: ${list} + Kriya: ${ESSENTIALS.join(', ')}${r.mode === 'shell-web' && !r.vision ? ' (no image viewer: the model reads text only)' : ''}`;
}

/** One short paragraph for the worker rules when its toolset is not full, or soft shell-first steering (NAT-SHELL2). */
export function shellRulesLine(r: Resolved | null | undefined, opts: { codeGraph?: boolean } = {}): string {
  if (!slim(r)) return r?.shellSoft ? SOFT_SHELL_INSTRUCTION : '';
  const hasImg = r!.tools.includes('image');
  const noWebHarness = r!.harness === 'pi';
  let base: string;
  if (r!.mode === 'shell-web') {
    const have = noWebHarness
      ? `a shell${hasImg ? ' and one tool that views images' : ''} (Pi has no built-in web tool; use the shell for web)`
      : hasImg
        ? 'a shell, one tool that views images, and web search/fetch'
        : 'a shell and web search/fetch';
    base = `Toolset: shell + image + web. You have ${have} plus Kriya's progress, finish and ask_master; do everything else (${SHELL_CAPABILITIES}) with shell commands.`;
  } else {
    base = `Toolset: ${r!.tools.join(', ')} plus Kriya's progress, finish and ask_master; do the rest with what you have.`;
  }
  const hint = shellToolsetPrompt({ codeGraph: opts.codeGraph });
  return hint ? `${base}\n\n${hint}` : base;
}
