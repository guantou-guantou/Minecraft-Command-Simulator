import { DebugContext, useDebugger } from './Debugger.tsx';
import { BreakpointContext, useBreakpoints } from './Breakpoints.tsx';
import { ImportTransfer } from './importTransfer.ts';
import type { ImportArtifact } from '../project/preview.ts';
import { Icon } from './Icon.tsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLang, useT } from './I18n.tsx';
import { lintProgram } from '../engine/lint.ts';
import type { TestResult } from '../engine/testrun.ts';
import { mergeDiagnostics } from '../language/diagnostics.ts';
import { useCommandLint } from './useCommandLint.ts';
import { AiPane, type AiHost, type ChatApi } from './AiPane.tsx';
import { sceneFrom } from '../language/complete.ts';
import { Simulation } from '../engine/simulation.ts';
import { logicalLines } from '../language/lines.ts';
import type { PluginContext, PluginHost } from '../plugins/host.ts';
import { EditorView } from '@codemirror/view';
import { type EditorHandle } from './CodeEditor.tsx';
import { docName, type Doc } from './docs.ts';
import { type Selection } from './Inspector.tsx';
import { DEFAULT_LAYOUT, compactLayout, fromCompact, MIN, MIN_PANE, SPLITTER, maxBottom, maxInspector, maxSide, fitsBoth, paneState, pickPanes, withEditor, type Layout } from './layout.ts';
import { Splitter } from './Splitter.tsx';
import { ActivityBar, type Cat } from './docview/ActivityBar.tsx';
import { ProjectDialog } from './docview/ProjectBuild.tsx';
import { BottomPanel } from './docview/BottomPanel.tsx';
import { PaneToggle } from './docview/PaneToggle.tsx';
import { EditorPane } from './docview/EditorPane.tsx';
import { InspectorPane } from './docview/InspectorPane.tsx';
import { Inspector } from './Inspector.tsx';
import { SidePanel } from './docview/SidePanel.tsx';
import { SimToolbar } from './docview/SimToolbar.tsx';
import { openSearchPanel } from '@codemirror/search';
import { hasInclude } from '../project/project.ts';
import { useLooseProject } from './project.ts';
import { baseName } from './desktop.ts';
import { platform, projectApi } from './platform.ts';
import { KeyRow } from './docview/KeyRow.tsx';
import { MobileNav } from './docview/MobileNav.tsx';
import { useSimulation } from './docview/useSimulation.ts';

export interface ViewActions {
  pause(): void;
  run(): void;
  tick(): void;
  tick20(): void;
  debug(): void;
  debugStep(): void;
  debugStop(): void;
  breakpoint(): void;
  reset(): void;
}

export type { ChatApi };

export interface FileActions {
  newDoc(): void;
  /** Opens generated text in a new, unsaved tab. */
  newDocWithText(text: string): void;
  open(): void;
  save(): void;
  saveAs(): void;
  exportText(name: string, content: string): void;
  /** Opens a file by its path (the recent list). */
  project(kind: 'open' | 'new'): void;
  saveAll(): Promise<boolean>;
  openPath(path: string): Promise<void>;
}

interface Props {
  group?: import('./project.ts').ProjectView;
  docs: Doc[];
  doc: Doc;
  active: boolean;
  host: PluginHost;
  /** Phone layout: one screen at a time. */
  compact: boolean;
  layout: Layout;
  setLayout: (l: Layout) => void;
  setText: (text: string, id?: number) => void;
  files: FileActions;
  chatApi: ChatApi;
  register: (id: number, actions: ViewActions) => void;
  resetLayout: () => void;
}

