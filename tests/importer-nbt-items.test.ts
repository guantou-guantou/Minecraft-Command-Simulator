import assert from 'node:assert/strict';
import test from 'node:test';
import { byte, compound, int, list, short, string, type Nbt } from '../src/nbt/nbt.ts';
import { applyBlockEntity } from '../src/nbt/mcstructure.ts';
import type { BlockData } from '../src/engine/types.ts';
import { planImport } from '../src/importer/plan.ts';
import { parseInventoryTransaction } from '../src/importer/netease/inventory-transaction.ts';
import { makeConsoleBankLayout } from '../src/importer/netease/console.ts';
import { loadStructureFile } from '../src/importer/load.ts';

const at: [number, number, number] = [0, 64, 0];

function item(slot: number, name: string, count = 1, tag?: Nbt): Nbt {
  return compound({
    Slot: byte(slot), Count: byte(count), Name: string(name), Damage: short(0),
    ...(tag ? { tag } : {}),
  });
}

function chestWith(items: Nbt[]): Parameters<typeof planImport>[0][number] {
  const block: BlockData = { id: 'minecraft:chest', states: {} };
  applyBlockEntity(block, compound({ id: string('Chest'), Items: list(10, items) }));
  return { pos: [0, 0, 0], block };
}

const enchList = list(10, [
  compound({ id: short(9), lvl: short(5) }),
  compound({ id: short(17), lvl: short(3) }),
]);
const trimCompound = compound({ Material: string('gold'), Pattern: string('sentry') });
const swordEnchant = compound({ ench: enchList });
const trimTag = compound({ Trim: trimCompound });

test('planner：附魔、纹饰及命名组合物品生成控制台 NBT 规格', () => {
  const p = planImport([chestWith([
    item(0, 'minecraft:diamond_sword', 1, swordEnchant),
    item(1, 'minecraft:diamond_chestplate', 1, trimTag),
    item(2, 'minecraft:diamond_chestplate', 1, compound({
      display: compound({ Name: string('守卫胸甲') }),
      ench: enchList,
      Trim: trimCompound,
    })),
  ])], [], { at, nbtItems: true });
  assert.equal(p.degraded.length, 0);
  assert.equal(p.consoleContainers.length, 1);
  assert.deepEqual(p.consoleContainers[0].items, [
    { slot: 0, id: 'minecraft:diamond_sword', count: 1, data: 0, enchantments: { sharpness: 5, unbreaking: 3 } },
    { slot: 1, id: 'minecraft:diamond_chestplate', count: 1, data: 0, trim: { material: 'gold', pattern: 'sentry' } },
    { slot: 2, id: 'minecraft:diamond_chestplate', count: 1, data: 0, customName: '守卫胸甲', enchantments: { sharpness: 5, unbreaking: 3 }, trim: { material: 'gold', pattern: 'sentry' } },
  ]);
});

test('planner：0 值 RepairCost/Damage 不会阻止名称与附魔物品走工作台', () => {
  const repaired = compound({
    RepairCost: int(0),
    Damage: short(0),
    display: compound({ Name: string('测试名') }),
    ench: enchList,
  });
  const p = planImport([chestWith([
    item(0, 'minecraft:book', 2, compound({ RepairCost: int(0), display: compound({ Name: string('绝密文档') }) })),
    item(1, 'minecraft:diamond_sword', 1, repaired),
  ])], [], { at, nbtItems: true });
  assert.equal(p.degraded.length, 0);
  assert.equal(p.consoleContainers.length, 1);
  assert.deepEqual(p.consoleContainers[0].items, [
    { slot: 0, id: 'minecraft:book', count: 2, data: 0, customName: '绝密文档' },
    { slot: 1, id: 'minecraft:diamond_sword', count: 1, data: 0, customName: '测试名', enchantments: { sharpness: 5, unbreaking: 3 } },
  ]);
});

test('planner：非 0 RepairCost/Damage 仍降级，避免丢掉损坏或铁砧费用数据', () => {
  const p = planImport([chestWith([
    item(0, 'minecraft:book', 1, compound({ RepairCost: int(3), display: compound({ Name: string('贵书') }) })),
    item(1, 'minecraft:book', 1, compound({ Damage: short(1), display: compound({ Name: string('旧书') }) })),
  ])], [], { at, nbtItems: true });
  assert.equal(p.degraded.length, 1);
  assert.equal(p.consoleContainers.length, 0);
});

test('planner：默认方块物品 Block 元数据与 plain banner Type=0 可以忽略并命名', () => {
  const bell = compound({
    Slot: byte(0), Count: byte(7), Name: string('minecraft:bell'), Damage: short(0), WasPickedUp: byte(0),
    Block: compound({
      name: string('minecraft:bell'),
      states: compound({ attachment: string('standing'), direction: int(0), toggle_bit: byte(0) }),
      version: int(18168865),
    }),
    tag: compound({ RepairCost: int(0), display: compound({ Name: string('金表') }) }),
  });
  const conduit = compound({
    Slot: byte(1), Count: byte(22), Name: string('minecraft:conduit'), Damage: short(0), WasPickedUp: byte(0),
    Block: compound({ name: string('minecraft:conduit'), states: compound({}), version: int(18168865) }),
    tag: compound({ RepairCost: int(0), display: compound({ Name: string('电芯模块') }) }),
  });
  const banner = compound({
    Slot: byte(3), Count: byte(1), Name: string('minecraft:banner'), Damage: short(1), WasPickedUp: byte(0),
    tag: compound({ Type: int(0), RepairCost: int(0), display: compound({ Name: string('红色门禁卡') }) }),
  });
  const p = planImport([chestWith([bell, conduit, banner])], [], { at, nbtItems: true });
  assert.equal(p.degraded.length, 0);
  assert.deepEqual(p.consoleContainers[0].items, [
    { slot: 0, id: 'minecraft:bell', count: 7, data: 0, customName: '金表' },
    { slot: 1, id: 'minecraft:conduit', count: 22, data: 0, customName: '电芯模块' },
    { slot: 3, id: 'minecraft:banner', count: 1, data: 1, customName: '红色门禁卡' },
  ]);
});

