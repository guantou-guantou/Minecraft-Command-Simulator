import { useEffect, useMemo, useRef, useState } from 'react';
import { useT } from './I18n.tsx';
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
import { DEFAULT_LAYOUT, MIN, MIN_PANE, SPLITTER, maxBottom, maxInspector, maxSide, paneState, type Layout } from './layout.ts';
import { Splitter } from './Splitter.tsx';
import { ActivityBar, type Cat } from './docview/ActivityBar.tsx';
import { BottomPanel } from './docview/BottomPanel.tsx';
import { ViewSlider } from './docview/ViewSlider.tsx';
import { EditorPane } from './docview/EditorPane.tsx';
import { InspectorPane } from './docview/InspectorPane.tsx';
import { Inspector } from './Inspector.tsx';
import { SidePanel } from './docview/SidePanel.tsx';
import { SimToolbar } from './docview/SimToolbar.tsx';
import { StartPage } from './docview/StartPage.tsx';
import { useSimulation } from './docview/useSimulation.ts';

export interface ViewActions {
  run(): void;
  tick(): void;
  tick20(): void;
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
  openPath(path: string): void;
}

interface Props {
  doc: Doc;
  active: boolean;
  host: PluginHost;
  layout: Layout;
  setLayout: (l: Layout) => void;
  setText: (text: string) => void;
  files: FileActions;
  chatApi: ChatApi;
  register: (id: number, actions: ViewActions) => void;
  resetLayout: () => void;
}

