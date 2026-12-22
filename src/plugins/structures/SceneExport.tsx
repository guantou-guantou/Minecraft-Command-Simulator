import { useState } from 'react';
import { SceneExportError, exportScene, exportSceneBlocks } from '../../engine/scene-export.ts';
import { AIR } from '../../engine/world.ts';
import type { Dimension } from '../../language/dimension.ts';
import { exportMcstructure } from '../../nbt/mcstructure.ts';
import { baseName } from '../../ui/desktop.ts';
import { guardFunctions } from '../../ui/functionsGuard.ts';
import { useT } from '../../ui/I18n.tsx';
import { platform } from '../../ui/platform.ts';
import type { PluginContext } from '../host.ts';
import { BdxOptionBoxes, libraryName, toBase64, useBdxExport } from './bdxExport.tsx';

/** Deliver > Export files: the whole scene of the script as a structure file. */
export function SceneExport({ ctx }: { ctx: PluginContext }) {
  const t = useT();
  const [msg, setMsg] = useState('');
  const [chosenDim, setChosenDim] = useState<Dimension | null>(null);
  const [addToLibrary, setAddToLibrary] = useState(true);
  const { base, options, setOptions, saveBdx } = useBdxExport(ctx, setMsg);

  /** The dimension to export (structure files have no dimension): the one picked here, else the one the View panel shows. */
  const exportDim = (): Dimension => chosenDim ?? (ctx.panelState.get('dim') as Dimension | undefined) ?? 'overworld';
  const declaredDims = (): Dimension[] => [...new Set<Dimension>(['overworld', exportDim(), ...[...ctx.program.blocks, ...ctx.program.fills, ...ctx.program.entities, ...ctx.program.chains].map((d) => d.dm ?? 'overworld')])];
  const dimNote = (others: Dimension[]) => (exportDim() !== 'overworld' || others.length ? t('struct.sceneDim', { dim: exportDim(), others: others.join(', ') || '-' }) : '');
  const sceneCommands = () => ctx.program.chains.flatMap((c) => c.nodes.map((n) => n.command));
  const doScene = async () => {
    try {
      if (!(await guardFunctions(ctx.program, sceneCommands(), t))) return;
      const r = exportScene(ctx.program, exportDim());
      const path = await platform?.exportStructure('scene.mcstructure', toBase64(exportMcstructure(r.template)));
      if (!path) return;
      if (addToLibrary) ctx.sim.library.set(libraryName(baseName(path)), r.template);
      const blocks = r.template.blocks.filter((b) => b.id !== AIR).length;
      const placed = r.placed.map((p) => t('struct.scenePlaced', { chain: p.chain, pos: p.pos.join(', ') })).join('; ');
      setMsg([t('struct.sceneDone', { size: r.template.size.join('x'), blocks, entities: r.template.entities.length }), placed, dimNote(r.otherDimensions), base(r.template.origin)].filter(Boolean).join('. '));
      ctx.refresh();
    } catch (e) {
      if (!(e instanceof SceneExportError)) throw e;
      setMsg(e.line ? `${e.message} (${t('struct.sceneLine', { line: e.line })})` : e.message);
      if (e.line) ctx.jump(e.line);
    }
  };

  const doSceneBdx = async () => {
    try {
      if (!(await guardFunctions(ctx.program, sceneCommands(), t))) return;
      const r = exportSceneBlocks(ctx.program, exportDim());
      await saveBdx('scene.bdx', r.cells, r.entities, r.origin, [r.placed.map((p) => t('struct.scenePlaced', { chain: p.chain, pos: p.pos.join(', ') })).join('; '), dimNote(r.otherDimensions)].filter(Boolean).join('. '));
    } catch (e) {
      if (!(e instanceof SceneExportError)) throw e;
      setMsg(e.message);
    }
  };
  const bdx = !!platform?.caps.bdxExport;
  return (
    <div className="nx">
      <div className="nxrow">
        <label title={t('struct.dimTitle')}>{t('dim.label')}{' '}
          <select value={exportDim()} onChange={(e) => setChosenDim(e.target.value as Dimension)}>
            {declaredDims().map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
        </label>
        <button onClick={doScene}>{t('struct.scene')}</button>
        {bdx && <button onClick={doSceneBdx}>{t('struct.sceneBdx')}</button>}
        <label><input type="checkbox" checked={addToLibrary} onChange={(e) => setAddToLibrary(e.target.checked)} /> {t('struct.sceneAdd')}</label>
        {bdx && <BdxOptionBoxes options={options} set={setOptions} />}
      </div>
      {msg && <div className="muted">{msg}</div>}
    </div>
  );
}
