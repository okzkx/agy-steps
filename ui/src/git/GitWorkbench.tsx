import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  GitContextPayload,
  SegmentDetail,
  StepDetail,
  StepsWorkspaceData,
  UiPrefs,
} from '../types';
import { BranchStashMenu } from './BranchStashMenu';
import { ChangesView, type SelectedWorkingFile } from './ChangesView';
import { CompactSidebarView } from './CompactSidebarView';
import { normalizeWorkingTreeFiles } from './fileTree';
import {
  IconChanges,
  IconCommit,
  IconMerge,
  IconPush,
  IconRefresh,
  IconSidebarCompact,
  IconWorkbench,
} from './GitIcons';
import type {
  AutoCommitJobInfo,
  CommitDetailData,
  CommitFileEntry,
  CommitSummary,
  GitLoadBundle,
  GitNavigationTarget,
  MergeChainPreview,
  MergeChainResult,
  ParsedDiffData,
  RepoOverview,
  RepoStateInfo,
  WorkingFileEntry,
  WorkingStatus,
} from './gitTypes';
import { HistoryView } from './HistoryView';
import {
  MergeChainDialog,
  type MergeChainCutoff,
  type MergeChainExecuteParams,
} from './MergeChainDialog';
import { buildStepLinkIndex, resolveBranchStepLink } from './stepLinks';

interface GitWorkbenchProps {
  activeRoot: string;
  workspace: StepsWorkspaceData | null;
  gitContext: GitContextPayload | null;
  currentStepDetail: StepDetail | null;
  uiPrefs: UiPrefs;
  viewportWidth: number;
  canAttachContext: boolean;
  canSendMessage: boolean;
  canOpenFile: boolean;
  navigationTarget: GitNavigationTarget | null;
  callServerTool: <T>(name: string, args?: Record<string, unknown>) => Promise<T>;
  onJumpToTask: (stepId: number, segmentId?: string, taskId?: string) => void;
  onGitMutated: () => void;
  onDirtyCountChange: (count: number) => void;
  onOpenNativeFileUri: (fileUri: string) => void;
  onAttachContext: (label: string, text: string) => Promise<void>;
  onSendMessage: (text: string) => Promise<void>;
  onCopyText?: (text: string) => Promise<boolean>;
  onSaveGitPrefs: (patch: Partial<UiPrefs>) => void;
  onToast: (msg: string) => void;
}

function areRefListsEqual(
  a: CommitSummary['refs'] | undefined,
  b: CommitSummary['refs'] | undefined,
): boolean {
  const la = a || [];
  const lb = b || [];
  if (la.length !== lb.length) return false;
  for (let i = 0; i < la.length; i += 1) {
    if (
      la[i].type !== lb[i].type ||
      la[i].label !== lb[i].label ||
      Boolean(la[i].isCurrent) !== Boolean(lb[i].isCurrent)
    ) {
      return false;
    }
  }
  return true;
}

function pickFirstWorkingFile(
  st: WorkingStatus | null,
  focusFile?: string | null,
): WorkingFileEntry | null {
  if (!st) return null;
  const all = [...st.conflicted, ...st.staged, ...st.unstaged, ...st.untracked];
  if (focusFile) {
    const matched = all.find((f) => f.path === focusFile);
    if (matched) return matched;
  }
  return all[0] || null;
}

