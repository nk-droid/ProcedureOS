/**
 * Lenient body parsing for the tools (S16 trimmed). Forge sends `{...inputs, context}` or wraps
 * that in `{payload: ...}`; the shape is not verified live, so numbers and strings are both
 * accepted, unknown keys are ignored, empty strings are absent and every value is length-capped.
 * `context` only fills in what the inputs leave out.
 */

export type ParsedBody = {
  /** Key names the body carried, for the log line (never values). */
  readonly keys: readonly string[];
  readonly issueKey?: string;
  /** Only when the question is about the issue the person is on. */
  readonly issueId?: string;
  /** The issue the person is on, whichever one they ask about. */
  readonly pageIssueKey?: string;
  /** `https://<site>` of the page the call came from; only an Atlassian cloud host. */
  readonly site?: string;
  readonly run?: string;
  readonly clause?: string;
  readonly source?: string;
  readonly pageId?: string;
  readonly procedure?: string;
  readonly withoutAi?: boolean;
};

const CAPS = {
  issueKey: 64,
  issueId: 20,
  run: 64,
  clause: 120,
  source: 200,
  pageId: 64,
  procedure: 200,
} as const;
const MAX_KEYS = 40;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A string or number as trimmed text; anything else, an empty string or a long one is absent. */
function text(value: unknown, max: number): string | undefined {
  const raw =
    typeof value === 'string'
      ? value
      : typeof value === 'number' && Number.isFinite(value)
        ? String(value)
        : undefined;
  const trimmed = raw?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed.slice(0, max);
}

function flag(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (lower === 'true' || lower === 'yes') return true;
    if (lower === 'false' || lower === 'no') return false;
  }
  return undefined;
}

const CLOUD_HOST = /^[a-z0-9][a-z0-9-]{0,62}\.(?:atlassian\.net|jira\.com)$/i;

/** The site of a page address, or nothing: it only ever becomes a link back to that site. */
function siteOf(value: unknown): string | undefined {
  const raw = text(value, 2_048);
  if (raw === undefined || !URL.canParse(raw)) return undefined;
  const url = new URL(raw);
  return url.protocol === 'https:' && url.port === '' && CLOUD_HOST.test(url.hostname)
    ? `https://${url.hostname}`
    : undefined;
}

const first = (...values: (string | undefined)[]): string | undefined =>
  values.find((value) => value !== undefined);

export function parseBody(body: unknown): ParsedBody {
  const outer = isRecord(body) ? body : {};
  const wrapped = isRecord(outer['payload']) ? outer['payload'] : undefined;
  const inputs = wrapped ?? outer;
  const context = isRecord(inputs['context'])
    ? inputs['context']
    : isRecord(outer['context'])
      ? outer['context']
      : {};
  const jira = isRecord(context['jira']) ? context['jira'] : {};
  const confluence = isRecord(context['confluence']) ? context['confluence'] : {};

  const keys = [
    ...new Set([
      ...Object.keys(outer),
      ...(wrapped === undefined ? [] : Object.keys(wrapped)),
      ...Object.keys(context).map((key) => `context.${key}`),
      ...Object.keys(jira).map((key) => `context.jira.${key}`),
      ...Object.keys(confluence).map((key) => `context.confluence.${key}`),
    ]),
  ]
    .slice(0, MAX_KEYS)
    .map((key) => key.slice(0, 40));

  const pageIssueKey = text(jira['issueKey'], CAPS.issueKey);
  const run = text(inputs['run'], CAPS.run);
  // A model may put the issue key in either field. The page's issue ID stands only for its own key.
  const askedKey = first(text(inputs['issueKey'], CAPS.issueKey), run);
  const aboutPage =
    askedKey === undefined || askedKey.toUpperCase() === pageIssueKey?.toUpperCase();
  const issueKey = first(text(inputs['issueKey'], CAPS.issueKey), pageIssueKey);
  const issueId = first(
    text(inputs['issueId'], CAPS.issueId),
    aboutPage ? text(jira['issueId'], CAPS.issueId) : undefined,
  );
  const site = first(siteOf(jira['url']), siteOf(confluence['url']), siteOf(context['url']));
  const clause = text(inputs['clause'], CAPS.clause);
  const source = text(inputs['source'], CAPS.source);
  const pageId = first(
    text(inputs['pageId'], CAPS.pageId),
    text(confluence['contentId'], CAPS.pageId),
    text(confluence['resourceId'], CAPS.pageId),
    text(context['resourceId'], CAPS.pageId),
  );
  const procedure = text(inputs['procedure'], CAPS.procedure);
  const withoutAi = flag(inputs['withoutAi']);
  return {
    keys,
    ...(issueKey === undefined ? {} : { issueKey }),
    ...(issueId === undefined ? {} : { issueId }),
    ...(pageIssueKey === undefined ? {} : { pageIssueKey }),
    ...(site === undefined ? {} : { site }),
    ...(run === undefined ? {} : { run }),
    ...(clause === undefined ? {} : { clause }),
    ...(source === undefined ? {} : { source }),
    ...(pageId === undefined ? {} : { pageId }),
    ...(procedure === undefined ? {} : { procedure }),
    ...(withoutAi === undefined ? {} : { withoutAi }),
  };
}
