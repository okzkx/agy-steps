import React, { useEffect, useMemo, useState } from 'react';
import {
  buildDefaultSegmentBranch,
  buildDefaultStepBranch,
  buildStepFinishCommand,
  getRunStateLabel,
} from '../sessionPrompt';
import type { GitNavigationTarget } from '../git/gitTypes';
import type {
  GitContextPayload,
  GlobalStats,
  RoadmapMeta,
  SegmentCloseoutTarget,
  SegmentGitSummary,
  SegmentLaunchTarget,
  SegmentSessionInfo,
  SegmentStatus,
  SessionContextPayload,
  StepGitSummary,
  StepOverview,
  StepStatus,
} from '../types';
import {
  IconAttach,
  IconBook,
  IconBranch,
  IconChat,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconCommit,
  IconCopy,
  IconFile,
  IconLink,
  IconMerge,
  IconPin,
  IconPlay,
  IconPlusChat,
} from './Icons';

interface RoadmapViewProps {
  roadmap: RoadmapMeta;
  stats: GlobalStats;
  steps: StepOverview[];
  filter: 'all' | StepStatus;
  selectedStepId: number | null;
  sessionContext: SessionContextPayload | null;
  gitContext: GitContextPayload | null;
  launchingSegmentId: string | null;
  pinningConvId?: string | null;
  canMessage: boolean;
  canAttach: boolean;
  canLaunchSession: boolean;
  onFilterChange: (f: 'all' | StepStatus) => void;
  onSelectStep: (
    stepId: number,
    focusSegmentId?: string,
    initialSubTab?: 'overview' | 'docs' | 'readme',
  ) => void;
  onOpenDoc: (relPath: string, title?: string) => void;
  onAttachContext: (label: string, text: string) => void;
  onLaunchSegmentSession: (target: SegmentLaunchTarget) => void;
  onOpenSessionManager: (target: SegmentLaunchTarget) => void;
  onSendSegmentToCurrent: (target: SegmentLaunchTarget) => void;
  onFocusBoundSession: (session: SegmentSessionInfo) => void;
  onCopyStepCommand: (cmd: string, label: string) => void;
  onCloseoutSegment: (target: SegmentCloseoutTarget) => void;
  onJumpToGit?: (target: Omit<GitNavigationTarget, 'nonce'>) => void;
}

const SEG_STATUS_CLASS: Record<SegmentStatus, string> = {
  completed: 'pip-completed',
  in_progress: 'pip-in_progress',
  planned: 'pip-planned',
  partial: 'pip-partial',
  deferred: 'pip-deferred',
  promoted: 'pip-promoted',
};

type SpineEntry =
  | { kind: 'step'; step: StepOverview }
  | { kind: 'completed_group'; groupKey: string; steps: StepOverview[] };

