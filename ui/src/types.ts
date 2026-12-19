export type PrimaryTab = 'roadmap' | 'fixes' | 'extensions' | 'docs' | 'git';
export type StepStatus = 'completed' | 'in_progress' | 'planned';
export type SegmentStatus =
  | 'completed'
  | 'in_progress'
  | 'planned'
  | 'partial'
  | 'deferred'
  | 'promoted';
export type DocCategory = 'plan' | 'design' | 'guide' | 'research' | 'report' | 'log' | 'note';
export type NoteCategory = 'research' | 'design' | 'guide' | 'report';
export type NoteScope = 'notes' | 'project' | 'step' | 'segment' | 'registry';
export type FixStatus = 'open' | 'in_progress' | 'partial' | 'closed';
export type ExtensionStatus =
  | 'backlog'
  | 'partial_done'
  | 'partial_mitigated'
  | 'no_plan'
  | 'frozen';
export type SessionRunState = 'running' | 'idle' | 'cancelling' | 'unknown' | 'missing';
export type SegmentSessionSource = 'launched' | 'manual' | 'auto';

export interface SegmentSessionInfo {
  segmentId: string;
  stepId: number;
  conversationId: string;
  title: string;
  summary: string;
  runState: SessionRunState;
  source: SegmentSessionSource;
  isCurrentConversation: boolean;
  archived?: boolean;
  pinned?: boolean;
  updatedAt: number;
  createdAt: number;
}

export interface ProjectConversationEntry {
  id: string;
  title: string;
  summary: string;
  runState: SessionRunState;
  pinned?: boolean;
  updatedAt: number;
  isCurrentConversation: boolean;
  boundSegmentId: string | null;
}

export interface SessionContextPayload {
  currentConversationId: string;
  currentConversationWorkspace: string;
  workspaceMatchesCurrent: boolean;
  targetProjectId: string;
  lsApiAvailable: boolean;
  sessionsBySegment: Record<string, SegmentSessionInfo>;
  currentBoundSegment: {
    stepId: number;
    segmentId: string;
    segmentTitle: string;
  } | null;
  sessionsSignature: string;
}

export interface TaskCommitRef {
  sha: string;
  shortSha: string;
  subject: string;
  body?: string;
  timestamp: number;
  onBranch: string | null;
  merged: boolean;
}

export interface BranchCommitRef {
  sha: string;
  shortSha: string;
  subject: string;
  body?: string;
  timestamp: number;
  taskIds: string[];
  segmentId?: string | null;
}

export interface MergeCommitItem {
  shortSha: string;
  subject: string;
  body?: string;
  timestamp?: number;
  taskIds: string[];
  segmentId?: string | null;
}

export interface MergeCommitSummary {
  sha: string;
  shortSha: string;
  subject: string;
  timestamp: number;
  commitCount: number;
  onBaseBranch?: boolean;
}

export interface MergeCommitDetail extends MergeCommitSummary {
  commits: MergeCommitItem[];
}

export interface StepGitSummary {
  stepId: number;
  expectedBranch: string;
  branchName: string | null;
  isCurrent: boolean;
  merged: boolean;
  awaitingMerge?: boolean;
  aheadCount: number;
  behindCount: number;
  headSha: string;
  headSubject: string;
  updatedAt: number;
  mergedSegmentCount: number;
  totalSegmentCount: number;
  activeSegmentBranches: string[];
  mergeCommit?: MergeCommitSummary | null;
}

export interface StepGitDetail extends StepGitSummary {
  branchCommits: BranchCommitRef[];
  mergeCommit?: MergeCommitDetail | null;
}

export interface SegmentGitSummary {
  segmentId: string;
  expectedBranch: string;
  branchName: string | null;
  isCurrent: boolean;
  merged: boolean;
  mergedToMain?: boolean;
  mergedInto?: string;
  mergeTarget?: string;
  awaitingMerge?: boolean;
  aheadCount: number;
  behindCount: number;
  headSha: string;
  headSubject: string;
  updatedAt: number;
  branchCommitCount: number;
  matchedTaskCount: number;
  totalTaskCount: number;
  mergeCommit?: MergeCommitSummary | null;
}

