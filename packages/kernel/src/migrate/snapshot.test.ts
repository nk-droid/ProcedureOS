import { describe, expect, it } from 'vitest';
import { normalizeSchemaDump } from './snapshot.js';

const DUMP = `--
-- PostgreSQL database dump
--

\\restrict Xq1z9RandomKey

-- Dumped from database version 16.10
-- Dumped by pg_dump version 16.10

SET statement_timeout = 0;
SET client_encoding = 'UTF8';
SELECT pg_catalog.set_config('search_path', '', false);


CREATE SCHEMA kernel;   


ALTER SCHEMA kernel OWNER TO pos_migrator;

COMMENT ON TABLE public.t IS 'pos:mutability=I';

\\unrestrict Xq1z9RandomKey

`;

describe('normalizeSchemaDump', () => {
  it('keeps DDL, owners and comments and drops run-specific noise', () => {
    expect(normalizeSchemaDump(DUMP)).toBe(
      [
        'CREATE SCHEMA kernel;',
        '',
        'ALTER SCHEMA kernel OWNER TO pos_migrator;',
        '',
        "COMMENT ON TABLE public.t IS 'pos:mutability=I';",
        '',
      ].join('\n'),
    );
  });

  it('is stable across runs with different restrict keys and versions', () => {
    const other = DUMP.replaceAll('Xq1z9RandomKey', 'Other').replaceAll('16.10', '16.11');
    expect(normalizeSchemaDump(other)).toBe(normalizeSchemaDump(DUMP));
  });
});
