import { useEffect, useState } from 'react';
import { desktop, type UpdateState } from './desktop.ts';
import type { Key } from './i18n.ts';
import { useLang, useT } from './I18n.tsx';

const mb = (bytes: number) => Math.round(bytes / 1e6);

/** Tells about a new version and leads through download and installation. Only the desktop entry mounts it. */
export function UpdateBar() {
  const t = useT();
  const [lang] = useLang();
  const [s, setS] = useState<UpdateState>();
  /** "Later" hides the bar until the next check. */
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    if (!desktop) return;
    let live = true;
    const off = desktop.onUpdate((next) => {
      live = false; // newer than the answer to the question below
      if (next.phase === 'checking') setHidden(false);
      setS(next);
    });
    void desktop.updateGet().then((first) => { if (live) setS(first); });
    return () => {
      live = false;
      off();
    };
  }, []);

  if (!s || hidden || !['available', 'downloading', 'ready', 'installing'].includes(s.phase)) return null;
  const run = (action: Parameters<NonNullable<typeof desktop>['updateDo']>[0]) => () => void desktop?.updateDo(action);
  const installed = s.kind === 'installed';
  const notes = s.notes[lang];
  const v = { v: s.version };
  const percent = s.total ? Math.floor((s.received / s.total) * 100) : 0;
  return (
    <div className="updatebar updatepanel" role="status">
      <div className="updatetext">
        <b>{t(s.phase === 'downloading' ? 'update.loading' : s.phase === 'ready' ? 'update.ready' : s.phase === 'installing' ? 'update.installing' : 'update.new', v)}</b>
        {s.phase === 'available' && notes && <span>{notes}</span>}
        {s.phase === 'available' && !installed && <span className="dim">{t('update.byHand')}</span>}
        {s.phase === 'ready' && <span className="dim">{t('update.readyNote')}</span>}
        {s.phase === 'downloading' && (
          <span className="updateprogress">
            <progress aria-label={t('update.loading', v)} max={s.total} value={s.received} />
            <span>{t('update.progress', { percent, done: mb(s.received), total: mb(s.total) })}</span>
          </span>
        )}
        {s.error && <span className="updateerror" role="alert">{t(`update.error.${s.error}` as Key)}</span>}
      </div>
      <div className="updatebuttons">
        {s.phase === 'available' && (
          <>
            {installed && <button className="primary" onClick={run('download')}>{t(s.error ? 'update.again' : 'update.download', { size: mb(s.total) })}</button>}
            <button className={installed ? undefined : 'primary'} onClick={run('page')}>{t(installed && !s.error ? 'update.page' : 'update.openPage')}</button>
            <button onClick={run('skip')}>{t('update.skip')}</button>
          </>
        )}
        {s.phase === 'downloading' && <button onClick={run('cancel')}>{t('update.cancel')}</button>}
        {s.phase === 'ready' && (
          <>
            <button className="primary" onClick={run('install')}>{t('update.install')}</button>
            <button onClick={run('page')}>{t(s.error === 'launch' ? 'update.openPage' : 'update.page')}</button>
          </>
        )}
        {(s.phase === 'available' || s.phase === 'ready') && <button onClick={() => setHidden(true)}>{t('update.later')}</button>}
      </div>
    </div>
  );
}