test('planner：非默认方块状态和非零 Banner Type 仍降级', () => {
  const hangingBell = compound({
    Slot: byte(0), Count: byte(1), Name: string('minecraft:bell'), Damage: short(0), WasPickedUp: byte(0),
    Block: compound({
      name: string('minecraft:bell'),
      states: compound({ attachment: string('hanging'), direction: int(0), toggle_bit: byte(0) }),
      version: int(18168865),
    }),
    tag: compound({ display: compound({ Name: string('挂钟') }) }),
  });
  const typedBanner = compound({
    Slot: byte(1), Count: byte(1), Name: string('minecraft:banner'), Damage: short(1), WasPickedUp: byte(0),
    tag: compound({ Type: int(1), display: compound({ Name: string('奇数旗帜') }) }),
  });
  const p = planImport([chestWith([hangingBell, typedBanner])], [], { at, nbtItems: true });
  assert.equal(p.degraded.length, 1);
  assert.equal(p.consoleContainers.length, 0);
});

test('planner：nbtItems 关闭、未知 NBT、多件附魔堆叠会降级而不会变成普通物品', () => {
  const cells = [chestWith([
    item(0, 'minecraft:diamond_sword', 1, swordEnchant),
    item(1, 'minecraft:apple', 2, swordEnchant),
    item(2, 'minecraft:apple', 1, compound({ display: compound({ Name: string('徽记'), Lore: list(8, [string('x')]) }) })),
    item(3, 'minecraft:apple', 1),
  ])];
  const off = planImport(cells, [], { at });
  assert.equal(off.consoleContainers.length, 0);
  assert.equal(off.degraded.length, 1);
  const on = planImport(cells, [], { at, nbtItems: true });
  assert.equal(on.consoleContainers.length, 1);
  assert.equal(on.degraded.length, 1);
  assert.deepEqual(on.consoleContainers[0].items.map((v) => v.slot), [0, 3]);
  const writes = on.phases.flatMap((phase) => phase.batches.flat()).filter((cmd) => cmd.startsWith('replaceitem'));
  assert.deepEqual(writes, []);
});

test('InventoryTransaction(30) 能解析命令改物品后的 window0 新 stack id', () => {
  const hex = '1e000003030000b80501000000001cffff010a000003060044616d616765000000000000000000000000000301b805010000000047ffff010a000003060044616d61676500000000090400656e63680a01000000020200696409000203006c766c0500080a006d6f64456e6368616e7400000000000000000000000000000000b80501000000001cffff010a000003060044616d61676500000000000000000000000000b80501000001b681010047ffff010a000003060044616d61676500000000090400656e63680a01000000020200696409000203006c766c0500080a006d6f64456e6368616e74000000000000000000000000';
  const parsed = parseInventoryTransaction(Buffer.from(hex, 'hex'));
  assert.equal(parsed.transactionType, 0);
  assert.equal(parsed.actions.length, 3);
  const update = parsed.actions.find((action) => action.sourceType === 0 && action.windowId === 0 && action.slot === 0);
  assert.ok(update);
  assert.equal(update.newItem.netId, 348);
  assert.equal(update.newItem.count, 1);
  assert.equal(update.newItem.stackId, 8283);
  assert.ok(Buffer.from(update.newItem.extra).includes(Buffer.from('ench')));
});

test('固定控制台布局给锻造台留出独立位置和站位', () => {
  const l = makeConsoleBankLayout(100, -40, 200);
  const used = [l.anvil, l.container, l.staging, ...l.sources, ...l.signs, ...l.signStands];
  assert.equal(used.some((p) => p.every((v, i) => v === l.smithing[i])), false);
  assert.equal(used.some((p) => p.every((v, i) => v === l.smithingStand[i])), false);
});

test('BDX 夹具：真实压缩文件经过 loader/planner 得到附魔剑、纹饰甲和普通苹果', () => {
  const loaded = loadStructureFile('tests/fixtures/enchant-trim-test.bdx');
  assert.equal(loaded.format, 'bdx');
  assert.equal(loaded.warnings.length, 0);
  const p = planImport(loaded.cells, [], { at, nbtItems: true });
  assert.equal(p.degraded.length, 0);
  assert.equal(p.consoleContainers.length, 1);
  assert.deepEqual(p.consoleContainers[0].items, [
    { slot: 0, id: 'minecraft:diamond_sword', count: 1, data: 0, enchantments: { sharpness: 5, unbreaking: 3 } },
    { slot: 1, id: 'minecraft:diamond_chestplate', count: 1, data: 0, trim: { material: 'gold', pattern: 'sentry' } },
    { slot: 2, id: 'minecraft:apple', count: 5, data: 0 },
  ]);
});
