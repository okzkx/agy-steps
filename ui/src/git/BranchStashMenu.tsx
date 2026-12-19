import React, { useEffect, useRef, useState } from 'react';
import type { RepoOverview } from './gitTypes';
import { resolveBranchStepLink, type StepLinkIndex } from './stepLinks';
import {
  IconBranch,
  IconCheck,
  IconChevronDown,
  IconStash,
  IconStepLink,
} from './GitIcons';

interface BranchStashMenuProps {
  overview: RepoOverview;
  stepLinkIndex: StepLinkIndex;
  compact?: boolean;
  onCheckoutBranch: (branchName: string) => Promise<void>;
  onStashAction: (
    action: 'push' | 'pop' | 'apply' | 'drop',
    opts?: { ref?: string; message?: string; includeUntracked?: boolean },
  ) => Promise<void>;
  onJumpToTask?: (stepId: number, segmentId?: string, taskId?: string) => void;
}

export const BranchStashMenu: React.FC<BranchStashMenuProps> = ({
  overview,
  stepLinkIndex,
  compact = false,
  onCheckoutBranch,
  onStashAction,
  onJumpToTask,
}) => {
  const [open, setOpen] = useState(false);
  const [branchFilter, setBranchFilter] = useState('');
  const [stashMsg, setStashMsg] = useState('');
  const [confirmDropStash, setConfirmDropStash] = useState<string | null>(null);
  const [menuError, setMenuError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const filteredLocalBranches = (overview.localBranches || []).filter((b) =>
    b.name.toLowerCase().includes(branchFilter.trim().toLowerCase()),
  );

  const currentBranchLink = resolveBranchStepLink(overview.branch, stepLinkIndex);

  return (
    <div className={`branch-stash-wrap ${compact ? 'is-compact' : ''}`} ref={containerRef}>
      {compact ? (
        <div className="compact-branch-row">
          <button
            type="button"
            className={`compact-branch-banner ${open ? 'is-open' : ''} ${
              overview.isDetached ? 'is-detached' : ''
            }`}
            onClick={() => {
              setMenuError(null);
              setConfirmDropStash(null);
              setOpen((v) => !v);
            }}
            title={
              overview.upstream
                ? `当前分支 ${overview.branch} → ${overview.upstream}（点击切换分支或管理 Stash）`
                : `当前分支 ${overview.branch}（点击切换分支或管理 Stash）`
            }
          >
            <span className="branch-banner-lead">
              <span className="branch-live-icon">
                <IconBranch size={13} />
              </span>
              <span className="branch-banner-name mono">{overview.branch}</span>
              {overview.isDetached && <span className="micro-tag">DETACHED</span>}
            </span>

            <span className="branch-banner-meta">
              {overview.upstream && (overview.ahead > 0 || overview.behind > 0) && (
                <span
                  className="ab-badge mono"
                  title={`相对 ${overview.upstream}: 领先 ${overview.ahead} / 落后 ${overview.behind}`}
                >
                  {overview.ahead > 0 ? `↑${overview.ahead}` : ''}
                  {overview.behind > 0 ? `↓${overview.behind}` : ''}
                </span>
              )}
              {overview.activeOperation && <span className="op-tag">{overview.activeOperation}</span>}
              {overview.stashes.length > 0 && (
                <span className="stash-count" title={`${overview.stashes.length} 个 Stash`}>
                  <IconStash size={11} />
                  {overview.stashes.length}
                </span>
              )}
              <IconChevronDown size={11} className="pill-caret" />
            </span>
          </button>

          {currentBranchLink && onJumpToTask && (
            <button
              type="button"
              className={`step-link-pill ${
                currentBranchLink.kind === 'step' ? 'kind-step_branch' : 'kind-branch'
              } is-compact mono`}
              title={
                currentBranchLink.kind === 'segment'
                  ? `当前分支对应分段 ${currentBranchLink.segment.id} ${currentBranchLink.segment.title}，点击跳转任务单`
                  : `当前分支对应大步骤「步骤 ${currentBranchLink.stepId} ${currentBranchLink.stepTitle}」，点击跳转步骤详情`
              }
              onClick={() =>
                onJumpToTask(
                  currentBranchLink.stepId,
                  currentBranchLink.kind === 'segment' ? currentBranchLink.segment.id : undefined,
                )
              }
            >
              <IconStepLink size={10} />
              <span>
                {currentBranchLink.kind === 'segment'
                  ? currentBranchLink.segment.id
                  : `步骤 ${currentBranchLink.stepId}`}
              </span>
            </button>
          )}
        </div>
      ) : (
        <div className="branch-pill-group">
          <button
            type="button"
            className={`bar-pill branch-pill ${open ? 'is-open' : ''}`}
            onClick={() => {
              setMenuError(null);
              setConfirmDropStash(null);
              setOpen((v) => !v);
            }}
            title={
              overview.upstream
                ? `${overview.branch} → ${overview.upstream}（点击切换分支或管理 Stash）`
                : `${overview.branch}（点击切换分支或管理 Stash）`
            }
          >
            <IconBranch size={13} />
            <span className="pill-title mono">{overview.branch}</span>
            {(overview.ahead > 0 || overview.behind > 0) && (
              <span className="ab-badge mono">
                {overview.ahead > 0 ? `↑${overview.ahead}` : ''}
                {overview.behind > 0 ? `↓${overview.behind}` : ''}
              </span>
            )}
            {overview.activeOperation && <span className="op-tag">{overview.activeOperation}</span>}
            {overview.stashes.length > 0 && (
              <span className="stash-count" title={`${overview.stashes.length} 个 Stash`}>
                <IconStash size={11} />
                {overview.stashes.length}
              </span>
            )}
            <IconChevronDown size={12} className="pill-caret" />
          </button>

          {currentBranchLink && onJumpToTask && (
            <button
              type="button"
              className="branch-step-jump-btn mono"
              title={
                currentBranchLink.kind === 'segment'
                  ? `当前分支关联分段 ${currentBranchLink.segment.id} ${currentBranchLink.segment.title}（${currentBranchLink.segment.statusLabel}），点击跳转任务单`
                  : `当前分支关联大步骤「步骤 ${currentBranchLink.stepId} ${currentBranchLink.stepTitle}」（${currentBranchLink.step.statusLabel}），点击跳转`
              }
              onClick={() =>
                onJumpToTask(
                  currentBranchLink.stepId,
                  currentBranchLink.kind === 'segment' ? currentBranchLink.segment.id : undefined,
                )
              }
            >
              <IconStepLink size={11} />
              <span>
                {currentBranchLink.kind === 'segment'
                  ? `任务 ${currentBranchLink.segment.id}`
                  : `步骤 ${currentBranchLink.stepId}`}
              </span>
            </button>
          )}
        </div>
      )}

      {open && (
        <div className="popover branch-popover" role="dialog" aria-label="分支与暂存栈">
          <div className="popover-section">
            <div className="popover-label">切换本地分支 ({overview.localBranches.length})</div>
            <input
              type="text"
              className="text-input"
              value={branchFilter}
              onChange={(e) => setBranchFilter(e.target.value)}
              placeholder="筛选分支..."
            />
            <div className="popover-list">
              {filteredLocalBranches.map((b) => {
                const brLink = resolveBranchStepLink(b.name, stepLinkIndex);
                return (
                  <div key={b.name} className={`popover-branch-row ${b.isCurrent ? 'is-active' : ''}`}>
                    <button
                      type="button"
                      className={`popover-item ${b.isCurrent ? 'is-active' : ''}`}
                      onClick={async () => {
                        if (b.isCurrent) {
                          setOpen(false);
                          return;
                        }
                        setMenuError(null);
                        try {
                          await onCheckoutBranch(b.name);
                          setOpen(false);
                        } catch (err) {
                          setMenuError(err instanceof Error ? err.message : String(err));
                        }
                      }}
                    >
                      <div className="popover-item-main">
                        <IconBranch size={12} />
                        <span className="item-name mono">{b.name}</span>
                        {b.isCurrent && <IconCheck size={12} className="check-accent" />}
                        <span className="item-sha mono">{b.sha}</span>
                      </div>
                    </button>
                    {brLink && onJumpToTask && (
                      <button
                        type="button"
                        className="popover-step-jump mono"
                        title={
                          brLink.kind === 'segment'
                            ? `跳转至分段 ${brLink.segment.id} ${brLink.segment.title}`
                            : `跳转至步骤 ${brLink.stepId} ${brLink.stepTitle}`
                        }
                        onClick={() => {
                          setOpen(false);
                          onJumpToTask(
                            brLink.stepId,
                            brLink.kind === 'segment' ? brLink.segment.id : undefined,
                          );
                        }}
                      >
                        {brLink.kind === 'segment' ? brLink.segment.id : `步${brLink.stepId}`}
                      </button>
                    )}
                  </div>
                );
              })}
              {filteredLocalBranches.length === 0 && (
                <div className="popover-empty">没有匹配的本地分支</div>
              )}
            </div>
          </div>

          <div className="popover-section">
            <div className="popover-label">Stash 暂存栈 ({overview.stashes.length})</div>
            <div className="inline-form">
              <input
                type="text"
                className="text-input"
                value={stashMsg}
                onChange={(e) => setStashMsg(e.target.value)}
                placeholder="Stash 备注（可选）"
              />
              <button
                type="button"
                className="btn"
                onClick={async () => {
                  setMenuError(null);
                  try {
                    await onStashAction('push', {
                      message: stashMsg.trim() || undefined,
                      includeUntracked: true,
                    });
                    setStashMsg('');
                  } catch (err) {
                    setMenuError(err instanceof Error ? err.message : String(err));
                  }
                }}
              >
                保存 Stash
              </button>
            </div>
            {overview.stashes.length > 0 && (
              <div className="popover-list">
                {overview.stashes.map((s) => (
                  <div key={s.ref} className="stash-row">
                    <div className="stash-meta">
                      <span className="mono stash-ref">{s.ref}</span>
                      <span className="stash-msg" title={s.message}>
                        {s.message}
                      </span>
                      <span className="stash-time">{s.relDate}</span>
                    </div>
                    <div className="stash-actions">
                      <button
                        type="button"
                        className="mini-btn"
                        onClick={() => onStashAction('pop', { ref: s.ref })}
                      >
                        Pop
                      </button>
                      <button
                        type="button"
                        className="mini-btn"
                        onClick={() => onStashAction('apply', { ref: s.ref })}
                      >
                        Apply
                      </button>
                      {confirmDropStash === s.ref ? (
                        <>
                          <button
                            type="button"
                            className="mini-btn danger"
                            onClick={async () => {
                              await onStashAction('drop', { ref: s.ref });
                              setConfirmDropStash(null);
                            }}
                          >
                            确认删
                          </button>
                          <button
                            type="button"
                            className="mini-btn"
                            onClick={() => setConfirmDropStash(null)}
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="mini-btn"
                          onClick={() => setConfirmDropStash(s.ref)}
                        >
                          Drop
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {menuError && <div className="popover-error">{menuError}</div>}
        </div>
      )}
    </div>
  );
};
