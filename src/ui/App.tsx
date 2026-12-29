import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PluginHost } from '../plugins/host.ts';
import { DocView, type ChatApi, type FileActions, type ViewActions } from './DocView.tsx';
import { baseName, desktop } from './desktop.ts';
import { platform, projectApi, type Platform } from './platform.ts';
import { closeAcp } from '../acp/connection.ts';
import {
  activate, activeDoc, addDoc, addScriptDoc, chatOf, closeDoc, closeWelcome, cycle, dirtyLabel, docName, emptyDocs, isChatDirty, isDirty, isUnsaved, markSaved, moveDoc, openFile, restoreDocs, setChat, setText, showWelcome, snapshot,
  type Docs,
} from './docs.ts';
import { parseChat, serializeChat, type ChatMessage } from '../ai/messages.ts';
import { DEFAULT_LAYOUT, loadLayout, saveLayout, withEditor, type Layout } from './layout.ts';
import { useCompact, useVisibleHeight } from './compact.ts';
import { useLang, useT } from './I18n.tsx';
import { loadWelcome, WelcomePreference } from './Settings.tsx';
import { StartPage, EmptyWorkspace } from './StartPage.tsx';
import { useWorkspace } from './project.ts';
import { TabBar } from './TabBar.tsx';

const NEW_TEXT = '';

export function App({ host }: { host: PluginHost }) {
  if (!platform) return <div style={{ padding: 24 }}>This program only runs inside the desktop app. / 请使用桌面程序打开。</div>;
  return <Workspace d={platform} host={host} />;
}

