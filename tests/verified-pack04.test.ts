import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '../src/language/parser.ts';
import type { Vec3 } from '../src/language/types.ts';
import { Simulation } from '../src/engine/simulation.ts';
import { gameText } from '../src/ui/gameText.ts';

/**
 * What the game printed for verification/probes/04-timing.mcsim (3.10.38 on iOS, 2026-12-23).
 * The simulator has no redstone, so the test plays the redstone blocks: a command block next to one gets (or loses) its signal two
 * ticks after the block was placed (or removed), as measured in the game.
 * Not simulated: a delayed chain block in another chunk can run one tick early (it depends on which chunk the game ticks first), so
 * `cha3` is +5 in the game and +6 here, and the 40 ticks of the main chain of group A took 38.
 */
const PROGRAM = parse(readFileSync(new URL('../verification/probes/04-timing.mcsim', import.meta.url), 'utf8'));
const SIDES: Vec3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

function run(chain: string): { tick: number; text: string }[] {
  const sim = new Simulation(PROGRAM);
  const world = sim.world;
  const signals: { tick: number; pos: Vec3; on: boolean }[] = [];
  const set = world.setBlock.bind(world);
  const powers = (id: string) => id.endsWith('redstone_block');
  world.setBlock = ((pos: Vec3, id: string, ...rest: unknown[]) => {
    const was = powers(world.getBlock(pos));
    const result = (set as (...a: unknown[]) => unknown)(pos, id, ...rest);
    const on = powers(id);
    if (on !== was) {
      for (const d of SIDES) {
        const next = pos.map((v, i) => v + d[i]) as Vec3;
        if (world.getBlock(next).endsWith('command_block')) signals.push({ tick: sim.tick + 2, pos: next, on });
      }
    }
    return result;
  }) as typeof world.setBlock;
  sim.activate(chain);
  for (let i = 0; i < 120; i++) {
    for (const s of signals.filter((x) => x.tick === sim.tick)) (s.on ? sim.activateAt(s.pos) : sim.deactivateAt(s.pos));
    sim.advance(1);
  }
  return sim.events.flatMap((e) => (e.type === 'chat' && !e.block ? [{ tick: e.tick, text: gameText(e.text, 'zh').replace(/\u00a7./g, '') }] : []));
}

const texts = (chain: string) => run(chain).map((l) => l.text.trim());

test('group D: ticks from placing the redstone block to every run', () => {
  const out = run('clock');
  assert.ok(out.some((l) => /^\[!: 游戏时间为\d+\]$/.test(l.text)));
  const start = out.find((l) => l.text === '启动')!.tick;
  const seen: Record<string, number[]> = {};
  for (const l of out) {
    const m = /已为(\w+)添加/.exec(l.text);
    if (m) (seen[m[1]] ??= []).push(l.tick - start);
  }
  assert.deepEqual(seen, {
    imp0: [2],
    imp1: [2],
    imp2: [3],
    imp5: [6],
    cha0: [2],
    cha1: [3],
    cha3: [6], // the game: 5, the block is in the next chunk
    rep0: [2, 3, 4],
    rep1: [2, 3, 4],
    rep2: [3, 5, 7],
    rep5: [6, 11, 16],
    rep5f: [2, 7, 12],
  });
});

test('group A: periods, a waiting chain block that is triggered again, and losing the signal while waiting', () => {
  const out = texts('delay');
  const numbers = (id: string) => out.find((l) => l.startsWith(`${id} `))!.slice(id.length).match(/\d+/g)?.map(Number) ?? [];
  // The clock of the pack is off by one depending on whether it ran before the block in that tick.
  const game: Record<string, number[]> = {
    A01: [2, 2, 3, 5, 10, 20],
    A05: [2, 3, 4],
    A06: [2, 3, 4],
    A07: [3, 5, 7],
    A08: [6, 10, 15],
    A09: [10, 20, 30],
    A10: [2, 11, 21],
    A11: [2, 4, 6],
    A12: [7, 8, 9],
    A14: [2],
  };
  for (const [id, want] of Object.entries(game)) {
    const got = numbers(id);
    want.forEach((v, i) => assert.ok(Math.abs(got[i] - v) <= 1, `${id}: ${got} / game ${want}`));
  }
  assert.equal(numbers('A08').at(-1), 7);
  assert.equal(numbers('A09').at(-1), 3);
  assert.equal(numbers('A10').at(-1), 4);
  assert.deepEqual(numbers('A13'), []); // the signal was lost while waiting: never ran
  assert.equal(numbers('A14').at(-1), 1);
  assert.equal(numbers('A15').length, 2); // one time and the count: it ran once, after the second signal
  assert.equal(numbers('A15').at(-1), 1);
});

test('group B: conditional blocks, and an unpowered chain block that passes the signal on', () => {
  const out = texts('condition').filter((l) => /^B\d/.test(l)).join(' ').replace(/ +/g, ' ');
  assert.equal(
    out.replace(/时刻 \d+/, '时刻 N'),
    'B01=1 B02=0 B03a=0 B03b=0 B04a=0 B04b=1 B05=0 B06=0 B07=0 B08=1 B09=0 B10=0 B11a=0 B11b=1 B12a=0 B12b=0 B13a=1 B13b=1 B13c=1 B14=1 时刻 N B15=0',
  );
});

test('group C: a chain runs to its end before the next one starts, every block once per tick', () => {
  const out = texts('order');
  const c01 = out.slice(out.indexOf('C01 主链 1'), out.indexOf('C02 开始')).join(' ');
  // The order of P, Q and R among themselves is open: the game ran R, P, Q after Q, P, R were powered.
  assert.equal(c01, 'C01 主链 1 C01 主链 2 C01 主链 3 Q1 Q2 Q3 P1 P2 P3 R1 R2 R3');
  assert.equal(
    out.slice(out.indexOf('C02 开始'), out.indexOf('C05 1 1 1 1') + 1).join(' '),
    'C02 开始 Y1 Y2 Y3 X1 X2 X3 C03 开始 V1 V2 U1 U2 V1 V2 U1 U2 C04 1 1 1 1 C05 1 1 1 1',
  );
});
