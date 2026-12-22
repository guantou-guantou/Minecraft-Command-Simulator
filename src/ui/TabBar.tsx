import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useT } from './I18n.tsx';
import { Icon } from './Icon.tsx';
import { Logo } from './docview/Logo.tsx';
import { docName, isUnsaved, type Doc } from './docs.ts';

interface Props {
  docs: Doc[];
  welcome: boolean;
  activeId: number | null;
  onSelect: (id: number | null) => void;
  onClose: (id: number | null) => void;
  onNew: () => void;
  /** Shows the start page. Given only where no menu offers opening files and projects. */
  onHome?: () => void;
  onMove: (id: number, toIndex: number) => void;
}

export function TabBar({ docs, welcome, activeId, onSelect, onClose, onNew, onHome, onMove }: Props) {
  const t = useT();
  const [dragId, setDragId] = useState<number | null>(null);
  const [overId, setOverId] = useState<number | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    bar.current?.querySelector('.tab.on')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [activeId, welcome, docs.length]);

  const tab = (doc: Doc | null, index: number) => {
    const id = doc?.id ?? null;
    const name = doc ? docName(doc) : t('start.title');
    const keys = (e: KeyboardEvent<HTMLDivElement>) => {
      if (e.target !== e.currentTarget) return;
      if (e.key === 'Delete') { onClose(id); return; }
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      const tabs = [...bar.current!.querySelectorAll<HTMLElement>('[role=tab]')];
      const next = tabs.indexOf(e.currentTarget) + (e.key === 'ArrowLeft' ? -1 : 1);
      const target = tabs[e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (next + tabs.length) % tabs.length];
      target.focus();
      target.click();
    };
    return (
      <div
        key={id ?? 'welcome'}
        role="tab"
        data-kind={doc ? 'script' : 'welcome'}
        tabIndex={id === activeId ? 0 : -1}
        aria-selected={id === activeId}
        aria-label={name}
        className={`tab${id === activeId ? ' on' : ''}${doc && overId === id && dragId !== id ? ' over' : ''}`}
        title={doc?.path ?? name}
        draggable={!!doc}
        onKeyDown={keys}
        onClick={() => onSelect(id)}
        onAuxClick={(e) => {
          if (e.button === 1) {
            e.preventDefault();
            onClose(id);
          }
        }}
        onDragStart={(e) => {
          setDragId(id);
          e.dataTransfer.effectAllowed = 'move';
        }}
        onDragOver={(e) => {
          if (dragId === null || !doc) return;
          e.preventDefault();
          setOverId(id);
        }}
        onDrop={(e) => {
          e.preventDefault();
          if (doc && dragId !== null && dragId !== id) onMove(dragId, index);
          setDragId(null);
          setOverId(null);
        }}
        onDragEnd={() => {
          setDragId(null);
          setOverId(null);
        }}
      >
        {!doc && <Logo size={17} />}
        <span className="tabname">{name}</span>
        {doc && isUnsaved(doc) && <span className="dot" title={t('tab.unsaved')}>●</span>}
        <button
          className="tabclose"
          title={t('tab.close')}
          aria-label={`${t('tab.close')} ${name}`}
          onClick={(e) => {
            e.stopPropagation();
            onClose(id);
          }}
        >
          <Icon name="close" size={14} />
        </button>
      </div>
    );
  };
  return (
    <div className="tabbar" ref={bar} role="tablist">
      {onHome && !welcome && <button className="tabnew tabhome" title={t('tab.home')} aria-label={t('tab.home')} onClick={onHome}><Icon name="home" size={16} /></button>}
      {welcome && tab(null, -1)}
      {docs.map(tab)}
      <button className="tabnew" title={t('tab.new')} onClick={onNew}>+</button>
    </div>
  );
}
