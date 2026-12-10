import Resolver from '@forge/resolver';
import { getSystemStatus } from './resolvers/system';

/**
 * Forge function handlers. S01: `resolver`. Later: triggers/scheduled (S15), Rovo/MCP (S16).
 * Resolvers allow-list operations; they are not an open proxy (threat model TB-02).
 * The Forge CLI bundles this directory, so imports are extensionless and type-checked with
 * `moduleResolution: Bundler` (`@forge/resolver` is CommonJS with a default export).
 */
const resolver = new Resolver();

resolver.define('getSystemStatus', async () => getSystemStatus());

export const handler = resolver.getDefinitions();
export { handler as resolver };
