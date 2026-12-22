import type { PluginHost } from './host.ts';
import { createCommonHost } from './common.ts';
import { importerPlugin } from './importer/index.tsx';

/** The desktop app's plugins: the common ones plus the importer. */
export function createHost(): PluginHost {
  const host = createCommonHost();
  host.install(importerPlugin);
  return host;
}
