import { Icon, type IconName } from '../Icon.tsx';
import { useT } from '../I18n.tsx';
import type { Screen } from '../layout.ts';

const ITEMS: { id: Screen; icon: IconName; key: 'pane.write' | 'pane.view' | 'nav.side' | 'nav.bottom' }[] = [
  { id: 'edit', icon: 'script', key: 'pane.write' },
  { id: 'view', icon: 'world', key: 'pane.view' },
  { id: 'side', icon: 'tools', key: 'nav.side' },
  { id: 'bottom', icon: 'console', key: 'nav.bottom' },
];

/** Phones show one part of the window at a time; this bar at the bottom says which. */
export function MobileNav({ screen, alert, onPick }: { screen: Screen; alert: boolean; onPick: (s: Screen) => void }) {
  const t = useT();
  return (
    <nav className="mobilenav">
      {ITEMS.map((it) => (
        <button key={it.id} data-screen={it.id} className={screen === it.id ? 'on' : ''} aria-pressed={screen === it.id} onClick={() => onPick(it.id)}>
          <Icon name={it.icon} size={20} />
          <span>{t(it.key)}</span>
          {it.id === 'bottom' && alert && <span className="alertdot" aria-label="!" />}
        </button>
      ))}
    </nav>
  );
}
