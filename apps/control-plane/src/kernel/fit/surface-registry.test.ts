import { describe, expect, it } from 'vitest';
import { S01_SURFACES, SurfaceRegistry } from './surface-registry.js';
import type { SurfaceEntry } from './surface-registry.js';

describe('SurfaceRegistry', () => {
  it('serves the S01 global page entry', () => {
    const registry = new SurfaceRegistry(S01_SURFACES);
    expect(registry.lookup('pos-workspace')).toEqual({
      moduleKey: 'pos-workspace',
      surface: 'UI_GLOBAL_PAGE',
      principal: 'USER',
    });
    expect(registry.lookup('pos-issue-panel')).toEqual({
      moduleKey: 'pos-issue-panel',
      surface: 'UI_ISSUE_PANEL',
      principal: 'USER',
    });
    expect(registry.lookup('pos-control-plane-endpoint')).toBeUndefined();
    expect(registry.lookup(null)).toBeUndefined();
  });

  it('refuses duplicates and entries that would misstate a surface', () => {
    const registry = new SurfaceRegistry(S01_SURFACES);
    expect(() => {
      registry.register({ moduleKey: 'pos-workspace', surface: 'UI_ADMIN', principal: 'USER' });
    }).toThrow('already registered');
    const bad: SurfaceEntry[] = [
      { moduleKey: 'has space', surface: 'UI_ADMIN', principal: 'USER' },
      { moduleKey: 'worker', surface: 'WORKER', principal: 'USER' },
      { moduleKey: 'rovo-as-user', surface: 'ROVO_ACTION', principal: 'USER' },
      { moduleKey: 'lifecycle-user', surface: 'LIFECYCLE', principal: 'USER' },
      {
        moduleKey: 'lifecycle-trigger',
        surface: 'LIFECYCLE',
        principal: 'APP',
        appReason: 'PRODUCT_TRIGGER',
      },
      {
        moduleKey: 'trigger-lifecycle',
        surface: 'PRODUCT_TRIGGER',
        principal: 'APP',
        appReason: 'LIFECYCLE',
      },
      {
        moduleKey: 'agent',
        surface: 'MCP_TOOL',
        principal: 'AGENT',
        agent: 'MCP',
        toolKey: 'bad key',
      },
    ];
    for (const entry of bad) {
      expect(() => {
        registry.register(entry);
      }).toThrow(entry.moduleKey === 'has space' ? 'bad module key' : /surface entry/);
    }
    expect(registry.entries()).toHaveLength(S01_SURFACES.length);
  });
});
