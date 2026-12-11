import type { CSSProperties } from 'react';
import { token } from '@atlaskit/tokens';
import type { Tone } from './statusTones.js';

export type Emphasis = 'subtle' | 'bold';

type ToneColors = { readonly text: string; readonly background: string; readonly icon: string };

/** Design-token colors per tone (S17-DR-057); never raw color values. */
export const TONE_COLORS: Readonly<Record<Emphasis, Readonly<Record<Tone, ToneColors>>>> = {
  subtle: {
    neutral: {
      text: token('color.text'),
      background: token('color.background.neutral'),
      icon: token('color.icon'),
    },
    information: {
      text: token('color.text.information'),
      background: token('color.background.information'),
      icon: token('color.icon.information'),
    },
    success: {
      text: token('color.text.success'),
      background: token('color.background.success'),
      icon: token('color.icon.success'),
    },
    warning: {
      text: token('color.text.warning'),
      background: token('color.background.warning'),
      icon: token('color.icon.warning'),
    },
    danger: {
      text: token('color.text.danger'),
      background: token('color.background.danger'),
      icon: token('color.icon.danger'),
    },
    discovery: {
      text: token('color.text.discovery'),
      background: token('color.background.discovery'),
      icon: token('color.icon.discovery'),
    },
  },
  bold: {
    neutral: {
      text: token('color.text.inverse'),
      background: token('color.background.neutral.bold'),
      icon: token('color.icon.inverse'),
    },
    information: {
      text: token('color.text.inverse'),
      background: token('color.background.information.bold'),
      icon: token('color.icon.inverse'),
    },
    success: {
      text: token('color.text.inverse'),
      background: token('color.background.success.bold'),
      icon: token('color.icon.inverse'),
    },
    warning: {
      text: token('color.text.warning.inverse'),
      background: token('color.background.warning.bold'),
      icon: token('color.icon.warning.inverse'),
    },
    danger: {
      text: token('color.text.inverse'),
      background: token('color.background.danger.bold'),
      icon: token('color.icon.inverse'),
    },
    discovery: {
      text: token('color.text.inverse'),
      background: token('color.background.discovery.bold'),
      icon: token('color.icon.inverse'),
    },
  },
};

/** Left border accent per tone for banners and panels. */
export const TONE_BORDERS: Readonly<Record<Tone, string>> = {
  neutral: token('color.border'),
  information: token('color.border.information'),
  success: token('color.border.success'),
  warning: token('color.border.warning'),
  danger: token('color.border.danger'),
  discovery: token('color.border.discovery'),
};

export function bannerStyle(tone: Tone): CSSProperties {
  return {
    display: 'flex',
    gap: token('space.100'),
    alignItems: 'flex-start',
    padding: token('space.150'),
    borderRadius: token('radius.small'),
    borderInlineStart: `${token('border.width.selected')} solid ${TONE_BORDERS[tone]}`,
    backgroundColor: TONE_COLORS.subtle[tone].background,
    color: token('color.text'),
    font: token('font.body'),
  };
}
