import { useMemo } from 'react';
import { parse } from '../../language/parser.ts';
import type { Program } from '../../language/types.ts';
import type { Project } from '../../project/project.ts';
import { useT } from '../I18n.tsx';
import { outlineSymbols, sections, type SymbolItem } from '../outline.ts';
import type { ProjectView } from '../project.ts';

interface Props {
  program: Program;
  text: string;
  project?: Project;
  group?: ProjectView;
  whole: boolean;
  setWhole: (all: boolean) => void;
  jump: (line: number) => void;
}

function Groups({ items, go }: {items: SymbolItem[]; go: (item: SymbolItem) => void}) {
  const t = useT();
  if (!items.length) return <div className="muted">{t('outline.empty')}</div>;
  return <div className="outline">
    {sections.map(kind => {
      const rows = items.filter(item => item.kind === kind);
      return rows.length > 0 && <div key={kind} data-kind={kind}>
        <div className="outlinehead">{t(`outline.${kind}`)} <span className="muted">{rows.length}</span></div>
        {rows.map((item, i) => (
          <button key={i} className="outlineitem" title={item.name} onClick={() => go(item)}>
            <span>{item.name}</span><span className="muted">L{item.physical}</span>
          </button>
        ))}
      </div>;
    })}
  </div>;
}

// Unused files have no project line numbers. Read their current buffers independently.
function Unused({ text, file, group }: { text: string; file: string; group: ProjectView }) {
  const items = useMemo(() => outlineSymbols(parse(text), text).get('') ?? [], [text]);
  return <Groups items={items} go={item => {
    const lines = text.split('\n');
    const from = lines.slice(0, item.physical - 1).reduce((n,l) => n + l.length + 1, 0);
    group.visit(file, { file, from, to: from + lines[item.physical - 1].length, logical: item.line });
  }}/>;
}

export function Outline({ program, text, project, group, whole, setWhole, jump }: Props) {
  const t = useT();
  const symbols = useMemo(() => outlineSymbols(program, text, project), [program, text, project]);
  const show = (name: string) => <Groups items={symbols.get(name) ?? []} go={item => jump(item.line)}/>;
  const files = new Map(group?.folder.files.map(f => [f.name, f.content]));
  const body = (file: string) => project?.sources.has(file) || !group ? show(file)
    : <Unused group={group} file={file} text={group.buffer.get(file)?.text ?? files.get(file) ?? ''}/>;
  const names = [...(project?.sources.keys() ?? []), ...[...files.keys()].filter(f => !project?.sources.has(f))];
  return <section className="scriptoutline">
    <header>
      <strong>{t('outline.title')}</strong>
      {group && <select aria-label={t('outline.title')} value={whole ? 'all' : 'file'} onChange={e => setWhole(e.target.value === 'all')}>
        <option value="file">{t('outline.current')}</option>
        <option value="all">{t('outline.whole')}</option>
      </select>}
    </header>
    {!project ? show('') : group && !whole ? body(group.file) : names.map(file => (
      <details key={file} open data-source={file}>
        <summary title={file}>{file}</summary>
        {body(file)}
      </details>
    ))}
  </section>;
}
