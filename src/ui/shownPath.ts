/** A folder's path as Windows itself shows it: without the `\\?\` that programs put before a full path. */
export const shown_path = (path: string) => path.replace(/^\\\\\?\\(UNC\\)?/, (_, unc) => (unc ? '\\\\' : ''));
