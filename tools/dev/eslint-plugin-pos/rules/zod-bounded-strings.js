// @ts-check
/**
 * pos/zod-bounded-strings (S02-DR-143, NFR-SEC-006): every `z.string()` and `z.array()` in a
 * contract schema needs `.max(n)` or `.length(n)` somewhere in its method chain.
 */

const BOUNDED_FACTORIES = new Set(['string', 'array']);
const BOUNDING_METHODS = new Set(['max', 'length']);

/** @type {import('eslint').Rule.RuleModule} */
const zodBoundedStrings = {
  meta: {
    type: 'problem',
    docs: { description: 'Contract strings and arrays must have an upper bound.' },
    schema: [],
    messages: {
      unbounded:
        'z.{{factory}}() needs .max(n) or .length(n) (S02-DR-143); use a validation helper such as zSafeText or zKey where one fits.',
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const callee = node.callee;
        if (
          callee.type !== 'MemberExpression' ||
          callee.object.type !== 'Identifier' ||
          callee.object.name !== 'z' ||
          callee.property.type !== 'Identifier' ||
          !BOUNDED_FACTORIES.has(callee.property.name)
        ) {
          return;
        }
        // Walk outwards through `.method(...)` links: z.string().min(1).max(10).optional()
        /** @type {import('estree').Node} */
        let current = node;
        let bounded = false;
        for (;;) {
          const parent = /** @type {import('estree').Node & { parent?: import('estree').Node }} */ (
            current
          ).parent;
          const grandparent = /** @type {{ parent?: import('estree').Node } | undefined} */ (parent)
            ?.parent;
          if (
            parent?.type !== 'MemberExpression' ||
            parent.object !== current ||
            parent.property.type !== 'Identifier' ||
            grandparent?.type !== 'CallExpression' ||
            grandparent.callee !== parent
          ) {
            break;
          }
          if (BOUNDING_METHODS.has(parent.property.name)) bounded = true;
          current = grandparent;
        }
        if (!bounded) {
          context.report({ node, messageId: 'unbounded', data: { factory: callee.property.name } });
        }
      },
    };
  },
};

export default zodBoundedStrings;
