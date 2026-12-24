import { usePanels } from './panels';

/** Copy text. Says so on screen when it could not, and resolves to whether it did. */
export async function copy_text(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    usePanels.setState({ error: 'Could not copy: the clipboard is not available. Try again, or select the text and copy it.' });
    return false;
  }
}
