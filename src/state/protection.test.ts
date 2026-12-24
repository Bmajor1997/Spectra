import { beforeEach, expect, it } from 'vitest';
import type { SceneModel } from '../scene/model';
import { protection_error, read_protection, useProtection } from './lens';

const model = (root = '/a') => ({ scene: { repo: { root } }, nodes: [{ path: '', parent: null }, { path: '.env', parent: 0 }], ancestors: () => [] }) as unknown as SceneModel;

beforeEach(() => useProtection.setState({ model: null, nodes: [], error: null, reading: false }));

it('keeps why the protected files are not known, and forgets it once they are', async () => {
  const m = model();
  await read_protection(m, () => Promise.reject(new Error('no answer')));
  expect(useProtection.getState()).toEqual({ model: m, nodes: [], error: 'no answer', reading: false });
  await read_protection(m, () => Promise.resolve([1]));
  expect(useProtection.getState()).toEqual({ model: m, nodes: [1], error: null, reading: false });
});

it('drops a failure for a repository that is no longer the one asked about', async () => {
  let fail!: (e: Error) => void;
  const [before, now] = [model(), model()];
  const late = read_protection(before, () => new Promise((_, reject) => (fail = reject)));
  await read_protection(now, () => Promise.resolve([1]));
  fail(new Error('late'));
  await late;
  expect(useProtection.getState()).toEqual({ model: now, nodes: [1], error: null, reading: false });
});

it('keeps the warning through a rescan, but not for another repository', async () => {
  await read_protection(model(), () => Promise.reject(new Error('no answer')));
  expect(protection_error(useProtection.getState(), model())).toBe('no answer');
  expect(protection_error(useProtection.getState(), model('/b'))).toBeNull();
  expect(protection_error(useProtection.getState(), null)).toBeNull();
});

it('shows that it is asking, also when it fails the same way again', async () => {
  const m = model();
  const seen: boolean[] = [];
  const stop = useProtection.subscribe((s) => seen.push(s.reading));
  for (let i = 0; i < 2; i++) await read_protection(m, () => Promise.reject(new Error('no answer')));
  stop();
  expect(seen).toEqual([true, true, false, true, true, false]);
});
