import { serializeChat, type ChatMessage } from '../ai/messages.ts';
import { baseName } from './desktop.ts';

export interface Doc {
  id: number;
  path: string | null;
  /** Display name for files opened without a real path (browser). */
  fileName: string | null;
  text: string;
  savedText: string;
  untitled: number;
  /** Line ending of the file on disk; the editor itself always uses LF. */
  eol: 'lf' | 'crlf';
  /** The AI conversation that belongs to this script; kept in a .mcchat file like a project file. */
  chat?: ChatState;
}

export interface ChatState {
  messages: ChatMessage[];
  path: string | null;
  /** The serialized messages as they were last saved or opened; the conversation is unsaved when they differ. */
  saved: string;
}

export interface Docs {
  docs: Doc[];
  /** Only scripts have numerical IDs. Null means Welcome or the empty workspace. */
  activeId: number | null;
  welcome: { returnTo: number | null } | null;
  nextId: number;
  nextUntitled: number;
}

export interface OpenedFile {
  path: string | null;
  name?: string | null;
  content: string;
  eol?: 'lf' | 'crlf';
}

export const isDirty = (d: Doc) => d.text !== d.savedText;
export const emptyChat = (): ChatState => ({ messages: [], path: null, saved: serializeChat([]) });
export const chatOf = (d: Doc): ChatState => d.chat ?? emptyChat();
export const isChatDirty = (d: Doc) => !!d.chat && serializeChat(d.chat.messages) !== d.chat.saved;
/** The script or its conversation has unsaved changes. */
export const isUnsaved = (d: Doc) => isDirty(d) || isChatDirty(d);
export const isPristine = (d: Doc) => d.path === null && d.fileName === null && !isDirty(d);
export const docName = (d: Doc) => (d.path ? baseName(d.path) : (d.fileName ?? `Untitled-${d.untitled}.mcsim`));
export const activeDoc = (s: Docs): Doc | undefined => s.docs.find((d) => d.id === s.activeId);

