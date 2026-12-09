/**
 * How a command reaches a NetEase rental server.
 *
 * The standard Bedrock `CommandRequest` packet is not accepted there (ncbuilder, MIT, records that the
 * first `fill` drops the connection). Commands travel through the server's AI command module as a PyRpc
 * message instead; the shape is the one in ncbuilder's `internal/netease/aicommand.go`:
 *
 *     ["ModEventC2S", ["Minecraft", "aiCommand", "ExecuteCommandEvent", {"cmd": "<command>", "uuid": "<uuid>"}], nil]
 *
 * The module is `aiCommand`; `aiPartnerCommand` is the name used by the permission events.
 *
 * What ncbuilder does not say, and a live server has to confirm: the command text is sent as
 * `execute run <command>`, and a command that places things (fill, setblock, clone, ...) is wrapped as
 * `execute run execute as @a[name="<bot>"] at @s run <command>` when the bot's name is known, so that relative
 * coordinates land on the bot. `NC_AI_PREFIX=0` sends the bare command; `NC_AI_WRAP_BOT=0` skips the wrapper.
 */
import { encodePyRpc } from './frame.ts';

export const AICommand = { module: 'aiCommand', event: 'ExecuteCommandEvent' } as const;

export const aiCommandValue = (command: string, requestId: string): unknown => [
  'ModEventC2S',
  ['Minecraft', AICommand.module, AICommand.event, { cmd: command, uuid: requestId }],
  null,
];

export const AI_COMMAND_PREFIX = 'execute run ';
const PLACING = /^(fill|setblock|summon|clone|tp|particle)\b/;

export const encodeAiCommand = (command: string, requestId: string, botName?: string): Uint8Array => {
  const bare = command.trim().replace(/^\//, '');
  const wrap = botName !== undefined && botName !== '' && process.env.NC_AI_WRAP_BOT !== '0' && PLACING.test(bare);
  const text = process.env.NC_AI_PREFIX === '0' ? bare : wrap ? `${AI_COMMAND_PREFIX}execute as @a[name="${botName}"] at @s run ${bare}` : `${AI_COMMAND_PREFIX}${bare}`;
  return encodePyRpc(aiCommandValue(text, requestId));
};

/** A random (version 4) UUID string, the form the server echoes back in its receipt. */
export const newUuid = (): string => crypto.randomUUID();
