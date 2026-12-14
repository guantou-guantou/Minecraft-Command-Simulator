import { ImporterPanel } from './ImporterPanel.tsx';
import type { Plugin } from '../host.ts';

export const importerPlugin: Plugin = {
  id: 'importer',
  name: 'Importer',
  version: '0.1.0',
  setup(api) {
    api.registerPanel({ id: 'panel', title: 'Import', category: 'deliver', keepAlive: true, render: (ctx) => <ImporterPanel ctx={ctx} /> });
  },
};
