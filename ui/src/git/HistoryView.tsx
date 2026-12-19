import React, { useEffect, useMemo, useRef, useState } from 'react';
import { buildFileTree, normalizeCommitFiles } from './fileTree';
import { buildCommitGraph } from './graph';
import type {
  CommitDetailData,
  CommitFileEntry,
  CommitStepLink,
  CommitSummary,
  ParsedDiffData,
  RepoOverview,
} from './gitTypes';
import {
  parseMergeBodyCommits,
  resolveBranchStepLink,
  resolveCommitStepLink,
  type StepLinkIndex,
} from './stepLinks';
import {
  CommitGraphSvg,
  computeGraphWidth,
  RefPillList,
  StepLinkPill,
  WORKBENCH_GRAPH_GEO,
} from './CommitGraphRow';
import { DiffViewer } from './DiffViewer';
import { FileChangesTree } from './FileChangesTree';
import type { MergeChainCutoff } from './MergeChainDialog';
import {
  IconCheck,
  IconCommit,
  IconCopy,
  IconHistory,
  IconList,
  IconMerge,
  IconPaperclip,
  IconSearch,
  IconSparkle,
  IconStepLink,
  IconTree,
  IconX,
} from './GitIcons';

interface HistoryViewProps {
  overview: RepoOverview | null;
  commits: CommitSummary[];
  hasMore: boolean;
  loadingHistory: boolean;
  refFilter: string;
  searchQuery: string;
  fileFilter: string;
  selectedHash: string | null;
  commitDetail: CommitDetailData | null;
  detailLoading: boolean;
  selectedFile: CommitFileEntry | null;
  diff: ParsedDiffData | null;
  diffLoading: boolean;
  diffError: string | null;
  diffMode: 'unified' | 'split';
  ignoreWhitespace: boolean;
  canAttachContext: boolean;
  canSendMessage: boolean;
  canOpenFile: boolean;
  stepLinkIndex: StepLinkIndex;
  jumpHighlightNonce?: number;
  onJumpToTask: (stepId: number, segmentId?: string, taskId?: string) => void;
  onApplyFilters: (next: { ref?: string; search?: string; filePath?: string }) => void;
  onLoadMore: () => void;
  onSelectCommit: (hash: string) => void;
  onSelectCommitFile: (file: CommitFileEntry) => void;
  onChangeDiffMode: (mode: 'unified' | 'split') => void;
  onToggleIgnoreWhitespace: () => void;
  onLoadFullDiff: () => void;
  onOpenInAgy: (fileUri: string) => void;
  onAttachDiffToChat: (diff: ParsedDiffData) => void;
  onAskAiReviewDiff: (diff: ParsedDiffData) => void;
  onAttachCommitToChat: (detail: CommitDetailData) => void;
  onAskAiExplainCommit: (detail: CommitDetailData) => void;
  onOpenMergeChain?: (cutoff?: MergeChainCutoff | null) => void;
}

function statusTone(status: string): string {
  const s = status[0];
  if (s === 'A') return 'st-add';
  if (s === 'D') return 'st-del';
  if (s === 'R' || s === 'C') return 'st-rename';
  return 'st-mod';
}

function splitPath(p: string) {
  const idx = p.lastIndexOf('/');
  if (idx === -1) return { dir: '', base: p };
  return { dir: p.slice(0, idx + 1), base: p.slice(idx + 1) };
}

