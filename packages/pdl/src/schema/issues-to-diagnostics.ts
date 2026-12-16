import type { core } from 'zod';
import type { Diagnostic, DiagnosticEdit, RangeResolver } from '../common/diagnostic.js';
import { pdlDiagnostic, type PdlDiagnosticCode } from '../common/diagnostic-codes.js';
import { appendPointer, formatPointer, parentPointer } from '../common/pointer.js';
import { PDL_SCHEMA_VERSION } from './document.js';
import { isJsonObject, issueCode, PDL_CODE_PARAM, PDL_PART_PARAM } from './refine.js';
import { nearestName } from './suggest.js';

/** Zod issues → catalogued, positioned diagnostics (S06-DR-008, S06-DR-050, T06-009). */

type Segment = string | number;
type Params = Record<string, string | number>;

function segments(path: readonly PropertyKey[]): Segment[] {
  return path.filter((s): s is Segment => typeof s !== 'symbol');
}

/**
 * Replaces each `invalid_union` that has branch errors by the issues of one branch: the branch
 * whose value type matched (no type error at the union itself) with the fewest issues. One Zod
 * issue then yields one diagnostic, never one per branch.
 */
export function flattenIssues(
  issues: readonly core.$ZodIssue[],
  base: readonly PropertyKey[] = [],
): core.$ZodIssue[] {
  const out: core.$ZodIssue[] = [];
  for (const issue of issues) {
    const path = [...base, ...issue.path];
    if (issue.code === 'invalid_union' && issue.errors.length > 0) {
      const matching = issue.errors.filter(
        (branch) =>
          !branch.some((inner) => inner.code === 'invalid_type' && inner.path.length === 0),
      );
      const best = matching.reduce<core.$ZodIssue[] | undefined>(
        (chosen, branch) =>
          chosen === undefined || branch.length < chosen.length ? branch : chosen,
        undefined,
      );
      if (best !== undefined) {
        out.push(...flattenIssues(best, path));
        continue;
      }
    }
    out.push({ ...issue, path });
  }
  return out;
}

function valueAt(input: unknown, path: readonly Segment[]): unknown {
  let node = input;
  for (const segment of path) {
    if (Array.isArray(node) && typeof segment === 'number') node = node[segment];
    else if (isJsonObject(node) && Object.hasOwn(node, String(segment)))
      node = node[String(segment)];
    else return undefined;
  }
  return node;
}

function kindOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'a list';
  if (typeof value === 'object') return 'a mapping';
  if (typeof value === 'string') return 'a string';
  if (typeof value === 'number') return 'a number';
  if (typeof value === 'boolean') return 'a boolean';
  return 'nothing';
}

const MAX_TEXT = 80;

function shortText(value: unknown): string {
  const text =
    typeof value === 'string' ? value : value === undefined ? 'nothing' : JSON.stringify(value);
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text;
}

function expectedOf(issue: core.$ZodIssue): string {
  if (issue.code === 'invalid_type') return `a ${issue.expected}`;
  if (issue.code === 'invalid_format') return `a value in ${issue.format} format`;
  if (issue.code === 'invalid_union') return 'one of the allowed forms';
  return 'a valid value';
}

function allowedValues(issue: core.$ZodIssue): string[] {
  if (issue.code === 'invalid_value') return issue.values.map(String);
  const options = (issue as { options?: unknown }).options;
  return Array.isArray(options) ? options.map(String) : [];
}

type Mapped = {
  code: PdlDiagnosticCode;
  params: Params;
  part: 'key' | 'value';
  edits: DiagnosticEdit[];
};

