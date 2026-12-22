import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { PANES, panesAt, togglePane, type Panes } from '../layout.ts';
import { useT } from '../I18n.tsx';

interface Props {
  /** The panes really shown. */
  value: Panes;
  /** Whether there is room for both; if not, the control picks one of the two. */
  both: boolean;
  onChange: (p: Panes) => void;
}

/**
 * Two joined buttons for the centre: Write and View. A shaded button is a pane that is shown, so the three states are
 * Write, Write + View and View. Click a button to add or remove its pane (the last one stays), or press and drag across
 * the control to move between the three states. Without room for both it is a plain choice of one.
 */
export function PaneToggle({ value, both, onChange }: Props) {
  const t = useT();
  const tip = t(both ? 'pane.tip' : 'pane.tipOne');
  const box = useRef<HTMLDivElement>(null);
  const press = useRef<{ x: number; dragged: boolean; which: 'a' | 'b' } | null>(null);
  const [dragging, setDragging] = useState(false);
  const frac = (e: PointerEvent) => {
    const r = box.current?.getBoundingClientRect();
    return r && r.width > 0 ? Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) : 0.5;
  };
  const onKey = (e: KeyboardEvent) => {
    const states: Panes[] = both ? PANES : ['a', 'b'];
    const at = states.indexOf(value);
    const to = e.key === 'ArrowRight' ? states[Math.min(states.length - 1, at + 1)] : e.key === 'ArrowLeft' ? states[Math.max(0, at - 1)] : e.key === 'End' ? 'b' : e.key === 'Home' ? 'a' : null;
    if (!to) return;
    e.preventDefault();
    onChange(to);
  };
  const shade = value === 'a' ? { left: '0%', width: '50%' } : value === 'b' ? { left: '50%', width: '50%' } : { left: '0%', width: '100%' };
  const cell = (which: 'a' | 'b', label: string) => (
    <button type="button" data-pane={which} className={(which === 'a' ? value !== 'b' : value !== 'a') ? 'on' : ''} aria-pressed={which === 'a' ? value !== 'b' : value !== 'a'}>{label}</button>
  );
  return (
    <div
      ref={box}
      className={`panetoggle${dragging ? ' dragging' : ''}`}
      role="group"
      aria-label={tip}
      title={tip}
      onKeyDown={onKey}
      onPointerDown={(e) => {
        const which = frac(e) < 0.5 ? 'a' : 'b';
        press.current = { x: e.clientX, dragged: false, which };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const p = press.current;
        if (!p) return;
        if (!p.dragged && Math.abs(e.clientX - p.x) < 5) return;
        p.dragged = true;
        setDragging(true);
        const to = panesAt(frac(e), both);
        if (to !== value) onChange(to);
      }}
      onPointerUp={() => {
        const p = press.current;
        press.current = null;
        setDragging(false);
        if (p && !p.dragged) onChange(togglePane(value, p.which, both));
      }}
      onPointerCancel={() => { press.current = null; setDragging(false); }}
    >
      <div className="pt-shade" style={shade} />
      {cell('a', t('pane.write'))}
      {cell('b', t('pane.view'))}
    </div>
  );
}
