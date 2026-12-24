import { afterEach, describe, expect, it, vi } from 'vitest';
import { bridge } from '../bridge';
import type { SourceFile } from '../bridge';
import { clear_draft, keep_draft } from './drafts';
import { connect_unsaved_report } from './unsavedReport';

const base: SourceFile = { path: 'a.ts', size: 3, binary: false, truncated: false, text: 'one', version: 'v1', editable: true };

describe('unsaved edits report', () => {
  afterEach(() => {
    clear_draft('r\u0000a.ts');
    clear_draft('r\u0000b.ts');
    vi.restoreAllMocks();
  });

  it('tells the desktop app how many files have unsaved edits as they change', () => {
    const sent: number[] = [];
    vi.spyOn(bridge, 'report_unsaved').mockImplementation(async (n: number) => {
      sent.push(n);
    });
    const stop = connect_unsaved_report();
    keep_draft('r\u0000a.ts', base, 'two');
    keep_draft('r\u0000a.ts', base, 'three');
    keep_draft('r\u0000b.ts', base, 'two');
    clear_draft('r\u0000a.ts');
    keep_draft('r\u0000b.ts', base, 'one');
    stop();
    keep_draft('r\u0000a.ts', base, 'later');
    expect(sent).toEqual([0, 1, 2, 1, 0]);
  });
});
