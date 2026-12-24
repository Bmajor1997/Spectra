import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist', 'src-tauri', 'node_modules', 'coverage', 'test-results', 'playwright-report'] },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      globals: { ...globals.browser },
      parserOptions: { project: './tsconfig.json', tsconfigRootDir: import.meta.dirname },
    },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      // A promise nobody waits for loses its error. Await it, handle the rejection, or write `void` where the
      // called function reports its own errors.
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',
      // `list[i]!` hides a missing item from the compiler and from `npm run indexed`.
      'no-restricted-syntax': ['error', { selector: 'TSNonNullExpression > MemberExpression[computed=true]', message: 'Check that the item exists instead of using `!`.' }],
      // Functions are snake_case; React needs its own names for components and hooks. Functions named before the
      // rule are counted per file in eslint-suppressions.json; a file that gains one fails.
      '@typescript-eslint/naming-convention': ['error',
        { selector: ['function', 'variable'], modifiers: ['destructured'], format: null },
        { selector: 'function', format: ['snake_case'], filter: { regex: '^([A-Z]|use[A-Z])', match: false } },
        { selector: 'variable', types: ['function'], format: ['snake_case'], filter: { regex: '^([A-Z]|use[A-Z])', match: false } },
      ],
    },
  },
  {
    files: ['dev/**/*.ts', 'vite.config.ts', 'e2e/**/*.mjs', 'eslint.config.js'],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    // Runs in Node, but page.evaluate() callbacks execute in the browser.
    files: ['e2e/**/*.mjs'],
    extends: [js.configs.recommended],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
);
