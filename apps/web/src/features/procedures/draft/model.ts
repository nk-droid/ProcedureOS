import type { DraftingExtractionMarker } from '@procedureos/contracts';

/*
 * What the draft editor reads and changes in a PDL document, without PDL's schema: a draft may be
 * incomplete or wrong, so every read tolerates any shape. Edits return a new document and leave
 * the rest of it as it was. An element the drafter made carries an `x-pos-extraction` mark until a
 * person edits or accepts it.
 */

export type Json = Readonly<Record<string, unknown>>;
export type PathSegment = string | number;
export type ElementPath = readonly PathSegment[];
export type Placeholder = NonNullable<DraftingExtractionMarker['placeholder']>;

const MARK = 'x-pos-extraction';
const CLAUSE_PREFIX = /^source-clause:(?:id:)?/;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');
const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

/** The drafter's mark on an element: what a person must still supply, and the source's words. */
export type Suggestion = {
  /** The drafter's name for it (`step:collectIdentity`), which its open points refer to. */
  readonly item: string;
  readonly placeholder: Placeholder | undefined;
  readonly conditionText: string | undefined;
};

type Marked = {
  readonly path: ElementPath;
  /** `undefined` once a person wrote, edited or accepted the element. */
  readonly suggestion: Suggestion | undefined;
  /** The source clauses it cites, as their printed numbers (`SQ-4.2`). */
  readonly clauses: readonly string[];
};

export type DraftBranch = Marked & { readonly when: string; readonly to: string };

export type DraftStep = Marked & {
  readonly id: string;
  readonly type: string;
  readonly name: string;
  /** `undefined`: this type of step has no instructions. */
  readonly instructions: string | undefined;
  /** Where the step names who does it; `undefined` when nobody performs it. */
  readonly performer: { readonly path: ElementPath; readonly role: string } | undefined;
  /** The conditions that leave a decision, in order. */
  readonly branches: readonly DraftBranch[];
};

export type DraftRole = Marked & {
  readonly id: string;
  readonly label: string;
  /** The role mapping's key, without its `role-mapping:` prefix. */
  readonly mapping: string;
};

export type DraftRule = Marked & {
  readonly id: string;
  readonly label: string;
  readonly step: string;
  /** Only an obligation that applies under its own condition has one. */
  readonly when: string | undefined;
};

export type DraftModel = {
  readonly roles: readonly DraftRole[];
  readonly steps: readonly DraftStep[];
  readonly rules: readonly DraftRule[];
};

function suggestionOf(element: Json): Suggestion | undefined {
  const mark = element[MARK];
  if (!isObject(mark)) return undefined;
  return {
    item: textOf(mark['item']),
    placeholder:
      typeof mark['placeholder'] === 'string' ? (mark['placeholder'] as Placeholder) : undefined,
    conditionText: typeof mark['conditionText'] === 'string' ? mark['conditionText'] : undefined,
  };
}

function clausesOf(element: Json): readonly string[] {
  const refs = listOf(element['provenance']).map((ref) =>
    textOf(isObject(ref) ? ref['clause'] : ref).replace(CLAUSE_PREFIX, ''),
  );
  return [...new Set(refs.filter((ref) => ref !== ''))];
}

const marked = (element: Json, path: ElementPath): Marked => ({
  path,
  suggestion: suggestionOf(element),
  clauses: clausesOf(element),
});

const INSTRUCTED: ReadonlySet<string> = new Set(['human_task', 'approval', 'evidence_collection']);
const ROLE_MAPPING = 'role-mapping:';

function performerOf(node: Json, path: ElementPath): DraftStep['performer'] {
  if (node['type'] === 'approval') {
    return { path: [...path, 'approverRole'], role: textOf(node['approverRole']) };
  }
  if (!INSTRUCTED.has(textOf(node['type']))) return undefined;
  const assignment = node['assignment'];
  return {
    path: [...path, 'assignment', 'role'],
    role: isObject(assignment) ? textOf(assignment['role']) : '',
  };
}

