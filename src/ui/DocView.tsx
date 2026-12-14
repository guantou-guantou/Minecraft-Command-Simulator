import { useMemo, useRef, useState } from 'react';
import { useT } from './I18n.tsx';
import { lintProgram } from '../engine/lint.ts';
import { useCommandLint } from './useCommandLint.ts';
import { AiPane, type AiHost, type ChatApi } from './AiPane.tsx';
import { sceneFrom } from '../language/complete.ts';
import { Simulation } from '../engine/simulation.ts';
import { logicalLines } from '../language/lines.ts';
import type { PluginHost } from '../plugins/host.ts';
import { EditorView } from '@codemirror/view';
import { type EditorHandle } from './CodeEditor.tsx';
import { docName, type Doc } from './docs.ts';
import { type Selection } from './Inspector.tsx';
import { MIN, MIN_REST, SPLITTER, DEFAULT_LAYOUT, maxC1, maxC2, type Layout } from './layout.ts';
import { Splitter } from './Splitter.tsx';
import { ConsolePane } from './docview/ConsolePane.tsx';
import { EditorPane } from './docview/EditorPane.tsx';
import { LogPane } from './docview/LogPane.tsx';
import { PANEL_KEYS, SimToolbar } from './docview/SimToolbar.tsx';
import { useSimulation } from './docview/useSimulation.ts';
import { WorldPane } from './docview/WorldPane.tsx';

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
}

export function DocView({ doc, active, host, layout, setLayout, setText, files, chatApi, register }: Props) {
  const t = useT();
  const text = doc.text;
  const [uncheckedTests, setUncheckedTests] = useState<Set<string>>(new Set());
  const [curLine, setCurLine] = useState(0);
  const [sel, setSel] = useState<Selection>(null);
  const [panelId, setPanelId] = useState<string | null>(null);
  const editor = useRef<EditorHandle | null>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const docRef = useRef<HTMLDivElement>(null);
  const pane1 = useRef<HTMLDivElement>(null);
  const pane2 = useRef<HTMLDivElement>(null);
  const drawerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<HTMLDivElement>(null);

  const panelState = useRef(new Map<string, unknown>());
  const s = useSimulation(text, host, active);
  const { program, sim, library, refresh, checked, runChecked, act, reset } = s;
  const commandLint = useCommandLint(text);
  const diagnostics = useMemo(() => [...program.diagnostics, ...lintProgram(program), ...commandLint].sort((a, b) => a.line - b.line), [program, commandLint]);
  const spans = useMemo(() => diagnostics.flatMap((d) => (d.span ? [d.span] : [])), [diagnostics]);
  const scene = useMemo(() => sceneFrom(text, program, [...library.current.keys(), ...sim.world.structures.keys()]), [text, program, sim, s.rev]);
  const errLines = useMemo(() => new Set(diagnostics.map((d) => d.line)), [diagnostics]);

  const jump = (line: number, span?: { from: number; to: number }) => {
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

  register(doc.id, {
    run: () => checked.length && act(runChecked((n) => sim.runChain(n)))(),
    tick: act(() => sim.advance(1)),
    tick20: act(() => sim.advance(20)),
    reset: act(reset),
  });

  const size = (el: HTMLElement | null, axis: 'width' | 'height') => el?.getBoundingClientRect()[axis] ?? 0;
  const mainWidth = () => size(mainRef.current, 'width') || 1200;
  const panel = host.panels.find((p) => p.id === panelId);
  const aiOpen = panelId === 'ai';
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

  return (
    <div className="docview" ref={docRef} style={{ display: active ? 'flex' : 'none' }}>
      <SimToolbar s={s} host={host} files={files} jump={jump} panelId={panelId} setPanelId={setPanelId} />

      <div className="mainrow" ref={rowRef}>
        <div
          className="main"
          ref={mainRef}
          style={{ gridTemplateColumns: `minmax(0, ${layout.c1}px) ${SPLITTER}px minmax(0, ${layout.c2}px) ${SPLITTER}px minmax(${MIN_REST}px, 1fr)` }}
        >
          <EditorPane text={text} setText={setText} diagnostics={diagnostics} errLines={errLines} spans={spans} scene={scene} curLine={curLine} editor={editor} paneRef={pane1} jump={jump} />

          <Splitter
            dir="col"
            value={layout.c1}
            min={MIN.c1}
            measure={() => size(pane1.current, 'width')}
            max={() => maxC1(mainWidth(), size(pane2.current, 'width'))}
            onChange={(c1) => setLayout({ ...layout, c1 })}
            onReset={() => setLayout({ ...layout, c1: DEFAULT_LAYOUT.c1 })}
          />

          <LogPane s={s} diagnostics={diagnostics} jump={jump} paneRef={pane2} />

          <Splitter
            dir="col"
            value={layout.c2}
            min={MIN.c2}
            measure={() => size(pane2.current, 'width')}
            max={() => maxC2(mainWidth(), size(pane1.current, 'width'))}
            onChange={(c2) => setLayout({ ...layout, c2 })}
            onReset={() => setLayout({ ...layout, c2: DEFAULT_LAYOUT.c2 })}
          />

          <WorldPane sim={sim} sel={sel} setSel={setSel} />
        </div>

        {(panel || aiOpen) && (
          <>
            <Splitter
              dir="col"
              invert
              value={layout.drawer}
              min={MIN.drawer}
              measure={() => size(drawerRef.current, 'width')}
              max={() => size(rowRef.current, 'width') - SPLITTER - (MIN.c1 + MIN.c2 + 2 * SPLITTER + MIN_REST)}
              onChange={(drawer) => setLayout({ ...layout, drawer })}
              onReset={() => setLayout({ ...layout, drawer: DEFAULT_LAYOUT.drawer })}
            />
            <div className="drawer" ref={drawerRef} style={{ flex: `0 1 ${layout.drawer}px`, minWidth: MIN.drawer }}>
              <h3>{aiOpen ? t('ai.title') : panel && PANEL_KEYS[panel.title] ? t(PANEL_KEYS[panel.title]) : panel?.title}<button className="close" onClick={() => setPanelId(null)}>x</button></h3>
              <div className="drawerbody">
                {aiOpen ? <AiPane host={aiHost} chatApi={chatApi} docId={doc.id} docName={docName(doc)} /> : panel?.render({ sim, refresh, program, jump, testSelection: { unchecked: uncheckedTests, set: setUncheckedTests }, openAsNewDocument: files.newDocWithText, panelState: panelState.current, newSim: () => { const ns = new Simulation(program); ns.library = library.current; host.apply(ns); return ns; }, insertText: (x) => setText(`${text.replace(/\s*$/, '')}\n${x}\n`) })}
              </div>
            </div>
          </>
        )}
      </div>

      <Splitter
        dir="row"
        invert
        value={layout.term}
        min={MIN.term}
        measure={() => size(termRef.current, 'height')}
        max={() => size(docRef.current, 'height') - 220}
        onChange={(term) => setLayout({ ...layout, term })}
        onReset={() => setLayout({ ...layout, term: DEFAULT_LAYOUT.term })}
      />
      <ConsolePane s={s} jump={jump} termRef={termRef} height={layout.term} />
    </div>
  );
}