const samePath = (a: string | null, b: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

export const emptyDocs = (): Docs => ({ docs: [], activeId: null, welcome: null, nextId: 1, nextUntitled: 1 });

export function showWelcome(s: Docs): Docs {
  if (s.welcome && s.activeId === null) return s;
  return { ...s, welcome: { returnTo: s.activeId }, activeId: null };
}

export function closeWelcome(s: Docs): Docs {
  if (!s.welcome) return s;
  const back = s.docs.find((d) => d.id === s.welcome?.returnTo);
  return { ...s, welcome: null, activeId: s.activeId ?? back?.id ?? s.docs[0]?.id ?? null };
}

export function initialDocs(text: string): Docs {
  return addDoc(emptyDocs(), text);
}

export function addDoc(s: Docs, text: string, path: string | null = null, fileName: string | null = null, eol: 'lf' | 'crlf' = 'lf'): Docs {
  const doc: Doc = { id: s.nextId, path, fileName, text, savedText: text, untitled: path || fileName ? 0 : s.nextUntitled, eol };
  return { ...s, docs: [...s.docs, doc], activeId: doc.id, nextId: s.nextId + 1, nextUntitled: doc.untitled ? s.nextUntitled + 1 : s.nextUntitled };
}

/** A new untitled tab holding generated text; it counts as unsaved so closing it asks first. */
export function addScriptDoc(s: Docs, text: string): Docs {
  const active = activeDoc(s);
  if (active && isPristine(active)) {
    return { ...s, docs: s.docs.map((d) => (d.id === active.id ? { ...d, text, savedText: '' } : d)) };
  }
  const added = addDoc(s, text);
  return { ...added, docs: added.docs.map((d) => (d.id === added.activeId ? { ...d, savedText: '' } : d)) };
}

/** Opens a file: focuses an existing tab for the same path, replaces an untouched untitled active tab, or adds a tab. */
export function openFile(s: Docs, file: OpenedFile): Docs {
  const existing = s.docs.find((d) => samePath(d.path, file.path));
  if (existing) return { ...s, activeId: existing.id };
  const active = activeDoc(s);
  if (active && isPristine(active)) {
    const docs = s.docs.map((d) =>
      d.id === active.id ? { ...d, path: file.path, fileName: file.name ?? null, text: file.content, savedText: file.content, eol: file.eol ?? 'lf' } : d,
    );
    return { ...s, docs };
  }
  return addDoc(s, file.content, file.path, file.name ?? null, file.eol ?? 'lf');
}

export function closeDoc(s: Docs, id: number): Docs {
  const idx = s.docs.findIndex((d) => d.id === id);
  if (idx < 0) return s;
  const docs = s.docs.filter((d) => d.id !== id);
  if (!docs.length) return { ...s, docs: [], activeId: null };
  const activeId = s.activeId === id ? docs[Math.min(idx, docs.length - 1)].id : s.activeId;
  return { ...s, docs, activeId };
}

export function setText(s: Docs, id: number, text: string): Docs {
  return { ...s, docs: s.docs.map((d) => (d.id === id ? { ...d, text } : d)) };
}

export function markSaved(s: Docs, id: number, path: string | null, text: string): Docs {
  return { ...s, docs: s.docs.map((d) => (d.id === id ? { ...d, path: path ?? d.path, text: d.text, savedText: text } : d)) };
}

export function activate(s: Docs, id: number | null): Docs {
  if (id === null) return showWelcome(s);
  return s.docs.some((d) => d.id === id) ? { ...s, activeId: id } : s;
}

export function cycle(s: Docs, dir: 1 | -1): Docs {
  if (!s.docs.length) return s;
  const ids: (number | null)[] = s.docs.map((d) => d.id);
  if (s.welcome) ids.unshift(null);
  return activate(s, ids[(ids.indexOf(s.activeId) + dir + ids.length) % ids.length]);
}

export function moveDoc(s: Docs, id: number, toIndex: number): Docs {
  const from = s.docs.findIndex((d) => d.id === id);
  if (from < 0) return s;
  const docs = [...s.docs];
  const [d] = docs.splice(from, 1);
  docs.splice(Math.max(0, Math.min(docs.length, toIndex)), 0, d);
  return { ...s, docs };
}

/** The label the window uses when asking about unsaved changes; `chat` when only conversations are unsaved, not scripts. */
export function dirtyLabel(s: Docs): { dirty: boolean; name: string; chat?: true } {
  const dirty = s.docs.filter(isUnsaved);
  const chat = dirty.length && !dirty.some(isDirty) ? { chat: true as const } : {};
  if (dirty.length > 1) return { dirty: true, name: `${dirty.length} documents`, ...chat };
  const shown = dirty[0] ?? activeDoc(s);
  return { dirty: dirty.length === 1, name: shown ? docName(shown) : '', ...chat };
}

/** Replaces the conversation of a tab; path and saved change only when the conversation was just saved or opened. */
export function setChat(s: Docs, id: number, messages: ChatMessage[], saved?: { path: string | null; text: string }): Docs {
  return {
    ...s,
    docs: s.docs.map((d) => {
      if (d.id !== id) return d;
      const cur = chatOf(d);
      return { ...d, chat: { messages, path: saved ? saved.path : cur.path, saved: saved ? saved.text : cur.saved } };
    }),
  };
}

/** One open script as the web version keeps it between visits (conversations are not kept: the web version has no AI). */
export interface DocSnapshot {
  path: string | null;
  fileName: string | null;
  text: string;
  savedText: string;
  eol: 'lf' | 'crlf';
  untitled: number;
}

export interface Snapshot {
  version: 1;
  docs: DocSnapshot[];
  /** Index of the active tab in `docs`; -1 for Welcome or none. */
  active: number;
  /** The open project (its root), to open again on the next visit. */
  project?: string;
}

export function snapshot(s: Docs, project?: string): Snapshot {
  return {
    version: 1,
    ...(project ? { project } : {}),
    docs: s.docs.map((d) => ({ path: d.path, fileName: d.fileName, text: d.text, savedText: d.savedText, eol: d.eol, untitled: d.untitled })),
    active: s.docs.findIndex((d) => d.id === s.activeId),
  };
}

const str = (v: unknown): v is string => typeof v === 'string';
const strOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string';

/** Tabs from a stored snapshot. Anything that is not a well-formed entry is dropped, so a damaged store never breaks the start. */
export function restoreDocs(snap: unknown): Docs {
  const raw = snap && typeof snap === 'object' && (snap as Snapshot).version === 1 && Array.isArray((snap as Snapshot).docs) ? (snap as Snapshot) : null;
  if (!raw) return emptyDocs();
  const kept = raw.docs.filter((d): d is DocSnapshot =>
    !!d && typeof d === 'object' && strOrNull(d.path) && strOrNull(d.fileName) && str(d.text) && str(d.savedText)
    && (d.eol === 'lf' || d.eol === 'crlf') && Number.isInteger(d.untitled) && d.untitled >= 0);
  const docs: Doc[] = kept.map((d, i) => ({ id: i + 1, path: d.path, fileName: d.fileName, text: d.text, savedText: d.savedText, eol: d.eol, untitled: d.path || d.fileName ? 0 : d.untitled || 1 }));
  const active = Number.isInteger(raw.active) && raw.active >= 0 && raw.active < raw.docs.length ? kept.indexOf(raw.docs[raw.active]) : -1;
  return {
    docs,
    activeId: active >= 0 ? docs[active].id : docs[0]?.id ?? null,
    welcome: null,
    nextId: docs.length + 1,
    nextUntitled: Math.max(0, ...docs.map((d) => d.untitled)) + 1,
  };
}
