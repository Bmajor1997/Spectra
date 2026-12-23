import { afterEach, describe, expect, it, vi } from 'vitest';
import { bridge } from '../bridge';
import type { SourceFile } from '../bridge';
import { clearDraft, keepDraft } from './drafts';
import { connectUnsavedReport } from './unsavedReport';

const base: SourceFile = { path: 'a.ts', size: 3, binary: false, truncated: false, text: 'one', version: 'v1', editable: true };

describe('unsaved edits report', () => {
  afterEach(() => {
    clearDraft('r\u0000a.ts');
    clearDraft('r\u0000b.ts');
    vi.restoreAllMocks();
  });

  it('tells the desktop app how many files have unsaved edits as they change', () => {
    const sent: number[] = [];
    vi.spyOn(bridge, 'reportUnsaved').mockImplementation(async (n: number) => {
      sent.push(n);
    });
    const stop = connectUnsavedReport();
    keepDraft('r\u0000a.ts', base, 'two');
    keepDraft('r\u0000a.ts', base, 'three');
    keepDraft('r\u0000b.ts', base, 'two');
    clearDraft('r\u0000a.ts');
    keepDraft('r\u0000b.ts', base, 'one');
    stop();
    keepDraft('r\u0000a.ts', base, 'later');
    expect(sent).toEqual([0, 1, 2, 1, 0]);
  });
});
