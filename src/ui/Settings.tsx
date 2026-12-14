import { useLang, useT } from './I18n.tsx';
import type { Lang } from './i18n.ts';

const LANGS: { id: Lang; label: string }[] = [
  { id: 'zh', label: '中文' },
  { id: 'en', label: 'English' },
];

/** The language choice: shown in the settings page and on the start page, where no document is open yet. */
export function LanguageSetting() {
  const t = useT();
  const [lang, setLang] = useLang();
  return (
    <div className="settingrow">
      <div className="segmented" role="group" aria-label={t('settings.language')}>
        {LANGS.map((l) => (
          <button key={l.id} data-lang={l.id} className={lang === l.id ? 'on' : ''} aria-pressed={lang === l.id} onClick={() => setLang(l.id)}>{l.label}</button>
        ))}
      </div>
      <p className="muted settingnote">{t('settings.langNote')}</p>
    </div>
  );
}

export function SettingsPanel({ resetLayout }: { resetLayout: () => void }) {
  const t = useT();
  return (
    <div className="settings">
      <h4>{t('settings.language')}</h4>
      <LanguageSetting />
      <h4>{t('settings.layout')}</h4>
      <button onClick={resetLayout}>{t('tb.resetLayout')}</button>
    </div>
  );
}
