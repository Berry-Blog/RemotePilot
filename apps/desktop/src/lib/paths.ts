// Folder paths of the file transfer panes (Windows `\` or POSIX `/`, as the side's `sep` says).

/** The list of a Windows computer's drives, as the core names it; its entries are `C:`, `D:`, … */
export const DRIVES = "/";

export function join(dir: string, name: string, sep: string) {
  if (!dir) return name;
  // A drive opened from the drive list is its root, `C:\`: a bare `C:` cannot be listed.
  if (sep !== "/" && dir === DRIVES) return name + sep;
  return dir.endsWith(sep) ? dir + name : dir + sep + name;
}

/** The folder above `dir`; above a Windows drive's root the drive list (`DRIVES`). */
export function parent(dir: string, sep: string) {
  const t = dir.endsWith(sep) && dir.length > 1 ? dir.slice(0, -1) : dir;
  const i = t.lastIndexOf(sep);
  if (i <= 0) return sep === "/" || t.length <= 3 ? DRIVES : t.slice(0, i + 1);
  const up = t.slice(0, i) || sep;
  // A drive's root is `C:\`: a bare `C:` means "the current folder on C:" to Windows, which the
  // host cannot list (the request timed out and the pane stopped answering).
  return /^[A-Za-z]:$/.test(up) ? up + sep : up;
}

/**
 * Normalize a path typed or pasted into the file transfer address bar.
 * Handles surrounding quotes (e.g. Windows "Copy as path"), slash direction,
 * bare drive letters (`C:` -> `C:\`), and trailing separators.
 */
export function normalizeInputPath(raw: string, sep: string): string {
  let s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  if (!s) return DRIVES;
  if (sep !== "/") {
    if (s === "/" || s === "\\") return DRIVES;
    // Convert forward slashes to backslashes for Windows paths (including UNC).
    s = s.replaceAll("/", "\\");
    // Bare drive letter like `C:` or `d:` must become `C:\` / `D:\`.
    if (/^[A-Za-z]:$/.test(s)) return s.toUpperCase() + "\\";
    // Preserve drive root `C:\` and UNC prefix `\\server\share`; strip redundant trailing `\`.
    if (/^[A-Za-z]:\\+$/.test(s)) return s.slice(0, 2).toUpperCase() + "\\";
    while (s.length > 3 && s.endsWith("\\")) s = s.slice(0, -1);
    return s;
  }
  while (s.length > 1 && s.endsWith("/")) s = s.slice(0, -1);
  return s;
}
