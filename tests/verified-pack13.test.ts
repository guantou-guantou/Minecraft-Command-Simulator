import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '../src/language/parser.ts';
import type { Vec3 } from '../src/language/types.ts';
import { exportSceneBlocks } from '../src/engine/scene-export.ts';
import { Simulation } from '../src/engine/simulation.ts';
import { bdxToCells, buildBdx, parseBdx } from '../src/bdx/bdx.ts';
import { prepareBdxCells } from '../src/bdx/scene.ts';
import { cellsToMcsim } from '../src/convert/to-mcsim.ts';
import { gameText } from '../src/ui/gameText.ts';

/**
 * verification/probes/13-bdx.mcsim, exported as a BDX file and read back, does here what the imported file did in the game (3.10.46 on
 * iOS, 2026-12-28, with the importer of MCCS).
 */
const scene = exportSceneBlocks(parse(readFileSync(new URL('../verification/probes/13-bdx.mcsim', import.meta.url), 'utf8')));
const prepared = prepareBdxCells(scene.cells, scene.entities, { entityCommands: true, selfDestruct: true });
const back = bdxToCells(parseBdx(buildBdx(prepared.cells).content));

function press(sim: Simulation, pos: Vec3, ticks: number): string[] {
  const from = sim.events.length;
  sim.activateAt(pos);
  sim.advance(ticks);
  return sim.events.slice(from).flatMap((e) => (e.type === 'chat' && !e.block ? [gameText(e.text, 'zh').replace(/\u00a7./g, '')] : [])).filter((t) => !t.includes('commandblockoutput') && !t.includes('===='));
}

test('pack 13: blocks, containers, command blocks and entities survive the BDX file', () => {
  assert.deepEqual(back.warnings, []);
  const script = cellsToMcsim(back.cells, [], { offset: [0, 0, 0], fills: true, entities: false, source: '13-bdx.bdx' }).text;
  const sim = new Simulation(parse(`${script}\nplayer = ent(type=player, pos=(0.5, 1, 1.5), name=玩家)\n`));
  sim.advance(3);
  const at = (x: number, y: number, z: number): Vec3 => [x + 1, y, z + 1];
  assert.deepEqual(press(sim, at(0, 1, 2), 80), ['A 组：20 项里符合 20 项（箱子的 3 项只在不对时打印）']);
  assert.deepEqual(press(sim, prepared.helper!.head!, 20), [
    '[!: 已为展示 1添加了标签“mcsim_tmp”]', '[!: 已为展示 1添加了标签“bdx1”]', '[!: 已为展示 1添加了标签“bdx2”]',
    '[!: 已用钻石剑个1替换了展示 1的slot.weapon.mainhand的第0个槽位]', '[!: 已用铁头盔个1替换了展示 1的slot.armor.head的第0个槽位]', '[!: 已移除展示 1的标签“mcsim_tmp”]',
    '[!: 已为twin添加了标签“mcsim_tmp”]', '[!: 已为twin添加了标签“ta”]', '[!: 已为twin添加了标签“mcsim_old”]', '[!: 已移除twin的标签“mcsim_tmp”]',
    '[!: 已为twin添加了标签“mcsim_tmp”]', '[!: 已为twin添加了标签“tb”]', '[!: 已移除twin的标签“mcsim_tmp”]',
    '[!: 已为盔甲架添加了标签“mcsim_tmp”]', '[!: 已为盔甲架添加了标签“noname”]', '[!: 已移除盔甲架的标签“mcsim_tmp”]',
    '[!: 已移除twin的标签“mcsim_old”]', '[!: 已填充23个方块]',
  ]);
  assert.deepEqual(press(sim, at(0, 1, 10), 20), ['B 组：7 项里符合 7 项']);
});
