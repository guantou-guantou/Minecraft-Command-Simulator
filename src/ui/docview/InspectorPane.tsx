import type { Simulation } from '../../engine/simulation.ts';
import { useT } from '../I18n.tsx';
import { Inspector, type Selection } from '../Inspector.tsx';

export function InspectorPane({ sim, sel, width }: { sim: Simulation; sel: Selection; width: number }) {
  const t = useT();
  return (
    <aside className="inspectorpane" style={{ width }}>
      <h3>{t('world.inspector')}</h3>
      <div className="scroll" style={{ padding: 8 }}><Inspector sim={sim} sel={sel} /></div>
    </aside>
  );
}