function Workspace({ d, host }: { d: Platform; host: PluginHost }) {
  const [s, setS] = useState<Docs>(emptyDocs);
  const [ready, setReady] = useState(false);
  /** The project of the last visit until it is open again, so leaving before that does not forget it. */
  const [reopening, setReopening] = useState<string>();
  const [show, setShow] = useState(loadWelcome);
  const [layout, setLayoutState] = useState<Layout>(loadLayout);
  const [, setLang] = useLang();
  const t = useT();
  const compact = useCompact();
  const keyboard = useVisibleHeight(compact);
  const sRef = useRef(s);
  sRef.current = s;
  const viewActions = useRef(new Map<number, ViewActions>());
  const projects = useMemo(() => projectApi(d), [d]);
  const workspace = useWorkspace(projects, s, setS);
  const group = workspace.view;
  const active = activeDoc(s);
  useEffect(() => {
    if (s.welcome && s.activeId === null) viewActions.current.forEach((view) => view.pause());
  }, [s.welcome, s.activeId]);

  const setLayout = useCallback((l: Layout) => {
    setLayoutState(l);
    saveLayout(l);
  }, []);

  useEffect(() => {
    const label = dirtyLabel(s);
    const name = label.chat ? t('ai.chatOf', { name: label.name }) : label.name;
    const doc = activeDoc(s);
    void d.setState(workspace.hasDraft ? {dirty:true, name:label.dirty ? name + ' + mcsim.json' : 'mcsim.json'} : { ...label, name, ...(label.chat ? { title: doc ? docName(doc) : '' } : {}) });
  }, [s, d, workspace.hasDraft, t]);

  // A script opened from the side panel (a project file, a converted structure) should be what a phone shows.
  useEffect(() => {
    if (compact && layout.screen === 'side') setLayout({ ...layout, screen: 'edit' });
  }, [s.activeId]);

  // Nothing is written before the kept tabs were read, or an empty start would replace them.
  useEffect(() => {
    if (ready) d.session?.save(snapshot(s, workspace.root ?? reopening));
  }, [s, ready, d, workspace.root, reopening]);

  const saveDoc = async (id: number, as = false): Promise<boolean> => {
    const doc = sRef.current.docs.find((x) => x.id === id);
    if (!doc) return false;
    if (!as && !(await workspace.checkSave(doc))) return false;
    const p = doc.path && !as ? await d.saveFile(doc.path, doc.text, doc.eol) : await d.saveAsDialog(doc.path ?? docName(doc), doc.text, doc.eol);
    if (!p) return false;
    const saved = doc.text;
    workspace.saved(p, saved);
    if (as && group) void workspace.refresh();
    setS((prev) => markSaved(prev, id, p, saved));
    return true;
  };

  const saveChat = async (id: number, as = false): Promise<boolean> => {
    const doc = sRef.current.docs.find((x) => x.id === id);
    if (!doc || !desktop) return false;
    const chat = chatOf(doc);
    const content = serializeChat(chat.messages);
    const p = chat.path && !as ? await d.saveFile(chat.path, content, 'lf') : await desktop.chatSaveAs(chat.path ? baseName(chat.path) : `.mcchat`, content);
    if (!p) return false;
    setS((prev) => setChat(prev, id, chatOf(prev.docs.find((x) => x.id === id) ?? doc).messages, { path: p, text: content }));
    return true;
  };

  const openChat = async (id: number) => {
    const f = await desktop?.chatOpen();
    if (!f) return;
    try {
      const messages = parseChat(f.content);
      setS((prev) => setChat(prev, id, messages, { path: f.path, text: serializeChat(messages) }));
    } catch (e) {
      await d.choose((e as Error).message, ['OK']);
    }
  };

  const closeTab = async (id: number | null) => {
    if (id === null) return setS(closeWelcome);
    const doc = sRef.current.docs.find((x) => x.id === id);
    if (!doc) return;
    if (isUnsaved(doc) && !(await d.confirmDiscard(isDirty(doc) ? docName(doc) : t('ai.chatOf', { name: docName(doc) })))) return;
    if (group?.members.length === 1 && group.members[0].id === id && workspace.hasDraft) {
      if (!await workspace.canLeave()) return;
      workspace.discard();
    }
    viewActions.current.delete(id);
    closeAcp(id);
    setS((prev) => closeDoc(prev, id));
  };

  const openExternal = async (path: string) => {
    const f = await d.readFile(path);
    if (f && 'folder' in f) return workspace.open('open', f.path);
    if (f) setS((prev) => openFile(prev, f));
  };

  const openFromDialog = async () => {
    const f = await d.openDialog();
    if (f) setS((prev) => openFile(prev, f));
  };

  const activeId = () => sRef.current.activeId;
  const view = (k: keyof ViewActions) => () => {
    const id = activeId();
    if (id !== null) viewActions.current.get(id)?.[k]();
  };
  const actions: Record<string, () => void | Promise<unknown>> = {
    new: () => {
      setLayout({ ...withEditor(layout), screen: 'edit' });
      setS((prev) => addDoc(prev, NEW_TEXT));
    },
    open: openFromDialog,
    newProject: () => workspace.open('new'),
    openProject: () => workspace.open('open'),
    save: () => { const id = activeId(); if (id !== null) return saveDoc(id); },
    saveAs: () => { const id = activeId(); if (id !== null) return saveDoc(id, true); },
    welcome: () => setS(showWelcome),
    closeTab: () => closeTab(activeId()),
    nextTab: () => setS((prev) => cycle(prev, 1)),
    prevTab: () => setS((prev) => cycle(prev, -1)),
    buildProject: () => { if (group && active === group.selected) return group.runBuild(files); },
    run: view('run'),
    tick: view('tick'),
    tick20: view('tick20'),
    debug: view('debug'), debugStep: view('debugStep'), debugStop: view('debugStop'),
    breakpoint: view('breakpoint'),
    reset: view('reset'),
    resetLayout: () => setLayout({ ...DEFAULT_LAYOUT }),
    'lang:zh': () => setLang('zh'),
    'lang:en': () => setLang('en'),
  };
  const latest = useRef({ actions, openExternal, saveDoc, saveChat, workspace });
  latest.current = { actions, openExternal, saveDoc, saveChat, workspace };

  useEffect(() => {
    const offs = [
      d.onMenu((a) => void latest.current.actions[a]?.()),
      d.onOpenRecent((p) => void latest.current.openExternal(p)),
      d.onOpenText((text) => setS((prev) => addScriptDoc(prev, text))),
      d.onOpenExternal((p) => void latest.current.openExternal(p)),
      d.onSaveAndClose(async () => {
        const saveAll = async () => {
          const w = latest.current.workspace;
          if (w.hasDraft && !await w.saveSettings()) return false;
          for (const doc of sRef.current.docs.filter(isUnsaved)) {
            if (isDirty(doc) && !(await latest.current.saveDoc(doc.id))) return false;
            if (isChatDirty(doc) && !(await latest.current.saveChat(doc.id))) return false;
          }
          return true;
        };
        let saved = false;
        try {
          saved = await saveAll();
        } finally {
          if (!saved) void desktop?.cancelClose(); // an update may be waiting for the answer
        }
        if (saved) await d.forceClose();
      }),
    ];
    // Wait for the launch path (and, in the browser, the tabs kept from the last visit) before displaying Welcome.
    const startup = loadWelcome();
    void (async () => {
      const kept = await d.session?.load().catch(() => null);
      const f = await d.launchFile();
      setS((prev) => {
        const base = kept?.docs.length && !prev.docs.length ? restoreDocs(kept) : prev;
        if (f) return openFile(base, f);
        if (base !== prev) return base;
        return startup && !prev.docs.length ? showWelcome(prev) : prev;
      });
      setReady(true);
      if (typeof kept?.project === 'string' && kept.docs.length) {
        setReopening(kept.project);
        await latest.current.workspace.open('open', kept.project, true);
        setReopening(undefined);
      }
    })();
    return () => offs.forEach((off) => off());
  }, [d]);

  const files: FileActions = {
    newDoc: () => void actions.new(),
    newDocWithText: (text) => setS((prev) => addScriptDoc(prev, text)),
    open: () => void actions.open(),
    save: () => void actions.save(),
    saveAs: () => void actions.saveAs(),
    exportText: (name, content) => void d.exportText(name, content),
    openPath: openExternal,
    project: (kind) => void workspace.open(kind),
    saveAll: async () => {
      for (const doc of group?.members ?? []) if (isDirty(doc) && !(await saveDoc(doc.id))) return false;
      return true;
    },
  };

  const chatApiFor = (doc: (typeof s.docs)[number]): ChatApi => ({
    chat: chatOf(doc),
    set: (messages: ChatMessage[]) => setS((prev) => setChat(prev, doc.id, messages)),
    save: () => saveChat(doc.id),
    saveAs: () => saveChat(doc.id, true),
    open: () => openChat(doc.id),
  });

  const register = useCallback((id: number, a: ViewActions) => {
    viewActions.current.set(id, a);
  }, []);

  return (
    <WelcomePreference.Provider value={{ show, set: setShow }}>
      <div className={`app${compact ? ' compact' : ''}${keyboard ? ' keyboard' : ''}`}>
        <TabBar
          docs={s.docs}
          activeId={s.activeId}
          welcome={!!s.welcome}
          onSelect={(id) => setS((prev) => activate(prev, id))}
          onClose={(id) => void closeTab(id)}
          onNew={() => void actions.new()}
          onHome={d.caps.nativeShortcuts ? undefined : () => setS(showWelcome)}
          onMove={(id, to) => setS((prev) => moveDoc(prev, id, to))}
        />
        {ready && !active && (s.welcome
          ? <StartPage files={files} resetLayout={() => setLayout({ ...DEFAULT_LAYOUT })} />
          : <EmptyWorkspace files={files} welcome={() => setS(showWelcome)} />)}
        {s.docs.filter((doc) => !group || !group.members.includes(doc) || doc === group.selected).map((doc) => (
          <DocView
            key={group?.selected === doc ? 'project:' + group.folder.root : doc.id}
            group={group?.selected === doc ? group : undefined}
            docs={s.docs}
            doc={doc}
            active={doc.id === active?.id}
            host={host}
            compact={compact}
            layout={layout}
            setLayout={setLayout}
            setText={(text, id = doc.id) => setS((prev) => setText(prev, id, text))}
            files={files}
            chatApi={chatApiFor(doc)}
            register={register}
            resetLayout={() => setLayout({ ...DEFAULT_LAYOUT })}
          />
        ))}
      </div>
    </WelcomePreference.Provider>
  );
}