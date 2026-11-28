/* eslint-disable @typescript-eslint/no-explicit-any */
import type { ToolCard } from '../ai/messages.ts';

export interface PlanEntry {
  content: string;
  status: string;
  priority?: string;
}

/** What an agent has produced so far in one prompt turn. */
export interface Turn {
  text: string;
  thought: string;
  tools: ToolCard[];
  plan: PlanEntry[];
}

export const emptyTurn = (): Turn => ({ text: '', thought: '', tools: [], plan: [] });

const DETAIL_MAX = 600;

function block(c: any): string {
  if (!c) return '';
  if (c.type === 'text') return String(c.text ?? '');
  if (c.type === 'resource_link') return String(c.uri ?? '');
  return `[${c.type ?? 'content'}]`;
}

/** The first text a tool call reports: a text block, or a note for a diff. */
function detailOf(content: any[] | undefined): string | undefined {
  if (!Array.isArray(content)) return undefined;
  for (const c of content) {
    if (c?.type === 'content') {
      const t = block(c.content).trim();
      if (t) return t.length > DETAIL_MAX ? `${t.slice(0, DETAIL_MAX)}...` : t;
    } else if (c?.type === 'diff') return `edit ${String(c.path ?? '')}`;
    else if (c?.type === 'terminal') return 'terminal output';
  }
  return undefined;
}

/** Applies one `session/update` to a turn (without changing the old one). */
export function applyUpdate(turn: Turn, u: any): Turn {
  switch (u?.sessionUpdate) {
    case 'agent_message_chunk':
      return { ...turn, text: turn.text + block(u.content) };
    case 'agent_thought_chunk':
      return { ...turn, thought: turn.thought + block(u.content) };
    case 'tool_call': {
      const card: ToolCard = { id: String(u.toolCallId), title: String(u.title ?? 'Tool call'), kind: String(u.kind ?? 'other'), status: String(u.status ?? 'pending'), ...(detailOf(u.content) ? { detail: detailOf(u.content) } : {}) };
      return { ...turn, tools: [...turn.tools.filter((c) => c.id !== card.id), card] };
    }
    case 'tool_call_update': {
      const id = String(u.toolCallId);
      if (!turn.tools.some((c) => c.id === id)) return turn;
      return {
        ...turn,
        tools: turn.tools.map((c) =>
          c.id !== id ? c : { ...c, ...(typeof u.title === 'string' ? { title: u.title } : {}), ...(typeof u.kind === 'string' ? { kind: u.kind } : {}), ...(typeof u.status === 'string' ? { status: u.status } : {}), ...(detailOf(u.content) ? { detail: detailOf(u.content) } : {}) },
        ),
      };
    }
    case 'plan':
      return { ...turn, plan: Array.isArray(u.entries) ? u.entries.map((e: any) => ({ content: String(e?.content ?? ''), status: String(e?.status ?? 'pending'), ...(e?.priority ? { priority: String(e.priority) } : {}) })) : turn.plan };
    default:
      return turn;
  }
}