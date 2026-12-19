import React, { useEffect, useMemo, useRef, useState } from 'react';
import { renderMarkdownSafe } from '../markdown';
import {
  buildDefaultSegmentBranch,
  buildDefaultStepBranch,
  buildStepFinishCommand,
  formatRelativeTime,
  getRunStateLabel,
} from '../sessionPrompt';
import type { GitNavigationTarget } from '../git/gitTypes';
import type {
  DocCategory,
  DocReadResult,
  DocRef,
  SegmentCloseoutTarget,
  SegmentDetail,
  SegmentLaunchTarget,
  SegmentSessionInfo,
  SegmentStatus,
  SessionContextPayload,
  StepCloseoutTarget,
  StepDetail,
  StepLaunchTarget,
} from '../types';
import { DocReader } from './DocReader';
import {
  IconArrowLeft,
  IconAttach,
  IconBook,
  IconBranch,
  IconChat,
  IconChevronDown,
  IconChevronRight,
  IconCommit,
  IconCopy,
  IconExternal,
  IconFile,
  IconLink,
  IconMerge,
  IconPin,
  IconPlay,
  IconPlusChat,
} from './Icons';

interface StepDetailViewProps {
  step: StepDetail | null;
  roadmapDoc?: string | null;
  loading: boolean;
  error: string;
  initialSubTab?: 'overview' | 'docs' | 'readme';
  focusSegmentId?: string | null;
  focusTaskId?: string | null;
  focusTaskNonce?: number;
  workingDirtyCount?: number;
  showBackButton: boolean;
  sessionContext: SessionContextPayload | null;
  launchingSegmentId: string | null;
  launchingStepId?: number | null;
  pinningConvId?: string | null;
  canMessage: boolean;
  canAttach: boolean;
  canLaunchSession: boolean;
  onBack: () => void;
  onOpenDoc: (relPath: string, title?: string) => void;
  onReadDoc: (relPath: string) => Promise<DocReadResult>;
  onLoadLocalAsset: (baseRelPath: string, assetHref: string) => Promise<string | null>;
  onOpenExternalUrl: (url: string) => void;
  onOpenNativeFile: (relPath: string) => void;
  onAttachContext: (label: string, text: string) => void;
  onSendMessage: (text: string) => void;
  onCopyText?: (text: string) => Promise<boolean>;
  onLaunchSegmentSession: (target: SegmentLaunchTarget) => void;
  onOpenSessionManager: (target: SegmentLaunchTarget) => void;
  onSendSegmentToCurrent: (target: SegmentLaunchTarget) => void;
  onFocusBoundSession: (session: SegmentSessionInfo) => void;
  onTogglePinSession: (session: SegmentSessionInfo, nextPinned: boolean) => void;
  onCopyCommitSha: (sha: string, label: string) => void;
  onCopyStepCommand: (cmd: string, label: string) => void;
  onCloseoutSegment: (target: SegmentCloseoutTarget) => void;
  onStartStep: (target: StepLaunchTarget) => void;
  onCloseoutStep: (target: StepCloseoutTarget) => void;
  onJumpToGit?: (target: Omit<GitNavigationTarget, 'nonce'>) => void;
}

const DOC_GROUP_META: Array<{ key: DocCategory; label: string; badge: string }> = [
  { key: 'plan', label: '施工计划与拆解', badge: '计划' },
  { key: 'research', label: '技术调研与诊断审计', badge: '调研' },
  { key: 'guide', label: '流程与功能导读', badge: '导读' },
  { key: 'design', label: '原理与架构说明', badge: '原理' },
  { key: 'report', label: '验收复核与压测报告', badge: '复盘' },
];

function stripCommitScopePrefix(subject: string): string {
  return subject.replace(/^[a-zA-Z][a-zA-Z0-9_-]*(?:\([^)]+\))?!?\s*[:：]\s*/, '').trim();
}

