import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { countFunctionAliases, scanPaths, scanText } from '../src/check-no-eval.js';

/** Self-tests for the built-bundle scan (S06-DR-034, T06-002, S06-AC-048 precondition). */
const tokens = (text: string) => scanText('x.js', text).map((f) => f.token);
const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe('scanText', () => {
  it.each([
    ["eval('1')", 'eval('],
    ['x=eval ("1")', 'eval('],
    ["Function('return 1')()", 'Function('],
    ['window.Function("a","b")', 'Function('],
    ["new Function('a', 'return a')", 'new Function'],
    ['import("./chunk.js")', 'import('],
  ])('flags %s', (code, token) => {
    expect(tokens(code)).toContain(token);
  });

  it('flags minified constructor calls and reports positions', () => {
    const findings = scanText('b.js', 'var a=1;\nlet f=new Function("x");');
    expect(findings.map((f) => [f.token, f.line, f.column])).toEqual([
      ['new Function', 2, 7],
      ['Function(', 2, 11],
    ]);
  });

  it.each([
    ['$ZodFunction(x)'],
    ['isFunction(x)'],
    ['x.evaluate(y)'],
    ['retrieval(1)'],
    ["import x from 'y'"],
    ['import.meta.url'],
    ['typeof x === "function"'],
  ])('ignores %s', (code) => {
    expect(tokens(code)).toEqual([]);
  });

  it('counts aliases of the global Function as notes', () => {
    expect(countFunctionAliases('try{let e=Function;return new e(""),!0}catch{}')).toBe(1);
    expect(countFunctionAliases('let r=Function,i=1;let s=MyFunction;')).toBe(1);
    expect(countFunctionAliases('throw new Error("Function types")')).toBe(0);
  });
});

describe('scanPaths', () => {
  function tree(files: Record<string, string>): string {
    const root = mkdtempSync(join(tmpdir(), 'no-eval-'));
    roots.push(root);
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(join(root, path, '..'), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    return root;
  }

  it('passes clean output and skips non-JavaScript files', () => {
    const root = tree({
      'index.js': 'export const a = 1;\n',
      'browser/index.js': 'var b=2;export{b};',
      'index.d.ts': 'export declare function eval2(): void; // eval(',
      'index.js.map': '{"mappings":"eval("}',
    });
    const report = scanPaths([root]);
    expect(report.errors).toEqual([]);
    expect(report.files).toHaveLength(2);
    expect(report.findings).toEqual([]);
  });

  it("fails when a bundle contains eval('1')", () => {
    const root = tree({ 'browser/index.js': "var x=1;export const y=eval('1');" });
    expect(scanPaths([root]).findings.map((f) => f.token)).toEqual(['eval(']);
  });

  it('fails on a missing or empty build', () => {
    expect(scanPaths([join(tmpdir(), 'no-eval-missing-dir')]).errors).toHaveLength(1);
    expect(scanPaths([tree({ 'readme.txt': 'x' })]).errors).toHaveLength(1);
    expect(scanPaths([]).errors).toHaveLength(1);
  });
});
