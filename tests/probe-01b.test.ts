import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';

/** Probe pack 01b measures positions and rotations by bisection: the pack itself must be right before its numbers say anything about the game. */
const PROGRAM = parse(readFileSync(new URL('../verification/probes/01b-measure.mcsim', import.meta.url), 'utf8'));

test('the bisection of probe pack 01b finds any position to 0.01 blocks and any rotation', () => {
  const places = [[4.37, 1.62, 5.01, 37], [-4.996, 0, -20.5, -91.5], [36.9, 7.89, 20.99, 178], [0, 2.7, 0, -180], [10.5, 1, 8.5, 0], [31.999, 3.1, -0.01, 90], [8.2, 1.7, 11.1, -1], [17.13, 0.01, 3.07, 135], [22, 5, -13, -45]];
  const sim = new Simulation(PROGRAM);
  const run = sim.runCommand.bind(sim);
  let moved = false;
  sim.runCommand = (text, ...rest) => {
    if (!moved && text.includes('vp_Q1')) {
      moved = true;
      places.forEach(([x, y, z, yaw], i) => {
        const e = sim.world.entities.find((v) => v.tags.has(`vp_p${i + 1}`))!;
        e.pos = [x, y, z];
        e.rot[0] = yaw;
      });
    }
    return run(text, ...rest);
  };
  sim.activate('measure');
  sim.advance(1);
  const got = (name: string) => sim.world.scores.get('vp_r')!.get(`n:${name}`)!;
  places.forEach(([x, y, z, yaw], i) => {
    const p = `P${i + 1}`;
    for (const [axis, want] of [['x', x], ['y', y], ['z', z]] as const) {
      const off = want - got(p + axis) / 100;
      assert.ok(off > -1e-6 && off < 0.0101, `${p}${axis}: ${got(p + axis)} for ${want}`);
    }
    const vector = (Math.atan2(-got(`${p}i`), got(`${p}k`)) * 180) / Math.PI;
    assert.ok(Math.abs(((vector - yaw + 540) % 360) - 180) < 0.1, `${p}: ${vector} for ${yaw}`);
    assert.ok((yaw - got(`${p}w`) + 360) % 360 < 1.001, `${p}: ${got(`${p}w`)} for ${yaw}`);
  });
});