export function DocView({ doc, active, host, layout, setLayout, setText, files, chatApi, register, resetLayout }: Props) {
  const t = useT();
  const text = doc.text;
  const [uncheckedTests, setUncheckedTests] = useState<Set<string>>(new Set());
  const [testRun, setTestRun] = useState<{ results: Record<string, TestResult>; text: string }>({ results: {}, text: '' });
  const [curLine, setCurLine] = useState(0);
  const [sel, setSel] = useState<Selection>(null);
  const [cat, setCat] = useState<Cat>('script');
  const editor = useRef<EditorHandle | null>(null);
  const benchRef = useRef<HTMLDivElement>(null);
  const docRef = useRef<HTMLDivElement>(null);
  const sideRef = useRef<HTMLDivElement>(null);
  const inspectorRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const [benchWidth, setBenchWidth] = useState(1200);
  const centerRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<HTMLDivElement>(null);
  const [centerWidth, setCenterWidth] = useState(900);
  const [dragging, setDragging] = useState(false);
  const [instant, setInstant] = useState(false);
  const instantTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [started, setStarted] = useState(false);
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
  const s = useSimulation(text, host, active);
  const { program, sim, library, refresh, checked, runChecked, act, reset } = s;
  const commandLint = useCommandLint(text);
  const diagnostics = useMemo(() => mergeDiagnostics(program.diagnostics, lintProgram(program), commandLint), [program, commandLint]);
  const spans = useMemo(() => diagnostics.flatMap((d) => (d.span ? [d.span] : [])), [diagnostics]);
  const scene = useMemo(() => sceneFrom(text, program, [...library.current.keys(), ...sim.world.structures.keys()]), [text, program, sim, s.rev]);
  const errLines = useMemo(() => new Set(diagnostics.map((d) => d.line)), [diagnostics]);

  useEffect(() => {
    if (!sel) return;
    setSelSeq((n) => n + 1);
    if (benchWidth < 1120 && !layout.bottomOpen) setLayout({ ...layout, bottomOpen: true });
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
    if (ps.editor) return jumpNow(line, span);
    setLayout({ ...layout, split: centerWidth >= 2 * MIN_PANE + SPLITTER ? 0.5 : 0 });
    setTimeout(() => jumpNow(line, span), 340);
  };

  register(doc.id, {
    run: () => checked.length && act(runChecked((n) => sim.runChain(n)))(),
    tick: act(() => sim.advance(1)),
    tick20: act(() => sim.advance(20)),
    reset: act(reset),
  });

  const size = (el: HTMLElement | null, axis: 'width' | 'height') => el?.getBoundingClientRect()[axis] ?? 0;
  const benchW = () => size(benchRef.current, 'width') || 1200;
  const aiOpen = layout.sideOpen && cat === 'ai';
  const nudge = () => {
    setInstant(true);
    if (instantTimer.current) clearTimeout(instantTimer.current);
    instantTimer.current = setTimeout(() => setInstant(false), 160);
  };
  const welcome = text.trim() === '' && !doc.path && !started;
  const ps = paneState(layout.split, centerWidth);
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
  const viewPanel = host.panels.find((p) => p.category === 'center');
  const testsFailed = program.tests.filter((x) => testRun.results[x.name] && !testRun.results[x.name].passed).length;
  const testsRan = program.tests.filter((x) => testRun.results[x.name]).length;
  const narrow = benchWidth < 1120;
  const inspectorShown = layout.inspectorOpen && !narrow;
  const pick = (c: Cat) => {
    if (layout.sideOpen && cat === c) setLayout({ ...layout, sideOpen: false });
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
    diagnostics: diagnostics.slice(0, 50).map((d) => ({ line: d.line, message: d.message })),
    goto: (line) => {
      const v = editor.current?.view;
      if (!v || line < 1 || line > v.state.doc.lines) return;
      const l = v.state.doc.line(line);
      v.dispatch({ selection: { anchor: l.from, head: l.to }, effects: EditorView.scrollIntoView(l.from, { y: 'center' }) });
      v.focus();
    },
  };

  const ctx: PluginContext = { sim, refresh, program, scriptText: text, testRun: { ...testRun, set: (results, at) => setTestRun({ results, text: at }) }, jump, testSelection: { unchecked: uncheckedTests, set: setUncheckedTests }, openAsNewDocument: files.newDocWithText, panelState: panelState.current, newSim: () => { const ns = new Simulation(program); ns.library = library.current; host.apply(ns); return ns; }, insertText: (x) => setText(`${text.replace(/\s*$/, '')}\n${x}\n`) };

  return (
    <div className="docview" ref={docRef} style={{ display: active ? 'flex' : 'none' }}>
      <SimToolbar
        s={s}
        jump={jump}
        aiOpen={aiOpen}
        toggleAi={() => pick('ai')}
        inspectorOpen={layout.inspectorOpen}
        toggleInspector={() => setLayout({ ...layout, inspectorOpen: !layout.inspectorOpen })}
        bottomOpen={layout.bottomOpen}
        alert={diagnostics.length > 0 || testsFailed > 0}
        toggleBottom={() => setLayout({ ...layout, bottomOpen: !layout.bottomOpen })}
        resetLayout={resetLayout}
      />

      <div className="workbench" ref={benchRef}>
        <ActivityBar cat={cat} open={layout.sideOpen} onSelect={pick} />
        <SidePanel
          cat={cat}
          hidden={!layout.sideOpen}
          width={layout.side}
          host={host}
          s={s}
          program={program}
          sim={sim}
          sel={sel}
          setSel={setSel}
          ctx={ctx}
          files={files}
          jump={jump}
          ai={<AiPane host={aiHost} chatApi={chatApi} docId={doc.id} docName={docName(doc)} />}
          panelRef={sideRef}
        />
        {layout.sideOpen && (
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
            <ViewSlider value={layout.split} onChange={(v) => setLayout({ ...layout, split: v })} onDragging={setDragging} />
          </div>
          <div className={`stage${dragging || instant ? ' instant' : ''}`}>
            <div className="editorarea" style={{ display: editorVisible ? 'flex' : 'none', flex: `${1 - ps.share} 1 0` }}>
              <div className="editorwrap" style={{ display: welcome ? 'none' : 'flex' }}>
                <EditorPane text={text} setText={setText} errLines={errLines} spans={spans} scene={scene} curLine={curLine} editor={editor} />
              </div>
              {welcome && <StartPage files={files} onStart={(ch) => { setStarted(true); setTimeout(() => { const v = editor.current?.view; if (!v) return; if (ch) v.dispatch({ changes: { from: 0, insert: ch }, selection: { anchor: ch.length } }); v.focus(); }, 30); }} />}
            </div>
            {ps.editor && ps.scene && (
              <Splitter
                dir="col"
                invert
                value={size(sceneRef.current, 'width') || ps.share * (centerWidth - SPLITTER)}
                min={MIN_PANE}
                measure={() => size(sceneRef.current, 'width')}
                max={() => size(centerRef.current, 'width') - SPLITTER - MIN_PANE}
                onChange={(px) => { nudge(); setLayout({ ...layout, split: px / Math.max(1, size(centerRef.current, 'width') - SPLITTER) }); }}
                onReset={() => setLayout({ ...layout, split: 0.5 })}
              />
            )}
            {sceneMounted && (
              <div className="sceneslot" ref={sceneRef} style={{ flex: `${ps.share} 1 0` }}>
                {viewPanel?.render(ctx)}
              </div>
            )}
          </div>
          {layout.bottomOpen && (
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
          <BottomPanel inspector={narrow ? <div className="scroll" style={{ padding: 8 }}><Inspector sim={sim} sel={sel} program={program} jump={jump} /></div> : null} focusInspector={selSeq} s={s} host={host} ctx={ctx} diagnostics={diagnostics} testsFailed={testsFailed} testsRan={testsRan} testsStale={testsRan > 0 && testRun.text !== text} jump={jump} hidden={!layout.bottomOpen} height={layout.bottom} panelRef={bottomRef} />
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
            <div ref={inspectorRef} className="inspectorwrap"><InspectorPane sim={sim} sel={sel} width={layout.inspector} program={program} jump={jump} /></div>
          </>
        )}
      </div>
    </div>
  );
}
