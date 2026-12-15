import type { Simulation } from '../../engine/simulation.ts';
import type { Program } from '../../language/types.ts';
import { useT } from '../I18n.tsx';
import { Inspector, type Selection } from '../Inspector.tsx';

export function InspectorPane({ sim, sel, width, program, jump, label, stale }: { label?: (line: number) => string; stale?: boolean; sim: Simulation; sel: Selection; width: number; program: Program; jump: (line: number) => void }) {
  const t = useT();
  return (
    <aside className="inspectorpane" style={{ width }}>
      <h3>{t('world.inspector')}</h3>
      <div className="scroll" style={{ padding: 8 }}><Inspector label={label} stale={stale} sim={sim} sel={sel} program={program} jump={jump} /></div>
    </aside>
  );
}