export const StepDetailView: React.FC<StepDetailViewProps> = ({
  step,
  roadmapDoc = null,
  loading,
  error,
  initialSubTab = 'overview',
  focusSegmentId,
  focusTaskId = null,
  focusTaskNonce = 0,
  workingDirtyCount = 0,
  showBackButton,
  sessionContext,
  launchingSegmentId,
  launchingStepId = null,
  pinningConvId = null,
  canMessage,
  canAttach,
  canLaunchSession,
  onBack,
  onOpenDoc,
  onReadDoc,
  onLoadLocalAsset,
  onOpenExternalUrl,
  onOpenNativeFile,
  onAttachContext,
  onSendMessage,
  onCopyText,
  onLaunchSegmentSession,
  onOpenSessionManager,
  onSendSegmentToCurrent,
  onFocusBoundSession,
  onTogglePinSession,
  onCopyCommitSha,
  onCopyStepCommand,
  onCloseoutSegment,
  onStartStep,
  onCloseoutStep,
  onJumpToGit,
}) => {
  const [subTab, setSubTab] = useState<'overview' | 'docs' | 'readme'>(initialSubTab);
  const [segFilter, setSegFilter] = useState<'all' | 'pending' | 'done'>('all');
  const [expandedSegId, setExpandedSegId] = useState<string | null>(focusSegmentId || null);
  const [expandedBranchSegId, setExpandedBranchSegId] = useState<string | null>(null);
  const [expandedStepCommits, setExpandedStepCommits] = useState<boolean>(false);
  const [expandedTaskCommits, setExpandedTaskCommits] = useState<Record<string, boolean>>({});
  const [expandedBranchCommitKeys, setExpandedBranchCommitKeys] = useState<Record<string, boolean>>({});
  const [proseMode, setProseMode] = useState<'plan' | 'result'>('plan');
  const [proseExpanded, setProseExpanded] = useState<boolean>(false);
  const [readmeDoc, setReadmeDoc] = useState<DocReadResult | null>(null);
  const [readmeLoading, setReadmeLoading] = useState<boolean>(false);
  const [readmeError, setReadmeError] = useState<string>('');
  const readmeCacheRef = useRef<Map<string, DocReadResult>>(new Map());
  const focusedRef = useRef<HTMLDivElement>(null);
  const focusedTaskRef = useRef<HTMLDivElement>(null);
  const [highlightedTaskId, setHighlightedTaskId] = useState<string | null>(null);

  useEffect(() => {
    setProseExpanded(false);
    setExpandedBranchSegId(null);
    setExpandedStepCommits(false);
    setExpandedTaskCommits({});
    setExpandedBranchCommitKeys({});
    setReadmeError('');
    if (step?.readmePath) {
      setReadmeDoc(readmeCacheRef.current.get(step.readmePath) || null);
    } else {
      setReadmeDoc(null);
    }
  }, [step?.id, step?.readmePath]);

  useEffect(() => {
    if (subTab !== 'readme' || !step?.readmePath) return;
    const relPath = step.readmePath;
    const cached = readmeCacheRef.current.get(relPath) || null;
    if (cached) {
      setReadmeDoc(cached);
    }
    let cancelled = false;
    if (!cached) {
      setReadmeLoading(true);
      setReadmeError('');
    }
    onReadDoc(relPath)
      .then((res) => {
        if (cancelled) return;
        readmeCacheRef.current.set(relPath, res);
        setReadmeDoc(res);
        setReadmeError('');
      })
      .catch((err) => {
        if (cancelled || cached) return;
        setReadmeError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setReadmeLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [subTab, step?.readmePath, step, onReadDoc]);

  const toggleTaskCommit = (taskKey: string) => {
    setExpandedTaskCommits((prev) => ({ ...prev, [taskKey]: !prev[taskKey] }));
  };

  const toggleBranchCommit = (commitKey: string) => {
    setExpandedBranchCommitKeys((prev) => ({ ...prev, [commitKey]: !prev[commitKey] }));
  };

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [step?.id, initialSubTab]);

  useEffect(() => {
    if (focusSegmentId) {
      setExpandedSegId(focusSegmentId);
      setSegFilter('all');
      setTimeout(() => {
        if (focusTaskId && focusedTaskRef.current) {
          focusedTaskRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } else {
          focusedRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }, 90);
    } else if (step) {
      const firstOpen = step.segments.find(
        (s) => s.status === 'in_progress' || s.status === 'planned',
      );
      setExpandedSegId(firstOpen ? firstOpen.id : null);
    }
  }, [step?.id, focusSegmentId, focusTaskId, focusTaskNonce]);

  useEffect(() => {
    if (!focusTaskId) {
      setHighlightedTaskId(null);
      return;
    }
    setHighlightedTaskId(focusTaskId);
    const raf = window.requestAnimationFrame(() => {
      focusedTaskRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    const timer = window.setTimeout(() => {
      focusedTaskRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 120);
    const clearTimer = window.setTimeout(() => {
      setHighlightedTaskId((cur) => (cur === focusTaskId ? null : cur));
    }, 3800);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(timer);
      window.clearTimeout(clearTimer);
    };
  }, [focusTaskId, focusTaskNonce, step?.id, expandedSegId]);

  const filteredSegments = useMemo(() => {
    if (!step) return [];
    if (segFilter === 'all') return step.segments;
    if (segFilter === 'pending') {
      return step.segments.filter(
        (s) => s.status === 'in_progress' || s.status === 'planned' || s.status === 'partial',
      );
    }
    return step.segments.filter((s) => s.status === 'completed');
  }, [step, segFilter]);

  const docsByGroup = useMemo(() => {
    if (!step) return [];
    return DOC_GROUP_META.map((meta) => ({
      ...meta,
      items: step.docs.filter((d) => d.category === meta.key),
    })).filter((g) => g.items.length > 0);
  }, [step]);

  const planHtml = useMemo(
    () => (step?.planProse ? renderMarkdownSafe(step.planProse).html : ''),
    [step?.planProse],
  );
  const resultHtml = useMemo(
    () => (step?.resultProse ? renderMarkdownSafe(step.resultProse).html : ''),
    [step?.resultProse],
  );

  if (loading && !step) {
    return (
      <div className="detail-loading">
        <span className="mini-spinner" />
        <span>加载步骤详情…</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="detail-error">
        {showBackButton && (
          <button type="button" className="btn-subtle-sm" onClick={onBack}>
            <IconArrowLeft size={13} /> 返回路线图
          </button>
        )}
        <p>{error}</p>
      </div>
    );
  }

  if (!step) {
    return (
      <div className="detail-empty">
        <p>在左侧选择一个开发步骤以查看分段详情、施工计划与关联笔记。</p>
      </div>
    );
  }

  const pendingCount = step.counts.in_progress + step.counts.planned + step.counts.partial;
  const sessionsBySegment = sessionContext?.sessionsBySegment || {};

  const renderSegCard = (seg: SegmentDetail) => {
    const isOpen = expandedSegId === seg.id;
    const isFocused = focusSegmentId === seg.id;
    const segSession: SegmentSessionInfo | null = sessionsBySegment[seg.id] || null;
    const segGit = seg.git || null;
    const isGitRepo = Boolean(step.gitRepo?.isGitRepo);
    const isLaunching = launchingSegmentId === seg.id;
    const branchCommitsOpen = expandedBranchSegId === seg.id;
    const nonLogDocs = seg.docs.filter(
      (d) => d.category !== 'log' && d.path !== seg.planDoc && d.path !== seg.guideDoc,
    );
    const logDocs = seg.docs.filter((d) => d.category === 'log');
    const expectedBranch = segGit?.branchName || buildDefaultSegmentBranch(seg.id);
    const segTargetBranch =
      segGit?.mergeTarget || step.git?.branchName || step.gitRepo?.baseBranch || 'main';
    const segMergedIntoLabel =
      segGit?.mergedInto ||
      (segGit?.mergedToMain === false
        ? step.git?.branchName || buildDefaultStepBranch(step.id)
        : step.gitRepo?.baseBranch || 'main');

    const segTarget: SegmentLaunchTarget = {
      stepId: step.id,
      stepTitle: step.title,
      segmentId: seg.id,
      segmentTitle: seg.title,
      planDoc: seg.planDoc,
      readmePath: seg.readmePath,
      summary: seg.summary,
      branchName: segGit?.branchName || undefined,
      stepBranchName: step.git?.branchName || buildDefaultStepBranch(step.id),
      tasks: seg.tasks.map((t) => ({ id: t.id, plan: t.plan })),
    };

    const showGitBar = Boolean(
      isGitRepo &&
        segGit &&
        (segGit.branchName || segGit.mergeCommit || segGit.matchedTaskCount > 0),
    );
    const mergeCommit = segGit?.mergeCommit || null;
    const expandableCommits =
      segGit && segGit.branchCommits.length > 0
        ? {
            mode: 'branch' as const,
            label: `分支提交 (${segGit.branchCommits.length})`,
            items: segGit.branchCommits.map((c) => ({
              key: c.sha,
              shortSha: c.shortSha,
              subject: c.subject,
              body: c.body || '',
              timestamp: c.timestamp,
              taskIds: c.taskIds,
            })),
          }
        : mergeCommit && mergeCommit.commits.length > 0
          ? {
              mode: 'merge' as const,
              label: `合入清单 (${mergeCommit.commits.length})`,
              items: mergeCommit.commits.map((c, i) => ({
                key: `${c.shortSha}-${i}`,
                shortSha: c.shortSha,
                subject: c.subject,
                body: c.body || '',
                timestamp: c.timestamp || 0,
                taskIds: c.taskIds,
              })),
            }
          : null;

    const canPrimaryLaunch =
      canLaunchSession &&
      !segSession &&
      (seg.status === 'planned' || seg.status === 'in_progress' || seg.status === 'partial');

    return (
      <div
        key={seg.id}
        ref={isFocused ? focusedRef : undefined}
        className={`seg-card seg-status-${seg.status} ${isOpen ? 'is-expanded' : ''} ${
          isFocused ? 'is-highlighted' : ''
        } ${segSession?.isCurrentConversation ? 'is-current-session-card' : ''}`}
      >
        <button
          type="button"
          className="seg-card-head"
          onClick={() => setExpandedSegId(isOpen ? null : seg.id)}
        >
          <span className="seg-expand-icon">
            {isOpen ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}
          </span>
          <span className="seg-id mono">{seg.id}</span>
          <span className="seg-name">{seg.title}</span>

          {segGit?.branchName && (segGit.isCurrent || !segGit.merged) && (
            <span
              className={`seg-git-mini mono ${segGit.isCurrent ? 'is-current' : ''}`}
              title={`Git 分支 ${segGit.branchName}${
                segGit.aheadCount > 0 ? `（+${segGit.aheadCount} 提交）` : ''
              }`}
            >
              <IconBranch size={10} />
              <span>{segGit.branchName}</span>
            </span>
          )}
          {!(segGit?.branchName && (segGit.isCurrent || !segGit.merged)) && mergeCommit && (
            <span
              className={`seg-git-mini mono ${
                segGit?.mergedToMain === false ? 'is-step-merge' : 'is-merge'
              }`}
              title={`已合入 ${segMergedIntoLabel}（${mergeCommit.shortSha}${
                mergeCommit.commitCount > 0 ? `，合入 ${mergeCommit.commitCount} 笔` : ''
              }）：${mergeCommit.subject}`}
            >
              <IconMerge size={10} />
              <span>
                {segGit?.mergedToMain === false
                  ? segMergedIntoLabel
                  : mergeCommit.shortSha.slice(0, 7)}
              </span>
            </span>
          )}
          {!(segGit?.branchName && (segGit.isCurrent || !segGit.merged)) &&
            !mergeCommit &&
            segGit &&
            segGit.matchedTaskCount > 0 &&
            seg.tasks.length > 0 && (
              <span
                className="seg-git-mini is-done mono"
                title={`已追溯 ${segGit.matchedTaskCount}/${seg.tasks.length} 笔小步提交`}
              >
                <IconCommit size={10} />
                <span>
                  {segGit.matchedTaskCount}/{seg.tasks.length}
                </span>
              </span>
            )}

          {segSession && (
            <span
              className={`seg-session-mini ${
                segSession.isCurrentConversation
                  ? 'is-here'
                  : segSession.runState === 'running'
                    ? 'is-running'
                    : segSession.runState === 'missing' || segSession.archived
                      ? 'is-muted'
                      : ''
              }`}
              title={`专属会话：${segSession.title}（${getRunStateLabel(segSession.runState, segSession.archived)}）`}
            >
              <IconChat size={10} />
              <span>
                {segSession.isCurrentConversation
                  ? '当前会话'
                  : segSession.runState === 'running'
                    ? '运行中'
                    : '已绑会话'}
              </span>
            </span>
          )}

          <span className={`seg-badge seg-badge-${seg.status as SegmentStatus}`}>
            {seg.statusLabel}
          </span>
        </button>

        {!isOpen && seg.summary && <div className="seg-preview-summary">{seg.summary}</div>}

        {isOpen && (
          <div className="seg-body">
            {/* 1:1 Dedicated Session Box */}
            {segSession && (
              <div className={`seg-session-box run-${segSession.runState}`}>
                <div className="seg-session-row">
                  <span className={`session-state-pill state-${segSession.runState}`}>
                    <i className="session-state-dot" />
                    {getRunStateLabel(segSession.runState, segSession.archived)}
                  </span>
                  <button
                    type="button"
                    className={`seg-session-title-btn ${
                      !segSession.isCurrentConversation && segSession.runState !== 'missing'
                        ? 'is-clickable'
                        : ''
                    }`}
                    disabled={pinningConvId === segSession.conversationId}
                    onClick={() => onFocusBoundSession(segSession)}
                    title={
                      segSession.isCurrentConversation
                        ? `当前正位于专属会话「${segSession.title}」`
                        : segSession.pinned
                          ? `「${segSession.title}」已置顶在左侧会话栏顶部，点击复制标题`
                          : `点击将「${segSession.title}」置顶到左侧会话栏顶部并复制标题`
                    }
                  >
                    {segSession.title}
                  </button>
                  {segSession.pinned && (
                    <span className="session-pin-pill" title="已置顶在左侧会话栏顶部">
                      <IconPin size={10} /> 已置顶
                    </span>
                  )}
                  {segSession.isCurrentConversation && (
                    <span className="session-here-pill">当前会话</span>
                  )}
                  {segSession.source === 'auto' && (
                    <span className="session-source-pill">自动识别</span>
                  )}
                  {segSession.updatedAt > 0 && (
                    <span className="seg-session-time muted-tiny">
                      {formatRelativeTime(segSession.updatedAt)}
                    </span>
                  )}
                </div>

                <div className="seg-session-actions">
                  {segSession.isCurrentConversation && canMessage ? (
                    <button
                      type="button"
                      className="chip-action chip-run"
                      onClick={() => onSendSegmentToCurrent(segTarget)}
                      title={`在当前专属会话中发送 /step-work ${seg.id}（分支 ${expectedBranch}，每小步 ${seg.id}.K 直接提交）`}
                    >
                      <IconPlay size={11} /> 发施工指令
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className={`chip-action ${segSession.pinned ? 'is-pinned' : ''}`}
                        disabled={pinningConvId === segSession.conversationId}
                        onClick={() => onFocusBoundSession(segSession)}
                        title={
                          segSession.pinned
                            ? '已在左侧会话栏顶部置顶，点击复制标题'
                            : '置顶到左侧会话栏顶部并复制标题，便于直接点击切入'
                        }
                      >
                        <IconPin size={11} />{' '}
                        {pinningConvId === segSession.conversationId
                          ? '置顶中…'
                          : segSession.pinned
                            ? '已置顶 · 复制名'
                            : '置顶到左侧'}
                      </button>
                      {segSession.pinned && sessionContext?.lsApiAvailable && (
                        <button
                          type="button"
                          className="chip-action"
                          disabled={pinningConvId === segSession.conversationId}
                          onClick={() => onTogglePinSession(segSession, false)}
                          title="取消左侧会话栏置顶"
                        >
                          取消置顶
                        </button>
                      )}
                    </>
                  )}
                  <button
                    type="button"
                    className="chip-action"
                    onClick={() => onOpenSessionManager(segTarget)}
                    title="查看详情、改绑其他会话、重开新会话或解绑"
                  >
                    <IconLink size={11} /> 管理 / 换绑
                  </button>
                </div>
              </div>
            )}

            {/* Git Branch / Merge-Chain & N.M.K Commit Traceability Bar (read-only reference; Markdown stays source of truth) */}
            {showGitBar && segGit && (
              <div
                className={`seg-git-bar ${
                  segGit.isCurrent
                    ? 'is-current-branch'
                    : segGit.awaitingMerge
                      ? 'is-awaiting-merge'
                      : mergeCommit
                        ? 'is-merged-chain'
                        : ''
                }`}
              >
                <div className="seg-git-row">
                  <div className="seg-git-left">
                    {segGit.branchName && (
                      <>
                        <button
                          type="button"
                          className={`git-branch-pill is-clickable mono ${
                            segGit.isCurrent
                              ? 'is-current'
                              : segGit.merged
                                ? 'is-merged'
                                : 'is-active'
                          }`}
                          title={`在 Git 页签查看分支 ${segGit.branchName}${
                            segGit.headSha ? ` (${segGit.headSha})` : ''
                          }`}
                          onClick={() =>
                            onJumpToGit?.({
                              subTab: 'history',
                              branchName: segGit.branchName || undefined,
                              commitHash: segGit.headSha || undefined,
                              sourceLabel: `分支 ${segGit.branchName}`,
                            })
                          }
                        >
                          <IconBranch size={11} />
                          {segGit.branchName}
                        </button>
                        <span
                          className={`git-state-tag ${
                            segGit.isCurrent
                              ? 'is-current'
                              : segGit.merged
                                ? 'is-merged'
                                : 'is-active'
                          }`}
                        >
                          {segGit.awaitingMerge
                            ? segGit.isCurrent
                              ? segGit.aheadCount > 0
                                ? `当前分支 · 未合入 ${segTargetBranch}`
                                : '当前分支'
                              : `未合入 ${segTargetBranch}`
                            : segGit.isCurrent
                              ? '当前分支'
                              : segGit.merged
                                ? `已合入 ${segMergedIntoLabel}`
                                : '待合并'}
                        </span>
                        {segGit.aheadCount > 0 && (
                          <button
                            type="button"
                            className="git-ahead-tag is-clickable mono"
                            title={`在 Git 页签查看 ${segGit.branchName} 领先 ${segTargetBranch} 的 ${segGit.aheadCount} 笔提交`}
                            onClick={() =>
                              onJumpToGit?.({
                                subTab: 'history',
                                branchName: segGit.branchName || undefined,
                                commitHash: segGit.headSha || undefined,
                                sourceLabel: `分支 ${segGit.branchName}`,
                              })
                            }
                          >
                            +{segGit.aheadCount} 提交
                          </button>
                        )}
                        {segGit.isCurrent && workingDirtyCount > 0 && onJumpToGit && (
                          <button
                            type="button"
                            className="git-dirty-jump-tag mono"
                            title={`当前工作区有 ${workingDirtyCount} 个本地变更，点击在 Git 页签查看 Diff`}
                            onClick={() =>
                              onJumpToGit({
                                subTab: 'changes',
                                sourceLabel: `工作区变更 (${workingDirtyCount})`,
                              })
                            }
                          >
                            工作区 {workingDirtyCount} 改动 →
                          </button>
                        )}
                      </>
                    )}

                    {mergeCommit && (
                      <>
                        <button
                          type="button"
                          className={`git-merge-pill mono ${
                            segGit.mergedToMain === false ? 'is-step-merged' : ''
                          }`}
                          title={`在 Git 页签查看合入 ${segMergedIntoLabel} 的合并提交 ${mergeCommit.shortSha}：${mergeCommit.subject}`}
                          onClick={() => {
                            if (onJumpToGit) {
                              onJumpToGit({
                                subTab: 'history',
                                commitHash: mergeCommit.sha || mergeCommit.shortSha,
                                sourceLabel: `合入 ${seg.id}`,
                              });
                            } else {
                              onCopyCommitSha(mergeCommit.shortSha, `合入 ${seg.id}`);
                            }
                          }}
                        >
                          <IconMerge size={11} />
                          <span>
                            已合入 {segMergedIntoLabel} · {mergeCommit.shortSha.slice(0, 7)}
                          </span>
                        </button>
                        <button
                          type="button"
                          className="git-copy-mini-btn"
                          title={`复制合并提交 SHA：${mergeCommit.shortSha}`}
                          onClick={() =>
                            onCopyCommitSha(mergeCommit.shortSha, `合入 ${seg.id}`)
                          }
                        >
                          <IconCopy size={10} />
                        </button>
                        {mergeCommit.commitCount > 0 && (
                          <span className="git-state-tag is-merged">
                            合入 {mergeCommit.commitCount} 笔
                          </span>
                        )}
                      </>
                    )}
                  </div>

                  <div className="seg-git-right">
                    {seg.tasks.length > 0 && (segGit.matchedTaskCount > 0 || segGit.branchName) && (
                      <span
                        className={`git-progress-pill mono ${
                          segGit.matchedTaskCount >= seg.tasks.length
                            ? 'is-complete'
                            : segGit.matchedTaskCount > 0
                              ? 'is-partial'
                              : ''
                        }`}
                        title={`每小步 ${seg.id}.K 对应一笔提交（标题格式 type(${seg.id}.K): 摘要）`}
                      >
                        <IconCommit size={11} />
                        小步提交 {segGit.matchedTaskCount}/{seg.tasks.length}
                      </span>
                    )}
                    {segGit.awaitingMerge && segGit.branchName && segGit.aheadCount > 0 && (
                      <>
                        <button
                          type="button"
                          className="git-closeout-btn"
                          title={`执行 /step-finish ${seg.id}：验收并将分支 ${segGit.branchName} 合并回 ${segTargetBranch}`}
                          onClick={() =>
                            onCloseoutSegment({
                              stepId: step.id,
                              stepTitle: step.title,
                              segmentId: seg.id,
                              segmentTitle: seg.title,
                              branchName: segGit.branchName!,
                              stepBranchName: step.git?.branchName || undefined,
                              targetBranch: segTargetBranch,
                              baseBranch: step.gitRepo?.baseBranch || 'main',
                              commitSha: segGit.headSha,
                              readmePath: seg.readmePath,
                              stepReadmePath: step.readmePath,
                              roadmapDoc,
                              planDoc: seg.planDoc,
                            })
                          }
                        >
                          <IconMerge size={11} />
                          <span>收官</span>
                        </button>
                        <button
                          type="button"
                          className="git-copy-mini-btn"
                          title={`复制 /step-finish ${seg.id} 命令`}
                          onClick={() =>
                            onCopyStepCommand(
                              buildStepFinishCommand({ segmentId: seg.id }),
                              `分段 ${seg.id} 收官命令`,
                            )
                          }
                        >
                          <IconCopy size={11} />
                        </button>
                      </>
                    )}
                    {expandableCommits && (
                      <button
                        type="button"
                        className={`git-commits-toggle ${branchCommitsOpen ? 'is-open' : ''}`}
                        onClick={() =>
                          setExpandedBranchSegId(branchCommitsOpen ? null : seg.id)
                        }
                      >
                        {branchCommitsOpen ? '收起提交' : expandableCommits.label}
                      </button>
                    )}
                  </div>
                </div>

                {segGit.awaitingMerge && seg.status === 'completed' && segGit.branchName && (
                  <div className="seg-git-ref-note">
                    分支参考：<code>{segGit.branchName}</code>{' '}
                    {segGit.aheadCount > 0
                      ? `尚有 ${segGit.aheadCount} 笔提交未通过 /step-finish 合并回 ${segTargetBranch}`
                      : `尚未通过 /step-finish 合并回 ${segTargetBranch}`}
                    （状态展示仍以 Markdown 文档为准）
                  </div>
                )}

                {mergeCommit && (
                  <div className="seg-merge-subject" title={mergeCommit.subject}>
                    {mergeCommit.subject}
                  </div>
                )}

                {branchCommitsOpen && expandableCommits && (
                  <div className="seg-git-commits">
                    {expandableCommits.items.map((c) => {
                      const cKey = `${seg.id}:${c.key}`;
                      const isExpanded = Boolean(expandedBranchCommitKeys[cKey]);
                      const hasBody = Boolean(c.body && c.body.trim());
                      return (
                        <div
                          key={c.key}
                          className={`git-commit-item ${isExpanded ? 'is-expanded' : ''}`}
                        >
                          <div className="git-commit-row">
                            <button
                              type="button"
                              className="git-commit-sha mono"
                              title={`在 Git 页签查看提交 ${c.shortSha} 的代码 Diff`}
                              onClick={() => {
                                if (onJumpToGit) {
                                  onJumpToGit({
                                    subTab: 'history',
                                    commitHash: c.shortSha,
                                    branchName: segGit.branchName || undefined,
                                    sourceLabel: c.taskIds[0] || seg.id,
                                  });
                                } else {
                                  onCopyCommitSha(c.shortSha, c.taskIds[0] || seg.id);
                                }
                              }}
                            >
                              <IconCommit size={10} />
                              {c.shortSha.slice(0, 7)}
                            </button>
                            {c.taskIds.length > 0 && (
                              <span className="git-commit-task mono">{c.taskIds.join(', ')}</span>
                            )}
                            <button
                              type="button"
                              className={`git-commit-subj-btn ${hasBody ? 'has-body' : ''}`}
                              title={hasBody ? `${c.subject}\n点击展开/收起提交正文` : c.subject}
                              onClick={() => {
                                if (hasBody) toggleBranchCommit(cKey);
                              }}
                            >
                              <span className="git-commit-subj">{c.subject}</span>
                              {hasBody && (
                                <span className="git-commit-caret">
                                  {isExpanded ? (
                                    <IconChevronDown size={11} />
                                  ) : (
                                    <IconChevronRight size={11} />
                                  )}
                                </span>
                              )}
                            </button>
                          </div>
                          {isExpanded && hasBody && (
                            <div
                              className="git-commit-body md-body md-compact"
                              dangerouslySetInnerHTML={{
                                __html: renderMarkdownSafe(c.body).html,
                              }}
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {seg.summary && (
              <div className="seg-kv">
                <span className="seg-kv-label">计划</span>
                <p className="seg-kv-text">{seg.summary}</p>
              </div>
            )}
            {seg.resultSummary && seg.resultSummary !== '尚未开工' && (
              <div className="seg-kv">
                <span className="seg-kv-label">结果</span>
                <p className="seg-kv-text">{seg.resultSummary}</p>
              </div>
            )}

            {/* Quick action row */}
            <div className="seg-actions">
              {canPrimaryLaunch && (
                <button
                  type="button"
                  className="chip-action chip-run"
                  disabled={isLaunching}
                  onClick={() => onLaunchSegmentSession(segTarget)}
                  title={`为中步骤 ${seg.id} 新建专属会话并发送 /step-work ${seg.id}（分支 ${expectedBranch}，每小步 ${seg.id}.K 直接提交）`}
                >
                  <IconPlusChat size={11} /> {isLaunching ? '开启中…' : '新会话施工'}
                </button>
              )}
              {!segSession && (
                <button
                  type="button"
                  className="chip-action"
                  onClick={() => onOpenSessionManager(segTarget)}
                  title="将当前会话或已有会话关联到此分段，或开启专属会话"
                >
                  <IconLink size={11} /> 关联会话
                </button>
              )}
              {canAttach && (
                <button
                  type="button"
                  className="chip-action"
                  onClick={() =>
                    onAttachContext(
                      `分段 ${seg.id} ${seg.title}`,
                      `分段 ${seg.id} ${seg.title}（状态：${seg.statusLabel}）\n摘要：${seg.summary}\n${
                        seg.readmePath ? `README：${seg.readmePath}\n` : ''
                      }${seg.planDoc ? `施工计划：${seg.planDoc}` : ''}`,
                    )
                  }
                  title="作为上下文附带到当前对话的下一条消息"
                >
                  <IconAttach size={12} /> 附带到当前对话
                </button>
              )}
              {seg.planDoc && (
                <button
                  type="button"
                  className="chip-action chip-plan"
                  onClick={() => onOpenDoc(seg.planDoc!, `${seg.id} 施工计划`)}
                >
                  <IconBook size={12} /> 施工计划
                </button>
              )}
              {seg.guideDoc && (
                <button
                  type="button"
                  className="chip-action chip-design"
                  onClick={() => onOpenDoc(seg.guideDoc!, `${seg.id} 流程导读`)}
                >
                  <IconFile size={12} /> 流程导读
                </button>
              )}
              {seg.readmePath && (
                <button
                  type="button"
                  className="chip-action"
                  onClick={() => onOpenDoc(seg.readmePath!, `${seg.id} README`)}
                >
                  <IconFile size={12} /> 段 README
                </button>
              )}
            </div>

            {/* N.M.K Tasks & Commit Records */}
            {seg.tasks.length > 0 && (
              <div className="seg-tasks">
                <div className="seg-sub-label">任务与提交记录（{seg.tasks.length}）</div>
                <div className="task-list">
                  {seg.tasks.map((t) => {
                    const commits = t.commits || [];
                    const primaryCommit = commits.length > 0 ? commits[commits.length - 1] : null;
                    const extraCommits = commits.length > 1 ? commits.length - 1 : 0;
                    const taskKey = `${seg.id}:${t.id}`;
                    const isCommitOpen = Boolean(expandedTaskCommits[taskKey]);
                    const hasDocResult = Boolean(t.result && t.result !== '尚未开工');
                    const commitResultFallback =
                      !hasDocResult && primaryCommit
                        ? stripCommitScopePrefix(primaryCommit.subject)
                        : '';
                    const commitTooltip = primaryCommit
                      ? `${commits
                          .map((c) => `${c.shortSha} ${c.subject}`)
                          .join('\n')}\n点击展开/收起完整 Git 提交正文`
                      : '';
                    const showUncommittedChip = Boolean(
                      !primaryCommit && isGitRepo && segGit?.branchName && !segGit?.merged,
                    );
                    const trimmedDocLabel = (t.docLabel || '').trim();
                    const isGenericDocLabel =
                      !trimmedDocLabel ||
                      /^(?:待施工|见提交|见\s*commit|[-—–]+)$/i.test(trimmedDocLabel);
                    const showPendingTag =
                      !t.docPath &&
                      !primaryCommit &&
                      !showUncommittedChip &&
                      !(isGenericDocLabel && (hasDocResult || seg.status === 'completed'));
                    const pendingTagText =
                      trimmedDocLabel && !/^[-—–]+$/.test(trimmedDocLabel)
                        ? trimmedDocLabel
                        : '待施工';

                    const isTaskHighlighted = highlightedTaskId === t.id;
                    const isTaskTarget = focusTaskId === t.id;

                    return (
                      <div
                        key={t.id}
                        ref={isTaskTarget ? focusedTaskRef : undefined}
                        className={`task-row ${primaryCommit ? 'has-commit' : ''} ${
                          isCommitOpen ? 'is-commit-open' : ''
                        } ${isTaskHighlighted ? 'is-task-focused' : ''}`}
                      >
                        <div className="task-row-head">
                          <span className="task-id mono">{t.id}</span>
                          <div className="task-content">
                            <div className="task-plan">{t.plan}</div>
                            {hasDocResult ? (
                              <div className="task-result">{t.result}</div>
                            ) : commitResultFallback ? (
                              <div className="task-result task-result-commit">
                                {commitResultFallback}
                              </div>
                            ) : null}
                          </div>
                          <div className="task-row-right">
                            {primaryCommit ? (
                              <div className="task-commit-actions">
                                <button
                                  type="button"
                                  className={`task-commit-chip is-committed mono ${
                                    primaryCommit.merged ? 'is-merged' : 'is-branch'
                                  } ${isCommitOpen ? 'is-open' : ''}`}
                                  title={commitTooltip}
                                  onClick={() => toggleTaskCommit(taskKey)}
                                >
                                  <IconCommit size={10} />
                                  <span>
                                    {primaryCommit.shortSha.slice(0, 7)}
                                    {extraCommits > 0 ? ` +${extraCommits}` : ''}
                                  </span>
                                  {isCommitOpen ? (
                                    <IconChevronDown size={10} />
                                  ) : (
                                    <IconChevronRight size={10} />
                                  )}
                                </button>
                                {onJumpToGit && (
                                  <button
                                    type="button"
                                    className="task-git-jump-btn"
                                    title={`在 Git 页签查看 ${t.id} 提交 ${primaryCommit.shortSha.slice(0, 7)} 的 Diff`}
                                    onClick={() =>
                                      onJumpToGit({
                                        subTab: 'history',
                                        commitHash: primaryCommit.sha || primaryCommit.shortSha,
                                        branchName: primaryCommit.onBranch || undefined,
                                        sourceLabel: `小步 ${t.id}`,
                                      })
                                    }
                                  >
                                    <IconBranch size={10} />
                                  </button>
                                )}
                              </div>
                            ) : (
                              showUncommittedChip && (
                                <span
                                  className="task-commit-chip is-uncommitted"
                                  title={`规范要求每小步独立验收后单笔提交：type(${t.id}): 摘要（正文写施工结果）`}
                                >
                                  待提交
                                </span>
                              )
                            )}
                            {t.docPath ? (
                              <button
                                type="button"
                                className="task-doc-link"
                                title={t.docLabel || '记录'}
                                onClick={() => onOpenDoc(t.docPath!, `${t.id} ${t.docLabel}`)}
                              >
                                {t.docLabel || '记录'}
                              </button>
                            ) : showPendingTag ? (
                              <span className="task-pending-tag" title={pendingTagText}>
                                {pendingTagText}
                              </span>
                            ) : null}
                          </div>
                        </div>

                        {isCommitOpen && commits.length > 0 && (
                          <div className="task-commit-drawer">
                            {commits.map((c) => (
                              <div key={c.sha || c.shortSha} className="commit-msg-card">
                                <div className="commit-msg-head">
                                  <button
                                    type="button"
                                    className="commit-msg-sha is-clickable mono"
                                    title={`在 Git 页签查看提交 ${c.shortSha} 的改动与 Diff`}
                                    onClick={() => {
                                      if (onJumpToGit) {
                                        onJumpToGit({
                                          subTab: 'history',
                                          commitHash: c.sha || c.shortSha,
                                          branchName: c.onBranch || undefined,
                                          sourceLabel: `小步 ${t.id}`,
                                        });
                                      } else {
                                        onCopyCommitSha(c.shortSha, t.id);
                                      }
                                    }}
                                  >
                                    {c.shortSha.slice(0, 7)}
                                  </button>
                                  <span className="commit-msg-subject" title={c.subject}>
                                    {c.subject}
                                  </span>
                                  {c.timestamp > 0 && (
                                    <span className="commit-msg-time muted-tiny">
                                      {formatRelativeTime(c.timestamp)}
                                    </span>
                                  )}
                                  {onJumpToGit && (
                                    <button
                                      type="button"
                                      className="commit-msg-git-btn"
                                      title={`跳转到 Git 页签查看此提交 Diff`}
                                      onClick={() =>
                                        onJumpToGit({
                                          subTab: 'history',
                                          commitHash: c.sha || c.shortSha,
                                          branchName: c.onBranch || undefined,
                                          sourceLabel: `小步 ${t.id}`,
                                        })
                                      }
                                    >
                                      看 Diff →
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    className="git-copy-mini-btn"
                                    title={`复制提交 ${c.shortSha}`}
                                    onClick={() => onCopyCommitSha(c.shortSha, t.id)}
                                  >
                                    <IconCopy size={10} />
                                  </button>
                                </div>
                                {c.body && c.body.trim() ? (
                                  <div
                                    className="commit-msg-body md-body md-compact"
                                    dangerouslySetInnerHTML={{
                                      __html: renderMarkdownSafe(c.body).html,
                                    }}
                                  />
                                ) : (
                                  <div className="commit-msg-empty">
                                    仅单行提交标题（无正文说明）
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Extra docs in segment */}
            {(nonLogDocs.length > 0 || logDocs.length > 0) && (
              <div className="seg-docs">
                {nonLogDocs.length > 0 && (
                  <div className="seg-doc-chips">
                    {nonLogDocs.map((d: DocRef) => (
                      <button
                        key={d.path}
                        type="button"
                        className={`doc-chip cat-${d.category}`}
                        onClick={() => onOpenDoc(d.path, d.title)}
                      >
                        <IconFile size={11} />
                        <span>{d.title}</span>
                      </button>
                    ))}
                  </div>
                )}
                {logDocs.length > 0 && seg.tasks.length === 0 && (
                  <div className="seg-doc-chips">
                    {logDocs.map((d: DocRef) => (
                      <button
                        key={d.path}
                        type="button"
                        className="doc-chip cat-log"
                        onClick={() => onOpenDoc(d.path, d.title)}
                      >
                        <IconFile size={11} />
                        <span>{d.title}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="step-detail">
      {/* Header */}
      <div className="detail-header">
        <div className="detail-header-top">
          {showBackButton && (
            <button type="button" className="icon-btn" onClick={onBack} title="返回路线图">
              <IconArrowLeft size={15} />
            </button>
          )}
          <span className="step-num-lg mono">{String(step.id).padStart(2, '0')}</span>
          <div className="detail-title-wrap">
            <div className="detail-title-line">
              <h2 className="detail-title">{step.title}</h2>
              {step.milestone && <span className="milestone-badge mono">{step.milestone}</span>}
            </div>
            <div className="detail-meta-line">
              <span className={`status-badge badge-${step.status}`}>{step.statusLabel}</span>
              <span className="mono muted-tiny">
                {step.counts.completed}/{step.counts.total} 段已完成
              </span>
              {step.updatedAt && <span className="mono muted-tiny">更新 {step.updatedAt}</span>}
            </div>
          </div>
          <div className="detail-header-actions">
            {canAttach && (
              <button
                type="button"
                className="icon-btn"
                title="附带步骤上下文到对话"
                onClick={() =>
                  onAttachContext(
                    `步骤 ${step.id}：${step.title}`,
                    `步骤 ${step.id}：${step.title}（${step.statusLabel}）\n摘要：${step.summary}\nREADME：${step.readmePath}`,
                  )
                }
              >
                <IconAttach size={14} />
              </button>
            )}
            {step.readmePath && (
              <button
                type="button"
                className="icon-btn"
                title="在 AGY 侧栏打开 README 源文件"
                onClick={() => onOpenNativeFile(step.readmePath)}
              >
                <IconExternal size={14} />
              </button>
            )}
          </div>
        </div>

        {/* Sub-tabs */}
        <div className="subtab-bar">
          <button
            type="button"
            className={`subtab-btn ${subTab === 'overview' ? 'is-active' : ''}`}
            onClick={() => setSubTab('overview')}
          >
            概览与分段 <span className="pill-num mono">{step.segments.length}</span>
          </button>
          <button
            type="button"
            className={`subtab-btn ${subTab === 'docs' ? 'is-active' : ''}`}
            onClick={() => setSubTab('docs')}
          >
            计划与笔记 <span className="pill-num mono">{step.docs.length}</span>
          </button>
          {step.readmePath && (
            <button
              type="button"
              className={`subtab-btn ${subTab === 'readme' ? 'is-active' : ''}`}
              onClick={() => setSubTab('readme')}
            >
              完整 README
            </button>
          )}
        </div>
      </div>

      {/* Sub-tab body */}
      {subTab === 'readme' ? (
        <div className="step-readme-pane">
          <DocReader
            doc={readmeDoc}
            titleOverride={`步骤 ${step.id} README`}
            loading={readmeLoading}
            error={readmeError}
            embedded={true}
            canGoBack={false}
            canMessage={canMessage}
            canAttach={canAttach}
            showCloseButton={false}
            onGoBack={() => setSubTab('overview')}
            onClose={() => setSubTab('overview')}
            onNavigateRelativeDoc={(rel) => onOpenDoc(rel)}
            onLoadLocalAsset={onLoadLocalAsset}
            onOpenExternalUrl={onOpenExternalUrl}
            onOpenNativeFile={onOpenNativeFile}
            onAttachContext={onAttachContext}
            onSendMessage={onSendMessage}
            onCopyText={onCopyText}
          />
        </div>
      ) : (
      <div className="view-scroll detail-scroll">
        {subTab === 'overview' && (
          <>
            {/* Major Step Git Branch & Two-Tier Closeout Bar (optional auxiliary reference; hidden if no Git trace) */}
            {step.gitRepo?.isGitRepo &&
              step.git &&
              (step.git.branchName || step.git.mergeCommit) && (() => {
                const stepGit = step.git!;
                const baseBranch = step.gitRepo?.baseBranch || 'main';
                const stepMergeCommit = stepGit.mergeCommit || null;
                const allSegmentsReady =
                  step.counts.total > 0 &&
                  pendingCount === 0 &&
                  stepGit.activeSegmentBranches.length === 0;
                const stepExpandable =
                  stepGit.branchCommits.length > 0
                    ? {
                        label: `分支记录 (${stepGit.branchCommits.length})`,
                        items: stepGit.branchCommits.map((c) => ({
                          key: c.sha,
                          shortSha: c.shortSha,
                          subject: c.subject,
                          body: c.body || '',
                          segmentId: c.segmentId || null,
                          taskIds: c.taskIds,
                        })),
                      }
                    : stepMergeCommit && stepMergeCommit.commits.length > 0
                      ? {
                          label: `合入分段 (${stepMergeCommit.commits.length})`,
                          items: stepMergeCommit.commits.map((c, idx) => ({
                            key: `${c.shortSha}-${idx}`,
                            shortSha: c.shortSha,
                            subject: c.subject,
                            body: c.body || '',
                            segmentId: c.segmentId || null,
                            taskIds: c.taskIds,
                          })),
                        }
                      : null;

                return (
                  <section
                    className={`seg-git-bar step-git-bar ${
                      stepGit.isCurrent
                        ? 'is-current-branch'
                        : stepGit.awaitingMerge
                          ? 'is-awaiting-merge'
                          : stepMergeCommit
                            ? 'is-merged-chain'
                            : ''
                    }`}
                  >
                    <div className="seg-git-row">
                      <div className="seg-git-left">
                        <span className="step-git-label">大步骤分支</span>
                        {stepGit.branchName && (
                          <>
                            <button
                              type="button"
                              className={`git-branch-pill is-clickable mono ${
                                stepGit.isCurrent
                                  ? 'is-current'
                                  : stepGit.merged
                                    ? 'is-merged'
                                    : 'is-active'
                              }`}
                              title={`在 Git 页签查看大步骤分支 ${stepGit.branchName}`}
                              onClick={() =>
                                onJumpToGit?.({
                                  subTab: 'history',
                                  branchName: stepGit.branchName || undefined,
                                  commitHash: stepGit.headSha || undefined,
                                  sourceLabel: `大步骤分支 ${stepGit.branchName}`,
                                })
                              }
                            >
                              <IconBranch size={11} />
                              {stepGit.branchName}
                            </button>
                            <span
                              className={`git-state-tag ${
                                stepGit.isCurrent
                                  ? 'is-current'
                                  : stepGit.merged
                                    ? 'is-merged'
                                    : 'is-active'
                              }`}
                            >
                              {stepGit.awaitingMerge
                                ? stepGit.isCurrent
                                  ? `当前分支 · 未合入 ${baseBranch}`
                                  : `未合入 ${baseBranch}`
                                : stepGit.isCurrent
                                  ? '当前分支'
                                  : stepGit.merged
                                    ? `已合入 ${baseBranch}`
                                    : '已分叉'}
                            </span>
                            {stepGit.aheadCount > 0 && (
                              <button
                                type="button"
                                className="git-ahead-tag is-clickable mono"
                                title={`在 Git 页签查看 ${stepGit.branchName} 领先 ${baseBranch} 的 ${stepGit.aheadCount} 笔提交`}
                                onClick={() =>
                                  onJumpToGit?.({
                                    subTab: 'history',
                                    branchName: stepGit.branchName || undefined,
                                    commitHash: stepGit.headSha || undefined,
                                    sourceLabel: `大步骤分支 ${stepGit.branchName}`,
                                  })
                                }
                              >
                                +{stepGit.aheadCount} 提交
                              </button>
                            )}
                            {stepGit.isCurrent && workingDirtyCount > 0 && onJumpToGit && (
                              <button
                                type="button"
                                className="git-dirty-jump-tag mono"
                                title={`当前工作区有 ${workingDirtyCount} 个本地变更`}
                                onClick={() =>
                                  onJumpToGit({
                                    subTab: 'changes',
                                    sourceLabel: `工作区变更 (${workingDirtyCount})`,
                                  })
                                }
                              >
                                工作区 {workingDirtyCount} 改动 →
                              </button>
                            )}
                          </>
                        )}

                        {stepMergeCommit && (
                          <>
                            <button
                              type="button"
                              className="git-merge-pill mono"
                              title={`在 Git 页签查看步骤 ${step.id} 合入 ${baseBranch} 的合并提交 ${stepMergeCommit.shortSha}：${stepMergeCommit.subject}`}
                              onClick={() => {
                                if (onJumpToGit) {
                                  onJumpToGit({
                                    subTab: 'history',
                                    commitHash: stepMergeCommit.sha || stepMergeCommit.shortSha,
                                    sourceLabel: `步骤 ${step.id} 合入`,
                                  });
                                } else {
                                  onCopyCommitSha(stepMergeCommit.shortSha, `步骤 ${step.id}`);
                                }
                              }}
                            >
                              <IconMerge size={11} />
                              <span>
                                已合入 {baseBranch} · {stepMergeCommit.shortSha.slice(0, 7)}
                              </span>
                            </button>
                            <button
                              type="button"
                              className="git-copy-mini-btn"
                              title={`复制合并提交 SHA：${stepMergeCommit.shortSha}`}
                              onClick={() =>
                                onCopyCommitSha(stepMergeCommit.shortSha, `步骤 ${step.id}`)
                              }
                            >
                              <IconCopy size={10} />
                            </button>
                          </>
                        )}
                      </div>

                      <div className="seg-git-right">
                        {step.counts.total > 0 && stepGit.branchName && !stepGit.merged && (
                          <span
                            className={`git-progress-pill mono ${
                              stepGit.mergedSegmentCount >= step.counts.total
                                ? 'is-complete'
                                : stepGit.mergedSegmentCount > 0
                                  ? 'is-partial'
                                  : ''
                            }`}
                            title={`已有 ${stepGit.mergedSegmentCount}/${step.counts.total} 个中步骤合入 ${stepGit.branchName}`}
                          >
                            已合入段 {stepGit.mergedSegmentCount}/{step.counts.total}
                          </span>
                        )}
                        {stepGit.awaitingMerge && stepGit.branchName && (
                          <>
                            <button
                              type="button"
                              className={`git-closeout-btn ${allSegmentsReady ? '' : 'is-warn'}`}
                              title={
                                allSegmentsReady
                                  ? `执行 /step-finish ${step.id}：整步验收并将 ${stepGit.branchName} 合并回 ${baseBranch}`
                                  : `执行 /step-finish ${step.id}（注意：仍有 ${pendingCount} 段未完成${
                                      stepGit.activeSegmentBranches.length > 0
                                        ? `，未合入子分支：${stepGit.activeSegmentBranches.join('、')}`
                                        : ''
                                    }）`
                              }
                              onClick={() =>
                                onCloseoutStep({
                                  stepId: step.id,
                                  stepTitle: step.title,
                                  branchName: stepGit.branchName!,
                                  baseBranch,
                                  commitSha: stepGit.headSha,
                                  stepReadmePath: step.readmePath,
                                  roadmapDoc,
                                  mergedSegmentCount: stepGit.mergedSegmentCount,
                                  totalSegmentCount: step.counts.total,
                                  activeSegmentBranches: stepGit.activeSegmentBranches,
                                })
                              }
                            >
                              <IconMerge size={11} />
                              <span>步骤收官</span>
                            </button>
                            <button
                              type="button"
                              className="git-copy-mini-btn"
                              title={`复制 /step-finish ${step.id} 命令`}
                              onClick={() =>
                                onCopyStepCommand(
                                  buildStepFinishCommand({ stepId: step.id }),
                                  `步骤 ${step.id} 收官命令`,
                                )
                              }
                            >
                              <IconCopy size={11} />
                            </button>
                          </>
                        )}
                        {stepExpandable && (
                          <button
                            type="button"
                            className={`git-commits-toggle ${expandedStepCommits ? 'is-open' : ''}`}
                            onClick={() => setExpandedStepCommits((v) => !v)}
                          >
                            {expandedStepCommits ? '收起记录' : stepExpandable.label}
                          </button>
                        )}
                      </div>
                    </div>

                    {stepGit.awaitingMerge && step.status === 'completed' && stepGit.branchName && (
                      <div className="seg-git-ref-note">
                        分支参考：<code>{stepGit.branchName}</code> 尚有 {stepGit.aheadCount}{' '}
                        笔提交未通过 <code>/step-finish {step.id}</code> 合并回{' '}
                        <code>{baseBranch}</code>（状态展示仍以 Markdown 文档为准）
                      </div>
                    )}

                    {stepMergeCommit && (
                      <div className="seg-merge-subject" title={stepMergeCommit.subject}>
                        {stepMergeCommit.subject}
                      </div>
                    )}

                    {expandedStepCommits && stepExpandable && (
                      <div className="seg-git-commits">
                        {stepExpandable.items.map((c) => {
                          const cKey = `step-${step.id}:${c.key}`;
                          const isExpanded = Boolean(expandedBranchCommitKeys[cKey]);
                          const hasBody = Boolean(c.body && c.body.trim());
                          return (
                            <div
                              key={c.key}
                              className={`git-commit-item ${isExpanded ? 'is-expanded' : ''}`}
                            >
                              <div className="git-commit-row">
                                <button
                                  type="button"
                                  className="git-commit-sha mono"
                                  title={`在 Git 页签查看提交 ${c.shortSha} 的代码 Diff`}
                                  onClick={() => {
                                    if (onJumpToGit) {
                                      onJumpToGit({
                                        subTab: 'history',
                                        commitHash: c.shortSha,
                                        branchName: stepGit.branchName || undefined,
                                        sourceLabel: c.segmentId
                                          ? `分段 ${c.segmentId}`
                                          : `步骤 ${step.id}`,
                                      });
                                    } else {
                                      onCopyCommitSha(c.shortSha, `步骤 ${step.id}`);
                                    }
                                  }}
                                >
                                  <IconCommit size={10} />
                                  {c.shortSha.slice(0, 7)}
                                </button>
                                {c.segmentId && (
                                  <button
                                    type="button"
                                    className="git-commit-seg-btn mono"
                                    title={`展开定位到中步骤 ${c.segmentId}`}
                                    onClick={() => {
                                      setSegFilter('all');
                                      setExpandedSegId(c.segmentId);
                                    }}
                                  >
                                    {c.segmentId}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className={`git-commit-subj-btn ${hasBody ? 'has-body' : ''}`}
                                  title={
                                    hasBody ? `${c.subject}\n点击展开/收起提交正文` : c.subject
                                  }
                                  onClick={() => {
                                    if (hasBody) toggleBranchCommit(cKey);
                                  }}
                                >
                                  <span className="git-commit-subj">{c.subject}</span>
                                  {hasBody && (
                                    <span className="git-commit-caret">
                                      {isExpanded ? (
                                        <IconChevronDown size={11} />
                                      ) : (
                                        <IconChevronRight size={11} />
                                      )}
                                    </span>
                                  )}
                                </button>
                              </div>
                              {isExpanded && hasBody && (
                                <div
                                  className="git-commit-body md-body md-compact"
                                  dangerouslySetInnerHTML={{
                                    __html: renderMarkdownSafe(c.body).html,
                                  }}
                                />
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>
                );
              })()}

            {/* Plan vs Result Switcher Card */}
            {(planHtml || resultHtml) && (
              <section className="prose-switch-card">
                <div className="prose-switch-head">
                  <button
                    type="button"
                    className={`prose-tab ${proseMode === 'plan' ? 'is-active' : ''}`}
                    onClick={() => setProseMode('plan')}
                  >
                    计划（目标 / 做法 / 红线）
                  </button>
                  <button
                    type="button"
                    className={`prose-tab ${proseMode === 'result' ? 'is-active' : ''}`}
                    onClick={() => setProseMode('result')}
                  >
                    结果（实测与现状）
                  </button>
                </div>
                <div
                  className={`md-body md-compact ${proseExpanded ? '' : 'is-clamped'}`}
                  dangerouslySetInnerHTML={{
                    __html: proseMode === 'plan' ? planHtml : resultHtml || '<p>尚未开工。</p>',
                  }}
                />
                <button
                  type="button"
                  className="prose-expand-btn"
                  onClick={() => setProseExpanded((v) => !v)}
                >
                  {proseExpanded ? '收起正文' : '展开全部计划 / 结果'}
                </button>
              </section>
            )}

            {/* Segments section */}
            <section className="detail-section">
              <div className="section-head-row">
                <div className="section-head-left">
                  <h3 className="section-heading">施工分段</h3>
                  {step.status !== 'completed' && pendingCount > 0 && (
                    <button
                      type="button"
                      className="step-start-btn"
                      disabled={launchingStepId === step.id}
                      title={
                        canLaunchSession
                          ? `自动发起新会话执行 /step-work ${step.id}（从 main 分叉出 ${step.git?.branchName || buildDefaultStepBranch(step.id)} 并按顺序推进未完成分段；若不支持则复制到剪贴板）`
                          : `复制 /step-work ${step.id} 启动指令到剪贴板（从 main 分叉出 ${step.git?.branchName || buildDefaultStepBranch(step.id)} 并按顺序推进未完成分段）`
                      }
                      onClick={() =>
                        onStartStep({
                          stepId: step.id,
                          stepTitle: step.title,
                          stepBranchName:
                            step.git?.branchName || buildDefaultStepBranch(step.id),
                          readmePath: step.readmePath,
                          summary: step.summary,
                          pendingSegments: step.segments
                            .filter(
                              (s) =>
                                s.status === 'in_progress' ||
                                s.status === 'planned' ||
                                s.status === 'partial',
                            )
                            .map((s) => ({ id: s.id, title: s.title })),
                        })
                      }
                    >
                      <IconPlay size={10} />
                      <span>{launchingStepId === step.id ? '启动中…' : '启动整步'}</span>
                    </button>
                  )}
                </div>
                <div className="mini-filter-row">
                  <button
                    type="button"
                    className={`mini-filter ${segFilter === 'all' ? 'is-active' : ''}`}
                    onClick={() => setSegFilter('all')}
                  >
                    全部 {step.counts.total}
                  </button>
                  {pendingCount > 0 && (
                    <button
                      type="button"
                      className={`mini-filter ${segFilter === 'pending' ? 'is-active' : ''}`}
                      onClick={() => setSegFilter('pending')}
                    >
                      未完 {pendingCount}
                    </button>
                  )}
                  <button
                    type="button"
                    className={`mini-filter ${segFilter === 'done' ? 'is-active' : ''}`}
                    onClick={() => setSegFilter('done')}
                  >
                    已收官 {step.counts.completed}
                  </button>
                </div>
              </div>

              <div className="seg-list">
                {filteredSegments.length === 0 ? (
                  <div className="empty-box">该筛选下无分段</div>
                ) : (
                  filteredSegments.map(renderSegCard)
                )}
              </div>
            </section>
          </>
        )}

        {subTab === 'docs' && (
          <div className="docs-group-stack">
            {docsByGroup.length === 0 ? (
              <div className="empty-box">本步骤暂无登记的计划或关联笔记</div>
            ) : (
              docsByGroup.map((grp) => (
                <section key={grp.key} className="doc-group-section">
                  <div className="doc-group-title">
                    <span className={`cat-dot cat-dot-${grp.key}`} />
                    <span>{grp.label}</span>
                    <span className="pill-num mono">{grp.items.length}</span>
                  </div>
                  <div className="doc-card-list">
                    {grp.items.map((doc) => (
                      <button
                        key={doc.path}
                        type="button"
                        className="doc-row-card"
                        onClick={() => onOpenDoc(doc.path, doc.title)}
                      >
                        <span className={`doc-cat-pill cat-${doc.category}`}>{grp.badge}</span>
                        <div className="doc-row-main">
                          <div className="doc-row-title">{doc.title}</div>
                          <div className="doc-row-path mono">
                            {doc.segmentId ? `[${doc.segmentId}] ` : ''}
                            {doc.scope === 'notes' ? '专题笔记 · ' : ''}
                            {doc.path}
                          </div>
                        </div>
                        <IconChevronRight size={13} className="doc-row-arrow" />
                      </button>
                    ))}
                  </div>
                </section>
              ))
            )}
          </div>
        )}
      </div>
      )}
    </div>
  );
};
