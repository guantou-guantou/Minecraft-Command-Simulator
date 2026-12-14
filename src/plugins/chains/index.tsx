import { ChainsPanel } from './ChainsPanel.tsx';
import type { Plugin } from '../host.ts';

export const chainsPlugin: Plugin = {
  id: 'chains',
  name: 'command block chain view',
  version: '0.1.0',
  setup(api) {
    api.registerPanel({ id: 'panel', title: 'View', category: 'center', render: (ctx) => <ChainsPanel ctx={ctx} /> });
  },
};