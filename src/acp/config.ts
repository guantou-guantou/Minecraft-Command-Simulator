/* eslint-disable @typescript-eslint/no-explicit-any */

export interface ConfigValue {
  value: string;
  name: string;
  description?: string;
}

export interface ConfigGroup {
  name: string;
  options: ConfigValue[];
}

/** A selector the agent offers for the session (model, reasoning level, mode, ...). */
export interface ConfigOption {
  id: string;
  name: string;
  description?: string;
  category?: string;
  type: 'select' | 'boolean';
  currentValue: string | boolean;
  /** For select options: flat values are one unnamed group. */
  groups: ConfigGroup[];
}

const CATEGORY_RANK: Record<string, number> = { model: 0, model_config: 1, thought_level: 2, speed: 3, mode: 4 };

function values(list: any[]): ConfigValue[] {
  return list
    .filter((o) => o && typeof o.value === 'string')
    .map((o) => ({ value: o.value, name: String(o.name ?? o.value), ...(typeof o.description === 'string' && o.description ? { description: o.description } : {}) }));
}

/**
 * Reads the `configOptions` of an agent. Options of a type this program does not know are left out (the agent keeps using their
 * current value); the agent's order is kept except that the model options and the options that belong to the model come first.
 */
export function parseConfigOptions(raw: unknown): ConfigOption[] {
  if (!Array.isArray(raw)) return [];
  const out: ConfigOption[] = [];
  for (const o of raw as any[]) {
    if (!o || typeof o.id !== 'string') continue;
    const base = { id: o.id, name: String(o.name ?? o.id), ...(typeof o.description === 'string' && o.description ? { description: o.description } : {}), ...(typeof o.category === 'string' ? { category: o.category } : {}) };
    if (o.type === 'boolean') out.push({ ...base, type: 'boolean', currentValue: !!o.currentValue, groups: [] });
    else if (o.type === 'select' && Array.isArray(o.options)) {
      const grouped = o.options.length > 0 && o.options.every((g: any) => g && typeof g.group === 'string' && Array.isArray(g.options));
      const groups: ConfigGroup[] = grouped ? o.options.map((g: any) => ({ name: String(g.name ?? g.group), options: values(g.options) })) : [{ name: '', options: values(o.options) }];
      out.push({ ...base, type: 'select', currentValue: String(o.currentValue ?? ''), groups });
    }
  }
  return out
    .map((o, i) => ({ o, i }))
    .sort((a, b) => (CATEGORY_RANK[a.o.category ?? ''] ?? 9) - (CATEGORY_RANK[b.o.category ?? ''] ?? 9) || a.i - b.i)
    .map((x) => x.o);
}

/** The display name of the current value of a select option. */
export function currentName(o: ConfigOption): string {
  for (const g of o.groups) for (const v of g.options) if (v.value === o.currentValue) return v.name;
  return String(o.currentValue);
}

export interface Usage {
  used: number;
  size: number;
  cost?: { amount: number; currency: string };
}

export function parseUsage(u: any): Usage | null {
  if (!u || !Number.isFinite(u.used) || !Number.isFinite(u.size) || u.size <= 0) return null;
  const cost = u.cost && Number.isFinite(u.cost.amount) && typeof u.cost.currency === 'string' ? { amount: u.cost.amount, currency: u.cost.currency } : undefined;
  return { used: u.used, size: u.size, ...(cost ? { cost } : {}) };
}

export interface AgentCommand {
  name: string;
  description: string;
  hint?: string;
}

export function parseCommands(raw: unknown): AgentCommand[] {
  if (!Array.isArray(raw)) return [];
  return (raw as any[])
    .filter((c) => c && typeof c.name === 'string' && c.name)
    .map((c) => ({ name: c.name, description: String(c.description ?? ''), ...(typeof c.input?.hint === 'string' ? { hint: c.input.hint } : {}) }));
}

/** The commands whose names start with what was typed after the slash; only while the input is a single word starting with "/". */
export function matchCommands(input: string, commands: AgentCommand[]): AgentCommand[] {
  const m = /^\/(\S*)$/.exec(input);
  if (!m) return [];
  const p = m[1].toLowerCase();
  return commands.filter((c) => c.name.toLowerCase().startsWith(p)).slice(0, 8);
}

/** 53000 -> "53k", 1200000 -> "1.2M". */
export function tokens(n: number): string {
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${+(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k`;
  return String(n);
}