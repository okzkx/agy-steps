import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildFileTree,
  collectAllDirIds,
  normalizeCommitFiles,
  normalizeWorkingTreeFiles,
  summarizeFiles,
  type FileTreeFileItem,
} from './fileTree';
import { buildCommitGraph, WORKING_TREE_HASH } from './graph';
import type {
  AutoCommitJobInfo,
  CommitDetailData,
  CommitSummary,
  RepoOverview,
  WorkingStatus,
} from './gitTypes';
import { resolveCommitStepLink, type StepLinkIndex } from './stepLinks';
import {
  COMPACT_GRAPH_GEO,
  CommitGraphSvg,
  computeGraphWidth,
  RefPillList,
  StepLinkPill,
} from './CommitGraphRow';
import { FileChangesTree } from './FileChangesTree';
import type { MergeChainCutoff } from './MergeChainDialog';
import {
  IconCollapseAll,
  IconExpandAll,
  IconMerge,
  IconPush,
  IconSearch,
  IconSparkle,
  IconStepLink,
  IconX,
} from './GitIcons';

interface CompactSidebarViewProps {
  overview: RepoOverview | null;
  status: WorkingStatus | null;
  commits: CommitSummary[];
  hasMore: boolean;
  loadingHistory: boolean;
  refFilter: string;
  searchQuery: string;
  selectedHash: string | null;
  commitDetail: CommitDetailData | null;
  detailLoading: boolean;
  canOpenFile: boolean;
  canSendMessage: boolean;
  autoCommitAvailable: boolean;
  autoCommitJob: AutoCommitJobInfo | null;
  autoCommitRunning: boolean;
  autoPush: boolean;
  pushing: boolean;
  busy: boolean;
  stepLinkIndex: StepLinkIndex;
  jumpHighlightNonce?: number;
  onJumpToTask: (stepId: number, segmentId?: string, taskId?: string) => void;
  onApplyFilters: (next: { ref?: string; search?: string; filePath?: string }) => void;
  onLoadMore: () => void;
  onSelectCommit: (hash: string) => void;
  onOpenInAgy: (fileUri: string) => void;
  onStageFile: (path: string) => void;
  onUnstageFile: (path: string) => void;
  onToggleAutoPush: () => void;
  onPush: () => Promise<void>;
  onAutoCommitSplit: () => Promise<void>;
  onCancelAutoCommit: () => Promise<void>;
  onOpenMergeChain: (cutoff?: MergeChainCutoff | null) => void;
}

