import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import { I18nProvider } from './I18n.tsx';
import { iconUri } from './icons.ts';
import './styles.css';

for (const name of ['ok', 'warning', 'error', 'info'] as const) document.documentElement.style.setProperty(`--icon-${name}`, iconUri(name));

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <I18nProvider>
      <App />
    </I18nProvider>
  </ErrorBoundary>,
);
