import { describe, expect, it } from 'vitest';
import { DEFAULT_PANELS } from '../ui/layout';
import { clean_name, MAX_LAYOUTS, parse_layouts, upsert, type SavedLayout } from './layouts';

const layout = (name: string, extra: Partial<SavedLayout> = {}): SavedLayout => ({
  name,
  operating: 'workspace',
  panels: DEFAULT_PANELS,
  sidebarCollapsed: false,
  savedAt: 1,
  ...extra,
});

describe('saved layouts', () => {
  it('cleans names to one trimmed line of at most 40 characters', () => {
    expect(clean_name('  Review \n mode ')).toBe('Review mode');
    expect(clean_name('   ')).toBe('');
    expect(clean_name('x'.repeat(60))).toHaveLength(40);
  });

  it('reads saved layouts, dropping invalid and duplicate entries and repairing panels', () => {
    const raw = JSON.stringify([
      {
        name: 'Review',
        operating: 'focus',
        panels: { consoleDock: 'bottom', sideDock: 'wide' },
        sidebarCollapsed: true,
      },
      { name: 'review', operating: 'workspace' },
      { name: '', operating: 'workspace' },
      { name: 'Bad', operating: 'cinema' },
      'nonsense',
    ]);
    const items = parse_layouts(raw);
    expect(items.map((l) => l.name)).toEqual(['Review']);
    expect(items[0].panels.consoleDock).toBe('bottom');
    expect(items[0].panels.sideDock).toBe(DEFAULT_PANELS.sideDock);
    expect(items[0].sidebarCollapsed).toBe(true);
    expect(parse_layouts('{oops')).toEqual([]);
    expect(parse_layouts(null)).toEqual([]);
  });

  it('replaces a layout of the same name in place, and caps the count', () => {
    const list = [layout('A'), layout('B')];
    const next = upsert(list, layout('a', { operating: 'focus' }));
    expect(Array.isArray(next) && next.map((l) => `${l.name}:${l.operating}`)).toEqual(['a:focus', 'B:workspace']);
    const full = Array.from({ length: MAX_LAYOUTS }, (_, i) => layout(`L${i}`));
    expect(typeof upsert(full, layout('New'))).toBe('string');
    expect(Array.isArray(upsert(full, layout('L3')))).toBe(true);
  });
});
