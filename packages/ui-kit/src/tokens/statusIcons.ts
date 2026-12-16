import type { ComponentType } from 'react';
import type { NewCoreIconProps } from '@atlaskit/icon/types';
import ArchiveBoxIcon from '@atlaskit/icon/core/archive-box';
import ArrowRightIcon from '@atlaskit/icon/core/arrow-right';
import CheckCircleIcon from '@atlaskit/icon/core/check-circle';
import CheckCircleUncheckedIcon from '@atlaskit/icon/core/check-circle-unchecked';
import ClockIcon from '@atlaskit/icon/core/clock';
import CrossCircleIcon from '@atlaskit/icon/core/cross-circle';
import EditIcon from '@atlaskit/icon/core/edit';
import EyeOpenIcon from '@atlaskit/icon/core/eye-open';
import FlaskIcon from '@atlaskit/icon/core/flask';
import GlobeIcon from '@atlaskit/icon/core/globe';
import LockLockedIcon from '@atlaskit/icon/core/lock-locked';
import PriorityBlockerIcon from '@atlaskit/icon/core/priority-blocker';
import QuestionCircleIcon from '@atlaskit/icon/core/question-circle';
import StatusErrorIcon from '@atlaskit/icon/core/status-error';
import StatusInformationIcon from '@atlaskit/icon/core/status-information';
import StatusSuccessIcon from '@atlaskit/icon/core/status-success';
import StatusWarningIcon from '@atlaskit/icon/core/status-warning';
import TaskInProgressIcon from '@atlaskit/icon/core/task-in-progress';
import TimelineIcon from '@atlaskit/icon/core/timeline';
import ToolsIcon from '@atlaskit/icon/core/tools';
import VideoPauseIcon from '@atlaskit/icon/core/video-pause';
import { cjsDefault } from './cjsDefault.js';
import type { StatusIcon } from './statusTones.js';

export type IconComponent = ComponentType<NewCoreIconProps>;

/** Atlaskit glyph per status icon name. Icons are decorative: the paired text carries meaning. */
export const STATUS_ICONS: Readonly<Record<StatusIcon, IconComponent>> = {
  success: cjsDefault(StatusSuccessIcon),
  warning: cjsDefault(StatusWarningIcon),
  error: cjsDefault(StatusErrorIcon),
  information: cjsDefault(StatusInformationIcon),
  complete: cjsDefault(CheckCircleIcon),
  inProgress: cjsDefault(TaskInProgressIcon),
  pending: cjsDefault(ClockIcon),
  locked: cjsDefault(LockLockedIcon),
  blocked: cjsDefault(PriorityBlockerIcon),
  paused: cjsDefault(VideoPauseIcon),
  cancelled: cjsDefault(CrossCircleIcon),
  draft: cjsDefault(EditIcon),
  skipped: cjsDefault(ArrowRightIcon),
  unknown: cjsDefault(QuestionCircleIcon),
  archived: cjsDefault(ArchiveBoxIcon),
  notStarted: cjsDefault(CheckCircleUncheckedIcon),
  review: cjsDefault(EyeOpenIcon),
  sample: cjsDefault(FlaskIcon),
  sandbox: cjsDefault(ToolsIcon),
  history: cjsDefault(TimelineIcon),
  live: cjsDefault(GlobeIcon),
};
