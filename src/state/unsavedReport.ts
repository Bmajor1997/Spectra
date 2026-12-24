import { bridge } from '../bridge';
import { draft_count, watch_drafts } from './drafts';

/**
 * Keep the desktop app told how many files have unsaved editor edits, so that
 * quitting, closing the window or restarting for an update asks before
 * discarding them. Returns a function that stops reporting.
 */
export function connect_unsaved_report(): () => void {
  let last = -1;
  const report = () => {
    const files = draft_count();
    if (files === last) return;
    last = files;
    // Not delivered: report again on the next change.
    bridge.report_unsaved(files).catch(() => {
      last = -1;
    });
  };
  report();
  const stop = watch_drafts(report);
  return () => {
    stop();
  };
}