export const RoadmapView: React.FC<RoadmapViewProps> = ({
  roadmap,
  stats,
  steps,
  filter,
  selectedStepId,
  sessionContext,
  gitContext,
  launchingSegmentId,
  pinningConvId = null,
  canMessage,
  canAttach,
  canLaunchSession,
  onFilterChange,
  onSelectStep,
  onOpenDoc,
  onAttachContext,
  onLaunchSegmentSession,
  onOpenSessionManager,
  onSendSegmentToCurrent,
  onFocusBoundSession,
  onCopyStepCommand,
  onCloseoutSegment,
  onJumpToGit,
}) => {
  const [expandedCompletedGroups, setExpandedCompletedGroups] = useState<Record<string, boolean>>(
    {},
  );

  useEffect(() => {
    setExpandedCompletedGroups({});
  }, [roadmap.project, roadmap.roadmapDoc]);

  const filteredSteps = useMemo(() => {
    if (filter === 'all') return steps;
    return steps.filter((s) => s.status === filter);
  }, [steps, filter]);

  const hasNonCompletedSteps = useMemo(
    () => filteredSteps.some((s) => s.status !== 'completed'),
    [filteredSteps],
  );

  const shouldFoldCompleted = filter === 'all' && hasNonCompletedSteps;

  const spineEntries = useMemo<SpineEntry[]>(() => {
    if (!shouldFoldCompleted) {
      return filteredSteps.map((step) => ({ kind: 'step', step }));
    }
    const entries: SpineEntry[] = [];
    let completedRun: StepOverview[] = [];

    const flushRun = () => {
      if (completedRun.length === 0) return;
      const firstId = completedRun[0].id;
      const lastId = completedRun[completedRun.length - 1].id;
      entries.push({
        kind: 'completed_group',
        groupKey: `${firstId}-${lastId}`,
        steps: completedRun,
      });
      completedRun = [];
    };

    for (const step of filteredSteps) {
      if (step.status === 'completed') {
        completedRun.push(step);
      } else {
        flushRun();
        entries.push({ kind: 'step', step });
      }
    }
    flushRun();
    return entries;
  }, [filteredSteps, shouldFoldCompleted]);

  const toggleCompletedGroup = (groupKey: string) => {
    setExpandedCompletedGroups((prev) => ({
      ...prev,
      [groupKey]: !prev[groupKey],
    }));
  };

  const donePct =
    stats.totalSegments > 0
      ? Math.round((stats.completedSegments / stats.totalSegments) * 100)
      : 0;
  const partialPct =
    stats.totalSegments > 0
      ? Math.round(((stats.inProgressSegments + stats.partialSegments) / stats.totalSegments) * 100)
      : 0;

  const focus = stats.nextFocus;
  const sessionsBySegment = sessionContext?.sessionsBySegment || {};
  const gitStepsById: Record<number, StepGitSummary> = gitContext?.stepsById || {};
  const gitSegmentsById = gitContext?.segmentsById || {};
  const focusSession: SegmentSessionInfo | null = focus
    ? sessionsBySegment[focus.segmentId] || null
    : null;
  const focusStepGit: StepGitSummary | null = focus ? gitStepsById[focus.stepId] || null : null;
  const focusGit: SegmentGitSummary | null = focus ? gitSegmentsById[focus.segmentId] || null : null;
  const focusBranch =
    focusGit?.branchName || (focus ? buildDefaultSegmentBranch(focus.segmentId) : '');
  const focusTargetBranch =
    focusGit?.mergeTarget ||
    focusStepGit?.branchName ||
    gitContext?.baseBranch ||
    'main';
  const focusTarget: SegmentLaunchTarget | null = focus
    ? {
        stepId: focus.stepId,
        stepTitle: focus.stepTitle,
        segmentId: focus.segmentId,
        segmentTitle: focus.segmentTitle,
        planDoc: focus.planDoc,
        readmePath: focus.readmeDoc,
        summary: focus.summary,
        branchName: focusGit?.branchName || undefined,
        stepBranchName: focusStepGit?.branchName || buildDefaultStepBranch(focus.stepId),
        tasks: focus.tasks,
      }
    : null;

  return (
    <div className="view-scroll">
      {/* Project Hero & Progress Rail */}
      <section className="hero-card">
        <div className="hero-top">
          <div className="hero-title-group">
            <span className="hero-eyebrow mono">{roadmap.project}</span>
            <h2 className="hero-title">{roadmap.title}</h2>
          </div>
          <div className="hero-ratio mono">
            <span className="hero-pct">{donePct}%</span>
            <span className="hero-ratio-sub">
              {stats.completedSteps}/{stats.totalSteps} 步 · {stats.completedSegments}/
              {stats.totalSegments} 段
            </span>
          </div>
        </div>

        {/* Segmented Progress Bar */}
        <div className="progress-track" aria-label="总体进度">
          <div className="progress-seg progress-done" style={{ width: `${donePct}%` }} />
          {partialPct > 0 && (
            <div className="progress-seg progress-active" style={{ width: `${partialPct}%` }} />
          )}
        </div>

        <div className="hero-legend">
          <span className="legend-item">
            <i className="dot dot-completed" />
            已完成 <b>{stats.completedSteps}</b> 步
          </span>
          <span className="legend-item">
            <i className="dot dot-in_progress" />
            进行中 <b>{stats.inProgressSteps}</b> 步
          </span>
          <span className="legend-item">
            <i className="dot dot-planned" />
            已计划 <b>{stats.plannedSteps}</b> 步
          </span>
          {roadmap.roadmapDoc && (
            <button
              type="button"
              className="legend-doc-btn"
              onClick={() => onOpenDoc(roadmap.roadmapDoc!, roadmap.title || '开发目标实现步骤')}
              title="查看总路线图原文"
            >
              <IconFile size={12} />
              路线图原文
            </button>
          )}
        </div>

        {/* Active Focus Anchor Card */}
        {focus && focusTarget && (
          <div className="focus-anchor">
            <div className="focus-anchor-head">
              <span className="focus-tag">
                <span className="pulse-dot" />
                下一步推进
              </span>
              <span className="focus-step-ref mono">
                步骤 {focus.stepId} · {focus.stepTitle}
              </span>
            </div>
            <div className="focus-main">
              <span className="focus-seg-id mono">{focus.segmentId}</span>
              <span className="focus-seg-title">{focus.segmentTitle}</span>
            </div>
            {focus.summary && <p className="focus-summary">{focus.summary}</p>}

            {/* Bound 1:1 session indicator inside focus anchor */}
            {focusSession && (
              <button
                type="button"
                className={`focus-session-strip run-${focusSession.runState} ${
                  !focusSession.isCurrentConversation && focusSession.runState !== 'missing'
                    ? 'is-clickable'
                    : ''
                }`}
                disabled={pinningConvId === focusSession.conversationId}
                onClick={() => onFocusBoundSession(focusSession)}
                title={
                  focusSession.isCurrentConversation
                    ? `当前正位于专属会话「${focusSession.title}」`
                    : focusSession.pinned
                      ? `「${focusSession.title}」已置顶在左侧会话栏顶部，点击可复制标题`
                      : `点击将「${focusSession.title}」置顶到左侧会话栏顶部并复制标题，便于快速切入`
                }
              >
                <span className={`session-state-pill state-${focusSession.runState}`}>
                  <i className="session-state-dot" />
                  {getRunStateLabel(focusSession.runState, focusSession.archived)}
                </span>
                <span className="focus-session-title">{focusSession.title}</span>
                {focusSession.pinned && (
                  <span className="session-pin-pill" title="已置顶在左侧会话栏顶部">
                    <IconPin size={10} /> 已置顶
                  </span>
                )}
                {focusSession.isCurrentConversation && (
                  <span className="session-here-pill">当前会话</span>
                )}
                {focusSession.source === 'auto' && !focusSession.isCurrentConversation && (
                  <span className="session-source-pill">自动识别</span>
                )}
              </button>
            )}

            {/* Git branch / merge-chain & N.M.K commit progress strip inside focus anchor */}
            {gitContext?.isGitRepo &&
              focusGit &&
              (focusGit.branchName || focusGit.mergeCommit || focusGit.matchedTaskCount > 0) && (
                <div className="focus-git-strip">
                  {focusGit.branchName && (
                    <>
                      <button
                        type="button"
                        className={`git-branch-pill is-clickable mono ${
                          focusGit.isCurrent
                            ? 'is-current'
                            : focusGit.merged
                              ? 'is-merged'
                              : 'is-active'
                        }`}
                        title={`在 Git 页签查看分支 ${focusGit.branchName}`}
                        onClick={() =>
                          onJumpToGit?.({
                            subTab: 'history',
                            branchName: focusGit.branchName || undefined,
                            commitHash: focusGit.headSha || undefined,
                            sourceLabel: `分支 ${focusGit.branchName}`,
                          })
                        }
                      >
                        <IconBranch size={10} />
                        {focusGit.branchName}
                      </button>
                      <span className="git-state-tag">
                        {focusGit.awaitingMerge
                          ? focusGit.isCurrent
                            ? focusGit.aheadCount > 0
                              ? `当前分支 · 未合入 ${focusTargetBranch}`
                              : '当前分支'
                            : `未合入 ${focusTargetBranch}`
                          : focusGit.isCurrent
                            ? '当前分支'
                            : focusGit.merged
                              ? `已合入 ${focusGit.mergedInto || focusTargetBranch}`
                              : '待合并'}
                      </span>
                      {focusGit.aheadCount > 0 && (
                        <button
                          type="button"
                          className="git-ahead-tag is-clickable mono"
                          title={`在 Git 页签查看 ${focusGit.branchName} 相对 ${focusTargetBranch} 的 ${focusGit.aheadCount} 笔提交`}
                          onClick={() =>
                            onJumpToGit?.({
                              subTab: 'history',
                              branchName: focusGit.branchName || undefined,
                              commitHash: focusGit.headSha || undefined,
                              sourceLabel: `分支 ${focusGit.branchName}`,
                            })
                          }
                        >
                          +{focusGit.aheadCount} 提交
                        </button>
                      )}
                      {focusGit.isCurrent && (gitContext.workingDirtyCount || 0) > 0 && onJumpToGit && (
                        <button
                          type="button"
                          className="git-dirty-jump-tag mono"
                          title={`在 Git 页签查看当前工作区 ${gitContext.workingDirtyCount} 个本地变更`}
                          onClick={() =>
                            onJumpToGit({
                              subTab: 'changes',
                              sourceLabel: `工作区变更 (${gitContext.workingDirtyCount})`,
                            })
                          }
                        >
                          工作区 {gitContext.workingDirtyCount} 改动
                        </button>
                      )}
                      {focusGit.awaitingMerge &&
                        focusGit.branchName &&
                        focusGit.aheadCount > 0 && (
                          <>
                            <button
                              type="button"
                              className="git-closeout-btn"
                              title={`执行 /step-finish ${focus.segmentId}：验收并将 ${focusGit.branchName} 合并回 ${focusTargetBranch}`}
                              onClick={() => {
                                const focusStep = steps.find((s) => s.id === focus.stepId);
                                onCloseoutSegment({
                                  stepId: focus.stepId,
                                  stepTitle: focus.stepTitle,
                                  segmentId: focus.segmentId,
                                  segmentTitle: focus.segmentTitle,
                                  branchName: focusGit.branchName!,
                                  stepBranchName: focusStepGit?.branchName || undefined,
                                  targetBranch: focusTargetBranch,
                                  baseBranch: gitContext.baseBranch || 'main',
                                  commitSha: focusGit.headSha,
                                  readmePath: focus.readmeDoc,
                                  stepReadmePath: focusStep?.readmePath || null,
                                  roadmapDoc: roadmap.roadmapDoc,
                                  planDoc: focus.planDoc,
                                });
                              }}
                            >
                              <IconMerge size={10} />
                              <span>收官</span>
                            </button>
                            <button
                              type="button"
                              className="git-copy-mini-btn"
                              title={`复制 /step-finish ${focus.segmentId} 命令`}
                              onClick={() =>
                                onCopyStepCommand(
                                  buildStepFinishCommand({ segmentId: focus.segmentId }),
                                  `分段 ${focus.segmentId} 收官命令`,
                                )
                              }
                            >
                              <IconCopy size={10} />
                            </button>
                          </>
                        )}
                    </>
                  )}
                  {!focusGit.branchName && focusGit.mergeCommit && (
                    <button
                      type="button"
                      className={`git-merge-pill mono ${
                        focusGit.mergedToMain === false ? 'is-step-merged' : ''
                      }`}
                      title={`在 Git 页签查看合并提交 ${focusGit.mergeCommit.shortSha}：${focusGit.mergeCommit.subject}`}
                      onClick={() =>
                        onJumpToGit?.({
                          subTab: 'history',
                          commitHash: focusGit.mergeCommit!.sha || focusGit.mergeCommit!.shortSha,
                          sourceLabel: `合入 ${focus.segmentId}`,
                        })
                      }
                    >
                      <IconMerge size={10} />
                      已合入 {focusGit.mergedInto || gitContext.baseBranch || 'main'} ·{' '}
                      {focusGit.mergeCommit.shortSha.slice(0, 7)}
                    </button>
                  )}
                  {focusGit.totalTaskCount > 0 &&
                    (focusGit.matchedTaskCount > 0 || focusGit.branchName) && (
                      <span
                        className={`git-progress-pill mono ${
                          focusGit.matchedTaskCount >= focusGit.totalTaskCount
                            ? 'is-complete'
                            : focusGit.matchedTaskCount > 0
                              ? 'is-partial'
                              : ''
                        }`}
                      >
                        <IconCommit size={10} /> 小步 {focusGit.matchedTaskCount}/
                        {focusGit.totalTaskCount}
                      </span>
                    )}
                </div>
              )}

            <div className="focus-actions">
              <button
                type="button"
                className="btn-primary-sm"
                onClick={() => onSelectStep(focus.stepId, focus.segmentId, 'overview')}
              >
                打开本段
              </button>
              {focus.planDoc && (
                <button
                  type="button"
                  className="btn-subtle-sm"
                  onClick={() => onOpenDoc(focus.planDoc!, `${focus.segmentId} 施工计划`)}
                >
                  <IconBook size={12} />
                  看施工计划
                </button>
              )}

              {focusSession ? (
                <>
                  {focusSession.isCurrentConversation && canMessage ? (
                    <button
                      type="button"
                      className="btn-subtle-sm"
                      onClick={() => onSendSegmentToCurrent(focusTarget)}
                      title={`向当前专属会话发送 /step-work ${focus.segmentId}（分支 ${focusBranch}，每小步 ${focus.segmentId}.K 直接提交）`}
                    >
                      <IconPlay size={11} />
                      发施工指令
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={`btn-subtle-sm ${focusSession.pinned ? 'is-pinned' : ''}`}
                      disabled={pinningConvId === focusSession.conversationId}
                      onClick={() => onFocusBoundSession(focusSession)}
                      title={
                        focusSession.pinned
                          ? '已在左侧会话栏顶部置顶，点击复制会话名'
                          : '置顶到左侧会话栏顶部并复制标题，便于直接点击切入'
                      }
                    >
                      <IconPin size={11} />
                      {pinningConvId === focusSession.conversationId
                        ? '置顶中…'
                        : focusSession.pinned
                          ? '已置顶 · 复制名'
                          : '置顶到左侧'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-subtle-sm"
                    onClick={() => onOpenSessionManager(focusTarget)}
                    title="查看、改绑、重开或解绑本段专属会话"
                  >
                    <IconLink size={11} />
                    管理会话
                  </button>
                </>
              ) : (
                <>
                  {canLaunchSession && (
                    <button
                      type="button"
                      className="btn-subtle-sm btn-session-launch"
                      disabled={launchingSegmentId === focus.segmentId}
                      onClick={() => onLaunchSegmentSession(focusTarget)}
                      title={`为中步骤 ${focus.segmentId} 新建独立会话并发送 /step-work ${focus.segmentId}（从 step/${focus.stepId} 分叉出 ${focusBranch}）`}
                    >
                      <IconPlusChat size={12} />
                      {launchingSegmentId === focus.segmentId ? '开启中…' : '新会话施工'}
                    </button>
                  )}
                  {canAttach && (
                    <button
                      type="button"
                      className="btn-subtle-sm"
                      onClick={() =>
                        onAttachContext(
                          `分段 ${focus.segmentId} ${focus.segmentTitle}`,
                          `分段 ${focus.segmentId} ${focus.segmentTitle}（${focus.statusLabel}）\n摘要：${focus.summary}\n${
                            focus.readmeDoc ? `README：${focus.readmeDoc}\n` : ''
                          }${focus.planDoc ? `施工计划：${focus.planDoc}` : ''}`,
                        )
                      }
                      title="仅作为上下文附带到当前对话输入框"
                    >
                      <IconAttach size={11} />
                      带入当前
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-subtle-sm"
                    onClick={() => onOpenSessionManager(focusTarget)}
                    title="将当前会话或已有会话关联到此分段"
                  >
                    <IconLink size={11} />
                    关联会话
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Filter Bar */}
      <div className="filter-bar">
        <button
          type="button"
          className={`filter-pill ${filter === 'all' ? 'is-active' : ''}`}
          onClick={() => onFilterChange('all')}
        >
          全部 <span className="pill-num mono">{stats.totalSteps}</span>
        </button>
        <button
          type="button"
          className={`filter-pill filter-in_progress ${filter === 'in_progress' ? 'is-active' : ''}`}
          onClick={() => onFilterChange('in_progress')}
        >
          进行中 <span className="pill-num mono">{stats.inProgressSteps}</span>
        </button>
        <button
          type="button"
          className={`filter-pill filter-planned ${filter === 'planned' ? 'is-active' : ''}`}
          onClick={() => onFilterChange('planned')}
        >
          已计划 <span className="pill-num mono">{stats.plannedSteps}</span>
        </button>
        <button
          type="button"
          className={`filter-pill filter-completed ${filter === 'completed' ? 'is-active' : ''}`}
          onClick={() => onFilterChange('completed')}
        >
          已完成 <span className="pill-num mono">{stats.completedSteps}</span>
        </button>
      </div>

      {/* Vertical Engineering Spine */}
      <div className="step-spine">
        {filteredSteps.length === 0 ? (
          <div className="empty-box">当前筛选条件下没有匹配步骤</div>
        ) : (
          spineEntries.map((entry, entryIdx) => {
            const hasNextEntry = entryIdx < spineEntries.length - 1;

            const renderStepRow = (step: StepOverview, hasNext: boolean) => {
              const isSelected = selectedStepId === step.id;
              const isCurrent = roadmap.currentStep === step.id;
              const designResearchTotal =
                step.docCounts.plan +
                step.docCounts.design +
                step.docCounts.research +
                step.docCounts.report;

              const stepSessions = step.segments
                .map((seg) => sessionsBySegment[seg.id])
                .filter((s): s is SegmentSessionInfo => Boolean(s));
              const runningSession =
                stepSessions.find((s) => s.runState === 'running') ||
                stepSessions.find((s) => s.isCurrentConversation) ||
                stepSessions[0] ||
                null;

              const stepGit = gitContext?.isGitRepo ? gitStepsById[step.id] || null : null;
              const stepGitBranches = step.segments
                .map((seg) => gitSegmentsById[seg.id])
                .filter((g): g is SegmentGitSummary => Boolean(g?.branchName));
              const primaryGitBranch =
                stepGitBranches.find((g) => g.isCurrent) ||
                stepGitBranches.find((g) => g.awaitingMerge || !g.merged) ||
                null;
              const mergedChainCount = step.segments.reduce(
                (acc, seg) => acc + (gitSegmentsById[seg.id]?.mergeCommit ? 1 : 0),
                0,
              );
              const stepReadyToMergeMain = Boolean(
                stepGit?.branchName &&
                  stepGit.awaitingMerge &&
                  step.counts.total > 0 &&
                  step.counts.completed >= step.counts.total &&
                  stepGit.activeSegmentBranches.length === 0,
              );

              return (
                <div
                  key={step.id}
                  className={`spine-row status-${step.status} ${isSelected ? 'is-selected' : ''} ${
                    isCurrent ? 'is-current' : ''
                  }`}
                >
                  {/* Left Vertical Rail */}
                  <div className="spine-rail" aria-hidden="true">
                    <span className={`spine-node node-${step.status}`}>
                      {step.status === 'completed' ? (
                        <IconCheck size={10} />
                      ) : step.status === 'in_progress' ? (
                        <span className="node-inner-dot" />
                      ) : (
                        <span className="node-hollow" />
                      )}
                    </span>
                    {hasNext && <span className="spine-line" />}
                  </div>

                  {/* Step Card */}
                  <article
                    className="step-card"
                    onClick={() => onSelectStep(step.id, undefined, 'overview')}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelectStep(step.id, undefined, 'overview');
                      }
                    }}
                  >
                    <div className="step-card-head">
                      <div className="step-card-title-row">
                        <span className="step-num mono">{String(step.id).padStart(2, '0')}</span>
                        <h3 className="step-title">{step.title}</h3>
                        {step.milestone && (
                          <span className="milestone-badge mono">{step.milestone}</span>
                        )}
                      </div>
                      <span className={`status-badge badge-${step.status}`}>{step.statusLabel}</span>
                    </div>

                    <p className="step-summary">{step.summary}</p>

                    {/* Interactive Segment Pip Rail */}
                    {step.segments.length > 0 && (
                      <div className="seg-pips-row">
                        <div className="seg-pips" role="list" aria-label={`步骤 ${step.id} 分段`}>
                          {step.segments.map((seg) => {
                            const segSess = sessionsBySegment[seg.id];
                            const pipTitle = segSess
                              ? `${seg.id} ${seg.title} · ${seg.statusLabel} · 会话(${getRunStateLabel(segSess.runState, segSess.archived)}): ${segSess.title}`
                              : `${seg.id} ${seg.title} · ${seg.statusLabel}`;
                            return (
                              <button
                                key={seg.id}
                                type="button"
                                className={`seg-pip ${SEG_STATUS_CLASS[seg.status]} ${
                                  focus?.segmentId === seg.id ? 'is-next' : ''
                                } ${segSess ? 'has-session' : ''} ${
                                  segSess?.runState === 'running' ? 'has-session-running' : ''
                                } ${segSess?.isCurrentConversation ? 'is-current-conv' : ''}`}
                                title={pipTitle}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onSelectStep(step.id, seg.id, 'overview');
                                }}
                              />
                            );
                          })}
                        </div>
                        <span className="seg-count mono">
                          {step.counts.completed}/{step.counts.total} 段
                        </span>
                      </div>
                    )}

                    {/* Footer metadata, active session badge & quick Design/Research shortcut */}
                    <div className="step-card-foot">
                      <div className="step-doc-chips">
                        {runningSession && (
                          <button
                            type="button"
                            className={`micro-chip chip-session ${
                              runningSession.runState === 'running'
                                ? 'is-running'
                                : runningSession.isCurrentConversation
                                  ? 'is-here'
                                  : ''
                            }`}
                            title={`跳转至已关联会话的分段 ${runningSession.segmentId}（共 ${stepSessions.length} 个关联会话）`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectStep(step.id, runningSession.segmentId, 'overview');
                            }}
                          >
                            <IconChat size={10} />
                            <span>
                              {runningSession.runState === 'running'
                                ? `${runningSession.segmentId} 运行中`
                                : runningSession.isCurrentConversation
                                  ? `${runningSession.segmentId} 当前会话`
                                  : `会话 ${stepSessions.length}`}
                            </span>
                          </button>
                        )}
                        {stepGit?.branchName && (
                          <button
                            type="button"
                            className={`micro-chip chip-branch mono ${
                              stepGit.isCurrent ? 'is-current' : ''
                            }`}
                            title={`大步骤分支 ${stepGit.branchName}${
                              stepGit.aheadCount > 0
                                ? `（领先 ${gitContext?.baseBranch || 'main'} +${stepGit.aheadCount} 笔）`
                                : ''
                            }`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectStep(step.id, undefined, 'overview');
                            }}
                          >
                            <IconBranch size={10} />
                            <span>{stepGit.branchName}</span>
                          </button>
                        )}
                        {stepReadyToMergeMain && (
                          <button
                            type="button"
                            className="micro-chip chip-step-ready"
                            title={`步骤 ${step.id} 全段已完成，可进入详情执行 /step-finish ${step.id} 合并回 ${gitContext?.baseBranch || 'main'}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectStep(step.id, undefined, 'overview');
                            }}
                          >
                            <IconMerge size={10} />
                            <span>待合入 {gitContext?.baseBranch || 'main'}</span>
                          </button>
                        )}
                        {!stepGit?.branchName && stepGit?.mergeCommit && (
                          <button
                            type="button"
                            className="micro-chip chip-merge mono"
                            title={`大步骤已合并回 ${gitContext?.baseBranch || 'main'}：${stepGit.mergeCommit.subject}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onJumpToGit?.({
                                subTab: 'history',
                                commitHash: stepGit.mergeCommit!.sha || stepGit.mergeCommit!.shortSha,
                                sourceLabel: `步骤 ${step.id} 合入`,
                              });
                            }}
                          >
                            <IconMerge size={10} />
                            <span>已合入 {gitContext?.baseBranch || 'main'}</span>
                          </button>
                        )}
                        {primaryGitBranch && (
                          <button
                            type="button"
                            className={`micro-chip chip-branch mono ${
                              primaryGitBranch.isCurrent ? 'is-current' : ''
                            }`}
                            title={`分段 ${primaryGitBranch.segmentId} 分支 ${primaryGitBranch.branchName}${
                              primaryGitBranch.aheadCount > 0
                                ? `（+${primaryGitBranch.aheadCount} 提交）`
                                : ''
                            }`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectStep(step.id, primaryGitBranch.segmentId, 'overview');
                            }}
                          >
                            <IconBranch size={10} />
                            <span>{primaryGitBranch.branchName}</span>
                          </button>
                        )}
                        {mergedChainCount > 0 && !stepGit?.mergeCommit && (
                          <button
                            type="button"
                            className="micro-chip chip-merge mono"
                            title={`本步已有 ${mergedChainCount} 个中步骤可追溯到合并提交`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectStep(step.id, undefined, 'overview');
                            }}
                          >
                            <IconMerge size={10} />
                            <span>合入 {mergedChainCount} 段</span>
                          </button>
                        )}
                        {step.docCounts.plan > 0 && (
                          <button
                            type="button"
                            className="micro-chip chip-plan"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectStep(step.id, undefined, 'docs');
                            }}
                          >
                            计划 {step.docCounts.plan}
                          </button>
                        )}
                        {step.docCounts.design > 0 && (
                          <button
                            type="button"
                            className="micro-chip chip-design"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectStep(step.id, undefined, 'docs');
                            }}
                          >
                            设计 {step.docCounts.design}
                          </button>
                        )}
                        {step.docCounts.research > 0 && (
                          <button
                            type="button"
                            className="micro-chip chip-research"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectStep(step.id, undefined, 'docs');
                            }}
                          >
                            调研 {step.docCounts.research}
                          </button>
                        )}
                        {step.docCounts.report > 0 && (
                          <button
                            type="button"
                            className="micro-chip chip-report"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectStep(step.id, undefined, 'docs');
                            }}
                          >
                            验收 {step.docCounts.report}
                          </button>
                        )}
                        {designResearchTotal === 0 &&
                          !runningSession &&
                          !stepGit?.branchName &&
                          !stepGit?.mergeCommit &&
                          !primaryGitBranch &&
                          mergedChainCount === 0 && (
                            <span className="muted-tiny">点击查看步骤详情</span>
                          )}
                      </div>
                      <IconChevronRight size={13} className="step-chevron" />
                    </div>
                  </article>
                </div>
              );
            };

            if (entry.kind === 'step') {
              return renderStepRow(entry.step, hasNextEntry);
            }

            const isExpanded = Boolean(expandedCompletedGroups[entry.groupKey]);
            const firstStep = entry.steps[0];
            const lastStep = entry.steps[entry.steps.length - 1];
            const rangeLabel =
              firstStep.id === lastStep.id
                ? String(firstStep.id).padStart(2, '0')
                : `${String(firstStep.id).padStart(2, '0')}–${String(lastStep.id).padStart(2, '0')}`;
            const totalSegCount = entry.steps.reduce((acc, s) => acc + s.counts.total, 0);
            const selectedInside = entry.steps.find((s) => s.id === selectedStepId) || null;
            const titlesTooltip = entry.steps
              .map((s) => `${String(s.id).padStart(2, '0')} ${s.title}`)
              .join('\n');

            return (
              <React.Fragment key={`completed-${entry.groupKey}`}>
                <div
                  className={`spine-row status-completed is-fold-row ${
                    isExpanded ? 'is-fold-expanded' : ''
                  } ${selectedInside && !isExpanded ? 'has-selected-inside' : ''}`}
                >
                  <div className="spine-rail" aria-hidden="true">
                    <span className="spine-node node-completed node-fold">
                      <IconCheck size={10} />
                    </span>
                    {(isExpanded || hasNextEntry) && <span className="spine-line" />}
                  </div>

                  <button
                    type="button"
                    className={`completed-fold-bar ${isExpanded ? 'is-expanded' : ''}`}
                    aria-expanded={isExpanded}
                    title={
                      isExpanded
                        ? '点击收起已收官步骤'
                        : `点击展开已收官步骤：\n${titlesTooltip}`
                    }
                    onClick={() => toggleCompletedGroup(entry.groupKey)}
                  >
                    <span className="fold-main">
                      <span className="fold-chevron">
                        {isExpanded ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}
                      </span>
                      <span className="fold-label">已收官步骤</span>
                      <span className="fold-range mono">{rangeLabel}</span>
                      <span className="fold-meta mono">
                        共 {entry.steps.length} 步
                        {totalSegCount > 0 ? ` · ${totalSegCount} 段` : ''}
                      </span>
                      {selectedInside && !isExpanded && (
                        <span className="fold-selected-pill mono">
                          已选 {String(selectedInside.id).padStart(2, '0')}
                        </span>
                      )}
                    </span>
                    <span className="fold-action">{isExpanded ? '收起' : '展开'}</span>
                  </button>
                </div>

                {isExpanded &&
                  entry.steps.map((step, sIdx) =>
                    renderStepRow(step, sIdx < entry.steps.length - 1 || hasNextEntry),
                  )}
              </React.Fragment>
            );
          })
        )}
      </div>
    </div>
  );
};
