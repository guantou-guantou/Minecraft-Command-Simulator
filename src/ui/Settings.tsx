import { createContext, useContext } from 'react';
import { useLang, useT } from './I18n.tsx';
import type { Lang } from './i18n.ts';

const LANGS: { id: Lang; label: string }[] = [
  { id: 'zh', label: '中文' },
  { id: 'en', label: 'English' },
];

const START_KEY = 'mcsim:showWelcome';
export const WelcomePreference = createContext({ show: true, set: (_show: boolean) => {} });

export function loadWelcome() {
  try { return localStorage.getItem(START_KEY) !== 'false'; } catch { return true; }
}

export function StartupSetting() {
  const t = useT();
  const { show, set } = useContext(WelcomePreference);
  return (
    <label className="startupsetting">
      <input type="checkbox" checked={show} onChange={(e) => {
        set(e.target.checked);
        try { localStorage.setItem(START_KEY, String(e.target.checked)); } catch { /* Keep the in-memory preference. */ }
      }} />
      {t('start.onStartup')}
    </label>
  );
}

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
      <h4>{t('start.title')}</h4>
      <StartupSetting />
      <h4>{t('settings.layout')}</h4>
      <button onClick={resetLayout}>{t('tb.resetLayout')}</button>
    </div>
  );
}
