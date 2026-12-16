/**
 * Server -> client InventoryTransaction (packet 30) inventory synchronization.
 *
 * The server sends a NORMAL transaction after a command changes an item (for example
 * `/enchant`) with a Container action for window 0 whose NewItem carries the new network
 * stack id and NBT. The transport must apply that action, otherwise subsequent
 * ItemStackRequests still use the old stack id and are rejected with status 49.
 */
import { Reader } from '../net/bytes.ts';

export interface InventoryItemInstance {
  netId: number;
  count: number;
  meta: number;
  stackId: number;
  blockRt: number;
  extra: Uint8Array;
}

export interface InventoryTransactionAction {
  sourceType: number;
  windowId?: number;
  sourceFlags?: number;
  slot: number;
  oldItem: InventoryItemInstance;
  newItem: InventoryItemInstance;
}

export interface ParsedInventoryTransaction {
  legacyRequestId: number;
  transactionType: number;
  actions: InventoryTransactionAction[];
}

const emptyItem = (): InventoryItemInstance => ({ netId: 0, count: 0, meta: 0, stackId: 0, blockRt: 0, extra: new Uint8Array() });

function readItem(r: Reader): InventoryItemInstance {
  const netId = r.zigzag();
  if (netId === 0) return emptyItem();
  const count = r.u16le();
  const meta = r.varint();
  const hasStackId = r.u8() !== 0;
  const stackId = hasStackId ? r.zigzag() : 0;
  const blockRt = r.zigzag();
  const extraLength = r.varint();
  const extra = r.bytes(extraLength);
  return { netId, count, meta, stackId, blockRt, extra };
}

/** Reads the legacy slot list when LegacyRequestID is present. */
function skipLegacySlots(r: Reader): void {
  const count = r.varint();
  for (let i = 0; i < count; i += 1) {
    r.u8(); // container id
    const slots = r.varint();
    for (let j = 0; j < slots; j += 1) r.u8();
  }
}

export function parseInventoryTransaction(packet: Uint8Array): ParsedInventoryTransaction {
  const r = new Reader(packet);
  if (r.varint() !== 30) throw new Error('Not an InventoryTransaction packet');
  const legacyRequestId = r.zigzag();
  if (legacyRequestId !== 0) skipLegacySlots(r);
  const transactionType = r.varint();
  const n = r.varint();
  const actions: InventoryTransactionAction[] = [];
  for (let i = 0; i < n; i += 1) {
    const sourceType = r.varint();
    let windowId: number | undefined;
    let sourceFlags: number | undefined;
    if (sourceType === 0 || sourceType === 99999) windowId = r.zigzag();
    else if (sourceType === 2) sourceFlags = r.varint();
    const slot = r.varint();
    const oldItem = readItem(r);
    const newItem = readItem(r);
    actions.push({ sourceType, ...(windowId !== undefined ? { windowId } : {}), ...(sourceFlags !== undefined ? { sourceFlags } : {}), slot, oldItem, newItem });
  }
  return { legacyRequestId, transactionType, actions };
}
