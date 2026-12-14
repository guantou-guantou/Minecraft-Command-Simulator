import { SdbePanel } from './SdbePanel.tsx';
import type { Plugin } from '../host.ts';

export const sdbePlugin: Plugin = {
  id: 'sdbe',
  name: 'SDBE (armor stand display entities)',
  version: '0.1.0',
  setup(api) {
    api.registerPanel({ id: 'panel', title: 'SDBE', category: 'tools', render: (ctx) => <SdbePanel ctx={ctx} /> });
  },
};
