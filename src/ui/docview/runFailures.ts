import type { SimEvent, Status } from '../../engine/types.ts';

/** Run results that count as a failure; the other statuses (no target, condition false) are normal outcomes. */
export const FAILED: ReadonlySet<Status> = new Set(['failed', 'syntax_error', 'unimplemented']);

export const isFailure = (e: SimEvent): boolean => e.type === 'trace' && e.status !== null && FAILED.has(e.status);

/** How many commands failed in the part of the log that is shown (from `from` on). */
export const countFailures = (events: SimEvent[], from: number): number => events.slice(Math.min(from, events.length)).filter(isFailure).length;
