import type { ImporterYamlConfig } from '../../ui/desktop.ts';

export interface ServerFields { serverNumber: string; serverId: string; serverPassword: string }

/**
 * The server fields of the panel after loading a YAML config. The id and the password belong to one server:
 * when the file names another one, what it leaves out is emptied instead of kept from the server before.
 */
export function serverFields(current: ServerFields, config: ImporterYamlConfig): ServerFields {
  const moved = config.serverNumber !== undefined && config.serverNumber !== current.serverNumber;
  return {
    serverNumber: config.serverNumber ?? current.serverNumber,
    serverId: config.serverId ?? (moved ? '' : current.serverId),
    serverPassword: config.serverPassword ?? (moved ? '' : current.serverPassword),
  };
}
