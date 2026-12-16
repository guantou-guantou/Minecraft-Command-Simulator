/** BlockPickRequest(34): the same packet the vanilla client sends for middle-click / Ctrl+middle-click. */
import { Writer } from '../net/bytes.ts';

export const BLOCK_PICK_REQUEST_PACKET_ID = 34;

export interface BlockPickRequest {
  pos: [number, number, number];
  /** Ctrl+middle-click in creative: copy the block entity data into the picked item. */
  withData: boolean;
  /** Protocol 898: the held hotbar slot at the time of the pick (newer docs call the byte Max Slots). */
  hotbarSlot: number;
}

export function buildBlockPickRequest(req: BlockPickRequest): Uint8Array {
  const w = new Writer();
  w.varint(BLOCK_PICK_REQUEST_PACKET_ID);
  // BlockPickRequest carries BlockPos as three signed varints; a y written as varuint
  // lands on the wrong block (verified on 2026-12-17: y=200 needs zigzag 400).
  w.zigzag(req.pos[0]);
  w.zigzag(req.pos[1]);
  w.zigzag(req.pos[2]);
  w.bool(req.withData);
  w.u8(req.hotbarSlot & 0xff);
  return w.end();
}
