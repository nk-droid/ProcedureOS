import { AGENT_TOOL_KEYS } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { AGENT_SURFACES, S01_SURFACES, SurfaceRegistry } from './surface-registry.js';

describe('AGENT_SURFACES (platform depth #5)', () => {
  const registry = new SurfaceRegistry([...S01_SURFACES, ...AGENT_SURFACES]);

  it('maps each tool, by its action key and its endpoint key, to a ROVO agent action', () => {
    for (const tool of AGENT_TOOL_KEYS) {
      for (const moduleKey of [`pos-${tool}`, `pos-${tool}-ep`]) {
        expect(registry.lookup(moduleKey)).toEqual({
          moduleKey,
          surface: 'ROVO_ACTION',
          principal: 'AGENT',
          agent: 'ROVO',
          toolKey: tool,
        });
      }
    }
  });

  it('maps the agent to `guide` and the MCP server to `mcp`', () => {
    expect(registry.lookup('pos-guide')).toMatchObject({
      surface: 'ROVO_ACTION',
      agent: 'ROVO',
      toolKey: 'guide',
    });
    expect(registry.lookup('pos-mcp')).toMatchObject({
      surface: 'MCP_TOOL',
      agent: 'MCP',
      toolKey: 'mcp',
    });
  });

  it('holds only agent entries, with unique keys, and leaves the UI surfaces alone', () => {
    expect(AGENT_SURFACES.every((entry) => entry.principal === 'AGENT')).toBe(true);
    expect(AGENT_SURFACES).toHaveLength(AGENT_TOOL_KEYS.length * 2 + 2);
    expect(registry.lookup('pos-workspace')).toMatchObject({ principal: 'USER' });
  });
});
