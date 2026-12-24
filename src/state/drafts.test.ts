import { describe, expect, it } from 'vitest';
import type { SourceFile } from '../bridge/types';
import { clear_draft, draft_key, drafts_version, get_draft, keep_draft } from './drafts';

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
    const k = draft_key('repo', 'a.ts');
    keep_draft(k, base, 'edited');
    expect(get_draft(k)).toEqual({ base, text: 'edited' });
    expect(get_draft(draft_key('other', 'a.ts'))).toBeUndefined();
    keep_draft(k, base, 'old'); // back to the base text: nothing to keep
    expect(get_draft(k)).toBeUndefined();
    keep_draft(k, base, 'again');
    clear_draft(k);
    expect(get_draft(k)).toBeUndefined();
  });

  it('signals when a file gains or loses unsaved edits, not on every keystroke', () => {
    const key = draft_key('r', 'v.ts');
    const base = file('one');
    const v0 = drafts_version();
    keep_draft(key, base, 'one!');
    expect(drafts_version()).toBe(v0 + 1); // became unsaved
    keep_draft(key, base, 'one!!');
    expect(drafts_version()).toBe(v0 + 1); // still unsaved: no change
    keep_draft(key, base, 'one');
    expect(drafts_version()).toBe(v0 + 2); // back to the saved text
    keep_draft(key, base, 'two');
    clear_draft(key);
    expect(drafts_version()).toBe(v0 + 4);
    clear_draft(key);
    expect(drafts_version()).toBe(v0 + 4); // nothing to clear
  });
});
