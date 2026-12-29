import { buildSystemPrompt, contextSection, type PromptContext, type ReplyLanguage } from './prompt.ts';

export interface AiMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface Quote {
  text: string;
  fromLine: number;
  toLine: number;
}

/** One tool call of an ACP agent, as shown in the conversation. */
export interface ToolCard {
  id: string;
  title: string;
  kind: string;
  status: string;
  detail?: string;
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  quotes?: Quote[];
  /** An ACP agent's reasoning for this answer. */
  thought?: string;
  tools?: ToolCard[];
}

/** What a user message looks like to the model: the lines it quoted first, then the question. */
export function userContent(m: ChatMessage): string {
  const q = m.quotes?.length ? `${contextSection({ quotes: m.quotes })}\n\n` : '';
  return `${q}${m.content}`;
}

export interface RequestOptions {
  language: ReplyLanguage;
  /** Sent only when the user allows the whole script to go. */
  script?: string;
  diagnostics?: PromptContext['diagnostics'];
}

/** The messages of one request: the system prompt, the conversation so far and the new question. */
export function buildRequest(history: ChatMessage[], next: ChatMessage, opts: RequestOptions): AiMessage[] {
  const system = buildSystemPrompt(opts.language, { script: opts.script, diagnostics: opts.diagnostics });
  return [{ role: 'system', content: system }, ...[...history.filter((m) => m.role === 'user' || m.content), next].map((m): AiMessage => ({ role: m.role, content: m.role === 'user' ? userContent(m) : m.content }))];
}

export const CHAT_VERSION = 1;

/** The text of a saved conversation (.mcchat). */
export function serializeChat(messages: ChatMessage[]): string {
  return JSON.stringify({ version: CHAT_VERSION, messages }, null, 2) + '\n';
}

/** Reads a saved conversation; throws a readable error when the file is not one. */
export function parseChat(text: string): ChatMessage[] {
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    throw new Error('This is not a conversation file');
  }
  const v = j as { version?: unknown; messages?: unknown };
  if (!v || v.version !== CHAT_VERSION || !Array.isArray(v.messages)) throw new Error('This is not a conversation file of this version');
  return v.messages.map((m: unknown, i: number): ChatMessage => {
    const x = m as Partial<ChatMessage>;
    if (!x || (x.role !== 'user' && x.role !== 'assistant') || typeof x.content !== 'string') throw new Error(`Message ${i + 1} is damaged`);
    const quotes = Array.isArray(x.quotes)
      ? x.quotes.filter((q): q is Quote => !!q && typeof q.text === 'string' && Number.isInteger(q.fromLine) && Number.isInteger(q.toLine))
      : undefined;
    const tools = Array.isArray(x.tools)
      ? x.tools.filter((c): c is ToolCard => !!c && typeof c.id === 'string' && typeof c.title === 'string' && typeof c.status === 'string').map((c) => ({ id: c.id, title: c.title, kind: typeof c.kind === 'string' ? c.kind : 'other', status: c.status, ...(typeof c.detail === 'string' ? { detail: c.detail } : {}) }))
      : undefined;
    return { role: x.role, content: x.content, ...(quotes?.length ? { quotes } : {}), ...(typeof x.thought === 'string' && x.thought ? { thought: x.thought } : {}), ...(tools?.length ? { tools } : {}) };
  });
}