export function modelOf(document: Json): DraftModel {
  const steps = listOf(document['steps']);
  const names = new Map(
    steps.filter(isObject).map((node) => [textOf(node['id']), textOf(node['name'])]),
  );
  const nameOf = (id: unknown): string => {
    const name = names.get(textOf(id)) ?? '';
    return name === '' ? textOf(id) : name;
  };
  const transitions = listOf(document['transitions']);
  const roles = isObject(document['roles']) ? document['roles'] : {};
  const rules = isObject(document['obligations']) ? document['obligations'] : {};
  return {
    roles: Object.entries(roles).flatMap(([id, role]) =>
      isObject(role)
        ? [
            {
              ...marked(role, ['roles', id]),
              id,
              label: textOf(role['label']),
              mapping: textOf(role['binding']).replace(ROLE_MAPPING, ''),
            },
          ]
        : [],
    ),
    steps: steps.flatMap((node, index) => {
      if (!isObject(node)) return [];
      const path = ['steps', index];
      const id = textOf(node['id']);
      return [
        {
          ...marked(node, path),
          id,
          type: textOf(node['type']),
          name: textOf(node['name']),
          instructions: INSTRUCTED.has(textOf(node['type']))
            ? textOf(node['instructions'])
            : undefined,
          performer: performerOf(node, path),
          branches: transitions.flatMap((transition, at) =>
            isObject(transition) && transition['from'] === id && 'when' in transition
              ? [
                  {
                    ...marked(transition, ['transitions', at]),
                    when: textOf(transition['when']),
                    to: nameOf(transition['to']),
                  },
                ]
              : [],
          ),
        },
      ];
    }),
    rules: Object.entries(rules).flatMap(([id, rule]) =>
      isObject(rule)
        ? [
            {
              ...marked(rule, ['obligations', id]),
              id,
              label: textOf(rule['label']),
              step: nameOf(rule['node']),
              when: rule['applicability'] === 'conditional' ? textOf(rule['when']) : undefined,
            },
          ]
        : [],
    ),
  };
}

const needsSomeone = (step: DraftStep): boolean => step.performer?.role === NOBODY;

/**
 * What an element's row says when closed: a person must complete something in it, it holds a
 * suggestion nobody looked at yet, or nothing.
 */
export function attentionOf(element: DraftRole | DraftStep | DraftRule): 'needed' | 'open' | null {
  const branches = 'branches' in element ? element.branches : [];
  const open = [element, ...branches].flatMap(({ suggestion }) => suggestion ?? []);
  if (open.some(({ placeholder }) => placeholder !== undefined)) return 'needed';
  if ('performer' in element && needsSomeone(element)) return 'needed';
  return open.length === 0 ? null : 'open';
}

/** The rows with something to look at, and those of them a person must complete. */
export function attentionCounts(model: DraftModel): { open: number; needed: number } {
  const all = [...model.roles, ...model.steps, ...model.rules].map(attentionOf);
  return {
    open: all.filter((attention) => attention !== null).length,
    needed: all.filter((attention) => attention === 'needed').length,
  };
}

export type OpenPoint = { readonly kind: string; readonly item: string | null };

/**
 * Where an open point of the drafting run is in the draft, and whether a person settled it. The
 * point names the drafter's item, whose mark is gone once settled: then the element's own ID, which
 * the drafter takes from the item, finds it. `undefined` for a point about the source, not the draft.
 */
