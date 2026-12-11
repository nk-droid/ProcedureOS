import { describe, expect, it } from 'vitest';
import { splitSqlStatements } from './split.js';

describe('splitSqlStatements', () => {
  it('splits top-level statements and drops empty ones', () => {
    expect(splitSqlStatements('SELECT 1;  ;\nSELECT 2;\n-- trailing comment\n')).toEqual([
      'SELECT 1',
      'SELECT 2',
    ]);
    expect(splitSqlStatements('SELECT 1')).toEqual(['SELECT 1']);
  });

  it('keeps semicolons inside strings, identifiers and comments', () => {
    const script = [
      "INSERT INTO t VALUES ('a;b', 'it''s; fine', E'x\\';y');",
      'SELECT "odd;name" FROM t; -- a; comment',
      'SELECT /* outer /* nested; */ still; */ 1;',
    ].join('\n');
    expect(splitSqlStatements(script)).toEqual([
      "INSERT INTO t VALUES ('a;b', 'it''s; fine', E'x\\';y')",
      'SELECT "odd;name" FROM t',
      '-- a; comment\nSELECT /* outer /* nested; */ still; */ 1',
    ]);
  });

  it('keeps dollar-quoted bodies whole', () => {
    const script = `CREATE FUNCTION f() RETURNS int LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM 1; RETURN $$x;$$::text::int;
END
$fn$;
DO $$ BEGIN PERFORM 1; END $$;
SELECT $1, a$b FROM t;`;
    expect(splitSqlStatements(script)).toHaveLength(3);
    expect(splitSqlStatements(script)[0]).toContain('RETURN $$x;$$::text::int;\nEND\n$fn$');
  });

  it('does not treat E inside an identifier as an escape-string prefix', () => {
    expect(splitSqlStatements("SELECT name'\\'; SELECT 2")).toEqual([
      "SELECT name'\\'",
      'SELECT 2',
    ]);
  });

  it('rejects unterminated constructs', () => {
    expect(() => splitSqlStatements("SELECT 'x")).toThrow(SyntaxError);
    expect(() => splitSqlStatements('DO $$ BEGIN')).toThrow(SyntaxError);
    expect(() => splitSqlStatements('/* open')).toThrow(SyntaxError);
  });
});
