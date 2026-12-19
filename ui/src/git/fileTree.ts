import type { CommitFileEntry, WorkingFileEntry, WorkingStatus } from './gitTypes';

export type FileBadgeChar = '+' | 'M' | '-' | 'R' | '!';
export type FileBadgeTone = 'add' | 'mod' | 'del' | 'rename' | 'conflict';
export type StagedState = 'staged' | 'unstaged' | 'partial' | 'untracked' | 'conflicted';

export interface FileTreeFileItem {
  path: string;
  name: string;
  origPath?: string;
  status: string;
  badge: FileBadgeChar;
  tone: FileBadgeTone;
  additions: number;
  deletions: number;
  isBinary: boolean;
  fileUri: string;
  workingSection?: 'staged' | 'unstaged' | 'untracked' | 'conflicted';
  stagedState?: StagedState;
}

export interface FileTreeNode {
  kind: 'dir' | 'file';
  id: string;
  name: string;
  depth: number;
  fileCount: number;
  children?: FileTreeNode[];
  file?: FileTreeFileItem;
}

export interface FileChangeSummary {
  totalFiles: number;
  added: number;
  modified: number;
  deleted: number;
  renamed: number;
  conflicted: number;
  stagedCount: number;
  insertions: number;
  deletions: number;
}

export function classifyStatus(
  status: string,
  section?: WorkingFileEntry['section'],
): { badge: FileBadgeChar; tone: FileBadgeTone } {
  if (section === 'conflicted' || status === 'UU' || status === 'AA' || status === 'DD') {
    return { badge: '!', tone: 'conflict' };
  }
  const ch = (status || 'M')[0].toUpperCase();
  if (section === 'untracked' || ch === 'A' || ch === 'U' || ch === '?') {
    return { badge: '+', tone: 'add' };
  }
  if (ch === 'D') {
    return { badge: '-', tone: 'del' };
  }
  if (ch === 'R' || ch === 'C') {
    return { badge: 'R', tone: 'rename' };
  }
  return { badge: 'M', tone: 'mod' };
}

export function normalizeWorkingTreeFiles(
  status: WorkingStatus | null,
  filter: 'all' | 'staged' | 'unstaged' = 'all',
): FileTreeFileItem[] {
  if (!status) return [];

  const byPath = new Map<
    string,
    {
      staged?: WorkingFileEntry;
      unstaged?: WorkingFileEntry;
      untracked?: WorkingFileEntry;
      conflicted?: WorkingFileEntry;
    }
  >();

  const put = (entry: WorkingFileEntry) => {
    let bucket = byPath.get(entry.path);
    if (!bucket) {
      bucket = {};
      byPath.set(entry.path, bucket);
    }
    bucket[entry.section] = entry;
  };

  for (const f of status.conflicted) put(f);
  for (const f of status.staged) put(f);
  for (const f of status.unstaged) put(f);
  for (const f of status.untracked) put(f);

  const items: FileTreeFileItem[] = [];

  for (const [filePath, b] of byPath.entries()) {
    const hasStaged = Boolean(b.staged);
    const hasUnstaged = Boolean(b.unstaged || b.untracked);

    if (filter === 'staged' && !hasStaged) continue;
    if (filter === 'unstaged' && !hasUnstaged && !b.conflicted) continue;

    let primary: WorkingFileEntry;
    let stagedState: StagedState;

    if (b.conflicted) {
      primary = b.conflicted;
      stagedState = 'conflicted';
    } else if (filter === 'staged' && b.staged) {
      primary = b.staged;
      stagedState = 'staged';
    } else if (filter === 'unstaged' && (b.unstaged || b.untracked)) {
      primary = (b.unstaged || b.untracked)!;
      stagedState = b.untracked ? 'untracked' : 'unstaged';
    } else if (b.staged && b.unstaged) {
      primary = b.unstaged;
      stagedState = 'partial';
    } else if (b.staged) {
      primary = b.staged;
      stagedState = 'staged';
    } else if (b.unstaged) {
      primary = b.unstaged;
      stagedState = 'unstaged';
    } else {
      primary = b.untracked!;
      stagedState = 'untracked';
    }

    const { badge, tone } = classifyStatus(
      b.staged && b.staged.status === 'A' ? 'A' : primary.status,
      primary.section,
    );

    const additions =
      filter === 'staged'
        ? b.staged?.additions || 0
        : filter === 'unstaged'
          ? b.unstaged?.additions || 0
          : (b.staged?.additions || 0) + (b.unstaged?.additions || 0);
    const deletions =
      filter === 'staged'
        ? b.staged?.deletions || 0
        : filter === 'unstaged'
          ? b.unstaged?.deletions || 0
          : (b.staged?.deletions || 0) + (b.unstaged?.deletions || 0);
    const isBinary = Boolean(b.staged?.isBinary || b.unstaged?.isBinary);

    const slashIdx = filePath.lastIndexOf('/');
    const name = slashIdx === -1 ? filePath : filePath.slice(slashIdx + 1);

    items.push({
      path: filePath,
      name,
      origPath: b.staged?.origPath || b.unstaged?.origPath || primary.origPath,
      status: primary.status,
      badge,
      tone,
      additions,
      deletions,
      isBinary,
      fileUri: primary.fileUri,
      workingSection: primary.section,
      stagedState,
    });
  }

  return items;
}

