import { beforeEach, expect, it } from 'vitest';
import type { SceneModel } from '../scene/model';
import { read_protection, useProtection } from './lens';

const model = () => ({ nodes: [{ path: '', parent: null }, { path: '.env', parent: 0 }], ancestors: () => [] }) as unknown as SceneModel;

beforeEach(() => useProtection.setState({ model: null, nodes: [], error: null }));

it('keeps why the protected files are not known, and forgets it once they are', async () => {
  const m = model();
  await read_protection(m, () => Promise.reject(new Error('no answer')));
  expect(useProtection.getState()).toEqual({ model: m, nodes: [], error: 'no answer' });
  await read_protection(m, () => Promise.resolve([1]));
  expect(useProtection.getState()).toEqual({ model: m, nodes: [1], error: null });
});

it('drops a failure for a repository that is no longer the one asked about', async () => {
  let fail!: (e: Error) => void;
  const [before, now] = [model(), model()];
  const late = read_protection(before, () => new Promise((_, reject) => (fail = reject)));
  await read_protection(now, () => Promise.resolve([1]));
  fail(new Error('late'));
  await late;
  expect(useProtection.getState()).toEqual({ model: now, nodes: [1], error: null });
});
