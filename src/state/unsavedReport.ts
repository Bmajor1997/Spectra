import { bridge } from '../bridge';
import { draftCount, watchDrafts } from './drafts';

/**
 * Keep the desktop app told how many files have unsaved editor edits, so that
 * quitting, closing the window or restarting for an update asks before
 * discarding them. Returns a function that stops reporting.
 */
export function connectUnsavedReport(): () => void {
  let last = -1;
  const report = () => {
    const files = draftCount();
    if (files === last) return;
    last = files;
    // Not delivered: report again on the next change.
    bridge.reportUnsaved(files).catch(() => {
      last = -1;
    });
  };
  report();
  const stop = watchDrafts(report);
  return () => {
    stop();
  };
}