export const HistoryView: React.FC<HistoryViewProps> = ({
  overview,
  commits,
  hasMore,
  loadingHistory,
  refFilter,
  searchQuery,
  fileFilter,
  selectedHash,
  commitDetail,
  detailLoading,
  selectedFile,
  diff,
  diffLoading,
  diffError,
  diffMode,
  ignoreWhitespace,
  canAttachContext,
  canSendMessage,
  canOpenFile,
  stepLinkIndex,
  jumpHighlightNonce = 0,
  onJumpToTask,
  onApplyFilters,
  onLoadMore,
  onSelectCommit,
  onSelectCommitFile,
  onChangeDiffMode,
  onToggleIgnoreWhitespace,
  onLoadFullDiff,
  onOpenInAgy,
  onAttachDiffToChat,
  onAskAiReviewDiff,
  onAttachCommitToChat,
  onAskAiExplainCommit,
  onOpenMergeChain,
}) => {
  const [searchDraft, setSearchDraft] = useState(searchQuery);
  const [onlyStepLinked, setOnlyStepLinked] = useState(false);
  const [mergeChildrenOpen, setMergeChildrenOpen] = useState(false);
  const [copiedHash, setCopiedHash] = useState(false);
  const [filesAsTree, setFilesAsTree] = useState(true);
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(() => new Set());
  const selectedRowRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSearchDraft(searchQuery);
  }, [searchQuery]);

  // Collapse merge children by default when commit changes so DiffViewer keeps generous vertical space
  useEffect(() => {
    setMergeChildrenOpen(false);
  }, [commitDetail?.commit.hash]);

  // Scroll jumped commit row into view smoothly
  useEffect(() => {
    if (selectedHash && jumpHighlightNonce > 0) {
      const timer = window.setTimeout(() => {
        selectedRowRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 60);
      return () => window.clearTimeout(timer);
    }
  }, [selectedHash, jumpHighlightNonce]);

  const hasStepsWorkspace = stepLinkIndex.segById.size > 0 || stepLinkIndex.stepById.size > 0;

  const commitLinksByHash = useMemo(() => {
    const map = new Map<string, ReturnType<typeof resolveCommitStepLink>>();
    if (!hasStepsWorkspace) return map;
    for (const c of commits) {
      const link = resolveCommitStepLink(c, stepLinkIndex);
      if (link) map.set(c.hash, link);
    }
    return map;
  }, [commits, hasStepsWorkspace, stepLinkIndex]);

  const visibleCommits = useMemo(() => {
    if (!onlyStepLinked || !hasStepsWorkspace) return commits;
    return commits.filter((c) => commitLinksByHash.has(c.hash));
  }, [commitLinksByHash, commits, hasStepsWorkspace, onlyStepLinked]);

  const graphRows = useMemo(
    () =>
      buildCommitGraph(visibleCommits, {
        headHash: overview?.headFullHash || overview?.headHash,
      }),
    [visibleCommits, overview?.headFullHash, overview?.headHash],
  );
  const graphWidth = useMemo(
    () => computeGraphWidth(graphRows, WORKBENCH_GRAPH_GEO),
    [graphRows],
  );

  const commitFileTreeNodes = useMemo(
    () => (commitDetail ? buildFileTree(normalizeCommitFiles(commitDetail.files)) : []),
    [commitDetail],
  );

  const commitFileByPath = useMemo(() => {
    const map = new Map<string, CommitFileEntry>();
    if (commitDetail) {
      for (const f of commitDetail.files) map.set(f.path, f);
    }
    return map;
  }, [commitDetail]);

  // Combine server-enriched stepLink with client-side fallback for instant feedback
  const activeStepLink = useMemo<CommitStepLink | null>(() => {
    if (!commitDetail) return null;
    if (commitDetail.stepLink) return commitDetail.stepLink;
    if (!hasStepsWorkspace) return null;
    const summaryLike: CommitSummary = {
      hash: commitDetail.commit.hash,
      shortHash: commitDetail.commit.shortHash,
      parents: commitDetail.commit.parents,
      authorName: commitDetail.commit.authorName,
      authorEmail: commitDetail.commit.authorEmail,
      authorTimestamp: 0,
      relDate: commitDetail.commit.relDate,
      refs: commitDetail.commit.refs,
      subject: commitDetail.commit.subject,
    };
    const resolved = resolveCommitStepLink(summaryLike, stepLinkIndex);
    if (!resolved) return null;
    const mergeBodyCommits = parseMergeBodyCommits(
      commitDetail.commit.body,
      stepLinkIndex.validSegmentIds,
    );
    return {
      kind: resolved.kind,
      stepId: resolved.stepId,
      stepTitle: resolved.stepTitle,
      stepStatus: resolved.stepStatus,
      stepStatusLabel: resolved.stepStatusLabel,
      segmentId: resolved.segmentId,
      segmentTitle: resolved.segmentTitle,
      segmentStatus: resolved.segmentStatus,
      segmentStatusLabel: resolved.segmentStatusLabel,
      branchName: resolved.branchName,
      tasks: resolved.taskIds.map((id) => ({ id, plan: '', result: '' })),
      mergeBodyCommits,
    };
  }, [commitDetail, hasStepsWorkspace, stepLinkIndex]);

  const mergeBodyItems = useMemo(() => {
    if (!commitDetail) return [];
    if (activeStepLink?.mergeBodyCommits && activeStepLink.mergeBodyCommits.length > 0) {
      return activeStepLink.mergeBodyCommits;
    }
    if (commitDetail.commit.parents.length > 1 && commitDetail.commit.body) {
      return parseMergeBodyCommits(commitDetail.commit.body, stepLinkIndex.validSegmentIds);
    }
    return [];
  }, [activeStepLink?.mergeBodyCommits, commitDetail, stepLinkIndex.validSegmentIds]);

  const handleCopySha = async (sha: string) => {
    try {
      await navigator.clipboard.writeText(sha);
      setCopiedHash(true);
      setTimeout(() => setCopiedHash(false), 1400);
    } catch {
      // Clipboard fallback ignored
    }
  };

  return (
    <div className="workbench-split history-layout">
      {/* Left pane: Filter bar + SVG Metro Commit Graph */}
      <aside className="side-list-pane history-list-pane">
        <div className="history-filters">
          <form
            className="search-box"
            onSubmit={(e) => {
              e.preventDefault();
              onApplyFilters({ ref: refFilter, search: searchDraft, filePath: fileFilter });
            }}
          >
            <IconSearch size={13} className="search-icon" />
            <input
              type="text"
              className="search-input"
              value={searchDraft}
              onChange={(e) => setSearchDraft(e.target.value)}
              placeholder="搜提交信息 / Hash / 段号..."
            />
            {searchDraft && (
              <button
                type="button"
                className="icon-btn"
                title="清除搜索"
                onClick={() => {
                  setSearchDraft('');
                  onApplyFilters({ ref: refFilter, search: '', filePath: fileFilter });
                }}
              >
                <IconX size={11} />
              </button>
            )}
          </form>

          <select
            className="ref-select mono"
            value={refFilter}
            aria-label="筛选分支"
            onChange={(e) =>
              onApplyFilters({ ref: e.target.value, search: searchDraft, filePath: fileFilter })
            }
          >
            <option value="">全部分支</option>
            <option value="HEAD">当前 HEAD</option>
            {overview && overview.localBranches.length > 0 && (
              <optgroup label="本地分支">
                {overview.localBranches.map((b) => {
                  const brLink = hasStepsWorkspace
                    ? resolveBranchStepLink(b.name, stepLinkIndex)
                    : null;
                  return (
                    <option key={`l-${b.name}`} value={b.name}>
                      {brLink
                        ? brLink.kind === 'segment'
                          ? `${b.name} (分段 ${brLink.segment.id})`
                          : `${b.name} (步骤 ${brLink.stepId})`
                        : b.name}
                    </option>
                  );
                })}
              </optgroup>
            )}
            {overview && overview.remoteBranches.length > 0 && (
              <optgroup label="远程分支">
                {overview.remoteBranches.map((b) => (
                  <option key={`r-${b.name}`} value={b.name}>
                    {b.name}
                  </option>
                ))}
              </optgroup>
            )}
            {overview && overview.tags.length > 0 && (
              <optgroup label="标签">
                {overview.tags.map((t) => (
                  <option key={`t-${t.name}`} value={t.name}>
                    {t.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>

          {hasStepsWorkspace && (
            <button
              type="button"
              className={`step-filter-toggle ${onlyStepLinked ? 'is-active' : ''}`}
              onClick={() => setOnlyStepLinked((v) => !v)}
              title="仅显示关联到开发步骤 / 分段 / 小步任务的提交"
            >
              <IconStepLink size={11} />
              <span>仅任务</span>
            </button>
          )}
        </div>

        {fileFilter && (
          <div className="active-filter-chip">
            <IconHistory size={12} />
            <span className="mono filter-file" title={fileFilter}>
              文件历史: {fileFilter}
            </span>
            <button
              type="button"
              className="icon-btn"
              title="清除文件筛选"
              onClick={() => onApplyFilters({ ref: refFilter, search: searchDraft, filePath: '' })}
            >
              <IconX size={11} />
            </button>
          </div>
        )}

        <div className="list-scroll commit-list">
          {loadingHistory && commits.length === 0 ? (
            <div className="empty-state compact">正在加载提交历史...</div>
          ) : graphRows.length === 0 ? (
            <div className="empty-state compact">
              <div className="empty-title">没有匹配的提交</div>
              <div className="empty-sub">
                {onlyStepLinked ? '当前范围暂无关联开发步骤的提交，可取消「仅任务」筛选' : '尝试清空搜索条件或切换分支'}
              </div>
              {onlyStepLinked && (
                <button type="button" className="btn" onClick={() => setOnlyStepLinked(false)}>
                  显示全部提交
                </button>
              )}
            </div>
          ) : (
            <>
              {graphRows.map((row) => {
                const { commit } = row;
                const isSelected = selectedHash === commit.hash;
                const stepLink = commitLinksByHash.get(commit.hash) || null;
                return (
                  <div
                    key={commit.hash}
                    ref={isSelected ? selectedRowRef : undefined}
                    className={`commit-row ${isSelected ? 'is-selected' : ''} ${
                      row.isHeadAncestor ? 'is-head-lineage' : 'is-other-branch'
                    }`}
                    style={{ height: WORKBENCH_GRAPH_GEO.rowHeight }}
                    onClick={() => onSelectCommit(commit.hash)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelectCommit(commit.hash);
                      }
                    }}
                  >
                    <CommitGraphSvg
                      row={row}
                      width={graphWidth}
                      geo={WORKBENCH_GRAPH_GEO}
                    />
                    <div className="commit-cell">
                      <div className="commit-top-line">
                        {stepLink && (
                          <StepLinkPill link={stepLink} onJump={onJumpToTask} />
                        )}
                        <RefPillList refs={commit.refs} maxVisible={2} />
                        <span className="commit-subject" title={commit.subject}>
                          {commit.subject}
                        </span>
                      </div>
                      <div className="commit-meta-line">
                        <span className="commit-author">{commit.authorName}</span>
                        <span className="commit-dot">·</span>
                        <span className="commit-time">{commit.relDate}</span>
                        <span className="commit-sha mono">{commit.shortHash}</span>
                      </div>
                    </div>
                  </div>
                );
              })}

              {hasMore && (
                <div className="load-more-wrap">
                  <button
                    type="button"
                    className="btn load-more-btn"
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
      </aside>

      {/* Right pane: Commit Detail Header + Linked Steps Card + Changed Files + Diff Viewer */}
      <main className="detail-pane history-detail-pane">
        {detailLoading && !commitDetail ? (
          <div className="empty-state">正在读取提交详情...</div>
        ) : !commitDetail ? (
          <div className="empty-state">
            <div className="empty-title">在左侧选择一个提交</div>
            <div className="empty-sub">查看完整提交信息、关联任务单、改动文件列表与逐行 Diff</div>
          </div>
        ) : (
          <div className="commit-inspector">
            <div className="commit-header-card">
              <div className="commit-header-top">
                <div className="commit-header-title">
                  <h2 className="commit-full-subject">{commitDetail.commit.subject}</h2>
                  {commitDetail.commit.refs.length > 0 && (
                    <div className="commit-refs-wrap">
                      <RefPillList refs={commitDetail.commit.refs} maxVisible={8} />
                    </div>
                  )}
                </div>

                <div className="commit-header-actions">
                  <button
                    type="button"
                    className="tool-btn mono"
                    onClick={() => handleCopySha(commitDetail.commit.hash)}
                    title={`复制完整 SHA: ${commitDetail.commit.hash}`}
                  >
                    {copiedHash ? <IconCheck size={12} /> : <IconCopy size={12} />}
                    {commitDetail.commit.shortHash}
                  </button>
                  {canAttachContext && (
                    <button
                      type="button"
                      className="tool-btn"
                      onClick={() => onAttachCommitToChat(commitDetail)}
                      title="将此提交摘要附带到下条对话上下文"
                    >
                      <IconPaperclip size={12} />
                      <span className="btn-label">附带提交</span>
                    </button>
                  )}
                  {onOpenMergeChain && overview?.hasCommits && !overview.isDetached && (
                    <button
                      type="button"
                      className="tool-btn merge-tool-btn"
                      onClick={() => {
                        const row = graphRows.find(
                          (r) => r.commit.hash === commitDetail.commit.hash,
                        );
                        const cutoff =
                          row && row.isHeadAncestor && !row.isHead
                            ? {
                                hash: commitDetail.commit.hash,
                                shortHash: commitDetail.commit.shortHash,
                                subject: commitDetail.commit.subject,
                              }
                            : null;
                        onOpenMergeChain(cutoff);
                      }}
                      title="打开合并分支面板合并当前分支（若选中历史祖先提交则作为截止点）"
                    >
                      <IconMerge size={12} />
                      <span className="btn-label">合并分支</span>
                    </button>
                  )}
                  {canSendMessage && (
                    <button
                      type="button"
                      className="tool-btn accent"
                      onClick={() => onAskAiExplainCommit(commitDetail)}
                      title="让 AI 解释和评估本次提交"
                    >
                      <IconSparkle size={12} />
                      <span className="btn-label">AI 解读</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Linked Steps / Segment / Tasks Card (Git -> Steps organic jump!) */}
              {activeStepLink && (
                <div className={`commit-step-link-card kind-${activeStepLink.kind}`}>
                  <div className="commit-step-link-head">
                    <span className="commit-step-link-badge">
                      {activeStepLink.kind === 'merge' || activeStepLink.kind === 'step_merge' ? (
                        <IconMerge size={11} />
                      ) : (
                        <IconStepLink size={11} />
                      )}
                      <span>
                        {activeStepLink.kind === 'step_merge'
                          ? '大步骤收官合入'
                          : activeStepLink.kind === 'step_branch'
                            ? '大步骤分支提交'
                            : activeStepLink.kind === 'step'
                              ? '大步骤关联提交'
                              : activeStepLink.kind === 'merge'
                                ? '中步骤收官合入'
                                : activeStepLink.kind === 'task'
                                  ? '小步任务提交'
                                  : activeStepLink.kind === 'branch'
                                    ? '中步骤分支提交'
                                    : '中步骤关联提交'}
                      </span>
                    </span>

                    <button
                      type="button"
                      className="commit-step-jump-link"
                      onClick={() =>
                        onJumpToTask(
                          activeStepLink.stepId,
                          activeStepLink.segmentId || undefined,
                        )
                      }
                      title={
                        activeStepLink.segmentId
                          ? `打开步骤 ${activeStepLink.stepId} · 分段 ${activeStepLink.segmentId}`
                          : `打开步骤 ${activeStepLink.stepId} · ${activeStepLink.stepTitle}`
                      }
                    >
                      <span className="mono">
                        步骤 {String(activeStepLink.stepId).padStart(2, '0')}
                      </span>
                      {activeStepLink.segmentId ? (
                        <>
                          <span className="commit-step-sep">/</span>
                          <span className="mono commit-seg-num">{activeStepLink.segmentId}</span>
                          <span className="commit-seg-title">{activeStepLink.segmentTitle}</span>
                        </>
                      ) : (
                        activeStepLink.stepTitle && (
                          <span className="commit-seg-title">{activeStepLink.stepTitle}</span>
                        )
                      )}
                    </button>

                    {(activeStepLink.segmentStatusLabel || activeStepLink.stepStatusLabel) && (
                      <span
                        className={`commit-seg-status st-${
                          activeStepLink.segmentStatus || activeStepLink.stepStatus || ''
                        }`}
                      >
                        {activeStepLink.segmentStatusLabel || activeStepLink.stepStatusLabel}
                      </span>
                    )}

                    <button
                      type="button"
                      className="commit-step-go-btn"
                      onClick={() =>
                        onJumpToTask(
                          activeStepLink.stepId,
                          activeStepLink.segmentId || undefined,
                          activeStepLink.tasks[0]?.id,
                        )
                      }
                    >
                      {activeStepLink.segmentId ? '跳转任务单 →' : '跳转步骤 →'}
                    </button>
                  </div>

                  {activeStepLink.tasks.length > 0 && (
                    <div className="commit-linked-tasks">
                      {activeStepLink.tasks.map((task) => (
                        <button
                          key={task.id}
                          type="button"
                          className="commit-task-jump-row"
                          onClick={() =>
                            onJumpToTask(
                              activeStepLink.stepId,
                              activeStepLink.segmentId || undefined,
                              task.id,
                            )
                          }
                          title={`点击定位到小步任务 ${task.id}`}
                        >
                          <span className="commit-task-id mono">{task.id}</span>
                          <span className="commit-task-plan">
                            {task.plan || `定位至任务单小步 ${task.id}`}
                          </span>
                          <span className="commit-task-arrow">定位 →</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Interactive Merged Child Commits Strip */}
              {mergeBodyItems.length > 0 && (
                <div className="merge-children-box">
                  <button
                    type="button"
                    className="merge-children-head is-toggle"
                    onClick={() => setMergeChildrenOpen((v) => !v)}
                  >
                    <IconMerge size={11} />
                    <span>本次合入子提交 ({mergeBodyItems.length})</span>
                    <span className="merge-children-caret">
                      {mergeChildrenOpen ? '收起' : '展开'}
                    </span>
                  </button>
                  {mergeChildrenOpen && (
                    <div className="merge-children-list">
                      {mergeBodyItems.map((item) => {
                        const firstTid = item.taskIds[0];
                        const segParts = firstTid ? firstTid.split('.') : [];
                        const segId =
                          segParts.length === 3
                            ? `${segParts[0]}.${segParts[1]}`
                            : item.segmentId || '';
                        const segRef = segId ? stepLinkIndex.segById.get(segId) : null;
                        return (
                          <div key={item.shortSha} className="merge-child-row">
                            <button
                              type="button"
                              className="merge-child-sha mono"
                              title={`在 Git 历史中查看子提交 ${item.shortSha}`}
                              onClick={() => onSelectCommit(item.shortSha)}
                            >
                              <IconCommit size={10} />
                              {item.shortSha.slice(0, 7)}
                            </button>
                            {segRef && firstTid ? (
                              <button
                                type="button"
                                className="step-link-pill kind-task is-compact mono"
                                title={`跳转任务单 · 小步 ${firstTid}`}
                                onClick={() => onJumpToTask(segRef.stepId, segRef.segment.id, firstTid)}
                              >
                                {firstTid}
                              </button>
                            ) : segRef ? (
                              <button
                                type="button"
                                className="step-link-pill kind-merge is-compact mono"
                                title={`跳转任务单 · 分段 ${segRef.segment.id} ${segRef.segment.title}`}
                                onClick={() => onJumpToTask(segRef.stepId, segRef.segment.id)}
                              >
                                {segRef.segment.id}
                              </button>
                            ) : null}
                            <span className="merge-child-subj" title={item.subject}>
                              {item.subject}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {commitDetail.commit.body && mergeBodyItems.length === 0 && (
                <pre className="commit-body mono">{commitDetail.commit.body}</pre>
              )}

              <div className="commit-submeta">
                <span>
                  <strong>{commitDetail.commit.authorName}</strong>{' '}
                  <span className="muted">&lt;{commitDetail.commit.authorEmail}&gt;</span>
                </span>
                <span className="muted mono">{commitDetail.commit.authorDate}</span>
                {commitDetail.commit.parents.length > 0 && (
                  <span className="parents-list">
                    <span className="muted">父提交:</span>
                    {commitDetail.commit.parents.map((p) => (
                      <button
                        key={p}
                        type="button"
                        className="parent-link mono"
                        onClick={() => onSelectCommit(p)}
                        title={`跳转到父提交 ${p}`}
                      >
                        {p.slice(0, 7)}
                      </button>
                    ))}
                  </span>
                )}
              </div>

              {/* Changed Files Strip inside this commit */}
              <div className="commit-files-strip">
                <div className="strip-summary">
                  <span>改动文件 ({commitDetail.stats.filesChanged})</span>
                  <div className="strip-summary-right">
                    <span className="mono">
                      <span className="stat-add">+{commitDetail.stats.insertions}</span>{' '}
                      <span className="stat-del">-{commitDetail.stats.deletions}</span>
                    </span>
                    <button
                      type="button"
                      className="icon-btn radar-icon-btn"
                      title={filesAsTree ? '切换为扁平列表' : '切换为目录树'}
                      onClick={() => setFilesAsTree((v) => !v)}
                    >
                      {filesAsTree ? <IconList size={12} /> : <IconTree size={12} />}
                    </button>
                  </div>
                </div>
                <div className="commit-files-list">
                  {commitDetail.files.length === 0 ? (
                    <div className="empty-sub muted">本次提交无文件变更（可能是空提交）</div>
                  ) : filesAsTree ? (
                    <FileChangesTree
                      nodes={commitFileTreeNodes}
                      collapsedDirs={collapsedDirs}
                      selectedPath={selectedFile?.path || null}
                      canOpenFile={canOpenFile}
                      onToggleDir={(dirId) => {
                        setCollapsedDirs((prev) => {
                          const next = new Set(prev);
                          if (next.has(dirId)) next.delete(dirId);
                          else next.add(dirId);
                          return next;
                        });
                      }}
                      onSelectFile={(item) => {
                        const match = commitFileByPath.get(item.path);
                        if (match) onSelectCommitFile(match);
                      }}
                      onOpenFile={onOpenInAgy}
                    />
                  ) : (
                    commitDetail.files.map((f) => {
                      const { dir, base } = splitPath(f.path);
                      const isSel = selectedFile?.path === f.path;
                      return (
                        <div
                          key={f.path}
                          className={`file-row compact ${isSel ? 'is-selected' : ''}`}
                          onClick={() => onSelectCommitFile(f)}
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              onSelectCommitFile(f);
                            }
                          }}
                        >
                          <span className={`status-glyph mono ${statusTone(f.status)}`}>
                            {f.status}
                          </span>
                          <span
                            className="file-label"
                            title={f.origPath ? `${f.origPath} → ${f.path}` : f.path}
                          >
                            <span className="file-base">{base}</span>
                            {dir && <span className="file-dir mono">{dir}</span>}
                          </span>
                          <span className="file-stats mono">
                            {f.isBinary ? (
                              <span className="muted">BIN</span>
                            ) : (
                              <>
                                {f.additions > 0 && <span className="stat-add">+{f.additions}</span>}
                                {f.deletions > 0 && <span className="stat-del">-{f.deletions}</span>}
                              </>
                            )}
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>

            <div className="commit-diff-slot">
              <DiffViewer
                diff={diff}
                loading={diffLoading}
                error={diffError}
                diffMode={diffMode}
                ignoreWhitespace={ignoreWhitespace}
                canAttachContext={canAttachContext}
                canSendMessage={canSendMessage}
                canOpenFile={canOpenFile}
                onChangeDiffMode={onChangeDiffMode}
                onToggleIgnoreWhitespace={onToggleIgnoreWhitespace}
                onLoadFullDiff={onLoadFullDiff}
                onOpenInAgy={onOpenInAgy}
                onAttachToChat={onAttachDiffToChat}
                onAskAiReview={onAskAiReviewDiff}
                onViewFileHistory={(fp) =>
                  onApplyFilters({ ref: refFilter, search: searchDraft, filePath: fp })
                }
              />
            </div>
          </div>
        )}
      </main>
    </div>
  );
};
