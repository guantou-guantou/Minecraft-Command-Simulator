import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';
import { gameText } from '../src/ui/gameText.ts';

/**
 * What the game printed for verification/probes/07-items.mcsim (3.10.39 on iOS, creative mode, 2026-12-24).
 */
const PACK = parse(readFileSync(new URL('../verification/probes/07-items.mcsim', import.meta.url), 'utf8'));

const chat = (sim: Simulation, from: number, blockErrors = false) =>
  sim.events.slice(from).flatMap((e) => (e.type === 'chat' && (blockErrors || !e.block) ? [gameText(e.text, 'zh').replace(/\u00a7./g, '')] : []));

/** Per test: the lines after its title, with the receipts and `成功` kept in order. */
function results(group: string): Record<string, string[]> {
  const sim = new Simulation(PACK);
  sim.advance(3);
  sim.activate('ready');
  sim.advance(2);
  const from = sim.events.length;
  sim.activate(group);
  sim.advance(40);
  const out: Record<string, string[]> = {};
  let id = '';
  for (const text of chat(sim, from)) {
    if (/commandblockoutput|====/.test(text)) continue;
    const m = /^([A-F]\d\d) (.*)$/.exec(text);
    if (m && m[1] !== id) out[(id = m[1])] = [];
    else if (id) out[id].push(m ? m[2] : text);
  }
  return out;
}

const given = (n: number, item: string) => [`你已被给予${n}个${item}`, `[!: 已将${n}个${item}给予玩家]`, '成功'];

test('pack 07 A: give merges stacks first, then fills the hotbar and the inventory from the left', () => {
  assert.deepEqual(results('give'), {
    A01: [...given(5, '钻石'), '快捷栏 0：5 个'],
    A02: [...given(5, '钻石'), '快捷栏 3：10 个'],
    A03: [...given(3, '钻石'), '背包 10：8 个'],
    A04: [...given(3, '钻石'), '快捷栏 2：64 个', '快捷栏 5：61 个'],
    A05: [...given(3, '钻石'), '背包 0：3 个'],
    A06: [...given(5, '箭'), '快捷栏 0：5 个', '副手：10 个'],
    A07: [...given(100, '石头'), '快捷栏 0：64 个', '快捷栏 1：36 个'],
    A08: [...given(20, '末影珍珠'), '快捷栏 0：16 个', '快捷栏 1：4 个'],
    A09: [...given(3, '钻石剑'), '快捷栏 0：1 个', '快捷栏 1：1 个', '快捷栏 2：1 个', '你已被给予2304个圆石'],
    A10: given(1, '钻石'),
    A11: [],
    A12: [...given(1, '钻石剑'), '数据值是 100'],
    A13: ['快捷栏 0：5 个'],
    A14: [...given(5, '钻石'), '快捷栏 0：5 个', '快捷栏 1：5 个'],
    A15: [],
  });
});

test('pack 07 B: clear', () => {
  const gone = (n: number) => [`[!: 已移除玩家玩家的${n}个物品]`, '成功'];
  assert.deepEqual(results('clear'), {
    B01: [], B02: [], B03: gone(10), B04: ['[!: 已在玩家玩家身上找到10个匹配的物品]', '成功', '还是 10 个'],
    B05: [...gone(1), '快捷栏 0：1 个', '背包 0：2 个', '副手：2 个'], B06: [...gone(3), '背包 0：1 个', '副手：2 个'],
    B07: [...gone(3), '快捷栏 5：1 个'], B08: gone(2), B09: gone(2), B10: [...gone(1), '数据值 100 的还在'], B11: gone(2), B12: [...gone(2), '末影箱里还在'],
  });
});

test('pack 07 C: replaceitem entity', () => {
  const put = (item: string, n: number, slot = 'slot.hotbar', i = 0, who = '玩家') => [`[!: 已用${item}个${n}替换了${who}的${slot}的第${i}个槽位]`, '成功'];
  assert.deepEqual(results('entity'), {
    C01: [...put('钻石', 5), '快捷栏 0：5 个'], C02: [...put('钻石', 5), '快捷栏 0：5 个'], C03: ['快捷栏 0：5 个'], C04: [...put('钻石', 5), '快捷栏 0：5 个'],
    C05: [...put('石头', 1), '快捷栏 0：1 个'], C06: put('空气', 1), C07: put('空气', 1), C08: [], C09: [...put('钻石', 1, 'slot.inventory', 26), '背包 26：1 个'], C10: [],
    C11: [], C12: [...put('钻石剑', 2), '快捷栏 0：1 个'], C13: ['快捷栏 0：5 个'], C14: [...put('钻石', 5, 'slot.weapon.mainhand'), '主手：5 个', '在快捷栏里'],
    C15: [...put('钻石', 5, 'slot.weapon.offhand'), '副手：5 个'], C16: [...put('钻石', 5, 'slot.armor.head'), '头：5 个'], C17: [...put('铁靴子', 1, 'slot.armor.head'), '头：1 个'],
    C18: [...put('钻石', 5, 'slot.enderchest'), '末影箱 0：5 个'], C19: [...put('钻石', 1, 'slot.weapon.mainhand', 0, 'vp7'), '主手有钻石'], C20: [],
    C21: [...put('绿宝石', 1, 'slot.weapon.mainhand', 0, 'vp7'), '空手的拿到了'], C22: [],
  });
});

