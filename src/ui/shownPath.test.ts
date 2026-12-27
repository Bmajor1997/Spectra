import { expect, test } from 'vitest';
import { shown_path } from './shownPath';

test.each([
  ['\\\\?\\C:\\code\\app', 'C:\\code\\app'],
  ['\\\\?\\UNC\\server\\share\\app', '\\\\server\\share\\app'],
  ['C:\\code\\app', 'C:\\code\\app'],
  ['/home/ada/app', '/home/ada/app'],
])('%s is shown as %s', (path, shown) => {
  expect(shown_path(path)).toBe(shown);
});
