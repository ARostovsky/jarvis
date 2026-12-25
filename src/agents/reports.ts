// Report files of a workspace: the user-facing artifacts in its shared folder, the ones the arbiter prompt tells
// agents to save there (documents and screenshots/mockups). A report reaches the user only through an explicit
// send_report tool call, which puts it into the workspace's reading queue; serving a queued file takes it out
// (the `report_seen` event). Nothing scans the folders: to make the user reread a changed file the arbiter sends
// it again.
import { statSync } from 'node:fs';
import { extname, isAbsolute, join, relative, sep } from 'node:path';
import { workspaceDir } from '../notes/notes-layout.ts';

// The file kinds a report is made of: the types the markdown viewer, the chat image embeds and the browser tab
// can show. Everything else in the folder (logs, configs, code an agent dropped) is not a report to review.
export const REPORT_EXTS = new Set(['.md', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.pdf']);

// The shared folders of one workspace, in the order the arbiter prompt names them: the notes workspace folder
// (kept when the workspace is archived), and the data-dir workspace folder (used without notes, and where an
// old run may have left files). Both are served, so reports can sit in either.
export function sharedDirs(m: { id: string; notes?: string }, dataWorkspaces: string): string[] {
  return [...(m.notes ? [join(workspaceDir({ id: m.id, notes: m.notes }), 'shared')] : []), join(dataWorkspaces, m.id, 'shared')];
}

// One report file sent to the user and not read yet: `file` is its path relative to its shared folder (the
// queue key and the `report_send` event's file), `mtime` the file's mtime at send time (the docs dialog's
// optimistic-removal filter reads it), `path` its absolute path, `title` the short label the sender gave it.
export interface ReportEntry { file: string; mtime: number; path: string; title?: string }

// The relative path and mtime of a served file inside one of the shared folders, or undefined for any other
// path: what send_report validates and the workspace needs to take one report out of its queue. A file inside
// a shared folder that is not a report kind (or no longer readable) answers undefined: it is no other folder's
// report either.
export function reportAt(dirs: string[], path: string): { file: string; mtime: number } | undefined {
  for (const dir of dirs) {
    let rel: string;
    try { rel = relative(dir, path); } catch { continue; }
    if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) continue;
    if (!REPORT_EXTS.has(extname(rel).toLowerCase())) return;
    try {
      const st = statSync(path);
      if (st.isFile()) return { file: rel, mtime: st.mtimeMs };
    } catch {}
    return;
  }
  return;
}
