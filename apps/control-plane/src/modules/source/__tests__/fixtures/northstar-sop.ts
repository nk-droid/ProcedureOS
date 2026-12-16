/**
 * SOP-SQ-001 Supplier Qualification (SYNTHETIC — Northstar demo), v1.0, in both Confluence body
 * representations. SYNTHETIC content for the S19 Northstar scenario: clause IDs are bracketed
 * heading prefixes plus anchor macros (S19 design §3.6). The S19 fixture page is not in the repo
 * yet, so this module-local copy stands in for it. `[VERIFY: SPK-03]` Both bodies are authored from
 * the documented ADF and storage formats, not recorded from a live page (SPK-03 Q10 is open).
 */

type Inline =
  | string
  | { readonly b: string }
  | { readonly a: string; readonly href: string }
  | { readonly mention: true }
  | { readonly status: string }
  | { readonly date: string }
  | { readonly emoji: string; readonly text: string };

type Item =
  | readonly Inline[]
  | { readonly text: readonly Inline[]; readonly children: readonly (readonly Inline[])[] };

type Body =
  | { readonly p: readonly Inline[] }
  | { readonly ul: readonly Item[] }
  | { readonly ol: readonly Item[] }
  | { readonly panel: readonly (readonly Inline[])[] }
  | { readonly expand: string; readonly body: readonly (readonly Inline[])[] }
  | { readonly table: readonly (readonly string[])[] }
  | { readonly tasks: readonly string[] }
  | { readonly code: string }
  | { readonly macro: string };

type Clause = {
  readonly id: string;
  readonly title: string;
  readonly level?: 3 | 4;
  readonly body: readonly Body[];
};
type Section = { readonly heading: string; readonly clauses: readonly Clause[] };

const p = (...inlines: Inline[]): Body => ({ p: inlines });

export const NORTHSTAR_TITLE = 'SOP-SQ-001 Supplier Qualification (SYNTHETIC — Northstar demo)';

