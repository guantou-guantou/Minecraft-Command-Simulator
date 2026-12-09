/**
 * NetEase's private channel inside Bedrock: Bedrock packet id 200 (`0xc8`) carrying a
 * PyRpc frame, and packet id 203 (`0xcb`) carrying NeteaseJson.
 *
 * Frame layout (from ncbuilder `internal/netease/pyrpc_wire.go`, cross-checked there against
 * OmineDev/neomega-core and a real capture):
 *
 *     varint(msgpack length) | msgpack bytes | uint32 LE operation type
 *
 * The operation type is a fixed constant per direction; a reply must carry `0x05db23ae`.
 */
import { Reader, Writer, concat } from '../net/bytes.ts';
import { decodeMsgpack, encodeMsgpack } from '../net/msgpack.ts';

export const NeteasePacketId = { pyRpc: 200, json: 203 } as const;

export const PyRpcOp = { send: 0x05db23ae, recv: 0x0094d408 } as const;

export interface PyRpcFrame {
  value: unknown;
  /** Operation type read from the wire; `PyRpcOp.send` when inbound is malformed. */
  op: number;
}

export function encodePyRpc(value: unknown, op: number = PyRpcOp.send): Uint8Array {
  const packed = encodeMsgpack(value);
  const w = new Writer().varint(packed.length).bytes(packed);
  const tail = new Uint8Array(4);
  new DataView(tail.buffer).setUint32(0, op >>> 0, true);
  return concat(w.end(), tail);
}

export function decodePyRpc(payload: Uint8Array): PyRpcFrame {
  const r = new Reader(payload);
  const length = r.varint();
  if (length > r.remaining - 4) throw new RangeError(`PyRpc declares ${length} bytes, only ${Math.max(0, r.remaining - 4)} left`);
  const packed = r.bytes(length);
  const op = r.u32le();
  return { value: decodeMsgpack(packed), op };
}

/** Message names seen on the channel; `ModEventC2S` is the one the client sends. */
export const NeteaseMessage = {
  modEventS2C: 'ModEventS2C',
  modEventC2S: 'ModEventC2S',
  heartbeatS2C: 'S2CHeartBeat',
  heartbeatC2S: 'C2SHeartBeat',
} as const;
