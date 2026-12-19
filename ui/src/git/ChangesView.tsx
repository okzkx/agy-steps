import React, { useState } from 'react';
import type { SegmentDetail } from '../types';
import type { ParsedDiffData, WorkingFileEntry, WorkingStatus } from './gitTypes';
import type { IndexedBranchLink } from './stepLinks';
import { DiffViewer } from './DiffViewer';
import {
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconMinus,
  IconPlus,
  IconSparkle,
  IconStepLink,
  IconUndo,
} from './GitIcons';

export interface SelectedWorkingFile {
  path: string;
  section: 'staged' | 'unstaged' | 'untracked' | 'conflicted';
  origPath?: string;
}

interface ChangesViewProps {
  status: WorkingStatus | null;
  selected: SelectedWorkingFile | null;
  diff: ParsedDiffData | null;
  diffLoading: boolean;
  diffError: string | null;
  diffMode: 'unified' | 'split';
  ignoreWhitespace: boolean;
  canAttachContext: boolean;
  canSendMessage: boolean;
  canOpenFile: boolean;
  autoCommitAvailable: boolean;
  autoCommitRunning: boolean;
  autoPush: boolean;
  busy: boolean;
  activeBranchLink?: IndexedBranchLink | null;
  activeSegmentDetail?: SegmentDetail | null;
  onJumpToTask?: (stepId: number, segmentId?: string, taskId?: string) => void;
  onSelectFile: (file: WorkingFileEntry) => void;
  onStage: (paths: string[], all?: boolean) => Promise<void>;
  onUnstage: (paths: string[], all?: boolean) => Promise<void>;
  onDiscard: (paths: string[], untracked: boolean) => Promise<void>;
  onCommit: (message: string, amend: boolean) => Promise<void>;
  onToggleAutoPush: () => void;
  onAutoCommitSplit: () => Promise<void>;
  onChangeDiffMode: (mode: 'unified' | 'split') => void;
  onToggleIgnoreWhitespace: () => void;
  onLoadFullDiff: () => void;
  onOpenInAgy: (fileUri: string) => void;
  onAttachToChat: (diff: ParsedDiffData) => void;
  onAskAiReview: (diff: ParsedDiffData) => void;
  onViewFileHistory: (filePath: string) => void;
  onSwitchToHistory: () => void;
}

function splitPath(p: string) {
  const idx = p.lastIndexOf('/');
  if (idx === -1) return { dir: '', base: p };
  return { dir: p.slice(0, idx + 1), base: p.slice(idx + 1) };
}

function statusTone(status: string): string {
  const s = status[0];
  if (s === 'A') return 'st-add';
  if (s === 'D') return 'st-del';
  if (s === 'R' || s === 'C') return 'st-rename';
  if (s === 'U' || s === '?') return 'st-untracked';
  return 'st-mod';
}