export function DocView({ group, docs, doc, active, host, compact, layout: stored, setLayout: store, setText, files, chatApi, register, resetLayout }: Props) {
  const t = useT();
  // On a phone the code below works with a layout where only the screen in front is open, and its changes pick the screen.
  const layout = compact ? compactLayout(stored) : stored;
  const setLayout = compact ? (l: Layout) => store(fromCompact(stored, l)) : store;
  const text = doc.text;
  const [uncheckedTests, setUncheckedTests] = useState<Set<string>>(new Set());
  const [testRun, setTestRun] = useState<{ results: Record<string, TestResult>; text: string }>({ results: {}, text: '' });
  const [curLine, setCurLine] = useState(0);
  const [sel, setSel] = useState<Selection>(null);
  const [pending,setPending] = useState<ImportArtifact>();
  const [cat, setCat] = useState<Cat>(group ? 'project' : 'script');
  const editors = useRef(new Map<number, {current: EditorHandle | null}>());
  const refFor = (id: number) => {
    if (!editors.current.has(id)) editors.current.set(id, { current: null });
    return editors.current.get(id)!;
  };
  const editor = refFor(doc.id);
  useEffect(() => {
    for (const id of editors.current.keys()) if (!docs.some((d) => d.id === id)) editors.current.delete(id);
  }, [docs]);
  const [lang] = useLang();
  const cursor = useRef<HTMLSpanElement>(null);
  function showCursor(line: number, column: number) {
    if (cursor.current) cursor.current.textContent = lang==='zh' ? `行 ${line}，列 ${column}` : `Ln ${line}, Col ${column}`;
  }
  useEffect(() => {
    const state = editor.current?.view?.state;
    if (state) {
      const pos = state.selection.main.head;
      const line = state.doc.lineAt(pos);
      showCursor(line.number, pos - line.from + 1);
    }
  }, [doc.id, lang, active]);
  const zh = lang === 'zh';
  const benchRef = useRef<HTMLDivElement>(null);
  const docRef = useRef<HTMLDivElement>(null);
  const sideRef = useRef<HTMLDivElement>(null);
  const inspectorRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const [benchWidth, setBenchWidth] = useState(1200);
  const centerRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<HTMLDivElement>(null);
  const [centerWidth, setCenterWidth] = useState(900);
  const [instant, setInstant] = useState(false);
  const instantTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [bottomRequest, setBottomRequest] = useState<{tab:'build'|'problems'}>();
  function showBottom(tab:'build'|'problems') {
    setBottomRequest({tab});
    if (!layout.bottomOpen) setLayout({...layout,bottomOpen:true});
  }
  const runId = group?.history.head?.id;
  useEffect(() => {
    if (runId && active && !group?.history.head?.result) showBottom('build');
  }, [runId]);
  const [selSeq, setSelSeq] = useState(0);

  useEffect(() => {
    const el = benchRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      setBenchWidth(el.getBoundingClientRect().width || 1200);
      setCenterWidth(centerRef.current?.getBoundingClientRect().width || 900);
    });
    ro.observe(el);
    if (centerRef.current) ro.observe(centerRef.current);
    return () => ro.disconnect();
  }, []);

  const panelState = useRef(new Map<string, unknown>());
  const loose = useLooseProject(projectApi(platform!), doc, !group, docs);
  const project = group?.project ?? loose.project;
  const name = group?.file ?? (doc.path ? baseName(doc.path) : '');
  const needsPath = !group && hasInclude(text);
  const s = useSimulation(text, host, active, project, !!group?.warning || !!group?.conflict || (needsPath && (!doc.path || loose.pending)));
  const code = project?.version ?? text;
  useEffect(() => {
    if (active) editor.current?.view?.focus();
  }, []);
  const { program, sim, library, refresh, act } = s;
  const commandLint = useCommandLint(project ? '' : text);
  const diagnostics = useMemo(() => project?.diagnostics ?? mergeDiagnostics(program.diagnostics, lintProgram(program), commandLint), [program, project, commandLint]);
  const local = project ? project.diagnostics.filter((d) => d.source.file === name)
    .map((d) => ({ line: d.source.logical, message: d.message, span: d.source })) : diagnostics;
  const spans = local.flatMap((d) => d.span ? [d.span] : []);
  const scene = useMemo(() => sceneFrom(project?.text ?? text, program, [...library.current.keys(), ...sim.world.structures.keys()]), [text, project, program, sim, s.rev]);
  const errLines = new Set(local.map((d) => d.line));

  useEffect(() => {
    if (!sel) return;
    setSelSeq((n) => n + 1);
    // On a phone a tap in the view stays there: the view shows what was tapped.
    if (benchWidth < 1120 && !layout.bottomOpen && !(compact && stored.screen === 'view')) setLayout({ ...layout, bottomOpen: true });
  }, [sel]);
  const jumpNow = (line: number, span?: { from: number; to: number }) => {
    const view = editor.current?.view;
    if (!view || line < 1) return;
    if (span && span.to <= view.state.doc.length) {
      view.dispatch({ selection: { anchor: span.from, head: span.to }, effects: EditorView.scrollIntoView(span.from, { y: 'center' }) });
      view.focus();
      setCurLine(line);
      return;
    }
    const logical = logicalLines(text).find((l) => l.line === line);
    if (!logical) return;
    const doc = view.state.doc;
    const start = doc.line(logical.physical + 1).from;
    const end = doc.line(Math.min(doc.lines, logical.physical + logical.count)).to;
    view.dispatch({ selection: { anchor: start, head: end }, effects: EditorView.scrollIntoView(start, { y: 'start', yMargin: 60 }) });
    view.focus();
    setCurLine(line);
  };
  /** Jumping to the source needs the editor in view: from the scene-only layout (or the scene tab) it is brought back first. */
  const jump = (line: number, span?: { from: number; to: number }) => {
    if (project) {
      const target = project.locate(line, span);
      if (!target || target.file === 'mcsim.json') return;
      if (!ps.editor) setLayout(withEditor(layout));
      if (group) return group.visit(target.file, target);
      if (target.file !== name && doc.path) {
        void projectApi(platform!).dependency(doc.path, target.file).then((f) => files.openPath(f.path));
        return;
      }
      return jumpNow(target.logical, target);
    }
    if (ps.editor) return jumpNow(line, span);
    setLayout(withEditor(layout));
    setTimeout(() => jumpNow(line, span), 340);
  };

  const bp=useBreakpoints(doc,group,program,project,jump);
  // Revealing a paused instruction must not persistently change a view-only layout.
  const [reveal,setReveal]=useState(false);
  const shown = paneState(reveal && s.debugging ? withEditor(layout) : layout, centerWidth);
  const ps = compact ? { ...shown, editor: stored.screen === 'edit', scene: stored.screen === 'view' } : shown;
  useEffect(()=>{if(!s.debugging)setReveal(false);},[s.debugging]);
  const debug=useDebugger(s,bp,active,s.invalid||!!diagnostics.length,text,name,line=>{
    if(s.debugging && !ps.editor && !compact){
      setReveal(true);
      const target=project?.locate(line);
      if(group && target) group.visit(target.file,target);
      else if(!target || target.file===name) setTimeout(()=>jumpNow(target?.logical??line,target),340);
      else jump(line);
    } else jump(line);
  },line=>{
    if(line && ps.editor) jump(line);
    if(benchWidth<1120 && !compact){
      setSelSeq(n=>n+1);
      if(!layout.bottomOpen) setLayout({...layout,bottomOpen:true});
    }
  },key=>{
    setSel({kind:'block',key});
    if(benchWidth>=1120 && !compact && !layout.inspectorOpen) setLayout({...layout,inspectorOpen:true});
  });
  register(doc.id, {
    debug:()=>debug.start('continue'),
    debugStep:()=>{if(!debug.driver || (!debug.stale && debug.driver.reason!=='end'))debug.start('next');},
    debugStop:()=>{if(debug.driver) debug.stop();},
    breakpoint:()=>{
      const view=editor.current?.view;
      if (view) bp.toggle(view.state.doc.lineAt(view.state.selection.main.head).number);
    },
    pause: () => {s.setPlaying(false);debug.pause();},
    run: s.run,
    tick: s.debugging ? ()=>{if(!debug.stale && debug.driver?.reason!=='end')debug.start('tick');} : act(() => sim.advance(1)),
    tick20: act(() => sim.advance(20)),
    reset: debug.reset,
  });

  const size = (el: HTMLElement | null, axis: 'width' | 'height') => el?.getBoundingClientRect()[axis] ?? 0;
  const benchW = () => size(benchRef.current, 'width') || 1200;
  const nudge = () => {
    setInstant(true);
    if (instantTimer.current) clearTimeout(instantTimer.current);
    instantTimer.current = setTimeout(() => setInstant(false), 160);
  };
  const [sceneMounted, setSceneMounted] = useState(ps.scene);
  const [editorVisible, setEditorVisible] = useState(ps.editor);
  useEffect(() => {
    if (ps.scene) {
      setSceneMounted(true);
      return;
    }
    const id = setTimeout(() => setSceneMounted(false), 320);
    return () => clearTimeout(id);
  }, [ps.scene]);
  useEffect(() => {
    if (ps.editor) {
      setEditorVisible(true);
      return;
    }
    const id = setTimeout(() => setEditorVisible(false), 320);
    return () => clearTimeout(id);
  }, [ps.editor]);
  const request = group?.request;
  const handled = useRef<typeof request>(undefined);
  useEffect(() => {
    if (!request || request.file !== name || handled.current === request) return;
    if (!ps.editor) {
      setLayout(withEditor(layout));
      return;
    }
    const id = requestAnimationFrame(() => {
      jumpNow(request.logical ?? 1, request);
      handled.current = request;
    });
    return () => cancelAnimationFrame(id);
  }, [request, name, ps.editor]);
  useEffect(() => { setCurLine(0); }, [doc.id]);
  const viewPanel = host.panels.find((p) => p.category === 'center');
  const testsFailed = program.tests.filter((x) => testRun.results[x.name] && !testRun.results[x.name].passed).length;
  const testsRan = program.tests.filter((x) => testRun.results[x.name]).length;
  const narrow = benchWidth < 1120 || compact;
  const inspectorShown = layout.inspectorOpen && !narrow;
  const pick = (c: Cat) => {
    if (compact) setCat(c);
    else if (layout.sideOpen && cat === c) setLayout({ ...layout, sideOpen: false });
    else {
      setCat(c);
      if (!layout.sideOpen) setLayout({ ...layout, sideOpen: true });
    }
  };
  const aiHost: AiHost = {
    scriptText: text,
    selection: () => {
      const v = editor.current?.view;
      const s = v?.state.selection.main;
      if (!v || !s || s.empty) return null;
      const a = v.state.doc.lineAt(s.from);
      const b = v.state.doc.lineAt(s.to);
      return { text: v.state.sliceDoc(s.from, s.to), fromLine: a.number, toLine: s.to === b.from && b.number > a.number ? b.number - 1 : b.number };
    },
    range: () => {
      const s = editor.current?.view?.state.selection.main;
      return { from: s?.from ?? text.length, to: s?.to ?? text.length };
    },
    replace: (from, to, insert) => {
      const v = editor.current?.view;
      if (!v) return;
      v.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, scrollIntoView: true });
      v.focus();
    },
    diagnostics: local.slice(0, 50).map((d) => ({ line: d.line, message: d.message })),
    goto: (line) => {
      const v = editor.current?.view;
      if (!v || line < 1 || line > v.state.doc.lines) return;
      const l = v.state.doc.line(line);
      v.dispatch({ selection: { anchor: l.from, head: l.to }, effects: EditorView.scrollIntoView(l.from, { y: 'center' }) });
      v.focus();
    },
  };

  const runtimeJump = s.stale ? () => {} : jump;
  const ctx: PluginContext = { sim, refresh, program: s.running?.program ?? program, scriptText: s.running?.text ?? text,
    sourceVersion: code, testsBlocked: s.invalid, worldStale: s.stale, sourceLabel: s.running?.label, testRun: { ...testRun, set: (results, at) => setTestRun({ results, text: at }) }, jump: runtimeJump, testSelection: { unchecked: uncheckedTests, set: setUncheckedTests }, openAsNewDocument: files.newDocWithText, panelState: panelState.current, newSim: () => { const ns = new Simulation(program); ns.library = library.current; host.apply(ns); return ns; }, insertText: (x) => setText(`${text.replace(/\s*$/, '')}\n${x}\n`) };

  return (
    <DebugContext.Provider value={debug}>
    <BreakpointContext.Provider value={bp}>
    <ImportTransfer.Provider value={{pending,finish:()=>setPending(undefined),send:artifact=>{
      setPending(artifact);
      setCat('deliver');
      if (!layout.sideOpen) setLayout({...layout,sideOpen:true});
    }}}>
    <div className="docview" ref={docRef} style={{ display: active ? 'flex' : 'none' }}>
      {(s.stale || (needsPath && !doc.path) || group?.warning || group?.conflict) && (
        <div className="projectnotice">
          {group?.warning || (group?.conflict
            ? <>{docName(group.conflict)} · {zh ? '磁盘上的文件已更改，已保留本地编辑' : 'File changed on disk. Your edits are preserved.'}
              <button onClick={() => group.visit(group.folder.files.find((f) => f.path === group.conflict?.path)!.name)}>{zh ? '查看本地编辑' : 'Show edits'}</button>
              <button onClick={group.compare}>{zh?'比较':'Compare'}</button>
              <button onClick={group.reload}>{zh ? '重新加载' : 'Reload'}</button></>
            : s.debugging && s.stale ? (zh?'已暂停，按 F8 从新源码重新调试。':'Paused. Press F8 to restart from the updated source.')
            : needsPath && !doc.path ? (zh ? '使用 include 前请先保存脚本' : 'Save the script before using include')
            : (zh ? '源码已更新，当前世界来自上次运行。重新运行或重置以应用更改。' : 'Source changed. Run or reset to rebuild the world.'))}
        </div>
      )}
      {active && group?.overlay && <ProjectDialog key={group.overlay.settings?'settings':group.overlay.title} g={group}/>}
      <SimToolbar
        compact={compact}
        files={files}
        find={() => {
          setLayout(withEditor(layout));
          setTimeout(() => { const v = editor.current?.view; if (v) openSearchPanel(v); }, 60);
        }}
        s={s}
        jump={jump}
        inspectorOpen={layout.inspectorOpen}
        toggleInspector={() => setLayout({ ...layout, inspectorOpen: !layout.inspectorOpen })}
        bottomOpen={layout.bottomOpen}
        alert={diagnostics.length > 0 || testsFailed > 0}
        toggleBottom={() => setLayout({ ...layout, bottomOpen: !layout.bottomOpen })}
        resetLayout={resetLayout}
      />

      <div className="workbench" ref={benchRef} data-screen={compact ? stored.screen : undefined}>
        <ActivityBar project={!!group} ai={!!platform?.caps.ai} cat={cat} open={layout.sideOpen} onSelect={pick} />
        <SidePanel group={group && compact ? { ...group, visit: (n, r) => { group.visit(n, r); setLayout(withEditor(layout)); } } : group} text={text}
          cat={cat}
          hidden={!layout.sideOpen}
          width={compact ? '100%' : layout.side}
          host={host}
          s={s}
          program={program}
          sim={sim}
          sel={sel}
          setSel={setSel}
          ctx={ctx}
          files={files}
          jump={jump}
          ai={<AiPane key={doc.id} host={aiHost} chatApi={chatApi} docId={doc.id} docName={docName(doc)} />}
          resetLayout={resetLayout}
          panelRef={sideRef}
        />
        {layout.sideOpen && !compact && (
          <Splitter
            dir="col"
            value={layout.side}
            min={MIN.side}
            measure={() => size(sideRef.current, 'width')}
            max={() => maxSide(benchW(), layout)}
            onChange={(side) => setLayout({ ...layout, side })}
            onReset={() => setLayout({ ...layout, side: DEFAULT_LAYOUT.side })}
          />
        )}

        <div className="centercol" ref={centerRef}>
          <div className="centerbar">
            {bp.notice&&<span className="bpNotice" role="status">{bp.notice}</span>}
            {!compact && <PaneToggle value={ps.panes} both={fitsBoth(centerWidth)} onChange={(to) => {setReveal(false);setLayout(pickPanes(layout, to, fitsBoth(centerWidth)));}} />}
          </div>
          <div className={`stage${instant ? ' instant' : ''}`}>
            <div className="editorarea" style={{ display: (compact ? ps.editor : editorVisible) ? 'flex' : 'none', flex: compact ? '1 1 0' : `${1 - ps.share} 1 0` }}>
              {(group?.members ?? [doc]).map((file) => (
                <div key={file.id} style={{ display: file === doc ? 'contents' : 'none' }}>
                  <EditorPane bp={file===doc?{...bp,execution:debug.local}:undefined} onCursor={file === doc ? showCursor : undefined} text={file.text} setText={(value) => setText(value, file.id)} errLines={file === doc ? errLines : new Set()}
                    spans={file === doc ? spans : []} scene={scene} curLine={file === doc ? curLine : 0} editor={refFor(file.id)}
                    navigation={file === doc && group ? { file: group.file, paths: group.folder.files.map((f) => f.name).filter(p=>!group.folder.config.tests?.includes(p) && !p.startsWith(group.out+'/')), definition: group.definition } : undefined} />
                </div>
              ))}
            </div>
            {ps.editor && ps.scene && !compact && (
              <Splitter
                dir="col"
                invert
                value={size(sceneRef.current, 'width') || ps.share * (centerWidth - SPLITTER)}
                min={MIN_PANE}
                measure={() => size(sceneRef.current, 'width')}
                max={() => size(centerRef.current, 'width') - SPLITTER - MIN_PANE}
                onChange={(px) => { nudge(); setLayout({ ...layout, share: Math.min(0.9, Math.max(0.1, px / Math.max(1, size(centerRef.current, 'width') - SPLITTER))) }); }}
                onReset={() => setLayout({ ...layout, share: 0.5 })}
              />
            )}
            {(compact ? ps.scene : sceneMounted) && (
              <div className="sceneslot" ref={sceneRef} style={{ flex: compact ? '1 1 0' : `${ps.share} 1 0` }}>
                {viewPanel?.render(ctx)}
              </div>
            )}
          </div>
          {compact && ps.editor && <KeyRow view={() => editor.current?.view} />}
          {layout.bottomOpen && !compact && (
            <Splitter
              dir="row"
              invert
              value={layout.bottom}
              min={MIN.bottom}
              measure={() => size(bottomRef.current, 'height')}
              max={() => maxBottom(size(docRef.current, 'height'))}
              onChange={(bottom) => setLayout({ ...layout, bottom })}
              onReset={() => setLayout({ ...layout, bottom: DEFAULT_LAYOUT.bottom })}
            />
          )}
          <BottomPanel request={bottomRequest} rebuild={()=>void group?.runBuild(files)} group={group} inspector={narrow ? <div className="scroll" style={{ padding: 8 }}><Inspector label={s.running?.label} stale={s.stale} sim={sim} sel={sel} program={s.running?.program ?? program} jump={runtimeJump} /></div> : null} focusInspector={selSeq} s={s} host={host} ctx={ctx} diagnostics={diagnostics} testsFailed={testsFailed} testsRan={testsRan} testsStale={testsRan > 0 && testRun.text !== code} jump={jump} hidden={!layout.bottomOpen} height={compact ? undefined : layout.bottom} panelRef={bottomRef} />
        </div>

        {inspectorShown && (
          <>
            <Splitter
              dir="col"
              invert
              value={layout.inspector}
              min={MIN.inspector}
              measure={() => size(inspectorRef.current, 'width')}
              max={() => maxInspector(benchW(), layout)}
              onChange={(inspector) => setLayout({ ...layout, inspector })}
              onReset={() => setLayout({ ...layout, inspector: DEFAULT_LAYOUT.inspector })}
            />
            <div ref={inspectorRef} className="inspectorwrap"><InspectorPane label={s.running?.label} stale={s.stale} sim={sim} sel={sel} width={layout.inspector} program={s.running?.program ?? program} jump={runtimeJump} /></div>
          </>
        )}
      </div>
      {compact && <MobileNav screen={stored.screen} alert={diagnostics.length > 0 || testsFailed > 0} onPick={(screen) => store({ ...stored, screen })} />}
      <footer className="workstatus">
        {group && <span title={group.folder.root} className="statusproject">{group.folder.config.name ?? group.folder.config.entry}</span>}
        <button onClick={()=>showBottom('problems')} title={t('bottom.problems')}><Icon name="error" size={13}/>{diagnostics.length}</button>
        {group && <button onClick={()=>showBottom('build')} title={zh?'打开构建输出':'Show build output'}
          className={group.building?'':group.build && !group.build.ok && !group.build.cancelled?'buildfail':group.staleBuild?'buildwarn':''}>
          <Icon name="deliver" size={13}/>
          {group.building ? (zh?'正在构建…':'Building…') : group.build?.cancelled ? (zh?'已取消':'Cancelled')
            : group.build && !group.build.ok ? (zh?'构建失败':'Build failed')
            : group.staleBuild ? (zh?'产物可能已过期':'Outputs may be stale')
            : group.folder.receipt ? (zh?'已构建':'Built') : (zh?'未构建':'Not built')}
          {!!group.build?.warnings.length && <><Icon name="warning" size={13}/>{group.build.warnings.length}</>}
        </button>}
        <span className="statusworld">{s.stale && (zh?'世界待重置 · ':'Reset needed · ')}{zh?`第 ${sim.tick} 刻`:`Tick ${sim.tick}`} · {s.tps} TPS</span>
        <span ref={cursor}/>
      </footer>
    </div>
    </ImportTransfer.Provider>
    </BreakpointContext.Provider>
    </DebugContext.Provider>
  );
}
