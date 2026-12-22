import { BreakpointList } from '../Breakpoints.tsx';
import { ImportTransfer } from '../importTransfer.ts';
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { PanelSpec, PluginContext, PluginHost } from '../../plugins/host.ts';
import type { Program } from '../../language/types.ts';
import type { Simulation } from '../../engine/simulation.ts';
import { arrowKeys } from '../arrowKeys.ts';
import { BuildPane } from './ProjectBuild.tsx';
import { ProjectTree } from './ProjectTree.tsx';
import type { ProjectView } from '../project.ts';
import { useLang, useT } from '../I18n.tsx';
import type { Selection } from '../Inspector.tsx';
import { SettingsPanel } from '../Settings.tsx';
import type { Cat } from './ActivityBar.tsx';
import { Outline } from './Outline.tsx';
import { PANEL_KEYS } from './panelNames.ts';
import { BlockTable, EntityTable, ScoreTable, WorldStatus } from './WorldTables.tsx';
import { ExportFiles } from './ExportFiles.tsx';
import type { SimState } from './useSimulation.ts';
import type { FileActions } from '../DocView.tsx';

interface Tab {
  id: string;
  label: string;
  render: () => ReactNode;
  keepAlive?: boolean;
}

interface Props {
  group?: ProjectView;
  text: string;
  cat: Cat;
  hidden: boolean;
  width: number | string;
  host: PluginHost;
  s: SimState;
  program: Program;
  sim: Simulation;
  sel: Selection;
  setSel: (s: Selection) => void;
  ctx: PluginContext;
  files: FileActions;
  jump: (line: number) => void;
  ai: ReactNode;
  resetLayout: () => void;
  panelRef: React.RefObject<HTMLDivElement | null>;
}

export function SidePanel({ group, text, cat, hidden, width, host, s, program, sim, sel, setSel, ctx, files, jump, ai, resetLayout, panelRef }: Props) {
  const t = useT();
  const zh = useLang()[0] === 'zh';
  const [whole, setWhole] = useState(false);
  const [subs, setSubs] = useState<Record<string, string>>({});
  const pending = useContext(ImportTransfer)?.pending;
  useEffect(()=>{
    if (pending) setSubs(old=>({...old,deliver:'importer:panel'}));
  },[pending]);
  const visited = useRef(new Set<string>());
  const panel = (id: string): PanelSpec | undefined => host.panels.find((p) => p.id === id);
  const panelTab = (p: PanelSpec): Tab => ({ id: p.id, label: PANEL_KEYS[p.title] ? t(PANEL_KEYS[p.title]) : p.title, render: () => p.render(ctx), keepAlive: p.keepAlive });
  const named = (id: string): Tab[] => {
    const p = panel(id);
    return p ? [panelTab(p)] : [];
  };

  const tabsOf: Record<Exclude<Cat, 'project' | 'script' | 'ai' | 'settings'>, Tab[]> = {
    world: [
      { id: 'entities', label: t('world.tabEntities'), render: () => <EntityTable sim={sim} sel={sel} setSel={setSel} /> },
      { id: 'blocks', label: t('world.tabBlocks'), render: () => <BlockTable sim={sim} sel={sel} setSel={setSel} /> },
      { id: 'scores', label: t('world.tabScores'), render: () => (<><ScoreTable sim={sim} />{panel('scoreboard:panel')?.render(ctx)}</>) },
    ],
    tools: host.panels.filter((p) => p.category === 'tools').map(panelTab),
    deliver: [
      ...(group ? [{id:'build',label:zh?'构建':'Build',render:()=> <BuildPane g={group} files={files}/>}] : []),
      { id: 'export', label: t('deliver.export'), render: () => (<><ExportFiles s={s} files={files} />{panel('structures:export')?.render(ctx)}</>) },
      ...named('importer:panel').map((tab) => ({ ...tab, label: t('deliver.import') })),
    ],
  };

  const tabs: Tab[] = cat === 'world' || cat === 'tools' || cat === 'deliver' ? tabsOf[cat] : [];
  const current = tabs.find((x) => x.id === subs[cat]) ?? tabs[0];
  // Keep drafts and pending conversations alive after the first visit.
  if (!hidden && cat === 'ai') visited.current.add('ai');
  if (!hidden && current?.keepAlive) visited.current.add(current.id);
  const keep = Object.values(tabsOf).flat().filter((x) => x.keepAlive && visited.current.has(x.id));
  const shownKeep = !hidden && current?.keepAlive ? current.id : null;

  return (
    <div className="sidepanel" ref={panelRef} style={{ width, display: hidden ? 'none' : 'flex' }}>
      {tabs.length > 0 && (
        <div className="sidetabs" role="tablist" onKeyDown={arrowKeys(false, true)}>
          {tabs.map((x) => (
            <button key={x.id} role="tab" aria-selected={x.id === current?.id} className={`ptab${x.id === current?.id ? ' on' : ''}`} onClick={() => setSubs({ ...subs, [cat]: x.id })}>{x.label}</button>
          ))}
        </div>
      )}
      <div className="sidebody">
        {cat === 'world' && <WorldStatus sim={sim} />}
        {cat === 'project' && group && <ProjectTree group={group} files={files}/>}
        {cat === 'script' && <BreakpointList/>}
        {cat === 'script' && <Outline program={program} text={text} group={group} project={s.project}
          whole={whole} setWhole={setWhole} jump={jump}/>}
        {visited.current.has('ai') && <div hidden={cat !== 'ai'} style={{ height: '100%' }}>{ai}</div>}
        {cat === 'settings' && <SettingsPanel resetLayout={resetLayout} />}
        {current && !current.keepAlive && <div key={current.id}>{current.render()}</div>}
        {keep.map((x) => <div key={x.id} style={{ display: x.id === shownKeep && (cat === 'tools' || cat === 'world' || cat === 'deliver') ? 'block' : 'none' }}>{x.render()}</div>)}
      </div>
    </div>
  );
}
