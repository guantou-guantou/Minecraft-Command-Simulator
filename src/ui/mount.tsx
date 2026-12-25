import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import { I18nProvider } from './I18n.tsx';
import { iconUri } from './icons.ts';
import type { PluginHost } from '../plugins/host.ts';
import './styles.css';

/** Renders the app into #root with the given plugins (the desktop and web entries pass different ones), and `extra` next to it. */
export function mount(host: PluginHost, extra?: ReactNode): void {
  for (const name of ['ok', 'warning', 'error', 'info'] as const) document.documentElement.style.setProperty(`--icon-${name}`, iconUri(name));
  createRoot(document.getElementById('root')!).render(
    <ErrorBoundary>
      <I18nProvider>
        <App host={host} />
        {extra}
      </I18nProvider>
    </ErrorBoundary>,
  );
}
