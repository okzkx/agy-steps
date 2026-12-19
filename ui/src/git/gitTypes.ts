export interface BranchInfo {
  name: string;
  sha: string;
  isCurrent?: boolean;
}

export interface StashEntry {
  ref: string;
  message: string;
  relDate: string;
}

export interface WorktreeEntry {
  path: string;
  name: string;
  branch: string;
  head: string;
  isCurrent: boolean;
}

export interface PushTargetInfo {
  remote: string;
  remoteBranch: string;
  hasUpstream: boolean;
}

export interface RepoOverview {
  repoPath: string;
  name: string;
  branch: string;
  isDetached: boolean;
  hasCommits: boolean;
  headHash: string;
  headFullHash?: string;
  upstream: string;
  ahead: number;
  behind: number;
  remotes?: string[];
  pushTarget?: PushTargetInfo | null;
  isWorktree: boolean;
  activeOperation: string | null;
  localBranches: BranchInfo[];
  remoteBranches: BranchInfo[];
  tags: BranchInfo[];
  stashes: StashEntry[];
  worktrees: WorktreeEntry[];
}

export interface WorkingFileEntry {
  path: string;
  origPath?: string;
  status: string;
  section: 'staged' | 'unstaged' | 'untracked' | 'conflicted';
  additions: number;
  deletions: number;
  isBinary: boolean;
  absPath: string;
  fileUri: string;
}

export interface WorkingStatus {
  repoPath: string;
  staged: WorkingFileEntry[];
  unstaged: WorkingFileEntry[];
  untracked: WorkingFileEntry[];
  conflicted: WorkingFileEntry[];
  counts: {
    staged: number;
    unstaged: number;
    untracked: number;
    conflicted: number;
    total: number;
  };
}

export interface CommitRefBadge {
  type: 'head' | 'branch' | 'remote' | 'tag';
  label: string;
  isCurrent?: boolean;
}

export interface CommitSummary {
  hash: string;
  shortHash: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  authorTimestamp: number;
  relDate: string;
  refs: CommitRefBadge[];
  subject: string;
}

export interface CommitHistoryPage {
  repoPath?: string;
  commits: CommitSummary[];
  hasMore: boolean;
  skip: number;
}

export interface CommitFullMeta {
  hash: string;
  shortHash: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  authorDate: string;
  relDate: string;
  committerName: string;
  committerDate: string;
  refs: CommitRefBadge[];
  subject: string;
  body: string;
}

export interface CommitFileEntry {
  path: string;
  origPath?: string;
  status: string;
  additions: number;
  deletions: number;
  isBinary: boolean;
  absPath: string;
  fileUri: string;
}

export interface CommitStepLinkTask {
  id: string;
  plan: string;
  result: string;
}

export interface CommitMergeBodyItem {
  shortSha: string;
  subject: string;
  taskIds: string[];
  segmentId?: string | null;
}

export interface CommitStepLink {
  kind: 'task' | 'merge' | 'segment' | 'branch' | 'step_merge' | 'step_branch' | 'step';
  stepId: number;
  stepTitle: string;
  stepStatus?: string;
  stepStatusLabel?: string;
  segmentId: string;
  segmentTitle: string;
  segmentStatus: string;
  segmentStatusLabel: string;
  branchName?: string;
  tasks: CommitStepLinkTask[];
  mergeBodyCommits?: CommitMergeBodyItem[];
}

export interface CommitDetailData {
  repoPath: string;
  commit: CommitFullMeta;
  files: CommitFileEntry[];
  stats: {
    filesChanged: number;
    insertions: number;
    deletions: number;
  };
  stepLink?: CommitStepLink | null;
}

export interface InlineSpan {
  text: string;
  changed: boolean;
}

export interface DiffLine {
  type: 'add' | 'del' | 'ctx' | 'meta';
  oldLine: number | null;
  newLine: number | null;
  content: string;
  spans?: InlineSpan[];
}

export interface DiffHunk {
  header: string;
  section: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: DiffLine[];
}

export interface ParsedDiffData {
  repoPath: string;
  hash?: string;
  filePath: string;
  origPath?: string;
  staged?: boolean;
  untracked?: boolean;
  absPath: string;
  fileUri: string;
  isBinary: boolean;
  truncated: boolean;
  totalBytes: number;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
  rawPatch: string;
}

export interface RepoStateInfo {
  repoPath: string;
  repoSignature: string;
  historyToken: string;
  workingToken: string;
  dirtyCount?: number;
  watcherActive?: boolean;
  checkedAt?: number;
}

export interface AutoCommitJobInfo {
  id: string;
  repoPath: string;
  branch: string;
  status: 'running' | 'succeeded' | 'failed' | 'cancelled';
  split: boolean;
  push: boolean;
  startedAt: number;
  finishedAt: number | null;
  phase: string;
  stepCount?: number;
  commitsCreated: number;
  remainingDirty: number | null;
  summary: string;
  error: string | null;
  conversationId: string | null;
}

export interface MergeChainCommitItem {
  hash: string;
  shortHash: string;
  subject: string;
}

export interface MergeChainPreview {
  repoPath: string;
  source: string;
  sourceSha?: string;
  sourceIsLocal: boolean;
  target: string;
  targetSha?: string;
  candidateTargets: Array<{ name: string; sha: string }>;
  cutoffHash: string;
  cutoffShort: string;
  cutoffSubject: string;
  isPartialCutoff: boolean;
  isWorkingTreeClean: boolean;
  isCommitInSource: boolean;
  alreadyIncluded: boolean;
  sameChain: boolean;
  targetOwnNonMergeCount: number;
  divergedBlocked: boolean;
  incomingCommits: MergeChainCommitItem[];
  remainingCount: number;
  suggestedTitle: string;
  previewBody: string;
  effectiveMode: 'ff' | 'no-ff';
  isTrunkTarget?: boolean;
  pushRemote: string;
  canDeleteSource: boolean;
  canExecute: boolean;
  blockReason: string;
}

export interface MergeChainResult {
  ok: boolean;
  source: string;
  target: string;
  cutoffShort: string;
  oldTargetShort: string;
  newHeadShort: string;
  mergedCount: number;
  remainingCount: number;
  mode: 'ff' | 'no-ff';
  sourceAdvanced: boolean;
  sourceDeleted: boolean;
  pushedTo: string;
  pushError: string | null;
  rebaseError: string | null;
  stepsLog: string[];
  overview: RepoOverview;
  status: WorkingStatus;
  history: CommitHistoryPage;
  repoState?: RepoStateInfo | null;
}

export interface GitLoadBundle {
  isGitRepo: boolean;
  repoRoot: string | null;
  overview: RepoOverview | null;
  status: WorkingStatus | null;
  history: CommitHistoryPage;
  repoState: RepoStateInfo | null;
  autoCommitAvailable: boolean;
  autoCommitJob: AutoCommitJobInfo | null;
}

export interface GitNavigationTarget {
  nonce: number;
  subTab: 'changes' | 'history';
  commitHash?: string;
  branchName?: string;
  filePath?: string;
  sourceLabel?: string;
}
