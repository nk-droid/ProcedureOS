import type { ComponentType } from 'react';

/**
 * Component Story Format 3 shapes. Stories are plain CSF modules (default export meta, named
 * story exports with `args`) so Storybook can load them unchanged once it is installed; until
 * then `test/stories.test.tsx` renders every story under react-intl and runs axe on it.
 */
export type StoryMeta<Props> = {
  readonly title: string;
  readonly component: ComponentType<Props>;
};

export type Story<Props> = {
  readonly name: string;
  readonly args: Props;
};
