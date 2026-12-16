/**
 * Evidence and audit-query contracts (S12, IF-32 types; T12-001, T12-002). Also importable as
 * `@procedureos/contracts/evidence`. R1 publishes only what the demo path uses (PRG-DEC-02):
 * deviation, waiver, CAPA, upload and dossier types are not published yet. Names that clash with
 * the root index (`AuditEventView`) are avoided; `EvidenceGateSummary` etc. are evidence-only.
 */
export * from './enums.js';
export * from './reason-codes.js';
export * from './contract.js';
export * from './commands.js';
export * from './queries.js';
export * from './events.js';
export * from './audit-query.js';
