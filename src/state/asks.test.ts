import { expect, test } from 'vitest';
import { canIsolate, excerptOf, MAX_EXCERPT } from './asks';

test('an excerpt is taken whole or not at all', () => {
  expect(excerptOf('def f():\n\treturn 1\r\n')).toBe('def f():\n\treturn 1\r\n');
  expect(excerptOf('x'.repeat(MAX_EXCERPT))).toHaveLength(MAX_EXCERPT);
  expect(excerptOf('x'.repeat(MAX_EXCERPT + 1))).toBe('');
  expect(excerptOf('naïve')).toBe('');
});

test('only a Python file can be isolated', () => {
  expect(canIsolate('a/b.py')).toBe(true);
  expect([canIsolate('a.ts'), canIsolate(''), canIsolate(null), canIsolate(undefined)]).toEqual([
    false,
    false,
    false,
    false,
  ]);
});
