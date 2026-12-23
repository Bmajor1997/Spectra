import { describe, expect, it } from 'vitest';
import { isPaletteShortcut, rank, type Command } from './palette';

const cmd = (id: string, group: Command['group'], title: string, terms?: string): Command => ({
  id,
  group,
  title,
  terms,
  run: () => {},
});

const all = [
  cmd('overview', 'Navigate', 'Overview of the repository', 'home'),
  cmd('stars-focus', 'View', 'Stars: Focus'),
  cmd('layout-compact', 'Layout', 'Compact monitor'),
  cmd('agents', 'Agents', 'Open agent console'),
];

describe('command palette', () => {
  it('keeps the given order without a query', () => {
    expect(rank(all, '  ').map((r) => r.command.id)).toEqual(['overview', 'stars-focus', 'layout-compact', 'agents']);
  });

  it('prefers title matches over group or term matches', () => {
    const r = rank(all, 'compact');
    expect(r[0].command.id).toBe('layout-compact');
    expect(r[0].matches.length).toBe(7);
  });

  it('matches groups and extra terms', () => {
    expect(rank(all, 'home').map((r) => r.command.id)).toEqual(['overview']);
    expect(rank(all, 'agents').map((r) => r.command.id)).toContain('agents');
  });

  it('drops commands that do not match', () => {
    expect(rank(all, 'zzz')).toEqual([]);
  });

  it('recognises the shortcuts', () => {
    const k = { key: 'k', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false };
    expect(isPaletteShortcut(k)).toBe(true);
    expect(isPaletteShortcut({ ...k, ctrlKey: false, metaKey: true })).toBe(true);
    expect(isPaletteShortcut({ ...k, key: 'P', shiftKey: true })).toBe(true);
    expect(isPaletteShortcut({ ...k, key: 'p' })).toBe(false);
    expect(isPaletteShortcut({ ...k, altKey: true })).toBe(false);
    expect(isPaletteShortcut({ ...k, ctrlKey: false })).toBe(false);
  });
});