function mapIssue(issue: core.$ZodIssue, input: unknown, path: Segment[], pointer: string): Mapped {
  const code = issueCode(issue, input);
  const value = valueAt(input, path);
  const field = String(path.at(-1) ?? '');
  const params: Params = {};
  const edits: DiagnosticEdit[] = [];
  if (code === 'UNKNOWN_FIELD' || code === 'REQUIRED_FIELD_MISSING') {
    params['field'] = field;
  } else if (code === 'INVALID_FIELD_TYPE') {
    params['expected'] = expectedOf(issue);
    params['actual'] = kindOf(value);
  } else if (code === 'INVALID_ENUM_VALUE') {
    params['actual'] = shortText(value);
    const allowed = allowedValues(issue);
    if (allowed.length > 0) params['allowed'] = shortText(allowed.join(', '));
    const suggestion = nearestName(String(value), allowed, 3);
    if (suggestion !== undefined) {
      params['suggestion'] = suggestion;
      edits.push({ pointer, op: 'replace', value: suggestion });
    }
  } else if (code === 'INVALID_IDENTIFIER' || code === 'INVALID_VERSIONED_REF') {
    params['value'] = shortText(value);
  } else if (code === 'DUPLICATE_IDENTIFIER') {
    params['id'] = shortText(value);
    params['namespace'] = String(path.at(-3) ?? 'document');
  } else if (code === 'VALUE_OUT_OF_RANGE') {
    params['value'] = shortText(value);
    params['min'] = issue.code === 'too_small' ? String(issue.minimum) : '—';
    params['max'] = issue.code === 'too_big' ? String(issue.maximum) : '—';
  } else if (code === 'LIMIT_EXCEEDED') {
    params['subject'] = field === '' ? 'the document' : `"${field}"`;
    params['limit'] = issue.code === 'too_big' ? String(issue.maximum) : '—';
  } else if (code === 'SCHEMA_VERSION_UNSUPPORTED') {
    params['actual'] = shortText(value);
    params['supported'] = PDL_SCHEMA_VERSION;
  }
  let part: 'key' | 'value' = 'value';
  if (issue.code === 'custom' && issue.params !== undefined) {
    for (const [name, raw] of Object.entries(issue.params as Record<string, unknown>)) {
      if (name === PDL_CODE_PARAM) continue;
      if (name === PDL_PART_PARAM) {
        part = raw === 'key' ? 'key' : 'value';
        continue;
      }
      if (typeof raw === 'string' || typeof raw === 'number') params[name] = raw;
    }
  }
  if (code === 'UNKNOWN_FIELD') {
    part = 'key';
    const suggestion = params['suggestion'];
    if (typeof suggestion === 'string') {
      edits.push(
        { pointer, op: 'remove' },
        { pointer: appendPointer(parentPointer(pointer) ?? '', suggestion), op: 'add', value },
      );
    }
  }
  return { code, params, part, edits };
}

/** Node, edge, rule and obligation IDs for the location, read from the input. */
function locationIds(input: unknown, path: readonly Segment[]) {
  const idAt = (prefix: Segment[]): string | undefined => {
    const id = valueAt(input, [...prefix, 'id']);
    return typeof id === 'string' ? id : undefined;
  };
  const [first, second, third] = path;
  const ids: { nodeId?: string; edgeId?: string; ruleId?: string; obligationId?: string } = {};
  if (first === 'steps' && typeof second === 'number') {
    const id = idAt([first, second]);
    if (id !== undefined) ids.nodeId = id;
  }
  if (first === 'transitions' && typeof second === 'number') {
    const id = idAt([first, second]);
    if (id !== undefined) ids.edgeId = id;
  }
  if (first === 'decisionRules' && second === 'rules' && typeof third === 'number') {
    const id = idAt([first, second, third]);
    if (id !== undefined) ids.ruleId = id;
  }
  if (first === 'obligations' && typeof second === 'string') ids.obligationId = second;
  return ids;
}

/** One diagnostic per (flattened) issue; ranges resolve through `sourceMap` when given. */
export function issuesToDiagnostics(
  issues: readonly core.$ZodIssue[],
  input: unknown,
  sourceMap?: RangeResolver,
): Diagnostic[] {
  return flattenIssues(issues).map((issue) => {
    const path = segments(issue.path);
    const pointer = formatPointer(path);
    const mapped = mapIssue(issue, input, path, pointer);
    return pdlDiagnostic(mapped.code, {
      pointer,
      params: mapped.params,
      part: mapped.part,
      fixEdits: mapped.edits,
      ...(sourceMap === undefined ? { range: null } : { sourceMap }),
      ...locationIds(input, path),
    });
  });
}
