import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ComponentType } from 'react';
import { describe, expect, it } from 'vitest';
import { renderWithIntl } from './render.js';
import { axeViolations } from './axe.js';
import * as AuthorityBoundaryPanel from '../src/components/AuthorityBoundaryPanel/AuthorityBoundaryPanel.stories.js';
import * as CorrelationIdChip from '../src/components/CorrelationIdChip/CorrelationIdChip.stories.js';
import * as CoverageBanner from '../src/components/CoverageBanner/CoverageBanner.stories.js';
import * as DataOriginLabel from '../src/components/DataOriginLabel/DataOriginLabel.stories.js';
import * as DecisionTrace from '../src/components/DecisionTrace/DecisionTrace.stories.js';
import * as EmptyState from '../src/components/EmptyState/EmptyState.stories.js';
import * as ErrorState from '../src/components/ErrorState/ErrorState.stories.js';
import * as ExecutionVsQualificationPanel from '../src/components/ExecutionVsQualificationPanel/ExecutionVsQualificationPanel.stories.js';
import * as FindingStateGrid from '../src/components/FindingStateGrid/FindingStateGrid.stories.js';
import * as FreshnessIndicator from '../src/components/FreshnessIndicator/FreshnessIndicator.stories.js';
import * as HoldBanner from '../src/components/HoldBanner/HoldBanner.stories.js';
import * as JiraStatusNote from '../src/components/JiraStatusNote/JiraStatusNote.stories.js';
import * as LoadingState from '../src/components/LoadingState/LoadingState.stories.js';
import * as NamespaceBanner from '../src/components/NamespaceBanner/NamespaceBanner.stories.js';
import * as NotAvailableState from '../src/components/NotAvailableState/NotAvailableState.stories.js';
import * as ObligationList from '../src/components/ObligationList/ObligationList.stories.js';
import * as PartialDataBanner from '../src/components/PartialDataBanner/PartialDataBanner.stories.js';
import * as PermissionDeniedState from '../src/components/PermissionDeniedState/PermissionDeniedState.stories.js';
import * as QualificationStatusSummary from '../src/components/QualificationStatusSummary/QualificationStatusSummary.stories.js';
import * as RestrictionList from '../src/components/RestrictionList/RestrictionList.stories.js';
import * as ScopeHeader from '../src/components/ScopeHeader/ScopeHeader.stories.js';
import * as StaleState from '../src/components/StaleState/StaleState.stories.js';
import * as StatusBadge from '../src/components/StatusBadge/StatusBadge.stories.js';

/** Every component's CSF stories, rendered and axe-checked (design §2.4, S17-DR-061). */
const STORY_MODULES: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  AuthorityBoundaryPanel,
  CorrelationIdChip,
  CoverageBanner,
  DataOriginLabel,
  DecisionTrace,
  EmptyState,
  ErrorState,
  ExecutionVsQualificationPanel,
  FindingStateGrid,
  FreshnessIndicator,
  HoldBanner,
  JiraStatusNote,
  LoadingState,
  NamespaceBanner,
  NotAvailableState,
  ObligationList,
  PartialDataBanner,
  PermissionDeniedState,
  QualificationStatusSummary,
  RestrictionList,
  ScopeHeader,
  StaleState,
  StatusBadge,
};

type AnyStory = { name: string; args: Record<string, unknown> };
type AnyMeta = { title: string; component: ComponentType<Record<string, unknown>> };

const componentsDir = join(import.meta.dirname, '../src/components');

describe('story index', () => {
  it('registers a stories module for every component', () => {
    const components = readdirSync(componentsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name !== 'internal')
      .map((entry) => entry.name)
      .sort();
    expect(Object.keys(STORY_MODULES).sort()).toEqual(components);
  });
});

describe.each(Object.entries(STORY_MODULES))('%s stories', (_component, module) => {
  const { default: meta, ...stories } = module as { default: AnyMeta } & Record<string, AnyStory>;

  it('has a title and at least one story', () => {
    expect(meta.title).toMatch(/^[A-Z][A-Za-z]+\/[A-Za-z]+$/);
    expect(Object.keys(stories).length).toBeGreaterThan(0);
  });

  it.each(Object.entries(stories))('%s renders without axe violations', async (_name, story) => {
    const Component = meta.component;
    const { container } = renderWithIntl(<Component {...story.args} />);
    expect(await axeViolations(container)).toEqual([]);
  });
});