export interface SegmentGitDetail {
  expectedBranch: string;
  branchName: string | null;
  isCurrent: boolean;
  merged: boolean;
  mergedToMain?: boolean;
  mergedInto?: string;
  mergeTarget?: string;
  awaitingMerge?: boolean;
  aheadCount: number;
  behindCount: number;
  headSha: string;
  headSubject: string;
  updatedAt: number;
  matchedTaskCount: number;
  branchCommits: BranchCommitRef[];
  mergeCommit?: MergeCommitDetail | null;
}

export interface GitContextPayload {
  isGitRepo: boolean;
  repoRoot: string;
  currentBranch: string;
  baseBranch: string;
  headSha: string;
  gitSignature: string;
  workingDirtyCount?: number;
  stepsById?: Record<number, StepGitSummary>;
  segmentsById: Record<string, SegmentGitSummary>;
}

export interface SegmentLaunchTarget {
  stepId: number;
  stepTitle?: string;
  segmentId: string;
  segmentTitle: string;
  planDoc?: string | null;
  readmePath?: string | null;
  summary?: string;
  branchName?: string;
  stepBranchName?: string;
  tasks?: Array<{ id: string; plan: string }>;
}

export interface StepLaunchTarget {
  stepId: number;
  stepTitle?: string;
  stepBranchName?: string;
  readmePath?: string | null;
  summary?: string;
  pendingSegments?: Array<{ id: string; title: string }>;
}

export interface SegmentCloseoutTarget {
  stepId: number;
  stepTitle?: string;
  segmentId: string;
  segmentTitle: string;
  branchName: string;
  stepBranchName?: string;
  targetBranch?: string;
  baseBranch?: string;
  commitSha?: string;
  readmePath?: string | null;
  stepReadmePath?: string | null;
  roadmapDoc?: string | null;
  planDoc?: string | null;
}

export interface StepCloseoutTarget {
  stepId: number;
  stepTitle?: string;
  branchName: string;
  baseBranch?: string;
  commitSha?: string;
  stepReadmePath?: string | null;
  roadmapDoc?: string | null;
  mergedSegmentCount?: number;
  totalSegmentCount?: number;
  activeSegmentBranches?: string[];
}

export type WorkspaceHealth = 'in_progress' | 'planned' | 'completed' | 'nosteps' | 'missing';
export type ProjectSortMode = 'default' | 'status' | 'recent' | 'name';

export interface WorkspaceQuickSummary {
  path: string;
  name: string;
  parentHint?: string;
  exists: boolean;
  hasSteps: boolean;
  health: WorkspaceHealth;
  projectTitle: string;
  stepsRootRel: string | null;
  totalSteps: number;
  completedSteps: number;
  inProgressSteps: number;
  plannedSteps: number;
  totalSegments: number;
  completedSegments: number;
  inProgressSegments: number;
  openFixes: number;
  totalExtensions: number;
  currentStepId: number | null;
  currentStepTitle: string;
  nextSegmentId: string;
  nextSegmentTitle: string;
  updatedAt: string;
  isGitRepo: boolean;
  gitBranch: string;
  gitDirtyCount: number;
  checkedAt: number;
  error: string | null;
}

export interface WorkspaceEntry {
  path: string;
  name: string;
  parentHint?: string;
  isWorkspaceRoot: boolean;
  isPinned: boolean;
  lastOpened: number;
  hasSteps?: boolean;
}

export interface MonitoredWorkspaceEntry {
  path: string;
  name: string;
  parentHint?: string;
  isPinned: boolean;
  isWorkspaceRoot: boolean;
  hasSteps?: boolean;
  addedAt: number;
  lastOpened: number;
  summary?: WorkspaceQuickSummary | null;
}

