import { afterEach, expect, it, vi } from 'vitest';
import { copy_text } from './clipboard';
import { usePanels } from './panels';

afterEach(() => {
  vi.unstubAllGlobals();
  usePanels.setState({ error: null });
});

it('says nothing when the text was copied', async () => {
  const writeText = vi.fn(() => Promise.resolve());
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  expect(await copy_text('abc')).toBe(true);
  expect(writeText).toHaveBeenCalledWith('abc');
  expect(usePanels.getState().error).toBeNull();
});

it.each([
  ['refused', { clipboard: { writeText: () => Promise.reject(new Error('denied')) } }],
  ['missing', {}],
])('says so when the clipboard is %s', async (_, navigator) => {
  vi.stubGlobal('navigator', navigator);
  expect(await copy_text('abc')).toBe(false);
  expect(usePanels.getState().error).toContain('Could not copy');
});
