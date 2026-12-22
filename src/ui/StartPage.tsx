import { useEffect, useRef, useState } from 'react';
import { baseName } from './desktop.ts';
import { platform } from './platform.ts';
import type { FileActions } from './DocView.tsx';
import { Icon } from './Icon.tsx';
import { useT } from './I18n.tsx';
import { SettingsPanel, StartupSetting } from './Settings.tsx';

type StartFiles = Pick<FileActions, 'newDoc' | 'open' | 'openPath' | 'project'>;

function FileLinks({ files }: { files: StartFiles }) {
  const t = useT();
  const mod = navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl+';
  const caps = platform?.caps;
  return (
    <>
      <button className="startlink" onClick={files.newDoc}>
        <Icon name="newFile" /> {t('start.new')} {caps?.nativeShortcuts && <kbd>{mod}N</kbd>}
      </button>
      {caps?.project && <button className="startlink" onClick={() => files.project('new')}><Icon name="newProject" /> {t('project.new')}</button>}
      <button className="startlink" onClick={files.open}>
        <Icon name="folder" /> {t('start.open')} <kbd>{mod}O</kbd>
      </button>
      {caps?.project && <button className="startlink" onClick={() => files.project('open')}><Icon name="folder" /> {t('project.open')}</button>}
    </>
  );
}

export function EmptyWorkspace({ files, welcome }: { files: StartFiles; welcome: () => void }) {
  const t = useT();
  return (
    <main className="emptyworkspace">
      <div className="startlist">
        <FileLinks files={files} />
        <button className="startlink" onClick={welcome}><Icon name="home" /> {t('start.title')}</button>
      </div>
    </main>
  );
}

/** Keep both ends of long paths visible. The button title always contains the full path. */
function ParentPath({ parent }: { parent: string }) {
  const split = Math.max(parent.lastIndexOf('/'), parent.lastIndexOf('\\'));
  const at = split > 0 ? split : Math.floor(parent.length / 2);
  return <span className="recentpath"><span>{parent.slice(0, at)}</span><span>{parent.slice(at)}</span></span>;
}

export function StartPage({ files, resetLayout }: { files: StartFiles; resetLayout: () => void }) {
  const t = useT();
  const [recent, setRecent] = useState<{ path: string; parent: string; folder: boolean }[]>([]);
  const settings = useRef<HTMLDialogElement>(null);
  const refresh = async () => { if (platform?.caps.recent) setRecent(await platform.recentFiles()); };
  useEffect(() => { void refresh(); }, []);
  const [links, setLinks] = useState<{ title: string; url: string }[]>([]);
  useEffect(() => { void platform?.links?.().then(setLinks); }, []);
  const example = () => void platform?.openExample();
  return (
    <main className="startpage" aria-label={t('start.title')}>
      <div className="startinner">
        <h1>MC Command Simulator</h1>
        <div className="startcols">
          <section>
            <h2>{t('start.start')}</h2>
            <div className="startlist">
              <FileLinks files={files} />
              <button className="startlink" onClick={example}><Icon name="play" /> {t('start.example')}</button>
            </div>
          </section>
          {platform?.caps.recent && <section>
            <h2>{t('start.recent')}</h2>
            {recent.length === 0 && (
              <div className="startempty">
                {t('start.noRecent')}
                <button className="startlink" onClick={example}>{t('start.try')} <Icon name="arrowRight" size={15} /></button>
              </div>
            )}
            {recent.map(({ path, parent, folder }) => (
              <button key={path} className="startlink recentlink" title={path} onClick={async () => {
                await files.openPath(path);
                // The missing-file dialog can remove an entry without leaving Welcome.
                await refresh();
              }}>
                {folder && <Icon name="folder" size={16} />}
                <span className="recentname">{baseName(path)}</span>
                <ParentPath parent={parent} />
              </button>
            ))}
          </section>}
        </div>
        <nav className="starthelp">
          <button className="startlink" onClick={() => void platform?.openDoc('tutorial')}>
            <Icon name="info" size={16} /> {t('start.guide')} <kbd>F1</kbd>
          </button>
          <button className="startlink" onClick={() => settings.current?.showModal()}>
            <Icon name="gear" size={16} /> {t('cat.settings')}
          </button>
          {links.map((l) => <a key={l.url} className="startlink" href={l.url} target="_blank" rel="noopener noreferrer">{l.title} <Icon name="arrowRight" size={14} /></a>)}
        </nav>
        <dialog className="startsettings" ref={settings} aria-label={t('cat.settings')}>
          <header>
            <strong>{t('cat.settings')}</strong>
            <button aria-label={t('tab.close')} onClick={() => settings.current?.close()}><Icon name="close" /></button>
          </header>
          <SettingsPanel resetLayout={resetLayout} />
        </dialog>
        <footer><StartupSetting /></footer>
      </div>
    </main>
  );
}