export interface WorkspaceResolutionInfo {
  source: string;
  isFallback: boolean;
  hasConvId: boolean;
  updatedAt: number;
  rootsRevision: number;
}

export interface MonitorStateInfo {
  stepsSignature: string;
  docSignature: string;
  watcherActive: boolean;
  checkedAt: number;
}

export interface UiPrefs {
  layoutMode: 'auto' | 'tabs' | 'split';
  sidebarOpen?: boolean;
  sidebarWidth?: number;
  projectSort?: ProjectSortMode;
  gitDiffMode?: 'unified' | 'split';
  gitIgnoreWhitespace?: boolean;
  gitAutoPush?: boolean;
}

export interface DocRef {
  id?: string;
  title: string;
  path: string;
  category: DocCategory;
  stepIds: number[];
  segmentId: string | null;
  scope: NoteScope;
  topic?: string;
  subtopic?: string;
  primaryStepId?: number | null;
}

export interface NoteTopicMeta {
  id: string;
  name: string;
  section: 'notes' | 'project';
  description?: string;
  indexDoc?: string | null;
  order: number;
}

export interface NotesHubData {
  items: DocRef[];
  notesIndexDoc?: string | null;
  notesRootRel?: string | null;
  topics?: NoteTopicMeta[];
}

export interface SegmentSummary {
  id: string;
  stepId: number;
  folder: string | null;
  title: string;
  status: SegmentStatus;
  statusLabel: string;
  summary: string;
  promotedTo: string;
  readmePath: string | null;
  planDoc: string | null;
  guideDoc: string | null;
  taskCount: number;
  docCount: number;
}

export interface SegmentTask {
  id: string;
  plan: string;
  result: string;
  docPath: string | null;
  docLabel: string;
  commits?: TaskCommitRef[];
}

export interface SegmentDetail {
  id: string;
  stepId: number;
  folder: string | null;
  title: string;
  status: SegmentStatus;
  statusLabel: string;
  summary: string;
  resultSummary: string;
  promotedTo: string;
  readmePath: string | null;
  planDoc: string | null;
  guideDoc: string | null;
  tasks: SegmentTask[];
  docs: DocRef[];
  git?: SegmentGitDetail;
}

export interface StepCounts {
  total: number;
  completed: number;
  in_progress: number;
  planned: number;
  partial: number;
  deferred: number;
  promoted: number;
}

export interface StepOverview {
  id: number;
  folder: string;
  title: string;
  milestone: string;
  status: StepStatus;
  statusLabel: string;
  summary: string;
  updatedAt: string;
  readmePath: string;
  counts: StepCounts;
  docCounts: {
    plan: number;
    design: number;
    guide?: number;
    research: number;
    report: number;
    total: number;
  };
  segments: SegmentSummary[];
}

export interface StepDetail {
  id: number;
  folder: string;
  title: string;
  milestone: string;
  status: StepStatus;
  statusLabel: string;
  summary: string;
  updatedAt: string;
  readmePath: string;
  planProse: string;
  resultProse: string;
  counts: StepCounts;
  segments: SegmentDetail[];
  docs: DocRef[];
  gitRepo?: {
    isGitRepo: boolean;
    currentBranch: string;
    baseBranch: string;
    headSha: string;
  };
  git?: StepGitDetail;
}

export interface NextFocusInfo {
  stepId: number;
  stepTitle: string;
  segmentId: string;
  segmentTitle: string;
  status: SegmentStatus;
  statusLabel: string;
  summary: string;
  planDoc: string | null;
  readmeDoc: string | null;
  tasks?: Array<{ id: string; plan: string }>;
}

export interface GlobalStats {
  totalSteps: number;
  completedSteps: number;
  inProgressSteps: number;
  plannedSteps: number;
  totalSegments: number;
  completedSegments: number;
  inProgressSegments: number;
  plannedSegments: number;
  partialSegments: number;
  otherSegments: number;
  openFixes: number;
  partialFixes: number;
  closedFixes: number;
  totalFixes: number;
  totalExtensions: number;
  totalDesignDocs: number;
  totalResearchDocs: number;
  totalNotes?: number;
  nextFocus: NextFocusInfo | null;
}

