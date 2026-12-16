import type { AtlassianProduct, InstallationStatus } from '@procedureos/contracts';
import type { MessageId } from '../../../app/i18n/messages.js';

/** Labels for the S03 installation codes (`getInstallationDetails`, the overview). */

export const PRODUCT_LABELS: Readonly<Record<AtlassianProduct, MessageId>> = {
  JIRA: 'pos.admin.installation.product.jira',
  CONFLUENCE: 'pos.admin.installation.product.confluence',
  JSM: 'pos.admin.installation.product.jsm',
  OTHER: 'pos.admin.installation.product.other',
};

export const INSTALLATION_STATUS_LABELS: Readonly<Record<InstallationStatus, MessageId>> = {
  ACTIVE: 'pos.admin.installation.status.active',
  UNINSTALLED: 'pos.admin.installation.status.uninstalled',
};