const SECTIONS: readonly Section[] = [
  {
    heading: '1 Scope',
    clauses: [
      {
        id: 'SQ-1.1',
        title: 'Qualification scope',
        body: [
          p(
            'Qualification applies only to one supplier, supplier site, component revision and receiving plant. ',
            { b: 'No' },
            ' qualification extends to another site or revision.',
          ),
        ],
      },
      {
        id: 'SQ-1.2',
        title: 'Supplier-level status',
        body: [
          p('A supplier-level status is a summary only and never authorizes supply on its own.'),
        ],
      },
    ],
  },
  {
    heading: '2 Roles and authority',
    clauses: [
      {
        id: 'SQ-2.1',
        title: 'Roles',
        body: [
          p('The following roles take part:'),
          {
            ul: [
              ['Requester: opens the qualification request.'],
              [
                'Supplier Quality: reviews quality context and evidence, for example ',
                { mention: true },
                '.',
              ],
              ['Compliance: reviews identity and certification.'],
              ['Finance: approves after all reviews.'],
            ],
          },
        ],
      },
      {
        id: 'SQ-2.2',
        title: 'Separation of duties',
        body: [
          p(
            'The requester cannot approve their own request, and the performer is never the sole approver.',
          ),
        ],
      },
    ],
  },
  {
    heading: '3 Supplier identity',
    clauses: [
      {
        id: 'SQ-3.1',
        title: 'Identity documents',
        body: [
          p('Collect these documents for the supplier site:'),
          { ol: [['Registration certificate'], ['Tax certificate'], ['Bank verification letter']] },
        ],
      },
      {
        id: 'SQ-3.2',
        title: 'Document currency',
        body: [p('Documents must be current at the decision and must name the site under review.')],
      },
    ],
  },
  {
    heading: '4 Quality context',
    clauses: [
      {
        id: 'SQ-4.1',
        title: 'Registers',
        body: [p('Check the quality-finding and corrective-action registers for the scope.')],
      },
      {
        id: 'SQ-4.2',
        title: 'Incomplete context',
        body: [
          p('If a register cannot be checked completely, treat the quality context as unknown.'),
          {
            panel: [
              ['Context older than 2\u00a0minutes is stale and holds the request for review.'],
            ],
          },
        ],
      },
      {
        id: 'SQ-4.3',
        title: 'Findings',
        body: [p('Findings for the supplier must be considered.')],
      },
      {
        id: 'SQ-4.3.1',
        level: 4,
        title: 'Applicable findings',
        body: [
          p(
            'Only findings for the same site and part revision apply; an unclear identity requires review.',
          ),
        ],
      },
      {
        id: 'SQ-4.4',
        title: 'Non-waivable findings',
        body: [p('A critical non-waivable finding sets the request to ', { status: 'HOLD' }, '.')],
      },
      {
        id: 'SQ-4.5',
        title: 'Enhanced review',
        body: [
          p(
            'An open applicable finding or unverified CAPA effectiveness requires enhanced review.',
          ),
        ],
      },
      {
        id: 'SQ-4.6',
        title: 'Effectiveness',
        body: [
          p(
            'Closing a Jira issue does not prove effectiveness; see the ',
            { a: 'CAPA guideline', href: 'https://example.invalid/quality/capa' },
            '.',
          ),
        ],
      },
    ],
  },
  {
    heading: '5 Reviews and restrictions',
    clauses: [
      {
        id: 'SQ-5.1',
        title: 'Containment',
        body: [p('Record containment evidence before any qualification decision.')],
      },
      {
        id: 'SQ-5.2',
        title: 'Independent reviews',
        body: [
          p('Quality and compliance reviews run in parallel:'),
          {
            table: [
              ['Review', 'Role', 'Timing'],
              ['Quality review', 'Supplier Quality', 'After containment'],
              ['Compliance review', 'Compliance', 'In parallel'],
            ],
          },
        ],
      },
      {
        id: 'SQ-5.3',
        title: 'Restricted disposition',
        body: [
          p('A restricted disposition allows:'),
          {
            ul: [
              {
                text: ['Pilot supply only, with:'],
                children: [['receiving inspection'], ['a named quality owner']],
              },
              ['A validity of at most 7 days.'],
            ],
          },
        ],
      },
      {
        id: 'SQ-5.4',
        title: 'Follow-up',
        body: [
          p('Track open NCR and CAPA follow-up on the qualification:'),
          { tasks: ['Assign an owner', 'Set a due date'] },
        ],
      },
    ],
  },
  {
    heading: '6 Decision',
    clauses: [
      {
        id: 'SQ-6.1',
        title: 'Finance approval',
        body: [p('Finance approves only after all reviews are complete.')],
      },
      {
        id: 'SQ-6.2',
        title: 'Revalidation',
        body: [
          p('Re-check the quality context before the final decision.'),
          { expand: 'Why', body: [['Registers change while reviews run.']] },
        ],
      },
      {
        id: 'SQ-6.3',
        title: 'Decision record',
        body: [
          p('The decision is recorded in ProcedureOS and has no ERP effect.'),
          { code: 'decision: QUALIFIED_WITH_RESTRICTIONS' },
        ],
      },
      {
        id: 'SQ-6.4',
        title: 'Full qualification',
        body: [
          p(
            'Full qualification requires no applicable unresolved finding and verified effectiveness.',
          ),
        ],
      },
    ],
  },
  {
    heading: '7 Change control',
    clauses: [
      {
        id: 'SQ-7.1',
        title: 'Material changes',
        body: [p('A material change to this SOP holds final decisions until dispositioned.')],
      },
      {
        id: 'SQ-7.2',
        title: 'History',
        body: [p('History is preserved; current qualifications are reviewed separately.')],
      },
    ],
  },
  {
    heading: '8 Records',
    clauses: [
      {
        id: 'SQ-8.1',
        title: 'Retention',
        body: [
          p(
            'Records are retained under the tenant retention policy, effective ',
            { date: '2026-12-01' },
            ' ',
            { emoji: ':white_check_mark:', text: '✅' },
          ),
          { macro: 'toc' },
        ],
      },
    ],
  },
];

/** The S19 manifest clause references of v1.0, in page order. */
export const NORTHSTAR_CLAUSE_IDS: readonly string[] = SECTIONS.flatMap((s) =>
  s.clauses.map((c) => c.id),
);

