/** Bedrock abilities packets used to keep the importer's bot in creative flight. */
import { Reader, Writer } from '../net/bytes.ts';

export const REQUEST_ABILITY_PACKET_ID = 184;
export const UPDATE_ABILITIES_PACKET_ID = 187;
export const ABILITY_FLYING = 9;
export const ABILITY_MAY_FLY = 10;

/** RequestAbility(184) bool payload; the float field is serialized even when the type is bool. */
export function buildRequestAbility(ability: number, value: boolean): Uint8Array {
  const w = new Writer();
  w.varint(REQUEST_ABILITY_PACKET_ID);
  w.zigzag(ability); // Ability is a signed varint32 (ZigZag), like the enum values in the docs.
  w.u8(1); // RequestAbilityPacketPayload::Type.Bool
  w.bool(value);
  w.f32le(0);
  return w.end();
}

export interface AbilitiesSnapshot {
  flying: boolean;
  mayFly: boolean;
  layers: Array<{ layer: number; abilities: number; values: number }>;
}

/** UpdateAbilities(187): read only the fields needed to tell whether creative flight is active. */
export function parseUpdateAbilities(packet: Uint8Array): AbilitiesSnapshot | null {
  try {
    const r = new Reader(packet);
    if (r.varint() !== UPDATE_ABILITIES_PACKET_ID) return null;
    r.u64le(); // target player raw id
    r.i8();    // player permission level
    r.u8();    // command permission
    const count = r.varint();
    if (count > 16) return null;
    const layers: AbilitiesSnapshot['layers'] = [];
    let flying = false;
    let mayFly = false;
    for (let i = 0; i < count; i += 1) {
      const layer = r.u16le();
      const abilities = r.u32le();
      const values = r.u32le();
      r.f32le(); // fly speed
      r.f32le(); // vertical fly speed
      r.f32le(); // walk speed
      layers.push({ layer, abilities, values });
      if ((abilities & (1 << ABILITY_MAY_FLY)) !== 0 && (values & (1 << ABILITY_MAY_FLY)) !== 0) mayFly = true;
      if ((abilities & (1 << ABILITY_FLYING)) !== 0 && (values & (1 << ABILITY_FLYING)) !== 0) flying = true;
    }
    return { flying, mayFly, layers };
  } catch {
    return null;
  }
}
