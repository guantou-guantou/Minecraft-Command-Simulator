import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { snapSplit } from '../layout.ts';
import { useT } from '../I18n.tsx';

const STOPS = [0, 0.25, 0.5, 0.75, 1];

interface Props {
  value: number;
  onChange: (v: number) => void;
  /** True while the thumb is being dragged, so the panes follow it without easing. */
  onDragging: (dragging: boolean) => void;
}

/**
 * One slider for the centre: all the way left is the editor alone, in the middle both side by side, all the way right the view
 * alone. The track itself shows the two panes with their real proportions, and it settles on the three positions when let go.
 */
export function ViewSlider({ value, onChange, onDragging }: Props) {
  const t = useT();
  const track = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState(false);
  const at = (e: PointerEvent) => {
    const r = track.current?.getBoundingClientRect();
    return r && r.width > 0 ? Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) : value;
  };
  const stop = () => {
    if (!drag) return;
    setDrag(false);
    onDragging(false);
    onChange(snapSplit(value));
  };
  const onKey = (e: KeyboardEvent) => {
    const right = e.key === 'ArrowRight' || e.key === 'ArrowUp';
    const left = e.key === 'ArrowLeft' || e.key === 'ArrowDown';
    const to = right ? STOPS.find((s) => s > value + 1e-6) ?? 1 : left ? [...STOPS].reverse().find((s) => s < value - 1e-6) ?? 0 : e.key === 'Home' ? 0 : e.key === 'End' ? 1 : null;
    if (to === null) return;
    e.preventDefault();
    onChange(to);
  };
  const text = value <= 0.04 ? t('slide.write') : value >= 0.96 ? t('slide.view') : `${t('slide.write')} + ${t('slide.view')}`;
  return (
    <div
      className={`viewslider${drag ? ' dragging' : ''}`}
      role="slider"
      tabIndex={0}
      aria-label={t('slide.tip')}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value * 100)}
      aria-valuetext={text}
      title={t('slide.tip')}
      onKeyDown={onKey}
      onDoubleClick={() => onChange(0.5)}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        setDrag(true);
        onDragging(true);
        onChange(at(e));
      }}
      onPointerMove={(e) => drag && onChange(at(e))}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
    >
      <button type="button" tabIndex={-1} className={`vs-end${value < 0.96 ? ' on' : ''}`} onPointerDown={(e) => e.stopPropagation()} onClick={() => onChange(0)}>{t('slide.write')}</button>
      <div className="vs-track" ref={track}>
        <div className="vs-seg vs-left" style={{ flexGrow: 1 - value }} />
        <div className="vs-seg vs-right" style={{ flexGrow: value }} />
        <div className="vs-thumb" style={{ left: `calc(${value * 100}% - ${value * 6}px)` }} />
      </div>
      <button type="button" tabIndex={-1} className={`vs-end${value > 0.04 ? ' on' : ''}`} onPointerDown={(e) => e.stopPropagation()} onClick={() => onChange(1)}>{t('slide.view')}</button>
    </div>
  );
}