// ---------------------------------------------------------------------------------------------- ADF

type Json = Record<string, unknown>;

function adfInline(inline: Inline): Json {
  if (typeof inline === 'string') return { type: 'text', text: inline };
  if ('b' in inline) return { type: 'text', text: inline.b, marks: [{ type: 'strong' }] };
  if ('a' in inline)
    return {
      type: 'text',
      text: inline.a,
      marks: [{ type: 'link', attrs: { href: inline.href } }],
    };
  if ('mention' in inline)
    return { type: 'mention', attrs: { id: '557058:reviewer', text: '@Quality Reviewer' } };
  if ('status' in inline)
    return { type: 'status', attrs: { text: inline.status, color: 'red', localId: 's1' } };
  if ('date' in inline)
    return { type: 'date', attrs: { timestamp: String(Date.parse(`${inline.date}T00:00:00Z`)) } };
  return { type: 'emoji', attrs: { shortName: inline.emoji, text: inline.text } };
}

const adfParagraph = (inlines: readonly Inline[]): Json => ({
  type: 'paragraph',
  content: inlines.map(adfInline),
});

function adfItem(item: Item): Json {
  if (!('text' in item)) return { type: 'listItem', content: [adfParagraph(item)] };
  return {
    type: 'listItem',
    content: [
      adfParagraph(item.text),
      {
        type: 'bulletList',
        content: item.children.map((child) => ({
          type: 'listItem',
          content: [adfParagraph(child)],
        })),
      },
    ],
  };
}

function adfBody(body: Body): Json {
  if ('p' in body) return adfParagraph(body.p);
  if ('ul' in body) return { type: 'bulletList', content: body.ul.map(adfItem) };
  if ('ol' in body)
    return { type: 'orderedList', attrs: { order: 1 }, content: body.ol.map(adfItem) };
  if ('panel' in body)
    return { type: 'panel', attrs: { panelType: 'info' }, content: body.panel.map(adfParagraph) };
  if ('expand' in body)
    return { type: 'expand', attrs: { title: body.expand }, content: body.body.map(adfParagraph) };
  if ('table' in body) {
    return {
      type: 'table',
      attrs: { isNumberColumnEnabled: false, layout: 'default' },
      content: body.table.map((row, r) => ({
        type: 'tableRow',
        content: row.map((cell) => ({
          type: r === 0 ? 'tableHeader' : 'tableCell',
          attrs: {},
          content: [adfParagraph([cell])],
        })),
      })),
    };
  }
  if ('tasks' in body) {
    return {
      type: 'taskList',
      attrs: { localId: 'tl1' },
      content: body.tasks.map((task, i) => ({
        type: 'taskItem',
        attrs: { localId: `t${String(i)}`, state: 'TODO' },
        content: [{ type: 'text', text: task }],
      })),
    };
  }
  if ('code' in body)
    return {
      type: 'codeBlock',
      attrs: { language: 'yaml' },
      content: [{ type: 'text', text: body.code }],
    };
  return {
    type: 'extension',
    attrs: {
      extensionType: 'com.atlassian.confluence.macro.core',
      extensionKey: body.macro,
      parameters: {},
    },
  };
}

function adfClause(clause: Clause): Json[] {
  return [
    {
      type: 'heading',
      attrs: { level: clause.level ?? 3 },
      content: [
        {
          type: 'inlineExtension',
          attrs: {
            extensionType: 'com.atlassian.confluence.macro.core',
            extensionKey: 'anchor',
            parameters: { macroParams: { '': { value: clause.id } } },
          },
        },
        { type: 'text', text: `[${clause.id}] ${clause.title}` },
      ],
    },
    ...clause.body.map(adfBody),
  ];
}

export const NORTHSTAR_SOP_ADF: unknown = {
  type: 'doc',
  version: 1,
  content: [
    { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: NORTHSTAR_TITLE }] },
    ...SECTIONS.flatMap((section) => [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: section.heading }] },
      ...section.clauses.flatMap(adfClause),
    ]),
  ],
};

// ------------------------------------------------------------------------------------------ storage

const esc = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('\u00a0', '&nbsp;');

