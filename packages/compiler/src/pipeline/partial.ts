import { parsePointer, validatePdlSchema, type PdlDocument } from '@procedureos/pdl';

/**
 * Schema-valid subtrees of an invalid document (S06-DR-050). Invalid steps, transitions and
 * rules are dropped, invalid optional sections are removed and required scalar sections get a
 * placeholder, then the rest is validated again. Original array indices are kept so later
 * diagnostics point at the source.
 */
export type PartialDocument = {
  readonly document: PdlDocument;
  /** Original index of each kept item, per array. */
  readonly indexes: {
    readonly steps: readonly number[];
    readonly transitions: readonly number[];
    readonly rules: readonly number[];
  };
  /** IDs of steps that were excluded; edges to them are not dangling. */
  readonly excludedNodeIds: ReadonlySet<string>;
  /** Nodes whose transitions were partly excluded, so path analyses are incomplete for them. */
  readonly incompleteNodeIds: ReadonlySet<string>;
  /** `decisionRules.otherwise` is missing; analyses treat it as absent. */
  readonly otherwiseMissing: boolean;
};

const MAX_ROUNDS = 4;
const OTHERWISE_PLACEHOLDER = { route: 'OTHERWISE_MISSING', permittedDispositions: [] };
const PLACEHOLDERS: Readonly<Record<string, unknown>> = {
  releaseVersion: '0.0.0',
  name: 'excluded',
  description: 'excluded',
  domain: 'excluded',
  completion: {
    requireAllApplicableExecutionGateObligations: true,
    exceptionGrantsQualification: false,
  },
};
const LISTS = ['steps', 'transitions'] as const;

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clone(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(clone);
  if (!isRecord(value)) return value;
  const out = Object.create(null) as Json;
  for (const [key, item] of Object.entries(value)) out[key] = clone(item);
  return out;
}

function stringField(value: unknown, field: string): string | undefined {
  if (!isRecord(value)) return undefined;
  const text = value[field];
  return typeof text === 'string' ? text : undefined;
}

class Pruner {
  readonly root: Json;
  readonly indexes = { steps: [] as number[], transitions: [] as number[], rules: [] as number[] };
  readonly excludedNodeIds = new Set<string>();
  readonly incompleteNodeIds = new Set<string>();
  otherwiseMissing = false;

  constructor(root: Json) {
    this.root = root;
    for (const list of LISTS) {
      const items = root[list];
      if (Array.isArray(items)) this.indexes[list] = items.map((_, index) => index);
    }
    const rules = isRecord(root['decisionRules']) ? root['decisionRules']['rules'] : undefined;
    if (Array.isArray(rules)) this.indexes.rules = rules.map((_, index) => index);
  }

  /** Applies one round of exclusions; false when nothing could be excluded. */
  exclude(pointers: readonly string[]): boolean {
    const drop = {
      steps: new Set<number>(),
      transitions: new Set<number>(),
      rules: new Set<number>(),
    };
    let changed = false;
    for (const pointer of pointers) {
      const tokens = parsePointer(pointer);
      const [section, second, third] = tokens ?? [];
      if (section === undefined) return false;
      if ((section === 'steps' || section === 'transitions') && second !== undefined) {
        drop[section].add(Number(second));
      } else if (section === 'decisionRules' && second === 'rules' && third !== undefined) {
        drop.rules.add(Number(third));
      } else if (section === 'decisionRules' && this.#missingOtherwise()) {
        (this.root['decisionRules'] as Json)['otherwise'] = clone(OTHERWISE_PLACEHOLDER);
        this.otherwiseMissing = true;
      } else if (Object.hasOwn(PLACEHOLDERS, section)) {
        this.root[section] = clone(PLACEHOLDERS[section]);
      } else if (section in this.root && section !== 'schemaVersion' && section !== 'key') {
        if (LISTS.includes(section as (typeof LISTS)[number])) return false;
        Reflect.deleteProperty(this.root, section);
      } else {
        return false;
      }
      changed = true;
    }
    this.#dropSteps(drop.steps);
    this.#dropTransitions(drop.transitions);
    this.#dropRules(drop.rules);
    return changed;
  }

