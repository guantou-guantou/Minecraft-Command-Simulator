import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react';
import { baseName, desktop } from './desktop.ts';
import type { FileActions } from './DocView.tsx';
import { Icon, type IconName } from './Icon.tsx';
import { useT } from './I18n.tsx';
import { Logo } from './docview/Logo.tsx';
import { LanguageSetting } from './Settings.tsx';

interface Item {
  icon: IconName;
  label: string;
  run?: () => void;
  /** Not built yet: shown dimmed with a note, so the place for it is already there. */
  soon?: boolean;
}

function List({ items }: { items: Item[] }) {
  const t = useT();
  return (
    <div className="startlist">
      {items.map((it) => (
        <button key={it.label} className="startlink" disabled={it.soon} onClick={it.run}>
          <Icon name={it.icon} size={16} /> <span>{it.label}</span>{it.soon && <em>{t('start.soon')}</em>}
        </button>
      ))}
    </div>
  );
}

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="startsection"><h3>{title}</h3>{children}</section>
);

/** What an empty, unsaved script shows instead of an empty editor: ways to start, recent files, and where projects will go. */
export function StartPage({ files, onStart }: { files: Pick<FileActions, 'open' | 'openPath'>; onStart: (typed?: string) => void }) {
  const t = useT();
  const [recent, setRecent] = useState<string[]>([]);
  useEffect(() => {
    void desktop?.recentFiles().then(setRecent);
  }, []);
  const onKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1 || (e.target as HTMLElement).tagName === 'BUTTON') return;
    e.preventDefault();
    onStart(e.key);
  };
  return (
    <div className="startpage" tabIndex={0} onKeyDown={onKey} aria-label="MC Command Simulator">
      <div className="startinner">
        <header>
          <Logo size={64} />
          <div>
            <h1>MC Command Simulator</h1>
            <p>{t('start.sub')}</p>
          </div>
        </header>
        <div className="startcols">
          <div>
            <Section title={t('start.start')}>
              <List items={[
                { icon: 'script', label: t('start.new'), run: () => onStart() },
                { icon: 'folder', label: t('start.open'), run: files.open },
                { icon: 'play', label: t('start.example'), run: () => void desktop?.openExample() },
                { icon: 'folder', label: t('start.openFolder'), soon: true },
                { icon: 'deliver', label: t('start.newProject'), soon: true },
              ]} />
            </Section>
            <Section title={t('start.recent')}>
              {recent.length === 0 && <div className="muted">{t('start.noRecent')}</div>}
              <div className="startlist">
                {recent.slice(0, 6).map((p) => (
                  <button key={p} className="startlink recentlink" title={p} onClick={() => files.openPath(p)}>
                    <Icon name="script" size={16} /> <span>{baseName(p)}</span><em>{p.slice(0, Math.max(0, p.length - baseName(p).length - 1))}</em>
                  </button>
                ))}
              </div>
            </Section>
          </div>
          <div>
            <Section title={t('start.learn')}>
              <List items={[
                { icon: 'info', label: `${t('start.guide')}  F1`, run: () => void desktop?.openDoc('tutorial') },
                { icon: 'ai', label: t('start.prompt'), run: () => void desktop?.openDoc('ai-prompt') },
              ]} />
            </Section>
            <Section title={t('start.projects')}>
              <p className="muted startnote">{t('start.projectsText')}</p>
            </Section>
            <Section title={t('settings.language')}>
              <LanguageSetting />
            </Section>
            <Section title={t('start.keys')}>
              <p className="muted startnote">{t('start.keysText')}</p>
            </Section>
          </div>
        </div>
        <p className="muted starttype">{t('start.typeHint')}</p>
      </div>
    </div>
  );
}
