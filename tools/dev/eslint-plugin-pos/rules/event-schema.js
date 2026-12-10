// @ts-check
/**
 * pos/event-schema (S02-DR-102, T02-004): inside `defineEvent({ data })`, event data must not use
 * forbidden field names and every `z.string()` must be bounded by `.max(n)` or `.length(n)` with
 * n ≤ 512. Schemas referenced by identifier are not visible here; `defineEvent` re-checks them at
 * definition time.
 */

const FORBIDDEN = new Set(['body', 'content', 'html', 'email', 'displayName', 'token', 'summary']);
const STRING_MAX = 512;
const OBJECT_FACTORIES = new Set(['object', 'strictObject', 'looseObject']);

/**
 * @typedef {import('estree').Node} Node
 * @typedef {import('estree').CallExpression} CallExpression
 * @typedef {{ name: string; call: CallExpression }} ChainLink
 */

/**
 * Unwinds `base(...).a(...).b(...)` into its base call and method links (outermost last).
 * @param {CallExpression} call
 * @returns {{ base: CallExpression; methods: ChainLink[] }}
 */
function unwindChain(call) {
  /** @type {ChainLink[]} */
  const methods = [];
  let current = call;
  for (;;) {
    const callee = current.callee;
    if (
      callee.type === 'MemberExpression' &&
      callee.property.type === 'Identifier' &&
      callee.object.type === 'CallExpression'
    ) {
      methods.unshift({ name: callee.property.name, call: current });
      current = callee.object;
    } else {
      return { base: current, methods };
    }
  }
}

/** @param {CallExpression} call @param {string} name */
function isZodFactory(call, name) {
  const callee = call.callee;
  return (
    callee.type === 'MemberExpression' &&
    callee.object.type === 'Identifier' &&
    callee.object.name === 'z' &&
    callee.property.type === 'Identifier' &&
    callee.property.name === name
  );
}

/** @param {Node | undefined} node */
function numericLiteral(node) {
  return node !== undefined && node.type === 'Literal' && typeof node.value === 'number'
    ? node.value
    : null;
}

/** @type {import('eslint').Rule.RuleModule} */
const eventSchema = {
  meta: {
    type: 'problem',
    docs: { description: 'Event data schemas stay compact and free of restricted fields.' },
    schema: [],
    messages: {
      forbiddenField:
        'Event data field "{{name}}" is forbidden (S02-DR-102): carry IDs, revisions, hashes, enum values, timestamps and counts only.',
      unboundedString: `Event data strings need .max(n) or .length(n) with n ≤ ${String(STRING_MAX)} (S02-DR-102).`,
    },
  },
  create(context) {
    /** @param {import('estree').ObjectExpression} shape */
    function checkShape(shape) {
      for (const property of shape.properties) {
        if (property.type !== 'Property') continue;
        const key = property.key;
        const name =
          key.type === 'Identifier' && !property.computed
            ? key.name
            : key.type === 'Literal' && typeof key.value === 'string'
              ? key.value
              : null;
        if (name !== null && FORBIDDEN.has(name)) {
          context.report({ node: key, messageId: 'forbiddenField', data: { name } });
        }
        inspect(property.value);
      }
    }

    /** @param {Node} node */
    function inspect(node) {
      if (node.type === 'ArrayExpression') {
        for (const element of node.elements)
          if (element && element.type !== 'SpreadElement') inspect(element);
        return;
      }
      if (node.type !== 'CallExpression') return;
      const { base, methods } = unwindChain(node);
      if (isZodFactory(base, 'string')) {
        const bounded = methods.some(({ name, call }) => {
          const limit = numericLiteral(call.arguments[0]);
          return (name === 'max' || name === 'length') && limit !== null && limit <= STRING_MAX;
        });
        if (!bounded) context.report({ node, messageId: 'unboundedString' });
      }
      const baseCallee = base.callee;
      const objectFactory =
        [...OBJECT_FACTORIES].some((name) => isZodFactory(base, name)) ||
        (baseCallee.type === 'MemberExpression' &&
          baseCallee.property.type === 'Identifier' &&
          baseCallee.property.name === 'extend');
      for (const call of [base, ...methods.map((link) => link.call)]) {
        const isExtend =
          call !== base && methods.some((link) => link.call === call && link.name === 'extend');
        call.arguments.forEach((argument, index) => {
          if (argument.type === 'SpreadElement') return;
          if (
            index === 0 &&
            argument.type === 'ObjectExpression' &&
            ((call === base && objectFactory) || isExtend)
          ) {
            checkShape(argument);
          } else {
            inspect(argument);
          }
        });
      }
    }

    return {
      CallExpression(node) {
        const callee = node.callee;
        const isDefineEvent =
          (callee.type === 'Identifier' && callee.name === 'defineEvent') ||
          (callee.type === 'MemberExpression' &&
            callee.property.type === 'Identifier' &&
            callee.property.name === 'defineEvent');
        const definition = node.arguments[0];
        if (!isDefineEvent || definition === undefined || definition.type !== 'ObjectExpression')
          return;
        for (const property of definition.properties) {
          if (
            property.type === 'Property' &&
            property.key.type === 'Identifier' &&
            property.key.name === 'data'
          ) {
            inspect(property.value);
          }
        }
      },
    };
  },
};

export default eventSchema;
