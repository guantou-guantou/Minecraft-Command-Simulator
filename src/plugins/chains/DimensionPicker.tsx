import type { Dimension } from '../../language/dimension.ts';
import { useT } from '../../ui/I18n.tsx';
import type { World } from '../../engine/world.ts';

/** Which dimension a view shows; only the dimensions that have blocks or entities (and the current one) are offered. */
export function DimensionPicker({ world, value, onChange }: { world: World; value: Dimension; onChange: (d: Dimension) => void }) {
  const t = useT();
  const used = world.usedDimensions();
  if (!used.includes(value)) used.push(value);
  if (used.length < 2) return null;
  return (
    <label title={t('dim.title')}>
      {t('dim.label')}{' '}
      <select value={value} onChange={(e) => onChange(e.target.value as Dimension)}>
        {used.map((d) => <option key={d} value={d}>{d}</option>)}
      </select>
    </label>
  );
}