  #missingOtherwise(): boolean {
    const rules = this.root['decisionRules'];
    return isRecord(rules) && !('otherwise' in rules) && !this.otherwiseMissing;
  }

  #dropSteps(drop: ReadonlySet<number>) {
    const steps = this.root['steps'];
    if (drop.size === 0 || !Array.isArray(steps)) return;
    const kept: unknown[] = [];
    const indexes: number[] = [];
    steps.forEach((step, index) => {
      if (drop.has(index)) {
        const id = stringField(step, 'id');
        if (id !== undefined) this.excludedNodeIds.add(id);
      } else {
        kept.push(step);
        indexes.push(this.indexes.steps[index] ?? index);
      }
    });
    this.root['steps'] = kept;
    this.indexes.steps = indexes;
  }

  #dropTransitions(drop: ReadonlySet<number>) {
    const transitions = this.root['transitions'];
    if (drop.size === 0 || !Array.isArray(transitions)) return;
    const kept: unknown[] = [];
    const indexes: number[] = [];
    transitions.forEach((transition, index) => {
      if (drop.has(index)) {
        for (const end of ['from', 'to']) {
          const id = stringField(transition, end);
          if (id !== undefined) this.incompleteNodeIds.add(id);
        }
      } else {
        kept.push(transition);
        indexes.push(this.indexes.transitions[index] ?? index);
      }
    });
    this.root['transitions'] = kept;
    this.indexes.transitions = indexes;
  }

  #dropRules(drop: ReadonlySet<number>) {
    const block = this.root['decisionRules'];
    const rules = isRecord(block) ? block['rules'] : undefined;
    if (drop.size === 0 || !isRecord(block) || !Array.isArray(rules)) return;
    const indexes: number[] = [];
    block['rules'] = rules.filter((_, index) => {
      if (drop.has(index)) return false;
      indexes.push(this.indexes.rules[index] ?? index);
      return true;
    });
    this.indexes.rules = indexes;
  }
}

function missingSection(root: Json, pointer: string): boolean {
  const tokens = parsePointer(pointer);
  return tokens?.length === 1 && tokens[0] !== undefined && !(tokens[0] in root);
}

/** The schema-valid part of `value`, or null when nothing usable remains. */
export function partialDocument(
  value: unknown,
  invalidPointers: readonly string[],
): PartialDocument | null {
  const root = clone(value);
  if (!isRecord(root)) return null;
  const pruner = new Pruner(root);
  let pointers = invalidPointers;
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const missingOnly = pointers.every((pointer) => missingSection(root, pointer));
    if (
      !pruner.exclude(pointers.filter((pointer) => !missingSection(root, pointer))) &&
      !missingOnly
    ) {
      return null;
    }
    const result = validatePdlSchema(root, undefined, { mode: 'FULL' });
    if (result.ok) {
      return {
        document: result.document as PdlDocument,
        indexes: pruner.indexes,
        excludedNodeIds: pruner.excludedNodeIds,
        incompleteNodeIds: pruner.incompleteNodeIds,
        otherwiseMissing: pruner.otherwiseMissing,
      };
    }
    pointers = result.invalidPointers;
    // Cross-block presence rules (e.g. a contract without onMaterialContextChange) cannot be
    // fixed by exclusion; everything else in the value already conforms.
    if (pointers.every((pointer) => missingSection(root, pointer))) {
      // Without its graph there is nothing to analyse (a new draft has no steps yet).
      if (!Array.isArray(root['steps']) || !Array.isArray(root['transitions'])) return null;
      return {
        document: root as PdlDocument,
        indexes: pruner.indexes,
        excludedNodeIds: pruner.excludedNodeIds,
        incompleteNodeIds: pruner.incompleteNodeIds,
        otherwiseMissing: pruner.otherwiseMissing,
      };
    }
  }
  return null;
}
