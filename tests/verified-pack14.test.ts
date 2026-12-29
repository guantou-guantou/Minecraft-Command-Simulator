// Seen in game with verification/probes/14-fmbe.mcsim (2026-12-28, 3.10.46 iOS).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';
import { formulaMatrix } from '../src/plugins/fmbe/forward.ts';
import { prerequisiteCommands } from '../src/plugins/fmbe/core.ts';
import { transformDir, transformPoint } from '../src/plugins/fmbe/render.ts';

const FOX = 'f = ent(type=fox, pos=(0.5, 4, 0.5), tags=["wiki:fmbe"])\n';
const near = (a: number[], b: number[], msg?: string) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-6, `${msg ?? ''} [${a}] is not [${b}]`));
const world = (set: string, version: 'ex3d' | 'ex2d' | 'exitems' = 'ex3d') => {
  const sim = new Simulation(parse(FOX));
  for (const c of prerequisiteCommands('wiki:fmbe', version)) sim.runCommand(`/${c}`, null, [0, 0, 0]);
  if (set) sim.runCommand(`/playanimation @e[type=fox] animation.player.attack.positions none 0 "${set}" wiki:setvariable`, null, [0, 0, 0]);
  sim.advance(3);
  return sim.world.entities[0];
};

test('animations of one frame are evaluated in the order they were started, whatever their controllers are called', () => {
  const src = readFileSync(new URL('../verification/probes/14-fmbe.mcsim', import.meta.url), 'utf8');
  const cmds = src.split('\n').filter((l) => /vp14\.[abc]$/.test(l.trim())).map((l) => l.trim());
  assert.equal(cmds.length, 6);
  for (const [group, expected] of [['vp14g0', [2, 3, 1]], ['vp14g1', [3, 1, 2]]] as const) {
    const sim = new Simulation(parse(`f = ent(type=fox, pos=(0.5, 4, 0.5), tags=["${group}"])\n`));
    for (const c of cmds.filter((l) => l.includes(group))) sim.runCommand(c, null, [0, 0, 0]);
    sim.advance(5);
    const m = sim.world.entities[0].molang;
    assert.deepEqual([m.va, m.vb, m.vc], expected, group);
  }
});

test('the EX block for 3D blocks has its centre at the y of the fox', () => {
  for (const set of ['', 'v.extend_scale=2;', 'v.extend_scale=2;v.extend_xrot=45;']) near(transformPoint(formulaMatrix(world(set)), [0, 0, 0]), [0.5, 4, 0.5], set);
});

test('extend_scale stretches the height of an EX 3D block and then the direction given by extend_xrot', () => {
  const axes = (set: string) => { const m = formulaMatrix(world(set)); return [transformDir(m, [1, 0, 0]), transformDir(m, [0, 1, 0]), transformDir(m, [0, 0, 1])].flat(); };
  near(axes(''), [1, 0, 0, 0, 1, 0, 0, 0, 1], 'e1');
  near(axes('v.extend_scale=2;'), [1, 0, 0, 0, 4, 0, 0, 0, 1], 'e2');
  near(axes('v.extend_scale=2;v.extend_xrot=45;'), [1, 0, 0, 0, 3, -1, 0, -0.5, 1.5], 'e3');
  near(axes('v.extend_scale=2;v.extend_xrot=0;'), [1, 0, 0, 0, 2, 0, 0, 0, 2], 'e4');
  near(axes('v.extend_scale=2;v.extend_yrot=90;'), [1, 0, 0, 0, 4, 0, 0, 0, 1], 'e5');
  near(axes('v.extend_scale=0.5;v.extend_xrot=45;'), [1, 0, 0, 0, 0.375, 0.125, 0, 0.25, 0.75], 'e6');
});

test('the EX preview uses the rotation and the stretch direction of the prerequisite itself', () => {
  const e = world('v.xrot=20;v.yrot=35;v.zrot=50;');
  const m = formulaMatrix(e);
  const f = (k: string) => e.molang[`f.${k}`] as number;
  near([m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]], ['r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8'].map(f));
  const s = world('v.extend_scale=2;v.extend_xrot=30;v.extend_yrot=40;');
  const d = ['e2', 'e5', 'e8'].map((k) => s.molang[`f.${k}`] as number);
  const n = formulaMatrix(s);
  // Along d the block is twice as long; its own y was doubled first.
  near(transformDir(n, [d[0], d[1] / 2, d[2]]), d.map((v) => v * 2));
});
