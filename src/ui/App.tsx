import { useCallback, useEffect, useRef, useState } from 'react';
import { createHost } from '../plugins/builtin.ts';
import { DocView, type ChatApi, type FileActions, type ViewActions } from './DocView.tsx';
import { baseName, desktop, type DesktopApi } from './desktop.ts';
import { closeAcp } from '../acp/connection.ts';
import {
  activate, activeDoc, addDoc, addScriptDoc, chatOf, closeDoc, closeWelcome, cycle, dirtyLabel, docName, emptyDocs, isChatDirty, isDirty, isUnsaved, markSaved, moveDoc, openFile, setChat, setText, showWelcome,
  type Docs,
} from './docs.ts';
import { parseChat, serializeChat, type ChatMessage } from '../ai/messages.ts';
import { DEFAULT_LAYOUT, loadLayout, saveLayout, type Layout } from './layout.ts';
import { useLang } from './I18n.tsx';
import { loadWelcome, WelcomePreference } from './Settings.tsx';
import { StartPage, EmptyWorkspace } from './StartPage.tsx';
import { useWorkspace } from './project.ts';
import { TabBar } from './TabBar.tsx';

const host = createHost();

const NEW_TEXT = '';

export function App() {
  if (!desktop) return <div style={{ padding: 24 }}>This program only runs inside the desktop app. / 请使用桌面程序打开。</div>;
  return <Workspace d={desktop} />;
}

function Workspace({ d }: { d: DesktopApi }) {
  const [s, setS] = useState<Docs>(emptyDocs);
  const [ready, setReady] = useState(false);
  const [show, setShow] = useState(loadWelcome);
  const [layout, setLayoutState] = useState<Layout>(loadLayout);
  const [, setLang] = useLang();
  const sRef = useRef(s);
  sRef.current = s;
  const viewActions = useRef(new Map<number, ViewActions>());
  const workspace = useWorkspace(d, s, setS);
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
    void d.setState(workspace.hasDraft ? {dirty:true, name:label.dirty ? label.name + ' + mcsim.json' : 'mcsim.json'} : label);
  }, [s, d, workspace.hasDraft]);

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
    if (!doc) return false;
    const chat = chatOf(doc);
    const content = serializeChat(chat.messages);
    const p = chat.path && !as ? await d.saveFile(chat.path, content, 'lf') : await d.chatSaveAs(chat.path ? baseName(chat.path) : `.mcchat`, content);
    if (!p) return false;
    setS((prev) => setChat(prev, id, chatOf(prev.docs.find((x) => x.id === id) ?? doc).messages, { path: p, text: content }));
    return true;
  };

  const openChat = async (id: number) => {
    const f = await d.chatOpen();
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
    if (isUnsaved(doc) && !(await d.confirmDiscard(docName(doc)))) return;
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
      if (layout.panes === 'b') setLayout({ ...layout, panes: 'ab' });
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
        const w = latest.current.workspace;
        if (w.hasDraft && !await w.saveSettings()) return;
        for (const doc of sRef.current.docs.filter(isUnsaved)) {
          if (isDirty(doc) && !(await latest.current.saveDoc(doc.id))) return;
          if (isChatDirty(doc) && !(await latest.current.saveChat(doc.id))) return;
        }
        await d.forceClose();
      }),
    ];
    // Wait for the launch path before displaying Welcome, including on double-click.
    const startup = loadWelcome();
    void d.launchFile().then((f) => {
      setS((prev) => f ? openFile(prev, f) : startup && !prev.docs.length ? showWelcome(prev) : prev);
      setReady(true);
    });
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
      <div className="app">
        <TabBar
          docs={s.docs}
          activeId={s.activeId}
          welcome={!!s.welcome}
          onSelect={(id) => setS((prev) => activate(prev, id))}
          onClose={(id) => void closeTab(id)}
          onNew={() => void actions.new()}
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