declare module '*/eslint-plugin-pos/index.js' {
  import type { Rule } from 'eslint';
  const plugin: {
    rules: Record<
      | 'log-literal-message'
      | 'no-raw-sql'
      | 'no-atlassian-url'
      | 'kysely-type-only'
      | 'event-schema'
      | 'zod-bounded-strings',
      Rule.RuleModule
    >;
  };
  export default plugin;
}