export const CompactSidebarView: React.FC<CompactSidebarViewProps> = ({
  overview,
  status,
  commits,
  hasMore,
  loadingHistory,
  refFilter,
  searchQuery,
  selectedHash,
  commitDetail,
  detailLoading,
  canOpenFile,
  canSendMessage,
  autoCommitAvailable,
  autoCommitJob,
  autoCommitRunning,
  autoPush,
  pushing,
  busy,
  stepLinkIndex,
  jumpHighlightNonce = 0,
  onJumpToTask,
  onApplyFilters,
  onLoadMore,
  onSelectCommit,
  onOpenInAgy,
  onStageFile,
  onUnstageFile,
  onToggleAutoPush,
  onPush,
  onAutoCommitSplit,
  onCancelAutoCommit,
  onOpenMergeChain,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const selectedRowRef = useRef<HTMLDivElement>(null);
  const [splitPct, setSplitPct] = useState(55);
  const [dragging, setDragging] = useState(false);

  const [searchOpen, setSearchOpen] = useState(Boolean(searchQuery));
  const [searchDraft, setSearchDraft] = useState(searchQuery);

  const [treeSource, setTreeSource] = useState<'working' | 'commit'>(
    selectedHash ? 'commit' : 'working',
  );
  const [workingFilter, setWorkingFilter] = useState<'all' | 'staged' | 'unstaged'>('all');
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(() => new Set());
  const [sendingAutoCommit, setSendingAutoCommit] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);

  // When jumped to a specific commit from Steps, switch tree pane to commit and scroll into view
  useEffect(() => {
    if (selectedHash && jumpHighlightNonce > 0) {
      setTreeSource('commit');
      const timer = window.setTimeout(() => {
        selectedRowRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 60);
      return () => window.clearTimeout(timer);
    }
  }, [selectedHash, jumpHighlightNonce]);

  useEffect(() => {
    if (!autoCommitRunning || !autoCommitJob?.startedAt) {
      setElapsedSec(0);
      return;
    }
    const update = () => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - autoCommitJob.startedAt) / 1000)));
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [autoCommitRunning, autoCommitJob?.startedAt]);

  const handleAutoCommitClick = async () => {
    if (sendingAutoCommit || autoCommitRunning || workingSummary.totalFiles === 0) return;
    setSendingAutoCommit(true);
    try {
      await onAutoCommitSplit();
    } finally {
      window.setTimeout(() => setSendingAutoCommit(false), 1200);
    }
  };

  useEffect(() => {
    setSearchDraft(searchQuery);
  }, [searchQuery]);

  const repoKey = overview?.repoPath || '';
  useEffect(() => {
    if (!selectedHash) setTreeSource('working');
    setWorkingFilter('all');
    setSelectedFilePath(null);
    setCollapsedDirs(new Set());
  }, [repoKey]);

  const allWorkingItems = useMemo(() => normalizeWorkingTreeFiles(status, 'all'), [status]);
  const workingSummary = useMemo(() => summarizeFiles(allWorkingItems), [allWorkingItems]);

  const hasBothStagedAndUnstaged = useMemo(() => {
    if (!status) return false;
    return status.staged.length > 0 && status.unstaged.length + status.untracked.length > 0;
  }, [status]);

  useEffect(() => {
    if (!hasBothStagedAndUnstaged && workingFilter !== 'all') {
      setWorkingFilter('all');
    }
  }, [hasBothStagedAndUnstaged, workingFilter]);

  const visibleWorkingItems = useMemo(
    () =>
      workingFilter === 'all'
        ? allWorkingItems
        : normalizeWorkingTreeFiles(status, workingFilter),
    [allWorkingItems, status, workingFilter],
  );

  const commitItems = useMemo(
    () => (commitDetail ? normalizeCommitFiles(commitDetail.files) : []),
    [commitDetail],
  );

  const activeItems = treeSource === 'commit' && selectedHash ? commitItems : visibleWorkingItems;
  const activeSummary = useMemo(
    () => (treeSource === 'commit' && selectedHash ? summarizeFiles(commitItems) : workingSummary),
    [commitItems, selectedHash, treeSource, workingSummary],
  );

  const treeNodes = useMemo(() => buildFileTree(activeItems), [activeItems]);
  const allDirIds = useMemo(() => collectAllDirIds(treeNodes), [treeNodes]);
  const allDirsCollapsed =
    allDirIds.length > 0 && allDirIds.every((id) => collapsedDirs.has(id));

  const showVirtualWorkingRow =
    allWorkingItems.length > 0 && !searchQuery && (!refFilter || refFilter === 'HEAD');

  const graphRows = useMemo(
    () =>
      buildCommitGraph(commits, {
        headHash: overview?.headFullHash || overview?.headHash,
        workingTreeCount: showVirtualWorkingRow ? allWorkingItems.length : 0,
        workingTreeSummary: `工作区变更 · ${allWorkingItems.length} 个文件`,
      }),
    [
      allWorkingItems.length,
      commits,
      overview?.headFullHash,
      overview?.headHash,
      showVirtualWorkingRow,
    ],
  );

  const graphWidth = useMemo(
    () => computeGraphWidth(graphRows, COMPACT_GRAPH_GEO),
    [graphRows],
  );

  const commitLinksByHash = useMemo(() => {
    const map = new Map<string, ReturnType<typeof resolveCommitStepLink>>();
    if (stepLinkIndex.segById.size === 0 && stepLinkIndex.stepById.size === 0) return map;
    for (const c of commits) {
      const link = resolveCommitStepLink(c, stepLinkIndex);
      if (link) map.set(c.hash, link);
    }
    return map;
  }, [commits, stepLinkIndex]);

  const selectedCutoffCommit = useMemo<MergeChainCutoff | null>(() => {
    if (treeSource !== 'commit' || !selectedHash) return null;
    const row = graphRows.find((r) => !r.isWorkingTree && r.commit.hash === selectedHash);
    if (!row || !row.isHeadAncestor || row.isHead) return null;
    return {
      hash: row.commit.hash,
      shortHash: row.commit.shortHash,
      subject: row.commit.subject,
    };
  }, [graphRows, selectedHash, treeSource]);

  const defaultMergeTarget = useMemo(() => {
    if (!overview) return null;
    const others = overview.localBranches.filter((b) => b.name !== overview.branch);
    if (others.length === 0) return null;
    const segMatch = overview.branch.match(
      /^(?:step|goal|seg|segment)\/(\d+)\.\d+(?!\.\d)(?:[-_\/].*)?$/i,
    );
    if (segMatch && segMatch[1]) {
      for (const parentCand of [`step/${segMatch[1]}`, `goal/${segMatch[1]}`]) {
        const pm = others.find((b) => b.name === parentCand);
        if (pm) return pm.name;
      }
    }
    const isMainLike = overview.branch === 'main' || overview.branch === 'master';
    const order = isMainLike
      ? ['release', 'stage', 'staging', 'prod', 'production', 'develop']
      : ['main', 'master', 'develop'];
    for (const name of order) {
      const m = others.find((b) => b.name === name);
      if (m) return m.name;
    }
    return others[0]?.name || null;
  }, [overview]);

  const canMergeBranch = Boolean(overview?.hasCommits && !overview.isDetached);
  const pushTarget = overview?.pushTarget || null;
  const canDirectPush = Boolean(pushTarget && overview?.hasCommits && !overview.isDetached);
  const aheadCount = overview?.ahead || 0;
  const pushTitle = !overview?.hasCommits || overview?.isDetached
    ? '当前处于游离 HEAD 或暂无提交，无法推送'
    : !pushTarget
      ? '当前仓库未配置 Git 远端 (remote)'
      : pushTarget.hasUpstream
        ? `直接推送：${overview.branch} → ${pushTarget.remote}/${pushTarget.remoteBranch}${aheadCount > 0 ? `（领先 ${aheadCount} 个提交）` : '（当前与远端同步）'}`
        : `推送并关联上游：${overview.branch} → ${pushTarget.remote}/${pushTarget.remoteBranch}`;

  const handleSplitterPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const container = containerRef.current;
    if (!container) return;
    setDragging(true);

    const onMove = (ev: PointerEvent) => {
      const rect = container.getBoundingClientRect();
      if (rect.height <= 0) return;
      const pct = ((ev.clientY - rect.top) / rect.height) * 100;
      setSplitPct(Math.max(22, Math.min(78, pct)));
    };

    const onUp = () => {
      setDragging(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const handleToggleDir = (dirId: string) => {
    setCollapsedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirId)) next.delete(dirId);
      else next.add(dirId);
      return next;
    });
  };

  const handleToggleAllDirs = () => {
    if (allDirsCollapsed) setCollapsedDirs(new Set());
    else setCollapsedDirs(new Set(allDirIds));
  };

  const handleSelectCommitRow = (hash: string) => {
    if (hash === WORKING_TREE_HASH) {
      setTreeSource('working');
      setSelectedFilePath(null);
      return;
    }
    setTreeSource('commit');
    setSelectedFilePath(null);
    setCollapsedDirs(new Set());
    onSelectCommit(hash);
  };

  const handleSelectTreeFile = (item: FileTreeFileItem) => {
    setSelectedFilePath(item.path);
  };

  const isCurrentOnly = refFilter === 'HEAD';
  const branchCount = overview?.localBranches.length || 0;
  const activeCommitLink = selectedHash ? commitLinksByHash.get(selectedHash) || null : null;

  return (
    <div ref={containerRef} className={`compact-radar ${dragging ? 'is-dragging' : ''}`}>
      {/* Branch Stream */}
      <section className="radar-pane radar-graph-pane" style={{ height: `${splitPct}%` }}>
        <div className="radar-section-bar">
          <div className="radar-bar-left">
            <span className="radar-section-title">分支流</span>
            {branchCount > 1 && (
              <span className="radar-meta-pill mono" title={`${branchCount} 个本地分支`}>
                {branchCount}
              </span>
            )}
          </div>

          <div className="radar-bar-right">
            <div className="mini-segment" role="group" aria-label="分支范围">
              <button
                type="button"
                className={!isCurrentOnly ? 'is-active' : ''}
                onClick={() => {
                  if (refFilter !== '') {
                    onApplyFilters({ ref: '', search: searchDraft, filePath: '' });
                  }
                }}
                title="显示全部分支的分叉与合并关系"
              >
                全部
              </button>
              <button
                type="button"
                className={isCurrentOnly ? 'is-active' : ''}
                onClick={() => {
                  if (refFilter !== 'HEAD') {
                    onApplyFilters({ ref: 'HEAD', search: searchDraft, filePath: '' });
                  }
                }}
                title="仅显示当前分支历史"
              >
                当前
              </button>
            </div>

            <button
              type="button"
              className={`icon-btn radar-icon-btn ${searchOpen || searchQuery ? 'is-active' : ''}`}
              title="搜索提交信息或 Hash"
              onClick={() => {
                if (searchOpen && searchDraft) {
                  setSearchDraft('');
                  onApplyFilters({ ref: refFilter, search: '', filePath: '' });
                  setSearchOpen(false);
                } else {
                  setSearchOpen((v) => !v);
                }
              }}
            >
              <IconSearch size={12} />
            </button>
          </div>
        </div>

        {searchOpen && (
          <form
            className="radar-search-strip"
            onSubmit={(e) => {
              e.preventDefault();
              onApplyFilters({ ref: refFilter, search: searchDraft, filePath: '' });
            }}
          >
            <IconSearch size={12} className="search-icon" />
            <input
              type="text"
              className="search-input"
              value={searchDraft}
              autoFocus
              onChange={(e) => setSearchDraft(e.target.value)}
              placeholder="搜提交信息 / SHA / 段号，回车筛选..."
            />
            {(searchDraft || searchQuery) && (
              <button
                type="button"
                className="icon-btn radar-icon-btn"
                title="清除搜索"
                onClick={() => {
                  setSearchDraft('');
                  onApplyFilters({ ref: refFilter, search: '', filePath: '' });
                }}
              >
                <IconX size={11} />
              </button>
            )}
          </form>
        )}

        <div className="radar-scroll compact-graph-list">
          {loadingHistory && commits.length === 0 ? (
            <div className="radar-empty">正在读取分支历史...</div>
          ) : graphRows.length === 0 ? (
            <div className="radar-empty">
              {searchQuery ? '未找到匹配的提交' : '当前仓库暂无提交记录'}
            </div>
          ) : (
            <>
              {graphRows.map((row) => {
                const { commit } = row;
                const isSelected = row.isWorkingTree
                  ? treeSource === 'working'
                  : treeSource === 'commit' && selectedHash === commit.hash;
                const stepLink = !row.isWorkingTree
                  ? commitLinksByHash.get(commit.hash) || null
                  : null;

                const rowTooltip = row.isWorkingTree
                  ? `本地工作区：共 ${workingSummary.totalFiles} 个变更文件`
                  : `${commit.subject}\n${commit.shortHash} · ${commit.authorName} · ${commit.relDate}`;

                return (
                  <div
                    key={commit.hash}
                    ref={!row.isWorkingTree && isSelected ? selectedRowRef : undefined}
                    className={`compact-commit-row ${isSelected ? 'is-selected' : ''} ${
                      row.isWorkingTree ? 'is-worktree-row' : ''
                    } ${row.isHeadAncestor ? 'is-head-lineage' : 'is-other-branch'}`}
                    style={{ height: COMPACT_GRAPH_GEO.rowHeight }}
                    title={rowTooltip}
                    onClick={() => handleSelectCommitRow(commit.hash)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleSelectCommitRow(commit.hash);
                      }
                    }}
                  >
                    <CommitGraphSvg
                      row={row}
                      width={graphWidth}
                      geo={COMPACT_GRAPH_GEO}
                    />
                    <div className="compact-commit-body">
                      {row.isWorkingTree ? (
                        <>
                          <span className="worktree-pill mono">工作区</span>
                          <span className="compact-commit-subject is-worktree-text">
                            {workingSummary.totalFiles} 个文件变更
                          </span>
                          <span className="compact-delta-inline mono">
                            {workingSummary.added > 0 && (
                              <span className="st-add">+{workingSummary.added}</span>
                            )}
                            {workingSummary.modified > 0 && (
                              <span className="st-mod">M{workingSummary.modified}</span>
                            )}
                            {workingSummary.deleted > 0 && (
                              <span className="st-del">-{workingSummary.deleted}</span>
                            )}
                          </span>
                        </>
                      ) : (
                        <>
                          {stepLink && (
                            <StepLinkPill link={stepLink} compact onJump={onJumpToTask} />
                          )}
                          <RefPillList refs={commit.refs} maxVisible={2} compact />
                          <span className="compact-commit-subject">{commit.subject}</span>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}

              {hasMore && (
                <div className="radar-load-more">
                  <button
                    type="button"
                    className="mini-btn radar-more-btn"
                    disabled={loadingHistory}
                    onClick={onLoadMore}
                  >
                    {loadingHistory ? '加载中...' : '加载更多提交'}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </section>

      {/* Splitter */}
      <div
        className="radar-splitter"
        role="separator"
        aria-orientation="horizontal"
        aria-label="调整分支流与文件变更树高度比例"
        title="拖动调整上下高度，双击还原"
        onPointerDown={handleSplitterPointerDown}
        onDoubleClick={() => setSplitPct(55)}
      >
        <span className="radar-splitter-grip" />
      </div>

      {/* File Changes Tree */}
      <section
        className="radar-pane radar-tree-pane"
        style={{ height: `calc(${100 - splitPct}% - 6px)` }}
      >
        <div className="radar-section-bar">
          <div className="radar-bar-left">
            {selectedHash && treeSource === 'commit' ? (
              <div className="tree-source-tabs">
                <button
                  type="button"
                  className="source-chip"
                  onClick={() => {
                    setTreeSource('working');
                    setSelectedFilePath(null);
                  }}
                  title="切回查看本地工作区文件变更"
                >
                  工作区
                  <span className="source-chip-count mono">{workingSummary.totalFiles}</span>
                </button>
                <span className="source-chip is-active mono" title={commitDetail?.commit.subject}>
                  {selectedHash.slice(0, 7)}
                  <span className="source-chip-count">{commitItems.length}</span>
                </span>
              </div>
            ) : (
              <>
                <span className="radar-section-title">文件变更</span>
                <span className="radar-meta-pill mono">{workingSummary.totalFiles}</span>
                {workingSummary.stagedCount > 0 && (
                  <span className="radar-staged-pill mono" title="已暂存文件数">
                    暂存 {workingSummary.stagedCount}
                  </span>
                )}
              </>
            )}
          </div>

          <div className="radar-bar-right">
            <div className="summary-counters mono" aria-label="变更类型统计">
              {activeSummary.conflicted > 0 && (
                <span className="sum-chip is-conflict" title="冲突">
                  !{activeSummary.conflicted}
                </span>
              )}
              {activeSummary.added > 0 && (
                <span className="sum-chip is-add" title="新增 / 未跟踪">
                  +{activeSummary.added}
                </span>
              )}
              {activeSummary.modified > 0 && (
                <span className="sum-chip is-mod" title="修改">
                  M{activeSummary.modified}
                </span>
              )}
              {activeSummary.deleted > 0 && (
                <span className="sum-chip is-del" title="删除">
                  -{activeSummary.deleted}
                </span>
              )}
              {activeSummary.renamed > 0 && (
                <span className="sum-chip is-rename" title="重命名">
                  R{activeSummary.renamed}
                </span>
              )}
            </div>

            {allDirIds.length > 0 && (
              <button
                type="button"
                className="icon-btn radar-icon-btn"
                title={allDirsCollapsed ? '展开全部目录' : '折叠全部目录'}
                onClick={handleToggleAllDirs}
              >
                {allDirsCollapsed ? <IconExpandAll size={12} /> : <IconCollapseAll size={12} />}
              </button>
            )}
          </div>
        </div>

        {/* Commit context strip + quick Jump to Task */}
        {treeSource === 'commit' && selectedHash && commitDetail && (
          <div className="radar-context-strip" title={commitDetail.commit.subject}>
            <span className="context-subject">{commitDetail.commit.subject}</span>
            {(commitDetail.stepLink || activeCommitLink) && (
              <button
                type="button"
                className="radar-task-jump-chip mono"
                onClick={() => {
                  const sl = commitDetail.stepLink;
                  if (sl) {
                    onJumpToTask(sl.stepId, sl.segmentId || undefined, sl.tasks[0]?.id);
                  } else if (activeCommitLink) {
                    onJumpToTask(
                      activeCommitLink.stepId,
                      activeCommitLink.segmentId || undefined,
                      activeCommitLink.taskIds[0],
                    );
                  }
                }}
                title="跳转到对应开发步骤任务单"
              >
                <IconStepLink size={10} />
                <span>任务单</span>
              </button>
            )}
            <span className="context-meta mono">
              {commitDetail.commit.relDate}
              {(commitDetail.stats.insertions > 0 || commitDetail.stats.deletions > 0) && (
                <>
                  {' · '}
                  <span className="stat-add">+{commitDetail.stats.insertions}</span>{' '}
                  <span className="stat-del">-{commitDetail.stats.deletions}</span>
                </>
              )}
            </span>
          </div>
        )}

        {treeSource === 'working' && hasBothStagedAndUnstaged && (
          <div className="radar-filter-strip">
            <button
              type="button"
              className={`filter-pill ${workingFilter === 'all' ? 'is-active' : ''}`}
              onClick={() => setWorkingFilter('all')}
            >
              全部 <span className="mono">{allWorkingItems.length}</span>
            </button>
            <button
              type="button"
              className={`filter-pill ${workingFilter === 'staged' ? 'is-active' : ''}`}
              onClick={() => setWorkingFilter('staged')}
            >
              已暂存 <span className="mono">{status?.staged.length || 0}</span>
            </button>
            <button
              type="button"
              className={`filter-pill ${workingFilter === 'unstaged' ? 'is-active' : ''}`}
              onClick={() => setWorkingFilter('unstaged')}
            >
              未暂存{' '}
              <span className="mono">
                {(status?.unstaged.length || 0) + (status?.untracked.length || 0)}
              </span>
            </button>
          </div>
        )}

        <div className="radar-scroll radar-tree-scroll">
          {treeSource === 'commit' && detailLoading ? (
            <div className="radar-empty">正在读取提交文件...</div>
          ) : treeNodes.length === 0 ? (
            <div className="radar-empty">
              {treeSource === 'commit' ? (
                <span>本次提交无文件变更</span>
              ) : (
                <>
                  <span className="radar-empty-strong">当前工作区干净</span>
                  <span className="radar-empty-hint">
                    点击上方任意提交可查看该次提交的改动目录树
                  </span>
                </>
              )}
            </div>
          ) : (
            <FileChangesTree
              nodes={treeNodes}
              collapsedDirs={collapsedDirs}
              selectedPath={selectedFilePath}
              canOpenFile={canOpenFile}
              busy={busy}
              showWorkingActions={treeSource === 'working'}
              onToggleDir={handleToggleDir}
              onSelectFile={handleSelectTreeFile}
              onOpenFile={onOpenInAgy}
              onStageFile={onStageFile}
              onUnstageFile={onUnstageFile}
            />
          )}
        </div>

        {/* Footer */}
        {overview && (
          <div className="radar-footer">
            {autoCommitRunning && autoCommitJob && (
              <div className="auto-commit-progress-strip" role="status">
                <span className="ac-spinner" aria-hidden="true" />
                <span className="ac-progress-text" title={autoCommitJob.phase}>
                  {autoCommitJob.phase || '正在执行 AI 自动分步提交...'}
                </span>
                <span className="ac-elapsed mono">{elapsedSec}s</span>
                <button
                  type="button"
                  className="mini-btn ac-cancel-btn"
                  onClick={() => void onCancelAutoCommit()}
                  title="取消正在运行的自动提交"
                >
                  取消
                </button>
              </div>
            )}

            <div className="radar-sync-row">
              <label
                className={`push-opt-toggle ${autoPush ? 'is-checked' : ''}`}
                title="勾选后：点击「自动提交」完成后自动推送远端"
              >
                <input type="checkbox" checked={autoPush} onChange={onToggleAutoPush} />
                <span>提交后自动 Push</span>
              </label>

              <button
                type="button"
                className={`direct-push-btn ${
                  canDirectPush && (aheadCount > 0 || !pushTarget?.hasUpstream)
                    ? 'has-pending'
                    : ''
                }`}
                disabled={!canDirectPush || pushing || busy || autoCommitRunning}
                onClick={() => void onPush()}
                title={pushTitle}
              >
                <IconPush size={11} />
                <span>{pushing ? '推送中...' : 'Push'}</span>
                {aheadCount > 0 && !pushing && (
                  <span className="push-count-pill mono">↑{aheadCount}</span>
                )}
              </button>
            </div>

            <div className="radar-footer-bar">
              <button
                type="button"
                className={`auto-commit-btn ${autoCommitRunning ? 'is-running' : ''}`}
                disabled={
                  sendingAutoCommit ||
                  autoCommitRunning ||
                  busy ||
                  pushing ||
                  workingSummary.totalFiles === 0
                }
                onClick={() => void handleAutoCommitClick()}
                title={
                  autoCommitRunning
                    ? autoCommitJob?.phase || '正在执行后台自动分步提交...'
                    : workingSummary.totalFiles > 0
                      ? canSendMessage
                        ? `发送 ${autoPush ? '/auto-commit split push' : '/auto-commit split'}`
                        : autoCommitAvailable
                          ? `通过本地 agy CLI 后台执行 ${autoPush ? '/auto-commit split push' : '/auto-commit split'}`
                          : `复制 ${autoPush ? '/auto-commit split push' : '/auto-commit split'} 指令到剪贴板`
                      : '当前工作区干净，暂无待提交变更'
                }
              >
                <IconSparkle size={12} />
                <span className="footer-btn-label">
                  {autoCommitRunning
                    ? '自动提交中...'
                    : sendingAutoCommit
                      ? canSendMessage
                        ? '已发送...'
                        : '启动中...'
                      : '自动提交'}
                </span>
                {workingSummary.totalFiles > 0 && !sendingAutoCommit && !autoCommitRunning && (
                  <span className="auto-commit-count mono">{workingSummary.totalFiles}</span>
                )}
              </button>

              <button
                type="button"
                className="merge-chain-btn"
                disabled={busy || pushing || autoCommitRunning || !canMergeBranch}
                onClick={() => {
                  if (!canMergeBranch) return;
                  onOpenMergeChain(selectedCutoffCommit);
                }}
                title={
                  !canMergeBranch
                    ? '当前处于游离 HEAD 或暂无提交，无法合并分支'
                    : selectedCutoffCommit
                      ? `打开合并面板：将 ${overview.branch} 截止到 ${selectedCutoffCommit.shortHash} 合并${defaultMergeTarget ? `到 ${defaultMergeTarget}` : ''}`
                      : `打开合并面板：将 ${overview.branch} 合并${defaultMergeTarget ? `到 ${defaultMergeTarget}` : '到目标分支'}`
                }
              >
                <IconMerge size={12} />
                <span className="footer-btn-label">
                  {selectedCutoffCommit
                    ? `合并至 ${selectedCutoffCommit.shortHash}`
                    : '合并分支'}
                </span>
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