test('pack 07 D: replaceitem block', () => {
  const put = (item: string, n: number, i: number) => [`[!: 已用${item}个${n}替换了slot.container的第${i}个槽位]`, '成功'];
  assert.deepEqual(results('block'), {
    D01: put('钻石', 5, 0), D02: put('钻石', 5, 0), D03: [], D04: put('石头', 1, 1), D05: put('空气', 1, 1), D06: put('空气', 1, 2), D07: put('钻石', 1, 26), D08: [], D09: [], D10: [],
    D11: put('钻石', 1, 4), D12: [], D13: put('铁矿石', 1, 0), D14: put('钻石', 1, 2), D15: put('钻石', 1, 26), D16: [], D17: [], D18: put('钻石', 1, 27),
  });
});

test('pack 07 E: hasitem', () => {
  const r = results('hasitem');
  assert.deepEqual(r, {
    E01: ['quantity=5 成立', '不写数量成立'], E02: ['4..6 成立', '!3 成立'], E03: ['quantity=0 成立', '..3 成立'], E04: ['副手的箭：会', '头上的头盔：会'],
    E05: ['slot.hotbar 成立', 'slot.hotbar 里 3 个成立', 'slot.hotbar slot=0 成立', 'slot=0..3 成立', 'slot.inventory slot=4 成立'],
    E06: ['不写 data 成立', 'data=100 成立'], E07: [], E08: ['钻石和箭：成立'],
  });
});

test('pack 07 F: enchant', () => {
  const ok = ['[!: 已将魔咒应用于玩家的物品上]', '成功'];
  const works = ['F02', 'F05', 'F11', 'F12', 'F13', 'F17', 'F18', 'F19', 'F20', 'F21', 'F22', 'F23'];
  const want: Record<string, string[]> = {};
  for (let i = 1; i <= 23; i++) {
    const id = `F${String(i).padStart(2, '0')}`;
    want[id] = works.includes(id) ? ok : [];
  }
  want.F24 = ['[!: 已将魔咒应用于vp7的物品上]', '成功'];
  assert.deepEqual(results('enchant'), want);
});

test('pack 07: the messages of the commands typed in the chat', () => {
  const sim = new Simulation(parse('p = ent(type=player, pos=(0, 1, 0), name=我)'));
  const say = (cmd: string) => {
    const from = sim.events.length;
    sim.runCommand(cmd, sim.world.entities[0], [0, 1, 0]);
    return chat(sim, from);
  };
  const refused = ['无法向我指定的目标物品添加选定魔咒'];
  assert.deepEqual(say('/give @s diamond_sword'), ['你已被给予1个钻石剑', '已将1个钻石剑给予我']);
  assert.deepEqual(say('/enchant @s sharpness 3'), ['已将魔咒应用于我的物品上']);
  assert.deepEqual(say('/enchant @s sharpness 2'), refused);
  assert.deepEqual(say('/enchant @s sharpness 6'), ['你输入的数字(6)太大了，至多为5', '锋利不支持等级6']);
  assert.deepEqual(say('/enchant @s protection 1'), refused);
  assert.deepEqual(say('/replaceitem entity @s slot.hotbar 9 stone'), ['无法替换第9个槽位，必须是介于0和8之间的值。']);
  assert.deepEqual(say('/replaceitem entity @s slot.hotbar 1 stone 65'), ['你输入的数字(65)太大了，至多为64']);
  assert.deepEqual(say('/clear @s bedrock'), ['未能从玩家我找到任何物品']);
  assert.deepEqual(sim.world.entities[0].items['slot.hotbar:0'].components['minecraft:enchantments'], { sharpness: 3 });
});

test('pack 07, the retest: a large chest is one container, and three more messages', () => {
  const sim = new Simulation(parse('p = ent(type=player, pos=(0, 1, 0), name=我)'));
  const say = (cmd: string) => {
    const from = sim.events.length;
    const ok = sim.runCommand(cmd, sim.world.entities[0], [0.5, 1, 0.5]);
    return [ok, ...chat(sim, from)];
  };
  assert.deepEqual(say('/enchant @s sharpness'), [false, '我未手持任何物品']);
  for (const data of [1, 2, 3, 4, 5]) assert.deepEqual(say(`/give @s arrow 5 ${data}`), [false, '命令语法无效：不存在具有该数值的arrow']);
  assert.equal(say('/give @s arrow 5 6')[0], true);
  assert.deepEqual(say('/replaceitem entity @s slot.hotbar 0 keep stone'), [false, '无法用石头个1替换slot.hotbar的第0个槽位']);
  say('/setblock ~2 ~ ~ chest');
  say('/setblock ~3 ~ ~ chest');
  say('/replaceitem block ~2 ~ ~ slot.container 0 stone');
  say('/replaceitem block ~3 ~ ~ slot.container 0 dirt');
  assert.deepEqual(say('/replaceitem block ~2 ~ ~ slot.container 27 diamond'), [true, '已用钻石个1替换了slot.container的第27个槽位']);
  const items = (x: number) => Object.entries(sim.world.getBlockData([x, 1, 0]).items ?? {}).map(([k, v]) => `${k} ${v.id}`);
  // The dirt replaced the stone, and it fell out when the western chest was broken; the diamond did not.
  assert.deepEqual([items(2), items(3)], [['slot.container:0 minecraft:dirt'], ['slot.container:0 minecraft:diamond']]);
  assert.equal(say('/replaceitem block ~2 ~ ~ slot.container 54 stone')[0], false);
});
