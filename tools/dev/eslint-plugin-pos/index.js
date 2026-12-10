// @ts-check
/**
 * eslint-plugin-pos — ProcedureOS project rules (S01 design §2.3). Plain JS so ESLint loads it
 * without a build step; covered by tools/dev/test/eslint-plugin-pos.test.ts.
 */
import eventSchema from './rules/event-schema.js';
import zodBoundedStrings from './rules/zod-bounded-strings.js';

const LOGGER_METHODS = new Set(['trace', 'debug', 'info', 'warn', 'error', 'fatal']);
const LOGGER_OBJECTS = /(^|\.)(log|logger)$|Logger$/;
const ATLASSIAN_URL = /https?:\/\/[^\s'"`]*\b(atlassian\.net|api\.atlassian\.com)\b/i;

/** @param {import('estree').Node | undefined} node */
function isLiteralString(node) {
  return (
    node !== undefined &&
    ((node.type === 'Literal' && typeof node.value === 'string') ||
      (node.type === 'TemplateLiteral' && node.expressions.length === 0))
  );
}

/** @param {import('estree').Expression | import('estree').Super} node */
function calleeObjectText(node) {
  if (node.type === 'Identifier') return node.name;
  if (node.type === 'MemberExpression' && node.property.type === 'Identifier') {
    const inner = node.object.type === 'Super' ? 'super' : calleeObjectText(node.object);
    return inner === null ? null : `${inner}.${node.property.name}`;
  }
  if (node.type === 'ThisExpression') return 'this';
  return null;
}

/** @type {import('eslint').Rule.RuleModule} */
const logLiteralMessage = {
  meta: {
    type: 'problem',
    docs: { description: 'Log messages must be literal event names (no interpolation/PII).' },
    schema: [],
    messages: {
      literal:
        'Log message must be a string literal event name (e.g. "fit.verified"); put data in the first argument object.',
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const callee = node.callee;
        if (callee.type !== 'MemberExpression' || callee.property.type !== 'Identifier') return;
        if (!LOGGER_METHODS.has(callee.property.name)) return;
        const objText = callee.object.type === 'Super' ? null : calleeObjectText(callee.object);
        if (objText === null || !LOGGER_OBJECTS.test(objText)) return;
        const args = node.arguments;
        if (args.length === 0) return;
        const first = args[0];
        const messageArg =
          first !== undefined && first.type === 'ObjectExpression' ? args[1] : first;
        if (messageArg === undefined) return;
        if (messageArg.type === 'SpreadElement' || !isLiteralString(messageArg)) {
          context.report({ node: messageArg, messageId: 'literal' });
        }
      },
    };
  },
};

/** @type {import('eslint').Rule.RuleModule} */
const noRawSql = {
  meta: {
    type: 'problem',
    docs: { description: 'Ban sql.raw / sql.lit outside the allowed kernel paths.' },
    schema: [],
    messages: {
      raw: '`sql.{{name}}` bypasses parameterization; use typed Kysely queries (TB-06).',
    },
  },
  create(context) {
    return {
      MemberExpression(node) {
        if (
          node.object.type === 'Identifier' &&
          node.object.name === 'sql' &&
          node.property.type === 'Identifier' &&
          (node.property.name === 'raw' || node.property.name === 'lit')
        ) {
          context.report({ node, messageId: 'raw', data: { name: node.property.name } });
        }
      },
    };
  },
};

/** @type {import('eslint').Rule.RuleModule} */
const noAtlassianUrl = {
  meta: {
    type: 'problem',
    docs: { description: 'Atlassian API URLs belong in packages/atlassian-gateway only.' },
    schema: [],
    messages: {
      url: 'Hard-coded Atlassian API URL; call through @procedureos/atlassian-gateway (D-10).',
    },
  },
  create(context) {
    /** @param {import('estree').Node} node @param {string} text */
    const check = (node, text) => {
      if (ATLASSIAN_URL.test(text)) context.report({ node, messageId: 'url' });
    };
    return {
      Literal(node) {
        if (typeof node.value === 'string') check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.raw);
      },
    };
  },
};

/** @type {import('eslint').Rule.RuleModule} */
const kyselyTypeOnly = {
  meta: {
    type: 'problem',
    docs: { description: 'Modules may import kysely types only (R-DEP-08).' },
    schema: [],
    messages: {
      typeOnly: 'Modules may only `import type` from kysely; use kernel repositories for queries.',
    },
  },
  create(context) {
    return {
      ImportDeclaration(node) {
        if (node.source.value !== 'kysely') return;
        // @ts-expect-error importKind is a TS-ESTree extension
        const declTypeOnly = node.importKind === 'type';
        const allSpecifiersTypeOnly =
          node.specifiers.length > 0 &&
          // @ts-expect-error importKind is a TS-ESTree extension
          node.specifiers.every((s) => s.type === 'ImportSpecifier' && s.importKind === 'type');
        if (!declTypeOnly && !allSpecifiersTypeOnly) {
          context.report({ node, messageId: 'typeOnly' });
        }
      },
    };
  },
};

const plugin = {
  meta: { name: 'eslint-plugin-pos', version: '0.0.0' },
  rules: {
    'log-literal-message': logLiteralMessage,
    'no-raw-sql': noRawSql,
    'no-atlassian-url': noAtlassianUrl,
    'kysely-type-only': kyselyTypeOnly,
    'event-schema': eventSchema,
    'zod-bounded-strings': zodBoundedStrings,
  },
};

export default plugin;