export interface RoadmapMeta {
  project: string;
  title: string;
  subtitle: string;
  updatedAt: string;
  currentStep: number | null;
  nextSegment: string;
  roadmapDoc: string | null;
  archiveDoc: string | null;
  researchIndexDoc: string | null;
  currentPositionMd: string;
}

export interface FixLocation {
  text: string;
  resolvedPath: string | null;
}

export interface FixLink {
  label: string;
  path: string;
}

export interface FixItem {
  id: string;
  priority: string;
  category: string;
  status: FixStatus;
  statusLabel: string;
  title: string;
  description: string;
  locations: FixLocation[];
  resolution: string;
  links: FixLink[];
}

export interface FixArchive {
  id: string;
  title: string;
  folder: string;
  docPath: string | null;
  status: string;
  date: string;
}

export interface FixesLedger {
  title: string;
  subtitle: string;
  updatedAt: string;
  ledgerPath: string;
  readmePath: string | null;
  counts: {
    open: number;
    in_progress: number;
    partial: number;
    closed: number;
    total: number;
  };
  items: FixItem[];
  archives: FixArchive[];
  relatedDocs: { title: string; path: string; category: string }[];
  hasBatchArchive: boolean;
}

export interface ExtensionItem {
  id: string;
  num: number;
  groupId: string;
  groupTitle: string;
  title: string;
  status: ExtensionStatus;
  statusLabel: string;
  relationText: string;
  deps: string[];
  pain: string;
  goal: string;
  when: string;
  boundaries: string;
  docs: { title: string; path: string }[];
}

export interface ExtensionGroup {
  id: string;
  title: string;
  description: string;
  items: ExtensionItem[];
}

export interface PromotedHistoryEntry {
  ids: string[];
  title: string;
  target: string;
  step?: number;
}

export interface ExtensionsLedger {
  title: string;
  subtitle: string;
  updatedAt: string;
  nextId: number | null;
  ledgerPath: string;
  readmePath: string | null;
  groups: ExtensionGroup[];
  promotedHistory: PromotedHistoryEntry[];
  counts: {
    total: number;
    byStatus: Record<string, number>;
  };
}

export interface StepsWorkspaceData {
  found: boolean;
  rootPath: string;
  stepsRootRel: string | null;
  stepsRootAbs: string | null;
  watchDirs: string[];
  roadmap: RoadmapMeta | null;
  stats: GlobalStats | null;
  steps: StepOverview[];
  fixes: FixesLedger | null;
  extensions: ExtensionsLedger | null;
  docsHub: NotesHubData;
}

export interface InitialPayload {
  activeRoot: string;
  latestSessionRoot?: string | null;
  resolution: WorkspaceResolutionInfo;
  monitorState: MonitorStateInfo;
  sessionContext?: SessionContextPayload | null;
  gitContext?: GitContextPayload | null;
  workspaces: WorkspaceEntry[];
  monitoredWorkspaces?: MonitoredWorkspaceEntry[];
  discoveredWorkspaces?: WorkspaceEntry[];
  uiPrefs: UiPrefs;
  scanRoots: string[];
  suggestedScanDir: string;
  initialTab?: PrimaryTab;
  initialStepId?: number | null;
  initialSegmentId?: string | null;
  initialDocPath?: string | null;
  initialFilter?: 'all' | StepStatus;
  initialCommit?: string | null;
  initialGitSubTab?: 'changes' | 'history' | null;
  initialFilePath?: string | null;
  workspace: StepsWorkspaceData;
}

export interface DocReadResult {
  relPath: string;
  absPath: string;
  name: string;
  size: number;
  mtimeMs: number;
  truncated: boolean;
  hasFrontmatter: boolean;
  frontmatter: Record<string, unknown>;
  body: string;
  raw: string;
  toc: { depth: number; text: string; slug: string }[];
}
