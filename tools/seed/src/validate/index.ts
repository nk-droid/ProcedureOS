import { parse } from 'yaml';
import { z } from 'zod';
import { FIXTURE_ROOT, FIXTURE_SET_PATH, REGISTRY_PATH } from '../paths.js';
import { jiraCheck } from '../jira/check.js';
import { clauseMapCheck } from './clause-map.js';
import { scanFiles, type ContentFiles, type ValidationIssue } from './cross-refs.js';
import {
  buildIndex,
  checkRegistry,
  parseRegistry,
  type IdentifierRegistry,
} from './identifiers.js';

export type { ContentFiles, ValidationIssue } from './cross-refs.js';

type FileTree = string | FileTree[] | { [key: string]: FileTree };
const FileTree: z.ZodType<FileTree> = z.lazy(() =>
  z.union([z.string().min(1), z.array(FileTree), z.record(z.string(), FileTree)]),
);
const FixtureSet = z.looseObject({ schemaVersion: z.literal(1), files: FileTree });

function leaves(tree: FileTree): string[] {
  if (typeof tree === 'string') return [tree];
  return (Array.isArray(tree) ? tree : Object.values(tree)).flatMap(leaves);
}

export type ValidationContext = { files: ContentFiles; registry: IdentifierRegistry };

/** A content check that runs after the registry parsed. */
export type ContentCheck = (ctx: ValidationContext) => ValidationIssue[];

function issue(
  file: string,
  message: string,
  code: ValidationIssue['code'] = 'CONTENT_INVALID',
): ValidationIssue {
  return { code, file, line: null, message };
}

/** Structured checks beyond the identifier scan. */
export const DEFAULT_CHECKS: readonly ContentCheck[] = [clauseMapCheck, jiraCheck];

/** Validates the Northstar content (`pnpm seed validate`). Pure over the given files. */
export function validateContent(
  files: ContentFiles,
  checks: readonly ContentCheck[] = DEFAULT_CHECKS,
): ValidationIssue[] {
  const registryText = files.get(REGISTRY_PATH);
  if (registryText === undefined) return [issue(REGISTRY_PATH, 'registry missing', 'FILE_MISSING')];
  let registry: IdentifierRegistry;
  try {
    registry = parseRegistry(registryText);
  } catch (e) {
    return [issue(REGISTRY_PATH, `registry does not parse: ${String(e)}`, 'REGISTRY_INVALID')];
  }
  const issues: ValidationIssue[] = checkRegistry(registry).map((i) =>
    issue(REGISTRY_PATH, i.message, i.code),
  );
  const setText = files.get(FIXTURE_SET_PATH);
  const set = setText === undefined ? undefined : FixtureSet.safeParse(parse(setText));
  if (set?.success !== true) {
    issues.push(issue(FIXTURE_SET_PATH, 'fixture set missing or invalid'));
  } else {
    for (const path of leaves(set.data.files)) {
      if (!files.has(`${FIXTURE_ROOT}/${path}`))
        issues.push(issue(FIXTURE_SET_PATH, `listed file ${path} does not exist`, 'FILE_MISSING'));
    }
  }
  issues.push(...scanFiles(files, buildIndex(registry)));
  for (const check of checks) issues.push(...check({ files, registry }));
  return issues;
}

export function formatIssue(i: ValidationIssue): string {
  return `${i.code} ${i.file}${i.line === null ? '' : `:${String(i.line)}`} ${i.message}`;
}