export function normalizeCommitFiles(files: CommitFileEntry[]): FileTreeFileItem[] {
  return files.map((f) => {
    const { badge, tone } = classifyStatus(f.status);
    const slashIdx = f.path.lastIndexOf('/');
    const name = slashIdx === -1 ? f.path : f.path.slice(slashIdx + 1);
    return {
      path: f.path,
      name,
      origPath: f.origPath,
      status: f.status,
      badge,
      tone,
      additions: f.additions,
      deletions: f.deletions,
      isBinary: f.isBinary,
      fileUri: f.fileUri,
    };
  });
}

export function summarizeFiles(items: FileTreeFileItem[]): FileChangeSummary {
  const s: FileChangeSummary = {
    totalFiles: items.length,
    added: 0,
    modified: 0,
    deleted: 0,
    renamed: 0,
    conflicted: 0,
    stagedCount: 0,
    insertions: 0,
    deletions: 0,
  };
  for (const item of items) {
    if (item.tone === 'add') s.added++;
    else if (item.tone === 'del') s.deleted++;
    else if (item.tone === 'rename') s.renamed++;
    else if (item.tone === 'conflict') s.conflicted++;
    else s.modified++;
    if (item.stagedState === 'staged' || item.stagedState === 'partial') {
      s.stagedCount++;
    }
    s.insertions += item.additions;
    s.deletions += item.deletions;
  }
  return s;
}

interface MutableDir {
  id: string;
  name: string;
  dirs: Map<string, MutableDir>;
  files: FileTreeFileItem[];
}

function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

export function buildFileTree(items: FileTreeFileItem[]): FileTreeNode[] {
  const root: MutableDir = { id: '', name: '', dirs: new Map(), files: [] };

  for (const item of items) {
    const normalized = item.path.replace(/\\/g, '/');
    const parts = normalized.split('/').filter(Boolean);
    if (parts.length <= 1) {
      root.files.push(item);
      continue;
    }

    let cur = root;
    let acc = '';
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i];
      acc = acc ? `${acc}/${seg}` : seg;
      let next = cur.dirs.get(seg);
      if (!next) {
        next = { id: acc, name: seg, dirs: new Map(), files: [] };
        cur.dirs.set(seg, next);
      }
      cur = next;
    }
    cur.files.push(item);
  }

  function finalize(dir: MutableDir, depth: number): FileTreeNode[] {
    const out: FileTreeNode[] = [];

    const sortedDirs = Array.from(dir.dirs.values()).sort((a, b) =>
      naturalCompare(a.name, b.name),
    );
    for (const sub of sortedDirs) {
      const children = finalize(sub, depth + 1);
      const fileCount = children.reduce((sum, n) => sum + n.fileCount, 0);
      out.push({
        kind: 'dir',
        id: sub.id,
        name: sub.name,
        depth,
        fileCount,
        children,
      });
    }

    const sortedFiles = dir.files.slice().sort((a, b) => naturalCompare(a.name, b.name));
    for (const file of sortedFiles) {
      out.push({
        kind: 'file',
        id: file.path,
        name: file.name,
        depth,
        fileCount: 1,
        file,
      });
    }

    return out;
  }

  return finalize(root, 0);
}

export function collectAllDirIds(nodes: FileTreeNode[]): string[] {
  const ids: string[] = [];
  const walk = (list: FileTreeNode[]) => {
    for (const n of list) {
      if (n.kind === 'dir') {
        ids.push(n.id);
        if (n.children) walk(n.children);
      }
    }
  };
  walk(nodes);
  return ids;
}
