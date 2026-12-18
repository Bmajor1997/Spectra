import { describe, expect, it } from 'vitest';
import type { SourceFile } from '../bridge/types';
import { clearDraft, draftKey, getDraft, keepDraft } from './drafts';

const file = (text: string): SourceFile => ({
  path: 'a.ts',
  size: text.length,
  binary: false,
  truncated: false,
  text,
  version: 'v1',
  editable: true,
});

describe('unsaved drafts', () => {
  it('survive until saved, discarded or closed, per repository and path', () => {
    const base = file('old');
    const k = draftKey('repo', 'a.ts');
    keepDraft(k, base, 'edited');
    expect(getDraft(k)).toEqual({ base, text: 'edited' });
    expect(getDraft(draftKey('other', 'a.ts'))).toBeUndefined();
    keepDraft(k, base, 'old'); // back to the base text: nothing to keep
    expect(getDraft(k)).toBeUndefined();
    keepDraft(k, base, 'again');
    clearDraft(k);
    expect(getDraft(k)).toBeUndefined();
  });
});
