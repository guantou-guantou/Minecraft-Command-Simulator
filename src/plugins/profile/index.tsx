import { ProfilePanel } from './ProfilePanel.tsx';
import type { Plugin } from '../host.ts';

export const profilePlugin: Plugin = {
  id: 'profile',
  name: 'profile (what the commands cost)',
  version: '0.1.0',
  setup(api) {
    api.registerPanel({ id: 'panel', title: 'Profile', category: 'tools', render: (ctx) => <ProfilePanel ctx={ctx} /> });
  },
};