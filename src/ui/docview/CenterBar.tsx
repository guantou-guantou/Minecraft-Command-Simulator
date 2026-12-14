import { arrowKeys } from '../arrowKeys.ts';
import { PRESETS, type Preset } from '../layout.ts';
import { useT } from '../I18n.tsx';

const KEY = { write: 'preset.write', debug: 'preset.debug', scene: 'preset.scene' } as const;

interface Props {
  preset: Preset;
  setPreset: (p: Preset) => void;
  /** The debug layout is too narrow to show both: the editor and the scene are tabs. */
  tabs: boolean;
  tab: 'editor' | 'scene';
  setTab: (t: 'editor' | 'scene') => void;
}

export function CenterBar({ preset, setPreset, tabs, tab, setTab }: Props) {
  const t = useT();
  return (
    <div className="centerbar">
      <div className="segmented" role="group" aria-label={t('preset.tip')} title={t('preset.tip')} onKeyDown={arrowKeys(false, true)}>
        {PRESETS.map((p) => (
          <button key={p} data-preset={p} className={preset === p ? 'on' : ''} aria-pressed={preset === p} onClick={() => setPreset(p)}>{t(KEY[p])}</button>
        ))}
      </div>
      {tabs && (
        <div className="segmented" role="tablist" onKeyDown={arrowKeys(false, true)}>
          <button role="tab" data-tab="editor" aria-selected={tab === 'editor'} className={tab === 'editor' ? 'on' : ''} onClick={() => setTab('editor')}>{t('preset.tabEditor')}</button>
          <button role="tab" data-tab="scene" aria-selected={tab === 'scene'} className={tab === 'scene' ? 'on' : ''} onClick={() => setTab('scene')}>{t('preset.tabScene')}</button>
        </div>
      )}
    </div>
  );
}
