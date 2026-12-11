// @ts-check
/**
 * pos/no-io-in-handlers (S02-DR-022): command handlers and event consumers run inside a database
 * transaction, so they must not reach the network. External calls go through jobs that run after
 * commit. The rule bans value imports (static, re-exported, dynamic or `require`) of network and
 * AI client modules, and the network globals. `import type` stays allowed.
 */

/** Exact module names; `node:` forms are listed explicitly. */
const BANNED_MODULES = new Set([
  'undici',
  'node-fetch',
  'ws',
  'openai',
  'ai',
  ...['http', 'https', 'http2', 'net', 'tls', 'dgram', 'dns'].flatMap((name) => [
    name,
    `node:${name}`,
  ]),
]);

/** Package scopes or packages banned together with their subpaths. */
const BANNED_PREFIXES = ['@procedureos/atlassian-gateway', '@anthropic-ai/', '@ai-sdk/'];

const IO_GLOBALS = new Set(['fetch', 'WebSocket', 'XMLHttpRequest', 'EventSource']);

/** @param {string} source */
function isBanned(source) {
  return (
    BANNED_MODULES.has(source) ||
    BANNED_PREFIXES.some((prefix) =>
      prefix.endsWith('/')
        ? source.startsWith(prefix)
        : source === prefix || source.startsWith(`${prefix}/`),
    )
  );
}

/**
 * The module name of a literal specifier, or `null` when it is computed.
 * @param {import('estree').Node} node
 */
function literalSource(node) {
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis[0]?.value.cooked ?? null;
  }
  return null;
}

/** @type {import('eslint').Rule.RuleModule} */
const noIoInHandlers = {
  meta: {
    type: 'problem',
    docs: { description: 'Command handlers and consumers must not perform external I/O.' },
    schema: [],
    messages: {
      module:
        '`{{source}}` performs external I/O; handlers run inside a transaction. Schedule a job instead (S02-DR-022).',
      dynamic:
        'Handlers may not import a computed module name; the I/O ban cannot be checked (S02-DR-022).',
      global:
        '`{{name}}` performs external I/O; handlers run inside a transaction. Schedule a job instead (S02-DR-022).',
    },
  },
  create(context) {
    /** @param {import('estree').Node} node @param {string} source */
    const checkSource = (node, source) => {
      if (isBanned(source)) context.report({ node, messageId: 'module', data: { source } });
    };
    /** @param {import('estree').Identifier} node */
    const reportGlobal = (node) => {
      context.report({ node, messageId: 'global', data: { name: node.name } });
    };

    return {
      ImportDeclaration(node) {
        // @ts-expect-error importKind is a TS-ESTree extension
        const typeOnly = node.importKind === 'type';
        const allSpecifiersTypeOnly =
          node.specifiers.length > 0 &&
          // @ts-expect-error importKind is a TS-ESTree extension
          node.specifiers.every((s) => s.type === 'ImportSpecifier' && s.importKind === 'type');
        if (!typeOnly && !allSpecifiersTypeOnly) checkSource(node, String(node.source.value));
      },
      ExportNamedDeclaration(node) {
        // @ts-expect-error exportKind is a TS-ESTree extension
        if (node.source !== null && node.source !== undefined && node.exportKind !== 'type') {
          checkSource(node, String(node.source.value));
        }
      },
      ExportAllDeclaration(node) {
        // @ts-expect-error exportKind is a TS-ESTree extension
        if (node.exportKind !== 'type') checkSource(node, String(node.source.value));
      },
      ImportExpression(node) {
        const source = literalSource(node.source);
        if (source === null) context.report({ node, messageId: 'dynamic' });
        else checkSource(node, source);
      },
      CallExpression(node) {
        const [first] = node.arguments;
        if (
          node.callee.type !== 'Identifier' ||
          node.callee.name !== 'require' ||
          first === undefined ||
          first.type === 'SpreadElement'
        ) {
          return;
        }
        const source = literalSource(first);
        if (source === null) context.report({ node, messageId: 'dynamic' });
        else checkSource(node, source);
      },
      MemberExpression(node) {
        if (
          node.object.type === 'Identifier' &&
          node.object.name === 'globalThis' &&
          !node.computed &&
          node.property.type === 'Identifier' &&
          IO_GLOBALS.has(node.property.name)
        ) {
          reportGlobal(node.property);
        }
      },
      'Program:exit'(program) {
        const globalScope = context.sourceCode.getScope(program);
        // Configured globals resolve to undeclared variables; unknown ones pass `through`.
        for (const variable of globalScope.variables) {
          if (IO_GLOBALS.has(variable.name) && variable.defs.length === 0) {
            for (const reference of variable.references) reportGlobal(reference.identifier);
          }
        }
        for (const reference of globalScope.through) {
          if (IO_GLOBALS.has(reference.identifier.name)) reportGlobal(reference.identifier);
        }
      },
    };
  },
};

export default noIoInHandlers;
