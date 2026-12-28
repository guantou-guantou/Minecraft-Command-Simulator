import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';
import { gameText } from '../src/ui/gameText.ts';

/**
 * What the game printed for verification/probes/10-world.mcsim (3.10.46 on iOS, 2026-12-28). The weather changes in C were seen once
 * each. Not checked here: the last output of the blocks, which the screenshots do not show.
 */
const PACK = parse(readFileSync(new URL('../verification/probes/10-world.mcsim', import.meta.url), 'utf8'));
const chat = (sim: Simulation) => sim.events.flatMap((e) => (e.type === 'chat' && !e.block ? [gameText(e.text, 'zh').replace(/\u00a7./g, '')] : []));

/** The receipts (`[!: ...]`) and the 成功 lines, by item: B01, B02, ... */
function run(chain: string, ticks: number, before?: (sim: Simulation) => void): { sim: Simulation; items: Record<string, string[]> } {
  const sim = new Simulation(PACK);
  sim.advance(3);
  before?.(sim);
  sim.activate(chain);
  sim.advance(ticks);
  const items: Record<string, string[]> = {};
  let at = '';
  for (const t of chat(sim)) {
    const m = /^([A-D]\d\d) (.*)$/.exec(t);
    if (m) {
      at = m[1];
      items[at] ??= [];
      if (m[2] === '成功') items[at].push('成功');
    } else if (at && t.startsWith('[!: ') && !t.includes('commandblockoutput')) items[at].push(t.slice(4, -1));
  }
  return { sim, items };
}

test('pack 10 A: a command block does not print the game rules it asks for; the list of all rules is one cut line', () => {
  const { sim, items } = run('rules', 10);
  assert.deepEqual(items, { A00: [] });
  assert.equal(sim.events.filter((e) => e.type === 'chat' && e.block && / = /.test(e.text)).length, 37);
  const typed = new Simulation(parse(''));
  assert.equal(typed.runCommand('/gamerule', null, [0, 0, 0]), true);
  assert.deepEqual(chat(typed), [
    'commandBlockOutput = true, doDayLightCycle = true, doEntityDrops = true, doFireTick = true, recipesUnlock = true, doLimitedCrafting = false, doMobLoot = true, doMobSpawning = true, '
    + 'doTileDrops = true, doWeatherCycle = true, drowningDamage = true, fallDamage = true, fireDamage = true, keepInventory = false, mobGriefing = true, pvp = true, showCoordinates = false, '
    + 'locatorBar = true, showDaysPlayed = false, naturalRegeneration = true, tntExplodes = true, sendCommandFeedback = true, maxCommandChainLength = 65535, doInsomnia = true, '
    + 'commandBlocksEnabled = true, randomTickSpeed = 1, doImmediateRespa...',
  ]);
});

test('pack 10 B: the clock', () => {
  const { sim, items } = run('clock', 120, (s) => { s.world.time = 8 * 24000 + 22217; });
  const now = (n: number) => `当前时间为${n}`;
  const { B11, ...rest } = items;
  assert.deepEqual(rest, {
    B00: [now(22218), '天数为8'],
    B01: ['已将时间设为217000', '成功', now(1000)],
    B02: ['已将时间设为222000', '成功', now(6000)],
    B03: ['已将时间设为228000', '成功', now(12000)],
    B04: ['已将时间设为229000', '成功', now(13000)],
    B05: ['已将时间设为234000', '成功', now(18000)],
    B06: ['已将时间设为239000', '成功', now(23000)],
    B07: ['将时间调快了48000', '成功', '天数为11', '已将时间设为1000', '天数为0', now(1000)],
    B08: ['已将时间设为14000', '成功', '天数为0', '已将时间设为25000', '天数为1'],
    B09: ['已将时间设为30000', '成功', '天数为1', now(6000)],
    B10: ['将时间调快了-1000', '成功', '天数为1', now(5000)],
    B12: ['已将时间设为13000', '成功', now(6000)],
    B13: [now(6000)],
    B14: ['成功', now(6000), now(6040)],
    B15: ['已将时间设为13000', '成功', now(6000)],
    B16: ['已将时间设为13000', '成功', now(6000)],
  });
  assert.deepEqual(B11.slice(1, 3), ['成功', '将时间调快了100']);
  assert.match(B11[0], /^游戏时间为\d+$/);
  assert.equal(B11[3], B11[0]);
  assert.equal(sim.world.gamerules.dodaylightcycle, true);
});

test('pack 10 C: the weather and what it turns into', () => {
  const [rain, thunder, clear] = ['雨天', '雷雨', '晴天'].map((w) => `天气状态是:${w}`);
  assert.deepEqual(run('weather', 700).items, {
    C01: [rain, rain, rain, thunder, thunder],
    C02: [rain, thunder, thunder, thunder],
    C03: [thunder, clear],
    C04: [clear, thunder],
    C05: [rain],
    C06: [rain, '成功'],
    C07: ['成功'],
  });
});

test('pack 10 D: the texts of the receipts', () => {
  assert.deepEqual(run('texts', 20).items, {
    D01: ['已将游戏难度设置为NORMAL', '成功'],
    D02: ['已将游戏难度设置为NORMAL', '成功'],
    D03: ['已将玩家的出生点设置为-1, 1, 0', '成功'],
    D04: ['已将玩家的出生点设置为16, 2, 19', '成功'],
    D05: ['已移除玩家的出生点', '成功'],
    D06: ['已将时长为1秒的迅捷效果应用于玩家', '成功'],
    D07: ['已移除玩家的所有效果', '成功'],
    D08: [],
    D09: ['已给予玩家 0点经验', '成功'],
    D10: ['已给予玩家 0点经验', '成功'],
    D11: ['已将声音“random.orb”播放给玩家', '成功'],
    D12: ['已停止给玩家播放所有声音', '成功'],
    D13: ['已将创建minecraft:heart_particle的请求发送给所有玩家。', '成功'],
    D14: ['标题命令执行成功', '成功'],
    D15: ['Titleraw命令执行成功', '成功'],
    D16: ['已添加16, 0, 16与31, 0, 31之间的常加载区域。', '1/10个常加载区域正在使用。', '成功'],
    D17: ['1/10个常加载区域正在使用。', '成功'],
    D18: ['0/10个常加载区域正在使用。', '成功'],
    D19: ['已成功找到位于8, 0, 18的方块。', '成功'],
    D20: ['已比较2个方块', '成功'],
    D21: ['目前有1/4名玩家在线:', '玩家', '成功'],
    D22: ['<跳跃>:1个已启用 | 0个已禁用', '成功'],
    D23: ['已停止以下玩家的视角震动:玩家', '成功'],
    D24: ['成功'],
  });
});

test('pack 10: typed in the chat', () => {
  const sim = new Simulation(parse('p = ent(type=player, pos=(0.5, -60, 0.5), name=玩家)'));
  const me = sim.findEntity('玩家')!;
  sim.world.time = 2 * 24000 + 14180;
  for (const c of ['/give @s diamond', '/gamerule pvp false', '/gamerule pvp true', '/abcdefg', '/time set day', '/weather clear', '/setworldspawn']) sim.runCommand(c, me, [...me.pos]);
  assert.deepEqual(chat(sim), [
    '你已被给予1个钻石', '已将1个钻石给予玩家', '游戏规则pvp已更新为false', '游戏规则pvp已更新为true', '未知的命令:abcdefg。请检查命令是否存在,以及你对它是否拥有使用权限。',
    '已将时间设为73000', '天气已设为晴天', '已将世界的出生点设置为0, -60, 0',
  ]);
});
