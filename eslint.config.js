import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// The only function names that are not snake_case: those something outside Spectra looks up by name.
const REQUIRED_NAMES = `^(${[
  '[A-Z]\\w*', // React components, which JSX tells from HTML tags by the capital
  'use[A-Z]\\w*', // React hooks, which React's lint rules and compiler find by this prefix
  'getDerivedStateFrom(Error|Props)|componentDidCatch', // React error boundaries
  'preventDefault|onContextMenu', // browser events
  '(get|set|remove)Item|writeText', // browser storage and clipboard
  'getWorker|openCodeEditor|provide(Hover|Definition|References)', // Monaco
  'configureServer|setHeader', // Vite and Node
  'defineProperty|getOwnPropertyDescriptors', // JavaScript's own
].join('|')})$`;

export default tseslint.config(
  { ignores: ['dist', 'dist-website', 'src-tauri', 'node_modules', 'coverage', 'test-results', 'playwright-report'] },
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
      // Every function is snake_case: functions, methods, callbacks, and the types that describe them.
      '@typescript-eslint/naming-convention': ['error',
        { selector: ['function', 'variable', 'parameter'], modifiers: ['destructured'], format: null },
        { selector: ['function', 'classMethod', 'objectLiteralMethod', 'typeMethod'], format: ['snake_case'], leadingUnderscore: 'allow', filter: { regex: REQUIRED_NAMES, match: false } },
        { selector: ['variable', 'parameter', 'classProperty', 'objectLiteralProperty', 'typeProperty'], types: ['function'], format: ['snake_case'], leadingUnderscore: 'allow', filter: { regex: REQUIRED_NAMES, match: false } },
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
