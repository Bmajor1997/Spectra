import { expect, test } from 'vitest';
import { can_isolate, excerpt_of, MAX_EXCERPT } from './asks';

test('an excerpt is taken whole or not at all', () => {
  expect(excerpt_of('def f():\n\treturn 1\r\n')).toBe('def f():\n\treturn 1\r\n');
  expect(excerpt_of('x'.repeat(MAX_EXCERPT))).toHaveLength(MAX_EXCERPT);
  expect(excerpt_of('x'.repeat(MAX_EXCERPT + 1))).toBe('');
  expect(excerpt_of('naïve')).toBe('');
});

test('only a Python file can be isolated', () => {
  expect(can_isolate('a/b.py')).toBe(true);
  expect([can_isolate('a.ts'), can_isolate(''), can_isolate(null), can_isolate(undefined)]).toEqual([
    false,
    false,
    false,
    false,
  ]);
});
