import { contextSection, buildSystemPrompt, type PromptContext, type ReplyLanguage } from '../ai/prompt.ts';
import type { Quote } from '../ai/messages.ts';
import type { Msg } from './client.ts';

/** `file:///C:/folder/name.mcsim` for an absolute path of this computer. */
export function fileUri(path: string): string {
  const p = path.replace(/\\/g, '/');
  return encodeURI(p.startsWith('/') ? `file://${p}` : `file:///${p}`);
}

export interface AcpPromptInput {
  /** The first prompt of a session also carries the rules, since ACP has no system prompt. */
  first: boolean;
  language: ReplyLanguage;
  text: string;
  quotes?: Quote[];
  diagnostics?: PromptContext['diagnostics'];
  /** The script, when it is to be sent with this prompt. */
  script?: string;
  scriptPath: string;
  /** Whether the agent accepts embedded resources; otherwise the script goes in as text. */
  embedded: boolean;
}

/** The content blocks of one prompt turn. */
export function buildAcpPrompt(i: AcpPromptInput): Msg[] {
  const parts = [i.first ? buildSystemPrompt(i.language) : '', contextSection({ quotes: i.quotes, diagnostics: i.diagnostics }), i.text].filter(Boolean);
  const blocks: Msg[] = [{ type: 'text', text: parts.join('\n\n') }];
  if (i.script !== undefined) {
    if (i.embedded) blocks.push({ type: 'resource', resource: { uri: fileUri(i.scriptPath), mimeType: 'text/plain', text: i.script } });
    else blocks.push({ type: 'text', text: `Current script (${i.scriptPath}):\n\`\`\`\n${i.script}\n\`\`\`` });
  }
  return blocks;
}