function xInline(inline: Inline): string {
  if (typeof inline === 'string') return esc(inline);
  if ('b' in inline) return `<strong>${esc(inline.b)}</strong>`;
  if ('a' in inline) return `<a href="${esc(inline.href)}">${esc(inline.a)}</a>`;
  if ('mention' in inline) return '<ac:link><ri:user ri:account-id="557058:reviewer" /></ac:link>';
  if ('status' in inline) {
    return `<ac:structured-macro ac:name="status" ac:schema-version="1"><ac:parameter ac:name="colour">Red</ac:parameter><ac:parameter ac:name="title">${esc(inline.status)}</ac:parameter></ac:structured-macro>`;
  }
  if ('date' in inline) return `<time datetime="${inline.date}" />`;
  return `<ac:emoticon ac:name="tick" ac:emoji-shortname="${inline.emoji}" ac:emoji-fallback="${inline.text}" />`;
}

const xInlines = (inlines: readonly Inline[]) => inlines.map(xInline).join('');

const xItem = (item: Item): string =>
  'text' in item
    ? `<li><p>${xInlines(item.text)}</p><ul>${item.children.map((c) => `<li>${xInlines(c)}</li>`).join('')}</ul></li>`
    : `<li>${xInlines(item)}</li>`;

function xBody(body: Body): string {
  if ('p' in body) return `<p>${xInlines(body.p)}</p>`;
  if ('ul' in body) return `<ul>${body.ul.map(xItem).join('')}</ul>`;
  if ('ol' in body) return `<ol>${body.ol.map(xItem).join('')}</ol>`;
  if ('panel' in body) {
    return `<ac:structured-macro ac:name="info" ac:schema-version="1"><ac:rich-text-body>${body.panel.map((x) => `<p>${xInlines(x)}</p>`).join('')}</ac:rich-text-body></ac:structured-macro>`;
  }
  if ('expand' in body) {
    return `<ac:structured-macro ac:name="expand" ac:schema-version="1"><ac:parameter ac:name="title">${esc(body.expand)}</ac:parameter><ac:rich-text-body>${body.body.map((x) => `<p>${xInlines(x)}</p>`).join('')}</ac:rich-text-body></ac:structured-macro>`;
  }
  if ('table' in body) {
    const rows = body.table.map(
      (row, r) =>
        `<tr>${row.map((cell) => (r === 0 ? `<th><p>${esc(cell)}</p></th>` : `<td>${esc(cell)}</td>`)).join('')}</tr>`,
    );
    return `<table data-layout="default"><colgroup><col /><col /><col /></colgroup><tbody>${rows.join('\n')}</tbody></table>`;
  }
  if ('tasks' in body) {
    return `<ac:task-list>${body.tasks.map((task, i) => `<ac:task><ac:task-id>${String(i + 1)}</ac:task-id><ac:task-status>incomplete</ac:task-status><ac:task-body>${esc(task)}</ac:task-body></ac:task>`).join('')}</ac:task-list>`;
  }
  if ('code' in body) {
    return `<ac:structured-macro ac:name="code" ac:schema-version="1"><ac:parameter ac:name="language">yaml</ac:parameter><ac:plain-text-body><![CDATA[${body.code}]]></ac:plain-text-body></ac:structured-macro>`;
  }
  return `<ac:structured-macro ac:name="${body.macro}" ac:schema-version="1" />`;
}

const xClause = (clause: Clause): string => {
  const h = `h${String(clause.level ?? 3)}`;
  const anchor = `<ac:structured-macro ac:name="anchor" ac:schema-version="1"><ac:parameter ac:name="">${clause.id}</ac:parameter></ac:structured-macro>`;
  return [
    `<${h}>${anchor}[${clause.id}] ${esc(clause.title)}</${h}>`,
    ...clause.body.map(xBody),
  ].join('\n');
};

export const NORTHSTAR_SOP_STORAGE: string = [
  `<h1>${esc(NORTHSTAR_TITLE)}</h1>`,
  ...SECTIONS.flatMap((section) => [
    `<h2>${esc(section.heading)}</h2>`,
    ...section.clauses.map(xClause),
  ]),
].join('\n');
