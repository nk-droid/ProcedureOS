import type { ReactNode } from 'react';
import { useT } from '../i18n/Msg.js';
import { useAccountDisplayName } from './useAccountName.js';

/*
 * People by name (design rule 2): an initials avatar and the display name, never the account ID.
 * An account whose name Jira does not return reads "Jira user"; the ID stays out of the UI.
 */

const AVATAR_COLOURS = 4;

/** Up to two initials from a display name; `?` when there is no name. */
export function initialsOf(name: string | undefined): string {
  const words = (name ?? '').split(/\s+/).filter((word) => /\p{L}|\p{N}/u.test(word));
  const letters = words
    .slice(0, 2)
    .map((word) => Array.from(word.replace(/^[^\p{L}\p{N}]+/u, ''))[0] ?? '')
    .join('');
  return letters === '' ? '?' : letters.toUpperCase();
}

/** A stable colour slot for a name, so one person keeps one colour on every screen. */
function colourSlot(name: string | undefined): number {
  let hash = 0;
  for (const char of name ?? '') hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return hash % AVATAR_COLOURS;
}

export type AvatarProps = {
  /** Display name the initials come from; absent while loading or unknown. */
  readonly name?: string;
  readonly size?: 'small' | 'medium';
};

/** A round initials badge (`.pos-avatar`); decorative, the name is always written next to it. */
export function Avatar({ name, size = 'medium' }: AvatarProps): React.JSX.Element {
  return (
    <span
      className={`pos-avatar pos-avatar--${size} pos-avatar--c${String(colourSlot(name))}`}
      aria-hidden="true"
    >
      {initialsOf(name)}
    </span>
  );
}

export type PersonChipProps = {
  /** An Atlassian account: the display name is looked up in Jira. */
  readonly accountId?: string;
  /** A name to show as is (a group, a role, or a name already known); used without `accountId`. */
  readonly name?: string;
  /** One short line after the name: a role, "you", a time. */
  readonly detail?: ReactNode;
};

function Chip({
  name,
  label,
  detail,
}: {
  name: string | undefined;
  label: string;
  detail: ReactNode;
}): React.JSX.Element {
  return (
    <span className="pos-person" data-testid="person-chip">
      <Avatar {...(name === undefined ? {} : { name })} />
      <span className="pos-person__name">{label}</span>
      {detail === undefined || detail === null ? null : (
        <span className="pos-person__detail">{detail}</span>
      )}
    </span>
  );
}

function AccountChip({
  accountId,
  detail,
}: {
  accountId: string;
  detail: ReactNode;
}): React.JSX.Element {
  const t = useT();
  const name = useAccountDisplayName(accountId);
  if (name === undefined) return <Chip name={undefined} label="…" detail={detail} />;
  if (name === null)
    return <Chip name={undefined} label={t('pos.ui.person.unknown')} detail={detail} />;
  return <Chip name={name} label={name} detail={detail} />;
}

/** Avatar, name and an optional detail on one line (`.pos-person`). */
export function PersonChip({ accountId, name, detail }: PersonChipProps): React.JSX.Element {
  if (accountId !== undefined) return <AccountChip accountId={accountId} detail={detail} />;
  return <Chip name={name} label={name ?? '…'} detail={detail} />;
}
