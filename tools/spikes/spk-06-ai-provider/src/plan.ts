import { PASS_KEYS } from './schemas.js';

export type Mode = 'schemas' | 'runs' | 'combined' | 'truncation';
export type Effort = 'low' | 'medium' | 'high' | 'xhigh';
export type Step = { mode: Mode; runs: number; effort: Effort; questions: string[] };

/** The full SPK-06 plan (T07-001 step 1). Q08 and Q09 are documentation reviews: no requests. */
export const FULL_PLAN: readonly Step[] = [
  { mode: 'schemas', runs: 1, effort: 'low', questions: ['Q01'] },
  { mode: 'runs', runs: 10, effort: 'high', questions: ['Q02', 'Q03', 'Q05', 'Q06', 'Q07'] },
  { mode: 'runs', runs: 3, effort: 'xhigh', questions: ['Q02', 'Q03', 'Q05'] },
  { mode: 'combined', runs: 3, effort: 'high', questions: ['Q04'] },
  { mode: 'truncation', runs: 1, effort: 'low', questions: ['Q07'] },
];

export function plannedRequests(step: Pick<Step, 'mode' | 'runs'>): number {
  switch (step.mode) {
    case 'schemas':
      return PASS_KEYS.length + 1; // six passes + COMBINED
    case 'runs':
    case 'combined':
      return step.runs * PASS_KEYS.length;
    case 'truncation':
      return 1;
  }
}

export function totalPlanned(plan: readonly Step[] = FULL_PLAN): number {
  return plan.reduce((n, s) => n + plannedRequests(s), 0);
}

/** Live calls are billed: the approved count must equal the planned count exactly. */
export function approvalError(planned: number, approved: number | undefined): string | null {
  if (approved === undefined)
    return `live mode needs --approved-requests ${String(planned)} (explicit approval for ${String(planned)} billed requests)`;
  if (approved !== planned)
    return `--approved-requests ${String(approved)} does not match the planned ${String(planned)} requests`;
  return null;
}

export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank))] ?? null;
}
