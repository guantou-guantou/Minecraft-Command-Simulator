/** NeteaseJson (packet 203): the log-in announce and other plain JSON events. */
import { Writer } from '../net/bytes.ts';

export const NeteaseJsonPacket = 203;

export interface LoginUidEvent {
  eventName: 'LOGIN_UID';
  resid: string;
  uid: string;
}

export const loginUid = (uid: string): LoginUidEvent => ({ eventName: 'LOGIN_UID', resid: '', uid });

/** Encodes a NeteaseJson packet body: `[0xcb] varint(length) json`. */
export function encodeNeteaseJson(value: unknown): Uint8Array {
  const text = JSON.stringify(value);
  const bytes = new TextEncoder().encode(text);
  return new Writer().u8(NeteaseJsonPacket).bytes(new Writer().varint(bytes.length).bytes(bytes).end()).end();
}