export function placeOf(
  model: DraftModel,
  point: OpenPoint,
): { readonly path: ElementPath; readonly done: boolean } | undefined {
  const [, sort, id] = /^([a-z]+):([^#]+)/.exec(point.item ?? '') ?? [];
  if (sort === undefined || id === undefined) return undefined;
  const item = `${sort === 'evidence' ? 'step' : sort}:${id}`;
  const among: readonly (DraftRole | DraftStep | DraftRule)[] =
    sort === 'role' ? model.roles : sort === 'obligation' ? model.rules : model.steps;
  const element =
    among.find((each) => each.suggestion?.item === item) ?? among.find((each) => each.id === id);
  if (element === undefined) return undefined;
  if (point.kind === 'UNBOUND_CONDITION' && 'branches' in element) {
    const open = element.branches.find((branch) => branch.suggestion !== undefined);
    return { path: open?.path ?? element.path, done: open === undefined };
  }
  if (point.kind === 'MISSING_ROLE' && 'performer' in element) {
    return { path: element.path, done: element.performer?.role !== NOBODY };
  }
  // Evidence is added in the text, which this cannot tell from a step someone only looked at.
  return { path: element.path, done: sort !== 'evidence' && element.suggestion === undefined };
}

function childOf(value: unknown, key: PathSegment): unknown {
  if (Array.isArray(value)) return typeof key === 'number' ? (value[key] as unknown) : undefined;
  return isObject(value) ? value[key] : undefined;
}

/** A copy of `value` with the element at `path` replaced by what `change` makes of it. */
function changeAt(value: unknown, path: ElementPath, change: (old: unknown) => unknown): unknown {
  const [key, ...rest] = path;
  if (key === undefined) return change(value);
  const child = changeAt(childOf(value, key), rest, change);
  if (Array.isArray(value)) {
    return (value as unknown[]).map((item, index) => (index === key ? child : item));
  }
  return { ...(isObject(value) ? value : {}), [key]: child };
}

const withoutMark = (element: unknown): unknown =>
  isObject(element)
    ? Object.fromEntries(Object.entries(element).filter(([key]) => key !== MARK))
    : element;

/** A person looked at the suggestion and keeps it. */
export function accept(document: Json, path: ElementPath): Json {
  return changeAt(document, path, withoutMark) as Json;
}

/** The edit that gives what a placeholder stands for; any edit settles a plain suggestion. */
const SETTLED_BY: Readonly<Record<Placeholder, readonly string[]>> = {
  ROLE_MAPPING: ['binding'],
  CONDITION: ['when'],
  STEP: ['name', 'instructions'],
  EVIDENCE_CONTRACT: [],
};

/** Sets a field of the element at `path`, and drops the drafter's mark if that settles it. */
export function edit(document: Json, path: ElementPath, field: ElementPath, value: string): Json {
  return changeAt(document, path, (element) => {
    const changed = changeAt(element, field, () => value);
    const suggestion = isObject(element) ? suggestionOf(element) : undefined;
    if (suggestion === undefined) return changed;
    const { placeholder } = suggestion;
    const settled = placeholder === undefined || SETTLED_BY[placeholder].includes(String(field[0]));
    return settled ? withoutMark(changed) : changed;
  }) as Json;
}

/** The role the drafter gives a step when the source names nobody (extraction `assemble.ts`). */
export const NOBODY = 'unassigned';

/**
 * Gives a step to a role. Once every step has someone, the drafter's stand-in role is taken out:
 * nobody holds it, so it could never be bound.
 */
export function assign(document: Json, step: DraftStep, role: string): Json {
  if (step.performer === undefined) return document;
  const field = step.performer.path.slice(step.path.length);
  const assigned = edit(document, step.path, field, role);
  const { roles, ...rest } = assigned;
  const standIn = isObject(roles) ? roles[NOBODY] : undefined;
  if (!isObject(standIn) || suggestionOf(standIn) === undefined) return assigned;
  if (JSON.stringify(rest).includes(`"${NOBODY}"`)) return assigned;
  return {
    ...assigned,
    roles: Object.fromEntries(Object.entries(roles as Json).filter(([id]) => id !== NOBODY)),
  };
}

export const bindingOf = (mapping: string): string => ROLE_MAPPING + mapping.trim();

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const unescaped = (segment: string): string => segment.replaceAll('~1', '/').replaceAll('~0', '~');

/**
 * Where a JSON pointer of the saved document is in the text, as the range of its line: by the
 * `id` of the innermost list element that has one, else by the last key on the way. A search, so it
 * still finds the place after the author typed above it; `undefined` when it finds nothing.
 */
export function rangeOf(
  text: string,
  document: Json,
  pointer: string,
): { readonly start: number; readonly end: number } | undefined {
  let value: unknown = document;
  let from = 0;
  let found: number | undefined;
  for (const segment of pointer.split('/').slice(1).map(unescaped)) {
    const inList = Array.isArray(value);
    value = childOf(value, inList ? Number(segment) : segment);
    const id = inList ? (isObject(value) ? textOf(value['id']) : '') : segment;
    if (id === '') continue;
    const pattern = inList
      ? `\\bid:[ \\t]*['"]?${escaped(id)}['"]?[ \\t]*(?=[,}\\r\\n]|$)`
      : `(?<=^|[\\s{,])['"]?${escaped(id)}['"]?:`;
    const match = new RegExp(pattern, 'm').exec(text.slice(from));
    if (match === null) break;
    found = from + match.index;
    from = found;
  }
  return found === undefined ? undefined : lineAt(text, found);
}

function lineAt(text: string, offset: number): { start: number; end: number } {
  const end = text.indexOf('\n', offset);
  return { start: text.lastIndexOf('\n', offset - 1) + 1, end: end === -1 ? text.length : end };
}

/** The range of a 1-based line; the last line when there are fewer. */
export function rangeOfLine(text: string, line: number): { start: number; end: number } {
  let start = 0;
  for (let n = 1; n < line; n += 1) {
    const next = text.indexOf('\n', start);
    if (next === -1) break;
    start = next + 1;
  }
  return lineAt(text, start);
}

/** The line the server could not read (`payload.yamlText.lines[12]`), if it named one. */
export function brokenLine(fieldErrors: readonly { readonly path: string }[]): number | undefined {
  for (const { path } of fieldErrors) {
    const line = /^payload\.yamlText\.lines\[(\d+)\]$/.exec(path)?.[1];
    if (line !== undefined) return Number(line);
  }
  return undefined;
}