export const ChangesView: React.FC<ChangesViewProps> = ({
  status,
  selected,
  diff,
  diffLoading,
  diffError,
  diffMode,
  ignoreWhitespace,
  canAttachContext,
  canSendMessage,
  canOpenFile,
  autoCommitAvailable,
  autoCommitRunning,
  autoPush,
  busy,
  activeBranchLink,
  activeSegmentDetail,
  onJumpToTask,
  onSelectFile,
  onStage,
  onUnstage,
  onDiscard,
  onCommit,
  onToggleAutoPush,
  onAutoCommitSplit,
  onChangeDiffMode,
  onToggleIgnoreWhitespace,
  onLoadFullDiff,
  onOpenInAgy,
  onAttachToChat,
  onAskAiReview,
  onViewFileHistory,
  onSwitchToHistory,
}) => {
  const [commitMsg, setCommitMsg] = useState('');
  const [amend, setAmend] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [sendingAutoCommit, setSendingAutoCommit] = useState(false);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [confirmDiscardKey, setConfirmDiscardKey] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const toggleSection = (key: string) => {
    setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleCommitSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!commitMsg.trim() || committing) return;
    setCommitError(null);
    setCommitting(true);
    try {
      await onCommit(commitMsg.trim(), amend);
      setCommitMsg('');
      setAmend(false);
    } catch (err) {
      setCommitError(err instanceof Error ? err.message : String(err));
    } finally {
      setCommitting(false);
    }
  };

  const staged = status?.staged || [];
  const unstaged = status?.unstaged || [];
  const untracked = status?.untracked || [];
  const conflicted = status?.conflicted || [];
  const totalDirty = status?.counts.total || 0;
  const unstagedAll = [...unstaged, ...untracked];

  const uncommittedTasks = (activeSegmentDetail?.tasks || []).filter(
    (t) => !t.commits || t.commits.length === 0,
  );

  const isFileSelected = (f: WorkingFileEntry) =>
    selected?.path === f.path && selected?.section === f.section;

  const renderFileRow = (f: WorkingFileEntry) => {
    const { dir, base } = splitPath(f.path);
    const key = `${f.section}:${f.path}`;
    const isConfirming = confirmDiscardKey === key;

    return (
      <div
        key={key}
        className={`file-row ${isFileSelected(f) ? 'is-selected' : ''}`}
        onClick={() => onSelectFile(f)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelectFile(f);
          }
        }}
      >
        <span className={`status-glyph mono ${statusTone(f.status)}`}>{f.status}</span>
        <span className="file-label" title={f.origPath ? `${f.origPath} → ${f.path}` : f.path}>
          <span className="file-base">{base}</span>
          {dir && <span className="file-dir mono">{dir}</span>}
        </span>

        {(f.additions > 0 || f.deletions > 0) && !isConfirming && (
          <span className="file-stats mono">
            {f.additions > 0 && <span className="stat-add">+{f.additions}</span>}
            {f.deletions > 0 && <span className="stat-del">-{f.deletions}</span>}
          </span>
        )}

        <div className="row-actions" onClick={(e) => e.stopPropagation()}>
          {isConfirming ? (
            <div className="inline-confirm">
              <button
                type="button"
                className="mini-btn danger"
                disabled={busy}
                onClick={async () => {
                  await onDiscard([f.path], f.section === 'untracked');
                  setConfirmDiscardKey(null);
                }}
              >
                确认丢弃
              </button>
              <button
                type="button"
                className="mini-btn"
                onClick={() => setConfirmDiscardKey(null)}
              >
                取消
              </button>
            </div>
          ) : (
            <>
              {f.section === 'staged' ? (
                <button
                  type="button"
                  className="icon-btn"
                  title="取消暂存 (Unstage)"
                  disabled={busy}
                  onClick={() => onUnstage([f.path])}
                >
                  <IconMinus size={12} />
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="icon-btn"
                    title="暂存 (Stage)"
                    disabled={busy}
                    onClick={() => onStage([f.path])}
                  >
                    <IconPlus size={12} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn danger-hover"
                    title={f.section === 'untracked' ? '删除未跟踪文件' : '丢弃本地修改'}
                    disabled={busy}
                    onClick={() => setConfirmDiscardKey(key)}
                  >
                    <IconUndo size={12} />
                  </button>
                </>
              )}
            </>
          )}
        </div>
      </div>
    );
  };

  const extraDiffActions =
    selected && selected.section !== 'conflicted' ? (
      selected.section === 'staged' ? (
        <button
          type="button"
          className="tool-btn"
          disabled={busy}
          onClick={() => onUnstage([selected.path])}
          title="取消暂存此文件"
        >
          <IconMinus size={12} />
          <span className="btn-label">取消暂存</span>
        </button>
      ) : (
        <button
          type="button"
          className="tool-btn"
          disabled={busy}
          onClick={() => onStage([selected.path])}
          title="暂存此文件"
        >
          <IconPlus size={12} />
          <span className="btn-label">暂存</span>
        </button>
      )
    ) : null;

  return (
    <div className="workbench-split changes-layout">
      <aside className="side-list-pane">
        {/* Active Step / Segment Context Banner (when current branch maps to a Steps step or segment) */}
        {activeBranchLink && (
          <div className="changes-step-banner">
            <div className="changes-step-head">
              <span className="changes-step-id mono">
                <IconStepLink size={11} />
                {activeBranchLink.kind === 'segment'
                  ? activeBranchLink.segment.id
                  : `步骤 ${String(activeBranchLink.stepId).padStart(2, '0')}`}
              </span>
              <span
                className="changes-step-title"
                title={
                  activeBranchLink.kind === 'segment'
                    ? activeBranchLink.segment.title
                    : activeBranchLink.stepTitle
                }
              >
                {activeBranchLink.kind === 'segment'
                  ? activeBranchLink.segment.title
                  : activeBranchLink.stepTitle}
              </span>
              {onJumpToTask && (
                <button
                  type="button"
                  className="mini-btn"
                  onClick={() =>
                    onJumpToTask(
                      activeBranchLink.stepId,
                      activeBranchLink.kind === 'segment'
                        ? activeBranchLink.segment.id
                        : undefined,
                    )
                  }
                  title={
                    activeBranchLink.kind === 'segment'
                      ? '跳转到该分段任务单'
                      : '跳转到该大步骤详情'
                  }
                >
                  {activeBranchLink.kind === 'segment' ? '看任务单' : '看步骤'}
                </button>
              )}
            </div>
            {activeBranchLink.kind === 'segment' && uncommittedTasks.length > 0 && (
              <div className="changes-task-chips">
                <span className="changes-task-label">待提交小步:</span>
                {uncommittedTasks.slice(0, 4).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className="changes-task-fill-chip mono"
                    title={`点击填入提交模板：feat(${t.id}): ${t.plan}`}
                    onClick={() => {
                      const summary = t.plan.slice(0, 42);
                      setCommitMsg(`feat(${t.id}): ${summary}`);
                    }}
                  >
                    {t.id}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Compact Commit Composer */}
        <form className="commit-box" onSubmit={handleCommitSubmit}>
          <textarea
            className="commit-textarea"
            rows={2}
            value={commitMsg}
            onChange={(e) => setCommitMsg(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                handleCommitSubmit();
              }
            }}
            placeholder={
              staged.length > 0
                ? `提交信息（将提交 ${staged.length} 个已暂存文件，Ctrl+Enter）`
                : '输入提交信息（请先暂存变更，或勾选 Amend）'
            }
          />
          <div className="commit-bar">
            <div className="commit-toggles">
              <label className="amend-toggle">
                <input
                  type="checkbox"
                  checked={amend}
                  onChange={(e) => setAmend(e.target.checked)}
                />
                <span>Amend</span>
              </label>
              <label
                className="amend-toggle"
                title="勾选后，点击「自动提交」自动带 push 参数"
              >
                <input
                  type="checkbox"
                  checked={autoPush}
                  onChange={onToggleAutoPush}
                />
                <span>Push</span>
              </label>
            </div>
            <div className="commit-bar-actions">
              {(totalDirty > 0 || autoCommitRunning) && (
                <button
                  type="button"
                  className={`btn btn-ai-commit ${autoCommitRunning ? 'is-running' : ''}`}
                  disabled={sendingAutoCommit || autoCommitRunning || busy || totalDirty === 0}
                  title={
                    autoCommitRunning
                      ? '正在后台执行自动分步提交...'
                      : canSendMessage
                        ? `发送 ${autoPush ? '/auto-commit split push' : '/auto-commit split'}，让 AI 按功能分步提交全部变更${autoPush ? '并推送' : ''}`
                        : autoCommitAvailable
                          ? `通过本地 agy CLI 后台执行 ${autoPush ? '/auto-commit split push' : '/auto-commit split'}`
                          : `复制 ${autoPush ? '/auto-commit split push' : '/auto-commit split'} 指令到剪贴板`
                  }
                  onClick={async () => {
                    if (sendingAutoCommit || autoCommitRunning) return;
                    setSendingAutoCommit(true);
                    try {
                      await onAutoCommitSplit();
                    } finally {
                      window.setTimeout(() => setSendingAutoCommit(false), 1200);
                    }
                  }}
                >
                  <IconSparkle size={12} />
                  <span>
                    {autoCommitRunning
                      ? '自动提交中...'
                      : sendingAutoCommit
                        ? canSendMessage
                          ? '已发送...'
                          : '启动中...'
                        : '自动提交'}
                  </span>
                </button>
              )}
              <button
                type="submit"
                className="btn btn-primary"
                disabled={
                  committing ||
                  !commitMsg.trim() ||
                  (!amend && staged.length === 0)
                }
              >
                <IconCheck size={12} />
                {committing ? '提交中...' : amend ? '修改上次提交' : `提交 (${staged.length})`}
              </button>
            </div>
          </div>
          {commitError && <div className="inline-error">{commitError}</div>}
        </form>

        {/* File Lists */}
        <div className="list-scroll">
          {totalDirty === 0 ? (
            <div className="empty-state compact">
              <div className="empty-title">当前工作区干净</div>
              <div className="empty-sub">没有未提交的修改或未跟踪文件</div>
              <button type="button" className="btn" onClick={onSwitchToHistory}>
                查看提交历史
              </button>
            </div>
          ) : (
            <>
              {conflicted.length > 0 && (
                <section className="file-group">
                  <div className="group-header" onClick={() => toggleSection('conflicted')}>
                    <span className="group-title danger">
                      {collapsed.conflicted ? (
                        <IconChevronRight size={12} />
                      ) : (
                        <IconChevronDown size={12} />
                      )}
                      合并冲突
                      <span className="count-pill danger">{conflicted.length}</span>
                    </span>
                  </div>
                  {!collapsed.conflicted && conflicted.map(renderFileRow)}
                </section>
              )}

              <section className="file-group">
                <div className="group-header" onClick={() => toggleSection('staged')}>
                  <span className="group-title">
                    {collapsed.staged ? (
                      <IconChevronRight size={12} />
                    ) : (
                      <IconChevronDown size={12} />
                    )}
                    已暂存更改
                    <span className="count-pill">{staged.length}</span>
                  </span>
                  {staged.length > 0 && (
                    <button
                      type="button"
                      className="group-action"
                      disabled={busy}
                      onClick={(e) => {
                        e.stopPropagation();
                        onUnstage([], true);
                      }}
                    >
                      全部取消
                    </button>
                  )}
                </div>
                {!collapsed.staged && staged.map(renderFileRow)}
              </section>

              <section className="file-group">
                <div className="group-header" onClick={() => toggleSection('unstaged')}>
                  <span className="group-title">
                    {collapsed.unstaged ? (
                      <IconChevronRight size={12} />
                    ) : (
                      <IconChevronDown size={12} />
                    )}
                    本地更改
                    <span className="count-pill">{unstagedAll.length}</span>
                  </span>
                  {unstagedAll.length > 0 && (
                    <button
                      type="button"
                      className="group-action"
                      disabled={busy}
                      onClick={(e) => {
                        e.stopPropagation();
                        onStage([], true);
                      }}
                    >
                      全部暂存
                    </button>
                  )}
                </div>
                {!collapsed.unstaged && unstagedAll.map(renderFileRow)}
              </section>
            </>
          )}
        </div>
      </aside>

      <main className="detail-pane">
        <DiffViewer
          diff={diff}
          loading={diffLoading}
          error={diffError}
          diffMode={diffMode}
          ignoreWhitespace={ignoreWhitespace}
          canAttachContext={canAttachContext}
          canSendMessage={canSendMessage}
          canOpenFile={canOpenFile}
          extraHeaderActions={extraDiffActions}
          onChangeDiffMode={onChangeDiffMode}
          onToggleIgnoreWhitespace={onToggleIgnoreWhitespace}
          onLoadFullDiff={onLoadFullDiff}
          onOpenInAgy={onOpenInAgy}
          onAttachToChat={onAttachToChat}
          onAskAiReview={onAskAiReview}
          onViewFileHistory={onViewFileHistory}
        />
      </main>
    </div>
  );
};
