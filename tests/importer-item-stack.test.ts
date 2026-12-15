import assert from 'node:assert/strict';
import test from 'node:test';
import { pickRenamedInventoryStack, type StackResponseItem } from '../src/importer/netease/item-stack.ts';
import { buildConsoleCommands, cleanupConsoleCommands, cloneCommand, makeConsoleLayout } from '../src/importer/netease/console.ts';

const slot = (container: number, index: number, count: number, stackId: number, customName = ''): StackResponseItem => ({
  container,
  slot: index,
  count,
  stackId,
  customName,
});

test('148 响应：改名物品按槽位从背包（12/29）取出，忽略光标和空格', () => {
  const containers = [
    slot(0, 8, 0, 0),
    slot(60, 8, 1, 900, '改名'),
    slot(12, 8, 1, 910, '改名'),
    slot(29, 9, 1, 911, '别的东西'),
  ];
  assert.deepEqual(pickRenamedInventoryStack(containers, 8, '改名'), containers[2]);
  assert.equal(pickRenamedInventoryStack([containers[1], containers[3]], 8, '改名'), null);
});

test('148 响应：槽位找不到时按 custom_name 兜底', () => {
  const containers = [slot(29, 3, 1, 912, '改名'), slot(29, 4, 1, 913, '其它')];
  assert.deepEqual(pickRenamedInventoryStack(containers, 8, '改名'), containers[0]);
  assert.equal(pickRenamedInventoryStack(containers, 8, '不存在'), null);
});

test('console：铁砧与容器分开，平台建在目标上方', () => {
  const layout = makeConsoleLayout([0, 100, 0], [2, 100, 2], 16);
  assert.equal(layout.floorY, 116);
  assert.notDeepEqual(layout.anvil, layout.container);
  assert.equal(layout.anvil[1], layout.floorY + 1);
  assert.equal(layout.container[1], layout.floorY + 1);
});

test('console：搭建、克隆和清理命令的形状', () => {
  const layout = makeConsoleLayout([0, 100, 0], [0, 100, 0], 16);
  const cmds = buildConsoleCommands(layout);
  assert.ok(cmds.includes(`fill ${layout.minX} ${layout.floorY} ${layout.minZ} ${layout.maxX} ${layout.floorY} ${layout.maxZ} minecraft:stone`));
  // 铁砧和箱子正下方各有一块独立支撑，不依赖 fill 覆盖整个平台。
  assert.ok(cmds.includes(`setblock ${layout.anvil[0]} ${layout.anvil[1] - 1} ${layout.anvil[2]} minecraft:stone`));
  assert.ok(cmds.includes(`setblock ${layout.container[0]} ${layout.container[1] - 1} ${layout.container[2]} minecraft:stone`));
  assert.ok(cmds.includes(`setblock ${layout.anvil.join(' ')} anvil`));
  assert.ok(cmds.includes(`setblock ${layout.container.join(' ')} chest`));
  assert.equal(cloneCommand(layout.container, [0, 100, 0]), `clone ${layout.container.join(' ')} ${layout.container.join(' ')} 0 100 0 masked move`);
  assert.equal(cleanupConsoleCommands(layout).length, 1);
});

test('console：平台材质可切换，非法 id 不生成命令', () => {
  const layout = makeConsoleLayout([0, 100, 0], [0, 100, 0], 16);
  const cmds = buildConsoleCommands(layout, 'minecraft:obsidian');
  assert.ok(cmds.every((cmd) => !cmd.endsWith(' stone')));
  assert.ok(cmds.includes(`setblock ${layout.anvil[0]} ${layout.anvil[1] - 1} ${layout.anvil[2]} minecraft:obsidian`));
  assert.throws(() => buildConsoleCommands(layout, 'minecraft:stone; say hi'), /单个方块 id/);
});
