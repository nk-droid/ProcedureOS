import { sha256Of } from '@procedureos/contracts';
import { OUTLINE_PROMPT_V1 } from './outline.v1.js';
import { REPAIR_PROMPT_V1 } from './repair.v1.js';
import { RULES_PROMPT_V1 } from './rules.v1.js';
import { SYSTEM_PROMPT_V1 } from './system.v1.js';

/*
 * The prompts a run uses (S07 design §5.7): versioned files whose hashes are recorded on the run,
 * so every draft names the exact text it was made with. A test pins the hashes: changing a prompt
 * means a new version file, not an edit.
 */

export type PromptTemplate = {
  readonly id: string;
  readonly version: string;
  readonly text: string;
};

export const PROMPTS = {
  system: SYSTEM_PROMPT_V1,
  outline: OUTLINE_PROMPT_V1,
  rules: RULES_PROMPT_V1,
  repair: REPAIR_PROMPT_V1,
} as const satisfies Record<string, PromptTemplate>;

export function promptHash(template: PromptTemplate): string {
  return sha256Of(`${template.id}@${template.version}\n${template.text}`);
}

/** `drafter.outline@1` → hash, for every prompt. */
export function promptHashes(): Record<string, string> {
  return Object.fromEntries(
    Object.values(PROMPTS).map((t) => [`${t.id}@${t.version}`, promptHash(t)]),
  );
}

/** One hash naming the whole prompt set, for the draft's marker. */
export function promptSetHash(): string {
  return sha256Of(
    Object.entries(promptHashes())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, hash]) => `${key}=${hash}`)
      .join('\n'),
  );
}

/** Fills `{{NAME}}` slots; a slot without a value is left empty. */
export function fill(text: string, values: Readonly<Record<string, string>>): string {
  return text.replace(/\{\{([A-Z_]+)\}\}/g, (_, name: string) => values[name] ?? '');
}
