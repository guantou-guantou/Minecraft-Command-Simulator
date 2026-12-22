import { PluginHost } from './host.ts';
import { chainsPlugin } from './chains/index.tsx';
import { profilePlugin } from './profile/index.tsx';
import { fmbePlugin } from './fmbe/index.tsx';
import { sdbePlugin } from './sdbe/index.tsx';
import { nxTreePlugin } from './nxtree/index.tsx';
import { particlePlugin } from './particles/index.tsx';
import { scoreboardPlugin } from './scoreboard/index.tsx';
import { structuresPlugin } from './structures/index.tsx';
import { testsPlugin } from './tests/index.tsx';

/** The plugins every build has. The importer is not one of them: only the desktop host (`builtin.ts`) installs it. */
export function createCommonHost(): PluginHost {
  const host = new PluginHost();
  host.install(nxTreePlugin);
  host.install(particlePlugin);
  host.install(chainsPlugin);
  host.install(profilePlugin);
  host.install(fmbePlugin);
  host.install(sdbePlugin);
  host.install(scoreboardPlugin);
  host.install(structuresPlugin);
  host.install(testsPlugin);
  return host;
}
