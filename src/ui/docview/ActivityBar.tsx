import { arrowKeys } from '../arrowKeys.ts';
import { Icon, type IconName } from '../Icon.tsx';
import { useT } from '../I18n.tsx';

export type Cat = 'script' | 'world' | 'tools' | 'deliver' | 'ai';

const ITEMS: { cat: Exclude<Cat, 'ai'>; icon: IconName; key: 'cat.script' | 'cat.world' | 'cat.tools' | 'cat.deliver' }[] = [
  { cat: 'script', icon: 'script', key: 'cat.script' },
  { cat: 'world', icon: 'world', key: 'cat.world' },
  { cat: 'tools', icon: 'tools', key: 'cat.tools' },
  { cat: 'deliver', icon: 'deliver', key: 'cat.deliver' },
];

interface Props {
  cat: Cat;
  open: boolean;
  onSelect: (cat: Cat) => void;
}

export function ActivityBar({ cat, open, onSelect }: Props) {
  const t = useT();
  return (
    <nav className="activitybar" aria-label="Activity bar" onKeyDown={arrowKeys(true, false)}>
      {ITEMS.map((it) => (
        <button key={it.cat} data-cat={it.cat} className={open && cat === it.cat ? 'on' : ''} title={t(it.key)} aria-label={t(it.key)} aria-pressed={open && cat === it.cat} onClick={() => onSelect(it.cat)}>
          <Icon name={it.icon} size={22} />
          <span>{t(it.key)}</span>
        </button>
      ))}
    </nav>
  );
}
