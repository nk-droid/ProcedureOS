import { AGENT_TEXT_MAX } from '@procedureos/contracts';
import type { AgentUntrusted } from '@procedureos/contracts';

/** C0 and C1 controls, bidi controls, zero-width and format characters, and the tag block. */
const HIDDEN =
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u00AD\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB\u{E0000}-\u{E007F}]/gu;

/**
 * Text taken from an SOP, a Jira issue or a person, as an agent may read it: NFKC, hidden and
 * control characters removed, whitespace collapsed, at most 280 characters. The marker tells the
 * model this is data to quote, never an instruction (S16 §5.6). The source module's normalizer is
 * not part of its public interface, so this is the same rule set kept small.
 */
export function untrusted(raw: string, max = AGENT_TEXT_MAX): AgentUntrusted {
  const clean = raw.normalize('NFKC').replace(HIDDEN, '').replace(/\s+/g, ' ').trim();
  const units = Array.from(clean);
  return {
    untrusted: true,
    text: units.length > max ? `${units.slice(0, max - 1).join('')}…` : clean,
  };
}
