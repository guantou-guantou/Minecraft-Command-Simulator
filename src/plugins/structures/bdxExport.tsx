import { useState } from 'react';
import { buildBdx, type BdxCell } from '../../bdx/bdx.ts';
import { prepareBdxCells } from '../../bdx/scene.ts';
import { normalizeStructureName, type SavedEntity } from '../../engine/structure.ts';
import type { Vec3 } from '../../language/types.ts';
import { useT } from '../../ui/I18n.tsx';
import { platform } from '../../ui/platform.ts';
import type { PluginContext } from '../host.ts';

export const toBase64 = (b: Uint8Array) => {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};

export const libraryName = (file: string) => normalizeStructureName(file.replace(/\.(mcstructure|bdx)$/i, '').replace(/\s+/g, '_'));

interface BdxOptions { entityCommands: boolean; selfDestruct: boolean }

/** What the scene export (Deliver) and the structure library (Tools) share: the BDX options, remembered per tab, and writing a .bdx. */
export function useBdxExport(ctx: PluginContext, setMsg: (text: string) => void) {
  const t = useT();
  const [options, setState] = useState<BdxOptions>(() => (ctx.panelState.get('bdx') as BdxOptions | undefined) ?? { entityCommands: true, selfDestruct: true });
  const setOptions = (o: BdxOptions) => {
    ctx.panelState.set('bdx', o);
    setState(o);
  };
  const base = (p: Vec3) => t('struct.base', { pos: p.join(', ') });

  /** Writes a BDX; entities become a chain of command blocks when that option is on. `origin` is the point the structure's lowest corner stands at. */
  const saveBdx = async (suggested: string, cells: BdxCell[], entities: SavedEntity[], origin: Vec3, extra = '') => {
    const parts: string[] = [];
    const { cells: all, helper, omitted } = prepareBdxCells(cells, entities, options);
    if (helper) parts.push(t('struct.entityChain', { n: helper.stats.entities, blocks: helper.stats.commandBlocks }), ...helper.notes);
    if (omitted) parts.push(t('struct.bdxSkipped', { n: omitted }));
    const { content, stats } = buildBdx(all);
    const path = await platform?.exportBdx(suggested, toBase64(content));
    if (!path) return;
    setMsg([t('struct.bdxDone', { blocks: stats.blocks, commands: stats.commandBlocks, entities: stats.blockEntities }), ...parts, extra, base(origin)].filter(Boolean).join('. '));
  };
  return { base, options, setOptions, saveBdx };
}

export function BdxOptionBoxes({ options, set }: { options: BdxOptions; set: (o: BdxOptions) => void }) {
  const t = useT();
  return (
    <>
      <label><input type="checkbox" checked={options.entityCommands} onChange={(e) => set({ ...options, entityCommands: e.target.checked })} /> {t('struct.entityCmds')}</label>
      <label><input type="checkbox" checked={options.selfDestruct} disabled={!options.entityCommands} onChange={(e) => set({ ...options, selfDestruct: e.target.checked })} /> {t('struct.selfDestruct')}</label>
    </>
  );
}
