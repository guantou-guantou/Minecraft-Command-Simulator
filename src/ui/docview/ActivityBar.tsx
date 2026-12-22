import { arrowKeys } from '../arrowKeys.ts';
import { Icon, type IconName } from '../Icon.tsx';
import { useT } from '../I18n.tsx';

export type Cat = 'project' | 'script' | 'world' | 'tools' | 'deliver' | 'ai' | 'settings';

type Section = Exclude<Cat, 'settings'>;
const ITEMS: { cat: Section; icon: IconName; key: `cat.${Section}` }[] = [
  { cat: 'project', icon: 'project', key: 'cat.project' },
  { cat: 'script', icon: 'code', key: 'cat.script' },
  { cat: 'world', icon: 'world', key: 'cat.world' },
  { cat: 'tools', icon: 'tools', key: 'cat.tools' },
  { cat: 'deliver', icon: 'deliver', key: 'cat.deliver' },
  { cat: 'ai', icon: 'ai', key: 'cat.ai' },
];

interface Props {
  project: boolean;
  /** False where the AI page is not available (the web version). */
  ai: boolean;
  cat: Cat;
  open: boolean;
  onSelect: (cat: Cat) => void;
}

export function ActivityBar({ project, ai, cat, open, onSelect }: Props) {
  const t = useT();
  return (
    <nav className="activitybar" aria-label="Activity bar" onKeyDown={arrowKeys(true, false)}>
      {ITEMS.filter(it => (project || it.cat !== 'project') && (ai || it.cat !== 'ai')).map((it) => (
        <button key={it.cat} data-cat={it.cat} className={open && cat === it.cat ? 'on' : ''} title={t(it.key)} aria-label={t(it.key)} aria-pressed={open && cat === it.cat} onClick={() => onSelect(it.cat)}>
          <Icon name={it.icon} size={22} />
          <span>{t(it.key)}</span>
        </button>
      ))}
      <button data-cat="settings" className={`bottomitem${open && cat === 'settings' ? ' on' : ''}`} title={t('cat.settings')} aria-label={t('cat.settings')} aria-pressed={open && cat === 'settings'} onClick={() => onSelect('settings')}>
        <Icon name="gear" size={22} />
        <span>{t('cat.settings')}</span>
      </button>
    </nav>
  );
}
