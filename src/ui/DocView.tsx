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
import { DEFAULT_LAYOUT, MIN, MIN_SPLIT, SPLITTER, maxBottom, maxInspector, maxScene, maxSide, type Layout, type Preset } from './layout.ts';
import { Splitter } from './Splitter.tsx';
import { ActivityBar, type Cat } from './docview/ActivityBar.tsx';
import { BottomPanel } from './docview/BottomPanel.tsx';
import { CenterBar } from './docview/CenterBar.tsx';
import { EditorPane } from './docview/EditorPane.tsx';
import { InspectorPane } from './docview/InspectorPane.tsx';
import { Inspector } from './Inspector.tsx';
import { SidePanel } from './docview/SidePanel.tsx';
import { SimToolbar } from './docview/SimToolbar.tsx';
import { Welcome } from './docview/Welcome.tsx';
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
  const [narrowTab, setNarrowTab] = useState<'editor' | 'scene'>('editor');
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
    const hidden = layout.preset === 'scene' || (layout.preset === 'debug' && centerWidth < MIN_SPLIT && narrowTab === 'scene');
    if (!hidden) return jumpNow(line, span);
    if (layout.preset === 'scene') setLayout({ ...layout, preset: 'debug' });
    setNarrowTab('editor');
    setTimeout(() => jumpNow(line, span), 60);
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
  const preset = layout.preset;
  const split = centerWidth >= MIN_SPLIT;
  const showEditor = preset === 'write' || (preset === 'debug' && (split || narrowTab === 'editor'));
  const showScene = preset === 'scene' || (preset === 'debug' && (split || narrowTab === 'scene'));
  const setPreset = (p: Preset) => setLayout({ ...layout, preset: p });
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
          <CenterBar preset={preset} setPreset={setPreset} tabs={preset === 'debug' && !split} tab={narrowTab} setTab={setNarrowTab} />
          <div className="stage">
            <div className="editorarea" style={{ display: showEditor ? 'flex' : 'none' }}>
              <EditorPane text={text} setText={setText} errLines={errLines} spans={spans} scene={scene} curLine={curLine} editor={editor} />
              {text.trim() === '' && !doc.path && <Welcome onOpen={files.open} />}
            </div>
            {showEditor && showScene && (
              <Splitter
                dir="col"
                invert
                value={layout.scene}
                min={MIN.scene}
                measure={() => size(sceneRef.current, 'width')}
                max={() => maxScene(size(centerRef.current, 'width'))}
                onChange={(sceneW) => setLayout({ ...layout, scene: sceneW })}
                onReset={() => setLayout({ ...layout, scene: DEFAULT_LAYOUT.scene })}
              />
            )}
            {showScene && (
              <div className="sceneslot" ref={sceneRef} style={showEditor ? { width: layout.scene, flex: 'none', maxWidth: `calc(100% - ${320 + SPLITTER}px)` } : { flex: 1 }}>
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
