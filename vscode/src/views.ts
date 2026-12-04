import type { Simulation } from '../../src/engine/simulation.ts';
import { snapshot } from '../../src/engine/snapshot.ts';
import { programOf, physicalLine } from './service.ts';

/** What the side bar shows, as plain data: the extension turns it into tree items. */
export interface ViewNode {
  label: string;
  description?: string;
  children?: ViewNode[];
  /** 0-based physical line of the script a click jumps to. */
  line?: number;
  /** Chains view: the check box. */
  checked?: boolean;
}

const fmt = (v: unknown): string => (typeof v === 'string' ? v : Array.isArray(v) ? `(${v.join(', ')})` : JSON.stringify(v));
const leaf = (label: string, value: unknown): ViewNode => ({ label, description: fmt(value) });

/** The world of a simulation: the clock, scores, entities and block count. */
export function worldNodes(sim: Simulation): ViewNode[] {
  const s = snapshot(sim, 500);
  const scores = Object.entries(s.scores).map(([objective, holders]) => ({
    label: objective,
    description: `${Object.keys(holders).length} holder(s)`,
    children: Object.entries(holders).map(([holder, value]) => leaf(holder, value)),
  }));
  const entities = s.entities.slice(0, 200).map((e) => ({
    label: e.name ?? `${e.type.replace('minecraft:', '')}#${e.id}`,
    description: e.type.replace('minecraft:', ''),
    children: [
      leaf('position', e.pos), leaf('rotation', e.rot), leaf('health', `${e.health}/${e.maxHealth}`), leaf('tags', e.tags.join(', ') || '-'),
      leaf('gamemode', e.gamemode), leaf('effects', Object.keys(e.effects).join(', ') || '-'),
    ],
  }));
  return [
    { label: 'Clock', description: `tick ${s.tick}`, children: [leaf('tick', s.tick), leaf('gameTime', s.gameTime), leaf('timeOfDay', s.timeOfDay), leaf('day', s.day), leaf('weather', s.weather), leaf('difficulty', s.difficulty)] },
    { label: 'Scoreboard', description: `${scores.length} objective(s)`, children: scores },
    { label: 'Entities', description: String(s.entities.length), children: entities },
    { label: 'Blocks', description: `${s.blocks.length}${s.blocksTruncated ? '+' : ''} non-air block(s)` },
  ];
}

/** The commands of the script by the time they cost, with what the profile counted for each. */
export function profileNodes(sim: Simulation, text: string): ViewNode[] {
  const commands = new Map(programOf(text).chains.flatMap((c) => c.nodes.map((n) => [n.line, n.command] as const)));
  const rows = [...sim.profile.lines].sort((a, b) => b[1].ms - a[1].ms);
  const total = rows.reduce((t, [, s]) => t + s.ms, 0) || 1;
  const nodes: ViewNode[] = rows.map(([line, s]) => ({
    label: `/${commands.get(line) ?? `line ${line}`}`.slice(0, 80),
    description: `${s.runs} run(s)${s.fail ? `, ${s.fail} failed` : ''}${s.leaves ? `, ${s.leaves} branch(es)` : ''}, ${s.ms.toFixed(2)} ms (${Math.round((s.ms / total) * 100)}%)`,
    line: physicalLine(text, line),
  }));
  const ticks = sim.profile.ticks;
  if (ticks.length) {
    const jobs = ticks.map((t) => t.jobs);
    nodes.unshift({ label: 'Ticks', description: `${ticks.length} tick(s), ${(jobs.reduce((a, b) => a + b, 0) / jobs.length).toFixed(1)} command block(s) per tick on average, at most ${Math.max(...jobs)}` });
  }
  return nodes.length ? nodes : [{ label: 'No command has run yet' }];
}
