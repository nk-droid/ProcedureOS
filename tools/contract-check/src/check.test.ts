import { describe, expect, it } from 'vitest';
import { runContractCheck, suiteNames } from './check.js';
import { SUITES } from './suites.js';
import type { ContractSuite, SuiteCaseResult } from './suites.js';

const suite = (name: string, results: readonly SuiteCaseResult[]): ContractSuite => ({
  name,
  ifId: 'IF-99',
  owner: 'S99',
  target: 'stub',
  run: () => Promise.resolve(results),
});

describe('suiteNames', () => {
  it('reads positional names and --suite, ignoring a bare --', () => {
    expect(suiteNames(['--', 'a', '--suite', 'b', '--suite=c'])).toEqual(['a', 'b', 'c']);
    expect(suiteNames([])).toEqual([]);
    expect(suiteNames(['--suite'])).toEqual(['']);
  });
});

describe('runContractCheck', () => {
  const passing = suite('passing', [
    { id: 'p/1', status: 'PASSED' },
    { id: 'p/2', status: 'SKIPPED', reason: 'needs FAULTS' },
  ]);
  const failing = suite('failing', [{ id: 'f/1', status: 'FAILED', reason: 'meta missing' }]);

  it('runs every suite when none is named and fails on a failed case', async () => {
    await expect(runContractCheck([], [passing, failing])).resolves.toEqual({
      ok: false,
      lines: [
        'IF-99 passing (S99, stub): 1 passed, 0 failed, 1 skipped',
        'IF-99 failing (S99, stub): 0 passed, 1 failed, 0 skipped',
        '  FAILED f/1: meta missing',
      ],
    });
  });

  it('runs only the named suites', async () => {
    await expect(runContractCheck(['passing'], [passing, failing])).resolves.toMatchObject({
      ok: true,
    });
  });

  it('fails on an unknown name, a suite that throws, or a suite with no cases', async () => {
    await expect(runContractCheck(['nope'], [passing])).resolves.toEqual({
      ok: false,
      lines: ['Unknown suite: nope. Registered suites: passing.'],
    });
    const throwing: ContractSuite = { ...passing, run: () => Promise.reject(new Error('boom')) };
    await expect(runContractCheck([], [throwing])).resolves.toEqual({
      ok: false,
      lines: ['IF-99 passing (S99, stub): did not run: Error: boom'],
    });
    await expect(runContractCheck([], [suite('empty', [])])).resolves.toMatchObject({
      ok: false,
    });
  });

  it('passes the registered IF-10 gateway suite against the fake transport', async () => {
    expect(SUITES.map((s) => s.name)).toContain('atlassian-gateway');
    const outcome = await runContractCheck(['atlassian-gateway']);
    expect(outcome.lines.filter((line) => line.includes('FAILED'))).toEqual([]);
    expect(outcome.ok).toBe(true);
  });
});
