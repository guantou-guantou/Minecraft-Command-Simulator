import type { Program } from '../../language/types.ts';
import { useT } from '../I18n.tsx';

export function Outline({ program, jump }: { program: Program; jump: (line: number) => void }) {
  const t = useT();
  const groups = [
    { title: t('outline.chains'), items: program.chains.map((c) => ({ name: c.name, line: c.line })) },
    { title: t('outline.functions'), items: program.functions.map((f) => ({ name: f.name, line: f.line })) },
    { title: t('outline.tests'), items: program.tests.map((x) => ({ name: x.name, line: x.line })) },
  ].filter((g) => g.items.length);
  if (!groups.length) return <div className="muted">{t('outline.empty')}</div>;
  return (
    <div className="outline">
      {groups.map((g) => (
        <div key={g.title}>
          <div className="outlinehead">{g.title} <span className="muted">{g.items.length}</span></div>
          {g.items.map((it, i) => (
            <button key={`${it.name}:${i}`} className="outlineitem" onClick={() => jump(it.line)}>
              <span>{it.name}</span>
              {it.line > 0 && <span className="muted">L{it.line}</span>}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}
