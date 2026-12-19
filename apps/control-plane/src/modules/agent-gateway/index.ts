/**
 * Module `agent-gateway` public service interface (S00 §6). Owner: S16 (trimmed: PRG-DEC-02).
 * Other modules may import ONLY this file (R-DEP-01). The five tools a Rovo agent or an MCP client
 * calls; they reach data only through the query and command buses as the calling agent.
 */
export { AGENT_TOOLS, TOOL_TABLE, createAgentGateway } from './app/gateway.js';
export type { AgentCall, AgentGateway, AgentOutcome } from './app/gateway.js';
export { parseBody } from './domain/body.js';
export type { ParsedBody } from './domain/body.js';
export { untrusted } from './domain/text.js';
