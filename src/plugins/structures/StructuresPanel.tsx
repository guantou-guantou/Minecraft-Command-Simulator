import { useState } from 'react';
import { bdxToCells, cellsToTemplate, parseBdx, templateCells, type BdxCell } from '../../bdx/bdx.ts';
import { cellsToMcsim } from '../../convert/to-mcsim.ts';
import { AIR } from '../../engine/world.ts';
import type { SavedEntity, StructureTemplate } from '../../engine/structure.ts';
import type { Vec3 } from '../../language/types.ts';
import { exportMcstructure, importMcstructure } from '../../nbt/mcstructure.ts';
import { platform } from '../../ui/platform.ts';
import { useT } from '../../ui/I18n.tsx';
import type { PluginContext } from '../host.ts';
import { BdxOptionBoxes, libraryName, toBase64, useBdxExport } from './bdxExport.tsx';

const fromBase64 = (t: string) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));

interface Pending {
  name: string;
  cells: BdxCell[];
  entities: SavedEntity[];
  /** Where the file says the structure stood (only .mcstructure files know). */
  fileOrigin: Vec3 | null;
  warnings: string[];
}

/** Tools > Structures: bringing structure files in (to the library or as a script) and the library itself. */
export function StructuresPanel({ ctx }: { ctx: PluginContext }) {
  const t = useT();
  const [msg, setMsg] = useState('');
  const { base, options, setOptions, saveBdx } = useBdxExport(ctx, setMsg);
  const [pending, setPending] = useState<Pending | null>(null);
  const [offset, setOffset] = useState<[string, string, string]>(['0', '0', '0']);
  const [fills, setFills] = useState(true);
  const [withEntities, setWithEntities] = useState(true);
  const rows: { name: string; kind: 'disk' | 'memory'; tpl: StructureTemplate }[] = [
    ...[...ctx.sim.library].map(([name, tpl]) => ({ name, kind: 'disk' as const, tpl })),
    ...[...ctx.sim.world.structures].map(([name, tpl]) => ({ name, kind: 'memory' as const, tpl })),
  ];

  const readFile = async (): Promise<{ name: string; template?: StructureTemplate; cells: BdxCell[]; entities: SavedEntity[]; origin: Vec3 | null; warnings: string[] } | null> => {
    const f = await platform?.importStructure();
    if (!f) return null;
    try {
      const bytes = fromBase64(f.base64);
      if (f.kind === 'bdx') {
        const r = bdxToCells(parseBdx(bytes));
        return { name: f.name, cells: r.cells, entities: [], origin: null, warnings: r.warnings };
      }
      const tpl = importMcstructure(bytes);
      return { name: f.name, template: tpl, cells: templateCells(tpl), entities: tpl.entities, origin: tpl.origin, warnings: [] };
    } catch (e) {
      setMsg(t('struct.bad', { error: (e as Error).message }));
      return null;
    }
  };
  const doImport = async () => {
    const f = await readFile();
    if (!f) return;
    try {
      const tpl = f.template ?? cellsToTemplate(f.cells);
      const name = libraryName(f.name);
      ctx.sim.library.set(name, tpl);
      setMsg([t('struct.imported', { name }), ...f.warnings].join('. '));
      ctx.refresh();
    } catch (e) {
      setMsg(t('struct.bad', { error: (e as Error).message }));
    }
  };
  const doToScript = async () => {
    const f = await readFile();
    if (f) openConvert({ name: f.name, cells: f.cells, entities: f.entities, fileOrigin: f.origin, warnings: f.warnings });
  };
  const openConvert = (p: Pending) => {
    setPending(p);
    setOffset(['0', '0', '0']);
  };
  const offsetVec = (): Vec3 => offset.map((s) => Math.trunc(Number(s) || 0)) as Vec3;
  const convert = () => {
    if (!pending) return;
    const r = cellsToMcsim(pending.cells, pending.entities, { offset: offsetVec(), fills, entities: withEntities, source: pending.name, warnings: pending.warnings });
    ctx.openAsNewDocument(r.text);
    setMsg(t('struct.converted', { name: pending.name, ...r.stats, notes: r.notes.length }));
    setPending(null);
  };

  const doExport = async (name: string, tpl: StructureTemplate) => {
    const path = await platform?.exportStructure(`${name.replace(/^.*:/, '')}.mcstructure`, toBase64(exportMcstructure(tpl)));
    if (path) setMsg(base(tpl.origin));
  };
  const remove = (name: string, kind: 'disk' | 'memory') => {
    (kind === 'disk' ? ctx.sim.library : ctx.sim.world.structures).delete(name);
    ctx.refresh();
  };
  const bdx = !!platform?.caps.bdxExport;
  return (
    <div className="nx">
      <div className="nxrow">
        <button onClick={doImport}>{t('struct.import')}</button>
        <button onClick={doToScript}>{t('struct.toScript')}</button>
      </div>
      {msg && <div className="muted">{msg}</div>}
      {pending && (
        <div className="nxbox">
          <b>{t('struct.convertTitle', { name: pending.name })}</b>
          <div className="nxrow">
            {t('struct.offset')}
            {[0, 1, 2].map((i) => (
              <input key={i} style={{ width: 70 }} value={offset[i]} onChange={(e) => setOffset((o) => o.map((v, k) => (k === i ? e.target.value : v)) as [string, string, string])} />
            ))}
            {pending.fileOrigin && <button onClick={() => setOffset(pending.fileOrigin!.map(String) as [string, string, string])}>{t('struct.fileOrigin')}</button>}
          </div>
          <div className="nxrow">
            <label><input type="checkbox" checked={fills} onChange={(e) => setFills(e.target.checked)} /> {t('struct.fills')}</label>
            <label><input type="checkbox" checked={withEntities} onChange={(e) => setWithEntities(e.target.checked)} /> {t('struct.withEntities')}</label>
            <button onClick={convert}>{t('struct.convert')}</button>
            <button onClick={() => setPending(null)}>{t('struct.cancel')}</button>
          </div>
        </div>
      )}
      <h3>{t('struct.library')}</h3>
      {!rows.length && <div className="muted">{t('struct.empty')}</div>}
      {bdx && rows.length > 0 && <div className="nxrow"><BdxOptionBoxes options={options} set={setOptions} /></div>}
      {rows.map((r) => (
        <div key={`${r.kind}:${r.name}`} className="nxrow">
          <b>{r.name}</b> <span className="muted">[{t(`struct.${r.kind}`)}] {t('struct.row', { size: r.tpl.size.join('x'), blocks: r.tpl.blocks.filter((b) => b.id !== AIR).length, entities: r.tpl.entities.length })}</span>{' '}
          <button onClick={() => doExport(r.name, r.tpl)}>{t('struct.export')}</button>
          {bdx && <button onClick={() => saveBdx(`${r.name.replace(/^.*:/, '')}.bdx`, templateCells(r.tpl), r.tpl.entities, r.tpl.origin)}>{t('struct.bdx')}</button>}
          <button onClick={() => openConvert({ name: r.name, cells: templateCells(r.tpl), entities: r.tpl.entities, fileOrigin: r.tpl.origin, warnings: [] })}>{t('struct.rowToScript')}</button>
          <button onClick={() => remove(r.name, r.kind)}>{t('struct.delete')}</button>
        </div>
      ))}
    </div>
  );
}