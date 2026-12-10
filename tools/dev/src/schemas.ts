import { z } from 'zod';

/** Repository metadata formats owned by S01 (design §3). JSON Schemas are generated from these. */
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');
const isoDateLike = z.union([isoDate, z.date().transform((d) => d.toISOString().slice(0, 10))]);
const specId = z.string().regex(/^S\d{2}(\/S\d{2})?$/, 'expected Snn');
const spikeId = z.string().regex(/^SPK-\d{2}$/);

export const ADR_STATUSES = [
  'Proposed',
  'Accepted',
  'Amended',
  'Superseded',
  'Rejected',
  'Deprecated',
] as const;

export const AdrFrontMatter = z
  .object({
    id: z.string().regex(/^ADR-\d{3}$/),
    title: z.string().min(3),
    status: z.enum(ADR_STATUSES),
    owner: specId,
    deciders: z.array(z.string().min(1)).min(1),
    ratifyBy: isoDateLike,
    date: isoDateLike,
    decisions: z.array(z.string().regex(/^D-\d{2}$/)),
    spikes: z.array(spikeId),
    supersedes: z
      .string()
      .regex(/^ADR-\d{3}$/)
      .optional(),
    supersededBy: z
      .string()
      .regex(/^ADR-\d{3}$/)
      .optional(),
  })
  .strict();
export type AdrFrontMatter = z.infer<typeof AdrFrontMatter>;

export const SPIKE_STATUSES = ['PLANNED', 'IN_PROGRESS', 'COMPLETE'] as const;
export const SPIKE_OUTCOMES = [
  'OPEN',
  'CONFIRMED',
  'CONTRADICTED',
  'PARTIAL',
  'UNRESOLVED',
] as const;

export const SpikeFrontMatter = z
  .object({
    id: spikeId,
    title: z.string().min(3),
    owner: z.union([specId, z.string().regex(/^S\d{2}(, ?S\d{2})+$/)]),
    status: z.enum(SPIKE_STATUSES),
    timebox: z.string().min(1),
    start: isoDateLike,
    due: isoDateLike,
    decisions: z.array(z.string().regex(/^D-\d{2}$/)),
    adrs: z.array(z.string().regex(/^ADR-\d{3}$/)),
    consumers: z.array(specId),
  })
  .strict();
export type SpikeFrontMatter = z.infer<typeof SpikeFrontMatter>;

export const VERIFY_STATUSES = ['OPEN', 'CONFIRMED', 'CONTRADICTED', 'PARTIAL'] as const;

export const VerifyRegisterEntry = z
  .object({
    id: z.string().regex(/^vf_[0-9a-f]{12}$/),
    spec: z.string().regex(/^S\d{2}$/),
    file: z.string().min(1),
    section: z.string(),
    text: z.string().min(1),
    spikes: z.array(spikeId).min(1),
    status: z.enum(VERIFY_STATUSES),
    evidence: z.string().optional(),
    resolvedAt: z.string().optional(),
    resolvedBy: z.string().optional(),
  })
  .strict();
export type VerifyRegisterEntry = z.infer<typeof VerifyRegisterEntry>;

export const VerifyRegister = z
  .object({
    version: z.literal(1),
    note: z.string().optional(),
    entries: z.array(VerifyRegisterEntry),
    archived: z.array(VerifyRegisterEntry.extend({ archivedAt: z.string() })).default([]),
  })
  .strict();
export type VerifyRegister = z.infer<typeof VerifyRegister>;

export const ToolchainVersions = z
  .object({
    node: z.string(),
    pnpm: z.string(),
    forgeCli: z.string(),
    docker: z.string(),
    postgres: z.string(),
  })
  .strict();
export type ToolchainVersions = z.infer<typeof ToolchainVersions>;

export const DeployRecord = z
  .object({
    env: z.enum(['dev', 'staging', 'prod']),
    imageDigest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
    gitSha: z.string().regex(/^[0-9a-f]{40}$/),
    forgeAppVersion: z.string().nullable(),
    migrationsHead: z.string(),
    actor: z.string(),
    startedAt: z.string(),
    finishedAt: z.string(),
    result: z.enum(['SUCCEEDED', 'FAILED', 'ABORTED']),
    overrideDecision: z
      .string()
      .regex(/^PRG-DEC-\d+$/)
      .optional(),
  })
  .strict();
export type DeployRecord = z.infer<typeof DeployRecord>;