export const GitWorkbench: React.FC<GitWorkbenchProps> = ({
  activeRoot,
  workspace,
  gitContext,
  currentStepDetail,
  uiPrefs,
  viewportWidth,
  canAttachContext,
  canSendMessage,
  canOpenFile,
  navigationTarget,
  callServerTool,
  onJumpToTask,
  onGitMutated,
  onDirtyCountChange,
  onOpenNativeFileUri,
  onAttachContext,
  onSendMessage,
  onCopyText,
  onSaveGitPrefs,
  onToast,
}) => {
  const [subTab, setSubTab] = useState<'changes' | 'history'>('history');
  const [isGitRepo, setIsGitRepo] = useState<boolean | null>(null);
  const [overview, setOverview] = useState<RepoOverview | null>(null);
  const [status, setStatus] = useState<WorkingStatus | null>(null);

  // Working-tree diff state
  const [selectedWorking, setSelectedWorking] = useState<SelectedWorkingFile | null>(null);
  const [workingDiff, setWorkingDiff] = useState<ParsedDiffData | null>(null);
  const [workingDiffLoading, setWorkingDiffLoading] = useState(false);
  const [workingDiffError, setWorkingDiffError] = useState<string | null>(null);

  // History state
  const [commits, setCommits] = useState<CommitSummary[]>([]);
  const [hasMoreCommits, setHasMoreCommits] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [refFilter, setRefFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [fileFilter, setFileFilter] = useState('');
  const [selectedHash, setSelectedHash] = useState<string | null>(null);
  const [commitDetail, setCommitDetail] = useState<CommitDetailData | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [selectedCommitFile, setSelectedCommitFile] = useState<CommitFileEntry | null>(null);
  const [commitDiff, setCommitDiff] = useState<ParsedDiffData | null>(null);
  const [commitDiffLoading, setCommitDiffLoading] = useState(false);
  const [commitDiffError, setCommitDiffError] = useState<string | null>(null);
  const [jumpHighlightNonce, setJumpHighlightNonce] = useState(0);

  // Auto-commit & layout
  const [autoCommitAvailable, setAutoCommitAvailable] = useState(false);
  const [autoCommitJob, setAutoCommitJob] = useState<AutoCommitJobInfo | null>(null);
  const [layoutOverride, setLayoutOverride] = useState<'compact' | 'workbench' | null>(null);

  // Prefs
  const [diffMode, setDiffMode] = useState<'unified' | 'split'>(uiPrefs.gitDiffMode || 'unified');
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(Boolean(uiPrefs.gitIgnoreWhitespace));
  const [autoPush, setAutoPush] = useState(Boolean(uiPrefs.gitAutoPush));

  // Transient UI states
  const [loading, setLoading] = useState(true);
  const [bundleReadyRoot, setBundleReadyRoot] = useState<string>('');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [pushing, setPushing] = useState(false);
  const [mergeChainDialog, setMergeChainDialog] = useState<{
    open: boolean;
    cutoff: MergeChainCutoff | null;
  }>({ open: false, cutoff: null });

  // Active branch segment detail for uncommitted task chips in ChangesView
  const [fetchedBranchStepDetail, setFetchedBranchStepDetail] = useState<StepDetail | null>(null);

  // Refs to avoid stale closures in polling & async handlers
  const rootRef = useRef(activeRoot);
  const lastRepoStateRef = useRef<RepoStateInfo | null>(null);
  const ignoreWhitespaceRef = useRef(ignoreWhitespace);
  const isCompactRef = useRef(false);
  const subTabRef = useRef(subTab);
  const selectedWorkingRef = useRef(selectedWorking);
  const commitsRef = useRef(commits);
  const refFilterRef = useRef(refFilter);
  const searchQueryRef = useRef(searchQuery);
  const fileFilterRef = useRef(fileFilter);
  const selectedHashRef = useRef(selectedHash);
  const refreshingRef = useRef(false);
  const actionBusyRef = useRef(false);
  const pushingRef = useRef(false);
  const mergeChainOpenRef = useRef(false);
  const workingDiffReqIdRef = useRef(0);
  const commitDetailReqIdRef = useRef(0);
  const commitDiffReqIdRef = useRef(0);
  const appliedNavNonceRef = useRef(0);
  const prevAutoCommitStatusRef = useRef<string | null>(null);

  rootRef.current = activeRoot;
  ignoreWhitespaceRef.current = ignoreWhitespace;
  subTabRef.current = subTab;
  selectedWorkingRef.current = selectedWorking;
  commitsRef.current = commits;
  refFilterRef.current = refFilter;
  searchQueryRef.current = searchQuery;
  fileFilterRef.current = fileFilter;
  selectedHashRef.current = selectedHash;
  actionBusyRef.current = actionBusy;
  pushingRef.current = pushing;
  mergeChainOpenRef.current = mergeChainDialog.open;

  const autoCompact = viewportWidth < 780;
  const isCompactMode = layoutOverride === null ? autoCompact : layoutOverride === 'compact';
  isCompactRef.current = isCompactMode;

  const stepLinkIndex = useMemo(
    () => buildStepLinkIndex(workspace?.steps, gitContext),
    [workspace?.steps, gitContext],
  );

  const activeBranchLink = useMemo(
    () => resolveBranchStepLink(overview?.branch, stepLinkIndex),
    [overview?.branch, stepLinkIndex],
  );

  // Hydrate segment tasks for active branch (for commit template chips in ChangesView)
  useEffect(() => {
    if (!activeBranchLink || activeBranchLink.kind !== 'segment' || !activeRoot) {
      setFetchedBranchStepDetail(null);
      return;
    }
    if (currentStepDetail && currentStepDetail.id === activeBranchLink.stepId) {
      setFetchedBranchStepDetail(currentStepDetail);
      return;
    }
    let alive = true;
    callServerTool<{ step: StepDetail }>('steps_get_step_detail', {
      rootPath: activeRoot,
      stepId: activeBranchLink.stepId,
    })
      .then((res) => {
        if (alive && res.step) setFetchedBranchStepDetail(res.step);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [activeBranchLink?.kind, activeBranchLink?.stepId, activeRoot, callServerTool, currentStepDetail]);

  const activeSegmentDetail: SegmentDetail | null = useMemo(() => {
    if (!activeBranchLink || activeBranchLink.kind !== 'segment') return null;
    const detail =
      currentStepDetail?.id === activeBranchLink.stepId
        ? currentStepDetail
        : fetchedBranchStepDetail?.id === activeBranchLink.stepId
          ? fetchedBranchStepDetail
          : null;
    return detail?.segments?.find((s) => s.id === activeBranchLink.segment.id) || null;
  }, [activeBranchLink, currentStepDetail, fetchedBranchStepDetail]);

  const loadWorkingDiff = useCallback(
    async (
      rootPath: string,
      file: SelectedWorkingFile,
      opts?: { ignoreWhitespace?: boolean; maxBytes?: number; silent?: boolean },
    ) => {
      const reqId = ++workingDiffReqIdRef.current;
      if (!opts?.silent) {
        setWorkingDiffLoading(true);
        setWorkingDiffError(null);
      }
      try {
        const data = await callServerTool<ParsedDiffData>('steps_git_working_diff', {
          rootPath,
          filePath: file.path,
          origPath: file.origPath,
          staged: file.section === 'staged',
          untracked: file.section === 'untracked',
          ignoreWhitespace: opts?.ignoreWhitespace ?? ignoreWhitespaceRef.current,
          ...(opts?.maxBytes !== undefined ? { maxBytes: opts.maxBytes } : {}),
        });
        if (reqId !== workingDiffReqIdRef.current) return;
        setWorkingDiffError(null);
        setWorkingDiff((prev) => {
          if (
            prev &&
            prev.filePath === data.filePath &&
            prev.staged === data.staged &&
            prev.untracked === data.untracked &&
            prev.truncated === data.truncated &&
            prev.rawPatch === data.rawPatch
          ) {
            return prev;
          }
          return data;
        });
      } catch (err) {
        if (reqId !== workingDiffReqIdRef.current) return;
        if (!opts?.silent) {
          setWorkingDiff(null);
          setWorkingDiffError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (reqId === workingDiffReqIdRef.current && !opts?.silent) {
          setWorkingDiffLoading(false);
        }
      }
    },
    [callServerTool],
  );

  const loadCommitFileDiff = useCallback(
    async (
      rootPath: string,
      hash: string,
      file: CommitFileEntry,
      opts?: { ignoreWhitespace?: boolean; maxBytes?: number },
    ) => {
      const reqId = ++commitDiffReqIdRef.current;
      setCommitDiffLoading(true);
      setCommitDiffError(null);
      try {
        const data = await callServerTool<ParsedDiffData>('steps_git_commit_file_diff', {
          rootPath,
          hash,
          filePath: file.path,
          origPath: file.origPath,
          ignoreWhitespace: opts?.ignoreWhitespace ?? ignoreWhitespaceRef.current,
          ...(opts?.maxBytes !== undefined ? { maxBytes: opts.maxBytes } : {}),
        });
        if (reqId !== commitDiffReqIdRef.current) return;
        setCommitDiff(data);
      } catch (err) {
        if (reqId !== commitDiffReqIdRef.current) return;
        setCommitDiff(null);
        setCommitDiffError(err instanceof Error ? err.message : String(err));
      } finally {
        if (reqId === commitDiffReqIdRef.current) {
          setCommitDiffLoading(false);
        }
      }
    },
    [callServerTool],
  );

  const loadCommitDetail = useCallback(
    async (
      rootPath: string,
      hash: string,
      preferredFilePath?: string | null,
      opts?: { skipDiff?: boolean },
    ): Promise<CommitDetailData | null> => {
      const reqId = ++commitDetailReqIdRef.current;
      setSelectedHash(hash);
      setDetailLoading(true);
      setCommitDiff(null);
      setCommitDiffError(null);
      setSelectedCommitFile(null);
      try {
        const detail = await callServerTool<CommitDetailData>('steps_git_commit_detail', {
          rootPath,
          hash,
        });
        if (reqId !== commitDetailReqIdRef.current) return null;
        setSelectedHash(detail.commit.hash);
        setCommitDetail(detail);
        const firstFile =
          (preferredFilePath && detail.files.find((f) => f.path === preferredFilePath)) ||
          detail.files[0] ||
          null;
        setSelectedCommitFile(firstFile);
        if (firstFile && !opts?.skipDiff) {
          void loadCommitFileDiff(rootPath, detail.commit.hash, firstFile);
        }
        return detail;
      } catch (err) {
        if (reqId !== commitDetailReqIdRef.current) return null;
        setCommitDetail(null);
        setCommitDiffError(err instanceof Error ? err.message : String(err));
        return null;
      } finally {
        if (reqId === commitDetailReqIdRef.current) {
          setDetailLoading(false);
        }
      }
    },
    [callServerTool, loadCommitFileDiff],
  );

  const reconcileWorkingSelection = useCallback(
    (
      rootPath: string,
      nextStatus: WorkingStatus,
      opts?: { silent?: boolean; resetSelection?: boolean; focusFile?: string | null },
    ) => {
      const compactNow = isCompactRef.current;
      const current = selectedWorkingRef.current;
      const diffOpts = opts?.silent ? { silent: true } : undefined;

      if (!opts?.resetSelection && !opts?.focusFile && current) {
        const buckets = {
          staged: nextStatus.staged,
          unstaged: nextStatus.unstaged,
          untracked: nextStatus.untracked,
          conflicted: nextStatus.conflicted,
        };
        const same = buckets[current.section].find((f) => f.path === current.path);
        if (same) {
          const nextSel: SelectedWorkingFile = {
            path: same.path,
            section: same.section,
            origPath: same.origPath,
          };
          if (same.origPath !== current.origPath) setSelectedWorking(nextSel);
          if (!compactNow) void loadWorkingDiff(rootPath, nextSel, diffOpts);
          return;
        }
        const moved = [
          ...nextStatus.conflicted,
          ...nextStatus.staged,
          ...nextStatus.unstaged,
          ...nextStatus.untracked,
        ].find((f) => f.path === current.path);
        if (moved) {
          const nextSel: SelectedWorkingFile = {
            path: moved.path,
            section: moved.section,
            origPath: moved.origPath,
          };
          setSelectedWorking(nextSel);
          if (!compactNow) void loadWorkingDiff(rootPath, nextSel, diffOpts);
          return;
        }
      }

      const first = pickFirstWorkingFile(nextStatus, opts?.focusFile);
      if (first) {
        const nextSel: SelectedWorkingFile = {
          path: first.path,
          section: first.section,
          origPath: first.origPath,
        };
        setSelectedWorking(nextSel);
        if (!compactNow) void loadWorkingDiff(rootPath, nextSel, diffOpts);
      } else {
        setSelectedWorking(null);
        setWorkingDiff(null);
        setWorkingDiffError(null);
      }
    },
    [loadWorkingDiff],
  );

  const loadGitBundle = useCallback(
    async (
      rootPath: string,
      opts?: {
        silent?: boolean;
        initial?: boolean;
        ref?: string;
        search?: string;
        filePath?: string;
        focusCommit?: string;
        focusFile?: string;
      },
    ) => {
      if (!rootPath) return;
      if (refreshingRef.current && !opts?.initial) return;
      refreshingRef.current = true;
      if (opts?.initial) {
        setLoading(true);
        setLoadError(null);
      } else if (!opts?.silent) {
        setRefreshing(true);
      }

      try {
        const effectiveRef = opts?.ref !== undefined ? opts.ref : refFilterRef.current;
        const effectiveSearch = opts?.search !== undefined ? opts.search : searchQueryRef.current;
        const effectiveFile = opts?.filePath !== undefined ? opts.filePath : fileFilterRef.current;

        const bundle = await callServerTool<GitLoadBundle>('steps_git_load', {
          rootPath,
          ref: effectiveRef || undefined,
          allBranches: !effectiveRef,
          search: effectiveSearch || undefined,
          filePath: effectiveFile || undefined,
          historyLimit: Math.max(60, commitsRef.current.length),
          watchFilePath:
            !isCompactRef.current && subTabRef.current === 'changes' && selectedWorkingRef.current
              ? selectedWorkingRef.current.path
              : undefined,
        });

        if (rootRef.current !== rootPath) return;

        setIsGitRepo(bundle.isGitRepo);
        setOverview(bundle.overview);
        setStatus(bundle.status);
        setAutoCommitAvailable(Boolean(bundle.autoCommitAvailable));
        setAutoCommitJob(bundle.autoCommitJob || null);
        lastRepoStateRef.current = bundle.repoState || null;
        onDirtyCountChange(bundle.status?.counts.total || 0);

        const nextCommits = bundle.history?.commits || [];
        commitsRef.current = nextCommits;
        setCommits(nextCommits);
        setHasMoreCommits(Boolean(bundle.history?.hasMore));
        setBundleReadyRoot(rootPath);

        if (!bundle.isGitRepo || !bundle.status) {
          setSelectedWorking(null);
          setWorkingDiff(null);
          setSelectedHash(null);
          setCommitDetail(null);
          setSelectedCommitFile(null);
          setCommitDiff(null);
          return;
        }

        reconcileWorkingSelection(rootPath, bundle.status, {
          silent: Boolean(opts?.silent),
          resetSelection: Boolean(opts?.initial),
          focusFile: opts?.focusFile,
        });

        if (opts?.initial) {
          if (!navigationTarget) {
            const defaultSub = bundle.status.counts.total > 0 ? 'changes' : 'history';
            setSubTab(defaultSub);
          }
          const targetHash = opts.focusCommit || nextCommits[0]?.hash || null;
          if (targetHash && (!isCompactRef.current || Boolean(opts.focusCommit))) {
            void loadCommitDetail(rootPath, targetHash, opts.focusFile, {
              skipDiff: isCompactRef.current,
            });
          }
        } else {
          const curHash = selectedHashRef.current;
          if (curHash) {
            const matched = nextCommits.find((c) => c.hash === curHash);
            if (matched) {
              setCommitDetail((prev) => {
                if (!prev || prev.commit.hash !== curHash) return prev;
                if (
                  prev.commit.relDate === matched.relDate &&
                  areRefListsEqual(prev.commit.refs, matched.refs)
                ) {
                  return prev;
                }
                return {
                  ...prev,
                  commit: { ...prev.commit, relDate: matched.relDate, refs: matched.refs },
                };
              });
            }
          } else if (nextCommits[0] && !isCompactRef.current && subTabRef.current === 'history') {
            void loadCommitDetail(rootPath, nextCommits[0].hash);
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (opts?.initial) setLoadError(msg);
        else if (!opts?.silent) onToast(msg);
      } finally {
        refreshingRef.current = false;
        if (opts?.initial) setLoading(false);
        if (!opts?.silent) setRefreshing(false);
      }
    },
    [callServerTool, loadCommitDetail, navigationTarget, onDirtyCountChange, onToast, reconcileWorkingSelection],
  );

  // Initial load on workspace change
  useEffect(() => {
    if (!activeRoot) return;
    setBundleReadyRoot('');
    setRefFilter('');
    setSearchQuery('');
    setFileFilter('');
    setSelectedHash(null);
    setCommitDetail(null);
    setCommitDiff(null);
    void loadGitBundle(activeRoot, {
      initial: true,
      ref: '',
      search: '',
      filePath: '',
      focusCommit: navigationTarget?.commitHash,
      focusFile: navigationTarget?.filePath,
    });
  }, [activeRoot]);

  // Apply explicit navigation requests from Steps -> Git (waits until initial bundle is loaded)
  useEffect(() => {
    if (!navigationTarget || navigationTarget.nonce === appliedNavNonceRef.current) return;
    if (!activeRoot || isGitRepo === false || bundleReadyRoot !== activeRoot) return;
    appliedNavNonceRef.current = navigationTarget.nonce;

    const applyNav = async () => {
      if (navigationTarget.subTab === 'changes') {
        setSubTab('changes');
        if (status) {
          reconcileWorkingSelection(activeRoot, status, {
            focusFile: navigationTarget.filePath,
          });
        }
        return;
      }

      setSubTab('history');

      // Jump to specific commit hash (keeps full branch graph intact whenever commit is in history)
      if (navigationTarget.commitHash) {
        const targetSha = navigationTarget.commitHash.trim();
        const detail = await loadCommitDetail(
          activeRoot,
          targetSha,
          navigationTarget.filePath || null,
          { skipDiff: isCompactRef.current },
        );
        const resolvedFull = detail?.commit.hash || targetSha;
        const inCurrent = commitsRef.current.some(
          (c) =>
            c.hash === resolvedFull ||
            c.shortHash === targetSha ||
            c.hash.startsWith(targetSha),
        );
        if (!inCurrent) {
          // Try loading a larger all-branches window (or target branch) before falling back to SHA filter
          const nextRef = navigationTarget.branchName || '';
          const hist = await callServerTool<{ commits: CommitSummary[]; hasMore: boolean }>(
            'steps_git_history',
            {
              rootPath: activeRoot,
              ref: nextRef || undefined,
              allBranches: !nextRef,
              limit: 200,
              skip: 0,
            },
          ).catch(() => null);
          const foundInExtended = hist?.commits?.some(
            (c) => c.hash === resolvedFull || c.hash.startsWith(targetSha),
          );
          if (hist && foundInExtended) {
            setRefFilter(nextRef);
            setSearchQuery('');
            setFileFilter('');
            commitsRef.current = hist.commits;
            setCommits(hist.commits);
            setHasMoreCommits(hist.hasMore);
          } else if (nextRef && hist && hist.commits.length > 0) {
            setRefFilter(nextRef);
            setSearchQuery('');
            setFileFilter('');
            commitsRef.current = hist.commits;
            setCommits(hist.commits);
            setHasMoreCommits(hist.hasMore);
          }
        }
        setJumpHighlightNonce((n) => n + 1);
        return;
      }

      // Jump to a specific branch (e.g. goal/5.5)
      if (navigationTarget.branchName) {
        const br = navigationTarget.branchName;
        const branchCommit = commitsRef.current.find((c) =>
          c.refs.some((r) => r.type === 'branch' && r.label === br),
        );
        if (branchCommit) {
          await loadCommitDetail(activeRoot, branchCommit.hash, null, {
            skipDiff: isCompactRef.current,
          });
          setJumpHighlightNonce((n) => n + 1);
        } else {
          setRefFilter(br);
          setSearchQuery('');
          setFileFilter('');
          setLoadingHistory(true);
          try {
            const hist = await callServerTool<{ commits: CommitSummary[]; hasMore: boolean }>(
              'steps_git_history',
              {
                rootPath: activeRoot,
                ref: br,
                allBranches: false,
                limit: 60,
                skip: 0,
              },
            );
            commitsRef.current = hist.commits;
            setCommits(hist.commits);
            setHasMoreCommits(hist.hasMore);
            if (hist.commits[0]) {
              await loadCommitDetail(activeRoot, hist.commits[0].hash, null, {
                skipDiff: isCompactRef.current,
              });
              setJumpHighlightNonce((n) => n + 1);
            }
          } finally {
            setLoadingHistory(false);
          }
        }
      }
    };

    void applyNav();
  }, [activeRoot, bundleReadyRoot, callServerTool, isGitRepo, loadCommitDetail, navigationTarget, reconcileWorkingSelection, status]);

  // Lazily hydrate diff when switching from compact -> workbench or changing subTab
  useEffect(() => {
    if (isCompactMode || !activeRoot || !isGitRepo) return;
    if (subTab === 'changes' && selectedWorking && !workingDiff && !workingDiffLoading) {
      void loadWorkingDiff(activeRoot, selectedWorking);
    }
    if (subTab === 'history') {
      const target = selectedHash || commits[0]?.hash || null;
      if (target && (!commitDetail || commitDetail.commit.hash !== target) && !detailLoading) {
        void loadCommitDetail(activeRoot, target);
      } else if (target && selectedCommitFile && !commitDiff && !commitDiffLoading) {
        void loadCommitFileDiff(activeRoot, target, selectedCommitFile);
      }
    }
  }, [
    activeRoot,
    commitDetail,
    commitDiff,
    commitDiffLoading,
    commits,
    detailLoading,
    isCompactMode,
    isGitRepo,
    loadCommitDetail,
    loadCommitFileDiff,
    loadWorkingDiff,
    selectedCommitFile,
    selectedHash,
    selectedWorking,
    subTab,
    workingDiff,
    workingDiffLoading,
  ]);

  // Live polling for working-tree, commits, and background auto-commit jobs
  useEffect(() => {
    if (!activeRoot || isGitRepo === false) return;
    let alive = true;
    let inFlight = false;
    let timer: number | null = null;

    const tick = async () => {
      if (!alive || inFlight) return;
      if (
        document.visibilityState === 'visible' &&
        !refreshingRef.current &&
        !actionBusyRef.current &&
        !pushingRef.current &&
        !mergeChainOpenRef.current
      ) {
        inFlight = true;
        try {
          const watchFile =
            !isCompactRef.current && subTabRef.current === 'changes' && selectedWorkingRef.current
              ? selectedWorkingRef.current.path
              : '';
          const poll = await callServerTool<{
            isGitRepo: boolean;
            repoState: RepoStateInfo | null;
            autoCommitJob: AutoCommitJobInfo | null;
          }>('steps_git_poll', {
            rootPath: activeRoot,
            ...(watchFile ? { watchFilePath: watchFile } : {}),
          });

          if (!alive || rootRef.current !== activeRoot) return;

          if (poll.autoCommitJob) {
            const prevStatus = prevAutoCommitStatusRef.current;
            prevAutoCommitStatusRef.current = poll.autoCommitJob.status;
            setAutoCommitJob(poll.autoCommitJob);
            if (prevStatus === 'running' && poll.autoCommitJob.status !== 'running') {
              if (poll.autoCommitJob.status === 'succeeded') {
                onToast(poll.autoCommitJob.phase || 'AI 自动提交已完成');
              } else if (poll.autoCommitJob.status === 'failed') {
                onToast(poll.autoCommitJob.error || 'AI 自动提交失败');
              }
              await loadGitBundle(activeRoot, { silent: true });
              onGitMutated();
            }
          }

          const nextState = poll.repoState;
          const prevState = lastRepoStateRef.current;
          if (nextState) {
            if (typeof nextState.dirtyCount === 'number') {
              onDirtyCountChange(nextState.dirtyCount);
            }
            if (!prevState) {
              lastRepoStateRef.current = nextState;
            } else if (nextState.repoSignature !== prevState.repoSignature) {
              const historyChanged = nextState.historyToken !== prevState.historyToken;
              const workingChanged = nextState.workingToken !== prevState.workingToken;
              if (historyChanged) {
                await loadGitBundle(activeRoot, { silent: true });
                onGitMutated();
              } else if (workingChanged) {
                const res = await callServerTool<{
                  status: WorkingStatus;
                  repoState?: RepoStateInfo | null;
                }>('steps_git_working_status', {
                  rootPath: activeRoot,
                  includeOverview: false,
                  ...(watchFile ? { watchFilePath: watchFile } : {}),
                });
                if (res.repoState) lastRepoStateRef.current = res.repoState;
                else lastRepoStateRef.current = nextState;
                setStatus(res.status);
                onDirtyCountChange(res.status.counts.total);
                reconcileWorkingSelection(activeRoot, res.status, { silent: true });
              }
            }
          }
        } catch {
          // Non-fatal
        } finally {
          inFlight = false;
        }
      }
      if (alive) {
        timer = window.setTimeout(tick, 1500);
      }
    };

    timer = window.setTimeout(tick, 1500);
    return () => {
      alive = false;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [
    activeRoot,
    callServerTool,
    isGitRepo,
    loadGitBundle,
    onDirtyCountChange,
    onGitMutated,
    onToast,
    reconcileWorkingSelection,
  ]);

  const syncAfterStatusChange = useCallback(
    (newStatus: WorkingStatus, repoState?: RepoStateInfo | null) => {
      if (repoState) lastRepoStateRef.current = repoState;
      setStatus(newStatus);
      onDirtyCountChange(newStatus.counts.total);
      reconcileWorkingSelection(rootRef.current, newStatus, { silent: false });
    },
    [onDirtyCountChange, reconcileWorkingSelection],
  );

  // Working-tree actions
  const handleStage = useCallback(
    async (paths: string[], all = false) => {
      setActionBusy(true);
      try {
        const res = await callServerTool<{ status: WorkingStatus; repoState?: RepoStateInfo | null }>(
          'steps_git_stage',
          { rootPath: rootRef.current, paths, all },
        );
        syncAfterStatusChange(res.status, res.repoState);
        onToast(all ? '已暂存全部更改' : `已暂存 ${paths.length} 个文件`);
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err));
      } finally {
        setActionBusy(false);
      }
    },
    [callServerTool, onToast, syncAfterStatusChange],
  );

  const handleUnstage = useCallback(
    async (paths: string[], all = false) => {
      setActionBusy(true);
      try {
        const res = await callServerTool<{ status: WorkingStatus; repoState?: RepoStateInfo | null }>(
          'steps_git_unstage',
          { rootPath: rootRef.current, paths, all },
        );
        syncAfterStatusChange(res.status, res.repoState);
        onToast(all ? '已取消全部暂存' : `已取消暂存 ${paths.length} 个文件`);
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err));
      } finally {
        setActionBusy(false);
      }
    },
    [callServerTool, onToast, syncAfterStatusChange],
  );

  const handleDiscard = useCallback(
    async (paths: string[], untracked: boolean) => {
      setActionBusy(true);
      try {
        const res = await callServerTool<{ status: WorkingStatus; repoState?: RepoStateInfo | null }>(
          'steps_git_discard',
          { rootPath: rootRef.current, paths, untracked },
        );
        syncAfterStatusChange(res.status, res.repoState);
        onToast(untracked ? '已删除未跟踪文件' : '已还原本地修改');
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err));
      } finally {
        setActionBusy(false);
      }
    },
    [callServerTool, onToast, syncAfterStatusChange],
  );

  const handleCommit = useCallback(
    async (message: string, amend: boolean) => {
      setActionBusy(true);
      try {
        const res = await callServerTool<{
          overview: RepoOverview;
          status: WorkingStatus;
          history: { commits: CommitSummary[]; hasMore: boolean };
          repoState?: RepoStateInfo | null;
        }>('steps_git_commit', { rootPath: rootRef.current, message, amend });
        setOverview(res.overview);
        syncAfterStatusChange(res.status, res.repoState);
        setCommits(res.history.commits);
        setHasMoreCommits(res.history.hasMore);
        if (res.history.commits[0] && !isCompactRef.current) {
          void loadCommitDetail(rootRef.current, res.history.commits[0].hash);
        }
        onGitMutated();
        onToast(amend ? '已修订上次提交' : '提交成功');
      } finally {
        setActionBusy(false);
      }
    },
    [callServerTool, loadCommitDetail, onGitMutated, onToast, syncAfterStatusChange],
  );

  const handleCheckoutBranch = useCallback(
    async (branchName: string) => {
      setActionBusy(true);
      try {
        const res = await callServerTool<{
          overview: RepoOverview;
          status: WorkingStatus;
          history: { commits: CommitSummary[]; hasMore: boolean };
          repoState?: RepoStateInfo | null;
        }>('steps_git_checkout', { rootPath: rootRef.current, branch: branchName });
        setOverview(res.overview);
        syncAfterStatusChange(res.status, res.repoState);
        setCommits(res.history.commits);
        setHasMoreCommits(res.history.hasMore);
        if (res.history.commits[0] && !isCompactRef.current) {
          void loadCommitDetail(rootRef.current, res.history.commits[0].hash);
        }
        onGitMutated();
        onToast(`已切换到分支 ${branchName}`);
      } finally {
        setActionBusy(false);
      }
    },
    [callServerTool, loadCommitDetail, onGitMutated, onToast, syncAfterStatusChange],
  );

  const handleStashAction = useCallback(
    async (
      action: 'push' | 'pop' | 'apply' | 'drop',
      opts?: { ref?: string; message?: string; includeUntracked?: boolean },
    ) => {
      setActionBusy(true);
      try {
        const res = await callServerTool<{
          overview: RepoOverview;
          status: WorkingStatus;
          repoState?: RepoStateInfo | null;
        }>('steps_git_stash', { rootPath: rootRef.current, action, ...opts });
        setOverview(res.overview);
        syncAfterStatusChange(res.status, res.repoState);
        const labels = {
          push: '已保存到 Stash',
          pop: '已弹出 Stash',
          apply: '已应用 Stash',
          drop: '已删除 Stash',
        };
        onToast(labels[action]);
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err));
      } finally {
        setActionBusy(false);
      }
    },
    [callServerTool, onToast, syncAfterStatusChange],
  );

  const handleApplyHistoryFilters = useCallback(
    async (next: { ref?: string; search?: string; filePath?: string }) => {
      const nextRef = next.ref ?? '';
      const nextSearch = next.search ?? '';
      const nextFile = next.filePath ?? '';
      setRefFilter(nextRef);
      setSearchQuery(nextSearch);
      setFileFilter(nextFile);
      setLoadingHistory(true);
      try {
        const hist = await callServerTool<{ commits: CommitSummary[]; hasMore: boolean }>(
          'steps_git_history',
          {
            rootPath: rootRef.current,
            ref: nextRef || undefined,
            allBranches: !nextRef,
            search: nextSearch || undefined,
            filePath: nextFile || undefined,
            limit: 60,
            skip: 0,
          },
        );
        setCommits(hist.commits);
        setHasMoreCommits(hist.hasMore);
        if (hist.commits[0] && !isCompactRef.current) {
          void loadCommitDetail(rootRef.current, hist.commits[0].hash, nextFile || null);
        } else if (!isCompactRef.current) {
          setSelectedHash(null);
          setCommitDetail(null);
          setCommitDiff(null);
        }
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err));
      } finally {
        setLoadingHistory(false);
      }
    },
    [callServerTool, loadCommitDetail, onToast],
  );

  const handleLoadMoreCommits = useCallback(async () => {
    if (loadingHistory) return;
    setLoadingHistory(true);
    try {
      const hist = await callServerTool<{ commits: CommitSummary[]; hasMore: boolean }>(
        'steps_git_history',
        {
          rootPath: rootRef.current,
          ref: refFilter || undefined,
          allBranches: !refFilter,
          search: searchQuery || undefined,
          filePath: fileFilter || undefined,
          limit: 60,
          skip: commits.length,
        },
      );
      setCommits((prev) => {
        const seen = new Set(prev.map((c) => c.hash));
        return [...prev, ...hist.commits.filter((c) => !seen.has(c.hash))];
      });
      setHasMoreCommits(hist.hasMore);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingHistory(false);
    }
  }, [callServerTool, commits.length, fileFilter, loadingHistory, onToast, refFilter, searchQuery]);

  const handleViewFileHistory = useCallback(
    (filePath: string) => {
      setSubTab('history');
      void handleApplyHistoryFilters({ ref: refFilter, search: '', filePath });
    },
    [handleApplyHistoryFilters, refFilter],
  );

  // Prefs
  const handleChangeDiffMode = useCallback(
    (mode: 'unified' | 'split') => {
      setDiffMode(mode);
      onSaveGitPrefs({ gitDiffMode: mode });
    },
    [onSaveGitPrefs],
  );

  const handleToggleIgnoreWhitespace = useCallback(() => {
    const next = !ignoreWhitespace;
    setIgnoreWhitespace(next);
    ignoreWhitespaceRef.current = next;
    onSaveGitPrefs({ gitIgnoreWhitespace: next });
    if (selectedWorking) {
      void loadWorkingDiff(rootRef.current, selectedWorking, { ignoreWhitespace: next });
    }
    if (selectedHash && selectedCommitFile) {
      void loadCommitFileDiff(rootRef.current, selectedHash, selectedCommitFile, {
        ignoreWhitespace: next,
      });
    }
  }, [
    ignoreWhitespace,
    loadCommitFileDiff,
    loadWorkingDiff,
    onSaveGitPrefs,
    selectedCommitFile,
    selectedHash,
    selectedWorking,
  ]);

  const handleToggleAutoPush = useCallback(() => {
    setAutoPush((prev) => {
      const next = !prev;
      onSaveGitPrefs({ gitAutoPush: next });
      return next;
    });
  }, [onSaveGitPrefs]);

  // Push / Auto-Commit / Merge-Chain
  const handlePush = useCallback(async () => {
    if (pushing) return;
    setPushing(true);
    try {
      const res = await callServerTool<{
        pushedTo: string;
        overview: RepoOverview;
        status: WorkingStatus;
        history: { commits: CommitSummary[]; hasMore: boolean };
        repoState?: RepoStateInfo | null;
      }>('steps_git_push', { rootPath: rootRef.current });
      if (res.repoState) lastRepoStateRef.current = res.repoState;
      setOverview(res.overview);
      setStatus(res.status);
      setCommits(res.history.commits);
      setHasMoreCommits(res.history.hasMore);
      onGitMutated();
      onToast(`已推送至 ${res.pushedTo}`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '推送失败');
    } finally {
      setPushing(false);
    }
  }, [callServerTool, onGitMutated, onToast, pushing]);

  const handleAutoCommitSplit = useCallback(async () => {
    const repo = overview?.repoPath || rootRef.current;
    const branch = overview?.branch || 'HEAD';
    const uniqueCount = normalizeWorkingTreeFiles(status, 'all').length;
    const cmd = autoPush ? '/auto-commit split push' : '/auto-commit split';

    if (canSendMessage) {
      const suffix = autoPush
        ? '的全部本地变更按功能分步提交并推送到远端。'
        : '的全部本地变更按功能分步提交（不自动推送）。';
      await onSendMessage(`${cmd} 请对仓库 \`${repo}\`（当前分支 \`${branch}\`）${suffix}`);
      onToast(
        uniqueCount > 0
          ? `已发送 ${cmd}（${uniqueCount} 个文件）`
          : `已发送 ${cmd} 给 AI`,
      );
      return;
    }

    if (autoCommitAvailable) {
      try {
        const res = await callServerTool<{ job: AutoCommitJobInfo }>('steps_git_auto_commit_start', {
          rootPath: rootRef.current,
          split: true,
          push: autoPush,
        });
        prevAutoCommitStatusRef.current = res.job.status;
        setAutoCommitJob(res.job);
        onToast('已启动后台 AI 自动分步提交');
      } catch (err) {
        onToast(err instanceof Error ? err.message : '启动自动提交失败');
      }
      return;
    }

    const copied = onCopyText
      ? await onCopyText(cmd)
      : await navigator.clipboard
          ?.writeText(cmd)
          .then(() => true)
          .catch(() => false);
    if (copied) {
      onToast(`已复制 ${cmd}，可粘贴到对话框执行`);
    } else {
      onToast(`请在对话中发送 ${cmd}`);
    }
  }, [
    autoCommitAvailable,
    autoPush,
    callServerTool,
    canSendMessage,
    onCopyText,
    onSendMessage,
    onToast,
    overview?.branch,
    overview?.repoPath,
    status,
  ]);

  const handleCancelAutoCommit = useCallback(async () => {
    try {
      const res = await callServerTool<{ cancelled: boolean; job: AutoCommitJobInfo | null }>(
        'steps_git_auto_commit_cancel',
        { rootPath: rootRef.current },
      );
      if (res.job) {
        prevAutoCommitStatusRef.current = res.job.status;
        setAutoCommitJob(res.job);
      }
      onToast('已取消自动提交');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '取消失败');
    }
  }, [callServerTool, onToast]);

  const handlePreviewMergeChain = useCallback(
    async (params: {
      source?: string;
      target?: string;
      commit?: string;
      ff?: boolean;
      allowDiverged?: boolean;
    }) => {
      return callServerTool<MergeChainPreview>('steps_git_merge_chain_preview', {
        rootPath: rootRef.current,
        ...params,
      });
    },
    [callServerTool],
  );

  const handleExecuteMergeChain = useCallback(
    async (params: MergeChainExecuteParams) => {
      setActionBusy(true);
      try {
        const res = await callServerTool<MergeChainResult>('steps_git_merge_chain', {
          rootPath: rootRef.current,
          ...params,
        });
        setOverview(res.overview);
        syncAfterStatusChange(res.status, res.repoState);
        setCommits(res.history.commits);
        setHasMoreCommits(res.history.hasMore);
        setSelectedHash(res.history.commits[0]?.hash || null);
        if (res.history.commits[0] && !isCompactRef.current) {
          void loadCommitDetail(rootRef.current, res.history.commits[0].hash);
        } else {
          setCommitDetail(null);
          setSelectedCommitFile(null);
          setCommitDiff(null);
        }
        onGitMutated();

        if (res.rebaseError) {
          onToast(res.rebaseError);
        } else if (res.pushError) {
          onToast(res.pushError);
        } else {
          const extras: string[] = [];
          if (res.sourceDeleted) extras.push(`已删 ${res.source}`);
          else if (res.sourceAdvanced) extras.push('源分支已对齐端点');
          if (res.pushedTo) extras.push(`已推 ${res.pushedTo}`);
          onToast(
            `合并完成：${res.source} → ${res.target}（合入 ${res.mergedCount} 笔${extras.length ? `，${extras.join('，')}` : ''}）`,
          );
        }
      } finally {
        setActionBusy(false);
      }
    },
    [callServerTool, loadCommitDetail, onGitMutated, onToast, syncAfterStatusChange],
  );

  const handleDelegateMergeChainToAi = useCallback(
    async (params: {
      target?: string | null;
      cutoff?: MergeChainCutoff | null;
      message?: string;
      ff?: boolean;
      keepSource?: boolean;
      push?: boolean;
      deleteSource?: boolean;
    }) => {
      if (!overview) return;
      const sourceBranch = overview.branch;
      const targetBranch = (params.target || '').trim();
      const usePush =
        params.push ?? /^(?:main|master|develop)$/i.test(targetBranch);
      const titleNote = params.message ? `，合并标题用「${params.message}」` : '';
      const pushNote = usePush ? '，合并完成后推送目标分支' : '（暂不推送远端）';
      const deleteNote =
        params.deleteSource === true
          ? `，全部合入后用 git branch -d 删除源分支 \`${sourceBranch}\``
          : params.deleteSource === false
            ? `，保留源分支 \`${sourceBranch}\``
            : '；合入后安全删除临时源分支';

      const segMatch = sourceBranch.match(
        /^(?:step|goal|seg|segment)\/(\d+\.\d+)(?!\.\d)(?:[-_\/].*)?$/i,
      );
      const stepMatch = !segMatch
        ? sourceBranch.match(/^(?:step|goal)\/(\d+)(?!\.\d)(?:[-_].*)?$/i)
        : null;

      let text: string;
      if (segMatch) {
        const segId = segMatch[1];
        const flag = usePush ? ' push' : '';
        text = `/step-finish ${segId}${flag}\n\n请对仓库 \`${overview.repoPath}\` 的中步骤分支 \`${sourceBranch}\` 执行验收收官，同步段文档后以 \`git merge --no-ff\` 合并回 \`${targetBranch || `step/${segId.split('.')[0]}`}\`${titleNote}${deleteNote}${pushNote}。`;
      } else if (stepMatch) {
        const stepId = stepMatch[1];
        const flag = usePush ? '' : ' no-push';
        text = `/step-finish ${stepId}${flag}\n\n请对仓库 \`${overview.repoPath}\` 的大步骤分支 \`${sourceBranch}\` 执行整步回归验收，同步步骤/路线图收官文档后以 \`git merge --no-ff\` 合并回 \`${targetBranch || 'main'}\`${titleNote}${deleteNote}${pushNote}。`;
      } else {
        const modeText = params.ff ? '--ff-only' : '--no-ff';
        text = targetBranch
          ? params.cutoff
            ? `请对仓库 \`${overview.repoPath}\` 执行分支合并：源分支 \`${sourceBranch}\`，截止提交 \`${params.cutoff.shortHash}\`（${params.cutoff.subject}），以 \`git merge ${modeText}\` 合并到 \`${targetBranch}\`${titleNote}${pushNote}。`
            : `请对仓库 \`${overview.repoPath}\` 执行分支合并：将 \`${sourceBranch}\`（HEAD \`${overview.headHash}\`）以 \`git merge ${modeText}\` 合并到 \`${targetBranch}\`${titleNote}${deleteNote}${pushNote}。`
          : `请检查仓库 \`${overview.repoPath}\`（当前分支 \`${sourceBranch}\`，HEAD \`${overview.headHash}\`）并以 \`git merge ${modeText}\` 合并到目标分支${titleNote}${deleteNote}${pushNote}。`;
      }

      await onSendMessage(text);
    },
    [onSendMessage, overview],
  );

  // Chat context helpers
  const handleAttachDiffToChat = useCallback(
    (d: ParsedDiffData) => {
      const snippet = d.rawPatch.slice(0, 14000);
      const label = d.hash ? `${d.filePath} @ ${d.hash.slice(0, 7)}` : `Diff: ${d.filePath}`;
      const header = d.hash
        ? `Repository: ${d.repoPath}\nCommit: ${d.hash}\nFile: ${d.filePath}`
        : `Repository: ${d.repoPath}\nWorking tree (${d.staged ? 'staged' : d.untracked ? 'untracked' : 'unstaged'})\nFile: ${d.filePath}`;
      void onAttachContext(label, `${header}\n\n\`\`\`diff\n${snippet}\n\`\`\``);
    },
    [onAttachContext],
  );

  const handleAskAiReviewDiff = useCallback(
    (d: ParsedDiffData) => {
      const snippet = d.rawPatch.slice(0, 12000);
      const scope = d.hash
        ? `提交 \`${d.hash.slice(0, 7)}\` 中 \`${d.filePath}\` 的变更`
        : `本地工作区中 \`${d.filePath}\` 的变更`;
      void onSendMessage(
        `请审查仓库 \`${d.repoPath}\` 里${scope}，重点指出潜在 bug、边界条件和可改进处：\n\n\`\`\`diff\n${snippet}\n\`\`\``,
      );
    },
    [onSendMessage],
  );

  const handleAttachCommitToChat = useCallback(
    (detail: CommitDetailData) => {
      const fileLines = detail.files
        .slice(0, 40)
        .map((f) => `- [${f.status}] ${f.path} (+${f.additions}/-${f.deletions})`)
        .join('\n');
      const label = `Commit ${detail.commit.shortHash}`;
      void onAttachContext(
        label,
        [
          `Repository: ${detail.repoPath}`,
          `Commit: ${detail.commit.hash}`,
          `Author: ${detail.commit.authorName} <${detail.commit.authorEmail}> (${detail.commit.authorDate})`,
          `Subject: ${detail.commit.subject}`,
          detail.commit.body ? `\n${detail.commit.body}` : '',
          `\nChanged files (${detail.stats.filesChanged}, +${detail.stats.insertions}/-${detail.stats.deletions}):\n${fileLines}`,
        ].join('\n'),
      );
    },
    [onAttachContext],
  );

  const handleAskAiExplainCommit = useCallback(
    (detail: CommitDetailData) => {
      const fileLines = detail.files
        .slice(0, 30)
        .map((f) => `- [${f.status}] ${f.path} (+${f.additions}/-${f.deletions})`)
        .join('\n');
      void onSendMessage(
        `请简要解读仓库 \`${detail.repoPath}\` 的提交 \`${detail.commit.shortHash}\`（${detail.commit.subject}），说明这次改动的目的、影响面与注意点。\n\n改动文件 (${detail.stats.filesChanged}, +${detail.stats.insertions}/-${detail.stats.deletions}):\n${fileLines}`,
      );
    },
    [onSendMessage],
  );

  const dirtyCount = status?.counts.total || 0;
  const autoCommitRunning = autoCommitJob?.status === 'running';

  return (
    <div className={`git-wb ${isCompactMode ? 'is-compact-shell' : ''}`}>
      {/* Embedded Git Sub-Header Bar */}
      {isGitRepo && overview && (
        <div className={`git-wb-bar ${isCompactMode ? 'is-compact' : ''}`}>
          <div className="git-wb-bar-left">
            <BranchStashMenu
              overview={overview}
              stepLinkIndex={stepLinkIndex}
              compact={isCompactMode}
              onCheckoutBranch={handleCheckoutBranch}
              onStashAction={handleStashAction}
              onJumpToTask={onJumpToTask}
            />
          </div>

          <div className="git-wb-bar-right">
            {!isCompactMode && (
              <nav className="view-tabs" role="tablist" aria-label="Git 视图切换">
                <button
                  type="button"
                  role="tab"
                  aria-selected={subTab === 'history'}
                  className={`view-tab ${subTab === 'history' ? 'is-active' : ''}`}
                  onClick={() => setSubTab('history')}
                >
                  <IconCommit size={13} />
                  <span>提交历史</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={subTab === 'changes'}
                  className={`view-tab ${subTab === 'changes' ? 'is-active' : ''}`}
                  onClick={() => setSubTab('changes')}
                >
                  <IconChanges size={13} />
                  <span>本地变更</span>
                  {dirtyCount > 0 && <span className="git-tab-count mono">{dirtyCount}</span>}
                </button>
              </nav>
            )}

            {!isCompactMode && overview.hasCommits && !overview.isDetached && (
              <button
                type="button"
                className="tool-btn merge-tool-btn"
                onClick={() => setMergeChainDialog({ open: true, cutoff: null })}
                disabled={pushing || actionBusy}
                title="打开合并分支面板（保留分支结构的 --no-ff 合并）"
              >
                <IconMerge size={12} />
                <span>合并分支</span>
              </button>
            )}

            {!isCompactMode && overview.pushTarget && (
              <button
                type="button"
                className={`tool-btn wb-push-btn ${
                  overview.ahead > 0 || !overview.pushTarget.hasUpstream ? 'has-pending' : ''
                }`}
                onClick={() => void handlePush()}
                disabled={pushing || actionBusy}
                title={
                  overview.pushTarget.hasUpstream
                    ? `推送 ${overview.branch} → ${overview.pushTarget.remote}/${overview.pushTarget.remoteBranch}${overview.ahead > 0 ? `（领先 ${overview.ahead} 个提交）` : ''}`
                    : `推送并关联上游：${overview.branch} → ${overview.pushTarget.remote}/${overview.pushTarget.remoteBranch}`
                }
              >
                <IconPush size={12} />
                <span>{pushing ? '推送中...' : 'Push'}</span>
                {overview.ahead > 0 && !pushing && (
                  <span className="push-count-pill mono">↑{overview.ahead}</span>
                )}
              </button>
            )}

            <button
              type="button"
              className="icon-btn"
              onClick={() => setLayoutOverride(isCompactMode ? 'workbench' : 'compact')}
              title={
                isCompactMode
                  ? '切换到完整工作台（含逐行 Diff 与提交详情）'
                  : '切换到紧凑侧栏模式（分支流 + 文件树）'
              }
            >
              {isCompactMode ? <IconWorkbench size={13} /> : <IconSidebarCompact size={13} />}
            </button>

            <button
              type="button"
              className={`icon-btn refresh-btn ${refreshing ? 'is-spinning' : ''}`}
              disabled={refreshing}
              onClick={() => void loadGitBundle(activeRoot)}
              title="刷新 Git 状态与分支历史"
            >
              <IconRefresh size={13} />
            </button>
          </div>
        </div>
      )}

      {/* Main Git Body */}
      <div className="workbench-body">
        {loading ? (
          <div className="empty-state">
            <div className="empty-title">正在读取当前工作区 Git 仓库...</div>
          </div>
        ) : loadError ? (
          <div className="empty-state is-error">
            <div className="empty-title">加载 Git 仓库失败</div>
            <div className="empty-sub mono">{loadError}</div>
          </div>
        ) : !isGitRepo ? (
          <div className="empty-state">
            <div className="empty-title">当前工作区未初始化 Git 仓库</div>
            <div className="empty-sub mono">{activeRoot}</div>
            <button
              type="button"
              className="btn"
              onClick={() => void loadGitBundle(activeRoot, { initial: true })}
            >
              重新检测
            </button>
          </div>
        ) : isCompactMode ? (
          <CompactSidebarView
            overview={overview}
            status={status}
            commits={commits}
            hasMore={hasMoreCommits}
            loadingHistory={loadingHistory}
            refFilter={refFilter}
            searchQuery={searchQuery}
            selectedHash={selectedHash}
            commitDetail={commitDetail}
            detailLoading={detailLoading}
            canOpenFile={canOpenFile}
            canSendMessage={canSendMessage}
            autoCommitAvailable={autoCommitAvailable}
            autoCommitJob={autoCommitJob}
            autoCommitRunning={autoCommitRunning}
            autoPush={autoPush}
            pushing={pushing}
            busy={actionBusy}
            stepLinkIndex={stepLinkIndex}
            jumpHighlightNonce={jumpHighlightNonce}
            onJumpToTask={onJumpToTask}
            onApplyFilters={handleApplyHistoryFilters}
            onLoadMore={handleLoadMoreCommits}
            onSelectCommit={(hash) =>
              void loadCommitDetail(activeRoot, hash, null, { skipDiff: true })
            }
            onOpenInAgy={onOpenNativeFileUri}
            onStageFile={(fp) => void handleStage([fp])}
            onUnstageFile={(fp) => void handleUnstage([fp])}
            onToggleAutoPush={handleToggleAutoPush}
            onPush={handlePush}
            onAutoCommitSplit={handleAutoCommitSplit}
            onCancelAutoCommit={handleCancelAutoCommit}
            onOpenMergeChain={(cutoff) =>
              setMergeChainDialog({ open: true, cutoff: cutoff || null })
            }
          />
        ) : subTab === 'changes' ? (
          <ChangesView
            status={status}
            selected={selectedWorking}
            diff={workingDiff}
            diffLoading={workingDiffLoading}
            diffError={workingDiffError}
            diffMode={diffMode}
            ignoreWhitespace={ignoreWhitespace}
            canAttachContext={canAttachContext}
            canSendMessage={canSendMessage}
            canOpenFile={canOpenFile}
            autoCommitAvailable={autoCommitAvailable}
            autoCommitRunning={autoCommitRunning}
            autoPush={autoPush}
            busy={actionBusy}
            activeBranchLink={activeBranchLink}
            activeSegmentDetail={activeSegmentDetail}
            onJumpToTask={onJumpToTask}
            onSelectFile={(f) => {
              const sel: SelectedWorkingFile = {
                path: f.path,
                section: f.section,
                origPath: f.origPath,
              };
              setSelectedWorking(sel);
              void loadWorkingDiff(activeRoot, sel);
            }}
            onStage={handleStage}
            onUnstage={handleUnstage}
            onDiscard={handleDiscard}
            onCommit={handleCommit}
            onToggleAutoPush={handleToggleAutoPush}
            onAutoCommitSplit={handleAutoCommitSplit}
            onChangeDiffMode={handleChangeDiffMode}
            onToggleIgnoreWhitespace={handleToggleIgnoreWhitespace}
            onLoadFullDiff={() => {
              if (selectedWorking) {
                void loadWorkingDiff(activeRoot, selectedWorking, { maxBytes: 4 * 1024 * 1024 });
              }
            }}
            onOpenInAgy={onOpenNativeFileUri}
            onAttachToChat={handleAttachDiffToChat}
            onAskAiReview={handleAskAiReviewDiff}
            onViewFileHistory={handleViewFileHistory}
            onSwitchToHistory={() => setSubTab('history')}
          />
        ) : (
          <HistoryView
            overview={overview}
            commits={commits}
            hasMore={hasMoreCommits}
            loadingHistory={loadingHistory}
            refFilter={refFilter}
            searchQuery={searchQuery}
            fileFilter={fileFilter}
            selectedHash={selectedHash}
            commitDetail={commitDetail}
            detailLoading={detailLoading}
            selectedFile={selectedCommitFile}
            diff={commitDiff}
            diffLoading={commitDiffLoading}
            diffError={commitDiffError}
            diffMode={diffMode}
            ignoreWhitespace={ignoreWhitespace}
            canAttachContext={canAttachContext}
            canSendMessage={canSendMessage}
            canOpenFile={canOpenFile}
            stepLinkIndex={stepLinkIndex}
            jumpHighlightNonce={jumpHighlightNonce}
            onJumpToTask={onJumpToTask}
            onApplyFilters={handleApplyHistoryFilters}
            onLoadMore={handleLoadMoreCommits}
            onSelectCommit={(hash) => void loadCommitDetail(activeRoot, hash)}
            onSelectCommitFile={(f) => {
              setSelectedCommitFile(f);
              if (selectedHash) {
                void loadCommitFileDiff(activeRoot, selectedHash, f);
              }
            }}
            onChangeDiffMode={handleChangeDiffMode}
            onToggleIgnoreWhitespace={handleToggleIgnoreWhitespace}
            onLoadFullDiff={() => {
              if (selectedHash && selectedCommitFile) {
                void loadCommitFileDiff(activeRoot, selectedHash, selectedCommitFile, {
                  maxBytes: 4 * 1024 * 1024,
                });
              }
            }}
            onOpenInAgy={onOpenNativeFileUri}
            onAttachDiffToChat={handleAttachDiffToChat}
            onAskAiReviewDiff={handleAskAiReviewDiff}
            onAttachCommitToChat={handleAttachCommitToChat}
            onAskAiExplainCommit={handleAskAiExplainCommit}
            onOpenMergeChain={(cutoff) =>
              setMergeChainDialog({ open: true, cutoff: cutoff || null })
            }
          />
        )}
      </div>

      {/* Merge Chain Dialog */}
      <MergeChainDialog
        open={mergeChainDialog.open}
        overview={overview}
        initialCutoff={mergeChainDialog.cutoff}
        canSendMessage={canSendMessage}
        onClose={() => setMergeChainDialog({ open: false, cutoff: null })}
        onPreview={handlePreviewMergeChain}
        onExecute={handleExecuteMergeChain}
        onDelegateAi={handleDelegateMergeChainToAi}
      />
    </div>
  );
};
