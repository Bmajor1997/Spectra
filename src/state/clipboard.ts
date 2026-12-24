import { usePanels } from './panels';

const FAILED = 'Could not copy: the clipboard is not available. Try again, or select the text and copy it.';

/** Copy text. Says so on screen when it could not, and resolves to whether it did. */
export async function copy_text(text: string): Promise<boolean> {
  // An earlier failure is old news once this is tried again; another message is not ours to remove.
  if (usePanels.getState().error === FAILED) usePanels.setState({ error: null });
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    usePanels.setState({ error: FAILED });
    return false;
  }
}
