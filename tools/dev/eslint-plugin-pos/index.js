// @ts-check
/**
 * eslint-plugin-pos — ProcedureOS project rules (S01 design §2.3). Plain JS so ESLint loads it
 * without a build step; covered by tools/dev/test/eslint-plugin-pos.test.ts.
 */
import eventSchema from './rules/event-schema.js';
import noIoInHandlers from './rules/no-io-in-handlers.js';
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

/**
 * The name of a non-computed or string-keyed member.
 * @param {import('estree').MemberExpression} node
 */
function memberName(node) {
  if (!node.computed && node.property.type === 'Identifier') return node.property.name;
  if (node.property.type === 'Literal' && typeof node.property.value === 'string') {
    return node.property.value;
  }
  return null;
}

/** @type {import('eslint').Rule.RuleModule} */
const noRawSql = {
  meta: {
    type: 'problem',
    docs: { description: 'Ban sql.raw / sql.lit outside packages/kernel/src/db (S02-DR-144).' },
    schema: [],
    messages: {
      raw: '`sql.{{name}}` bypasses parameterization; use typed Kysely queries (TB-06).',
    },
  },
  create(context) {
    // Kysely's `sql` tag under any local name, and namespace imports of kysely.
    const tags = new Set(['sql']);
    const namespaces = new Set();
    /** @type {import('estree').MemberExpression[]} */
    const candidates = [];
    /** @param {import('estree').Node} node */
    const isSqlTag = (node) =>
      (node.type === 'Identifier' && tags.has(node.name)) ||
      (node.type === 'MemberExpression' &&
        node.object.type === 'Identifier' &&
        namespaces.has(node.object.name) &&
        memberName(node) === 'sql');
    return {
      ImportDeclaration(node) {
        if (node.source.value !== 'kysely') return;
        for (const specifier of node.specifiers) {
          if (specifier.type === 'ImportNamespaceSpecifier') namespaces.add(specifier.local.name);
          if (specifier.type !== 'ImportSpecifier') continue;
          const imported =
            specifier.imported.type === 'Identifier'
              ? specifier.imported.name
              : specifier.imported.value;
          if (imported === 'sql') tags.add(specifier.local.name);
        }
      },
      MemberExpression(node) {
        const name = memberName(node);
        if (name === 'raw' || name === 'lit') candidates.push(node);
      },
      // Imports are hoisted, so a use may precede the import that names the tag.
      'Program:exit'() {
        for (const node of candidates) {
          if (isSqlTag(node.object)) {
            context.report({ node, messageId: 'raw', data: { name: memberName(node) ?? '' } });
          }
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
    'no-io-in-handlers': noIoInHandlers,
    'no-atlassian-url': noAtlassianUrl,
    'kysely-type-only': kyselyTypeOnly,
    'event-schema': eventSchema,
    'zod-bounded-strings': zodBoundedStrings,
  },
};

export default plugin;
