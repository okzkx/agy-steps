import React, { useEffect, useMemo, useState } from 'react';
import {
  buildDefaultSegmentBranch,
  buildSegmentSessionTitle,
  formatRelativeTime,
  getRunStateLabel,
} from '../sessionPrompt';
import type {
  ProjectConversationEntry,
  SegmentGitSummary,
  SegmentLaunchTarget,
  SegmentSessionInfo,
  SessionContextPayload,
} from '../types';
import {
  IconBranch,
  IconCheck,
  IconClose,
  IconLink,
  IconPin,
  IconPlay,
  IconPlusChat,
  IconRefresh,
  IconSearch,
  IconUnlink,
} from './Icons';

interface SessionBindModalProps {
  open: boolean;
  target: SegmentLaunchTarget | null;
  currentSession: SegmentSessionInfo | null;
  segmentGit?: SegmentGitSummary | null;
  sessionContext: SessionContextPayload | null;
  conversations: ProjectConversationEntry[];
  loading: boolean;
  busy: boolean;
  pinningConvId?: string | null;
  canLaunch: boolean;
  canMessage: boolean;
  onClose: () => void;
  onRefresh: () => void;
  onBindConversation: (conversationId: string, renameTitle: boolean) => Promise<void>;
  onUnbind: () => Promise<void>;
  onLaunchNew: (replaceExisting: boolean) => Promise<void>;
  onFocusBoundSession: (session: SegmentSessionInfo) => void;
  onTogglePinSession: (session: SegmentSessionInfo, nextPinned: boolean) => void;
  onSendToCurrent: (target: SegmentLaunchTarget) => Promise<void>;
}

export const SessionBindModal: React.FC<SessionBindModalProps> = ({
  open,
  target,
  currentSession,
  segmentGit,
  sessionContext,
  conversations,
  loading,
  busy,
  pinningConvId = null,
  canLaunch,
  canMessage,
  onClose,
  onRefresh,
  onBindConversation,
  onUnbind,
  onLaunchNew,
  onFocusBoundSession,
  onTogglePinSession,
  onSendToCurrent,
}) => {
  const [query, setQuery] = useState('');
  const [renameOnBind, setRenameOnBind] = useState(false);
  const [confirmReopen, setConfirmReopen] = useState(false);

  useEffect(() => {
    if (open) {
      setQuery('');
      setConfirmReopen(false);
    }
  }, [open, target?.segmentId]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const filteredConversations = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter((c) => {
      const hay = `${c.title} ${c.summary} ${c.id} ${c.boundSegmentId || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [conversations, query]);

  if (!open || !target) return null;

  const currentConvId = sessionContext?.currentConversationId || '';
  const currentConvMatchesWorkspace = Boolean(sessionContext?.workspaceMatchesCurrent);
  const currentConvEntry = conversations.find((c) => c.id === currentConvId) || null;
  const currentConvAlreadyBoundHere = Boolean(
    currentConvId && currentSession?.conversationId === currentConvId,
  );
  const currentConvBoundElsewhere =
    currentConvEntry?.boundSegmentId && currentConvEntry.boundSegmentId !== target.segmentId
      ? currentConvEntry.boundSegmentId
      : null;

  const suggestedTitle = buildSegmentSessionTitle(target.segmentId, target.segmentTitle);
  const expectedBranch =
    segmentGit?.branchName || target.branchName || buildDefaultSegmentBranch(target.segmentId);

  return (
    <div className="search-backdrop" onMouseDown={onClose}>
      <div className="session-modal" onMouseDown={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="session-modal-head">
          <div className="session-modal-title-wrap">
            <span className="session-seg-pill mono">{target.segmentId}</span>
            <h3 className="session-modal-title">{target.segmentTitle}</h3>
            {segmentGit?.branchName && (
              <span
                className={`git-branch-pill mono ${
                  segmentGit.isCurrent
                    ? 'is-current'
                    : segmentGit.merged
                      ? 'is-merged'
                      : 'is-active'
                }`}
                title={`关联分支 ${segmentGit.branchName}`}
              >
                <IconBranch size={10} />
                {segmentGit.branchName}
              </span>
            )}
          </div>
          <div className="session-modal-head-actions">
            <button
              type="button"
              className={`icon-btn ${loading ? 'is-spinning' : ''}`}
              title="刷新会话列表与状态"
              disabled={loading || busy}
              onClick={onRefresh}
            >
              <IconRefresh size={13} />
            </button>
            <button type="button" className="icon-btn" title="关闭" onClick={onClose}>
              <IconClose size={13} />
            </button>
          </div>
        </div>

        <div className="session-modal-body">
          {/* Current 1:1 bound session card */}
          {currentSession ? (
            <section className={`session-bound-card run-${currentSession.runState}`}>
              <div className="session-bound-top">
                <span className={`session-state-pill state-${currentSession.runState}`}>
                  <i className="session-state-dot" />
                  {getRunStateLabel(currentSession.runState, currentSession.archived)}
                </span>
                {currentSession.pinned && (
                  <span className="session-pin-pill" title="已置顶在左侧会话栏顶部">
                    <IconPin size={10} /> 已置顶
                  </span>
                )}
                {currentSession.isCurrentConversation && (
                  <span className="session-here-pill">当前会话</span>
                )}
                {currentSession.source === 'auto' && (
                  <span className="session-source-pill">自动识别</span>
                )}
                {currentSession.updatedAt > 0 && (
                  <span className="session-time muted-tiny">
                    {formatRelativeTime(currentSession.updatedAt)}
                  </span>
                )}
              </div>

              <button
                type="button"
                className={`session-bound-name-btn ${
                  !currentSession.isCurrentConversation && currentSession.runState !== 'missing'
                    ? 'is-clickable'
                    : ''
                }`}
                disabled={pinningConvId === currentSession.conversationId}
                onClick={() => onFocusBoundSession(currentSession)}
                title={
                  currentSession.isCurrentConversation
                    ? currentSession.title
                    : currentSession.pinned
                      ? '已在左侧会话栏顶部置顶，点击复制标题'
                      : '点击置顶到左侧会话栏顶部并复制标题'
                }
              >
                {currentSession.title}
              </button>
              <div className="session-bound-meta mono">
                ID: {currentSession.conversationId.slice(0, 8)}
                {currentSession.summary && currentSession.summary !== currentSession.title
                  ? ` · ${currentSession.summary}`
                  : ''}
              </div>

              {!currentSession.isCurrentConversation && (
                <p className="session-bound-hint">
                  {currentSession.pinned
                    ? '已置顶在左侧会话栏顶部，直接点击即可切入继续施工。'
                    : '已启用 1:1 防重保护；点击「置顶到左侧」可将其置顶到左侧会话栏顶部快速切入。'}
                </p>
              )}

              <div className="session-bound-actions">
                {currentSession.isCurrentConversation && canMessage ? (
                  <button
                    type="button"
                    className="btn-primary-sm"
                    disabled={busy}
                    onClick={() => onSendToCurrent(target)}
                  >
                    <IconPlay size={11} /> 发施工指令到本会话
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className={`btn-subtle-sm ${currentSession.pinned ? 'is-pinned' : ''}`}
                      disabled={busy || pinningConvId === currentSession.conversationId}
                      onClick={() => onFocusBoundSession(currentSession)}
                    >
                      <IconPin size={11} />{' '}
                      {pinningConvId === currentSession.conversationId
                        ? '置顶中…'
                        : currentSession.pinned
                          ? '已置顶 · 复制名'
                          : '置顶到左侧'}
                    </button>
                    {currentSession.pinned && sessionContext?.lsApiAvailable && (
                      <button
                        type="button"
                        className="btn-subtle-sm"
                        disabled={busy || pinningConvId === currentSession.conversationId}
                        onClick={() => onTogglePinSession(currentSession, false)}
                      >
                        取消置顶
                      </button>
                    )}
                  </>
                )}

                {!confirmReopen ? (
                  <button
                    type="button"
                    className="btn-subtle-sm"
                    disabled={busy || !canLaunch}
                    onClick={() => setConfirmReopen(true)}
                  >
                    <IconPlusChat size={11} /> 重开新会话
                  </button>
                ) : (
                  <div className="session-confirm-group">
                    <button
                      type="button"
                      className="btn-danger-sm"
                      disabled={busy}
                      onClick={() => onLaunchNew(true)}
                    >
                      确认新建并替换绑定
                    </button>
                    <button
                      type="button"
                      className="btn-subtle-sm"
                      disabled={busy}
                      onClick={() => setConfirmReopen(false)}
                    >
                      取消
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  className="btn-ghost-danger-sm"
                  disabled={busy}
                  onClick={onUnbind}
                >
                  <IconUnlink size={11} /> 解绑
                </button>
              </div>
            </section>
          ) : (
            <section className="session-empty-cta">
              <div className="session-empty-text">
                <strong>本段尚未关联专属会话</strong>
                <span>
                  推荐一键新建专属会话，自动命名并发送{' '}
                  <code>/step-work {target.segmentId}</code>（从{' '}
                  <code>step/{target.stepId}</code> 分叉出 <code>{expectedBranch}</code>，每小步{' '}
                  <code>{target.segmentId}.K</code> 直接提交）。
                </span>
              </div>
              <button
                type="button"
                className="btn-primary-sm"
                disabled={busy || !canLaunch}
                onClick={() => onLaunchNew(false)}
              >
                <IconPlusChat size={12} /> {busy ? '启动中…' : '新建专属会话并施工'}
              </button>
            </section>
          )}

          {/* Quick bind current conversation */}
          {currentConvId && currentConvMatchesWorkspace && !currentConvAlreadyBoundHere && (
            <div className="session-quick-bind">
              <div className="session-quick-info">
                <span className="session-quick-label">
                  当前所在会话
                  {currentConvBoundElsewhere && (
                    <span className="session-warn-tag mono">
                      已绑 {currentConvBoundElsewhere}，将改绑
                    </span>
                  )}
                </span>
                <span className="session-quick-sub mono">
                  {currentConvEntry?.title || `会话 ${currentConvId.slice(0, 8)}`}
                </span>
              </div>
              <button
                type="button"
                className="btn-subtle-sm"
                disabled={busy}
                onClick={() => onBindConversation(currentConvId, renameOnBind)}
              >
                <IconLink size={11} /> 关联当前会话
              </button>
            </div>
          )}

          {/* Rename option when LS API is available */}
          {sessionContext?.lsApiAvailable && (
            <label className="session-rename-check">
              <input
                type="checkbox"
                checked={renameOnBind}
                onChange={(e) => setRenameOnBind(e.target.checked)}
              />
              <span>绑定已有会话时同步命名为「{suggestedTitle}」</span>
            </label>
          )}

          {/* Project conversation list */}
          <div className="session-picker-section">
            <div className="session-picker-head">
              <span className="ws-section-label">从同项目会话选择绑定（1:1）</span>
              <span className="muted-tiny mono">{filteredConversations.length} 个会话</span>
            </div>

            <div className="inline-search">
              <IconSearch size={12} className="inline-search-icon" />
              <input
                type="text"
                className="inline-search-input"
                placeholder="搜索会话标题、摘要或 ID..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>

            <div className="session-conv-list">
              {loading && conversations.length === 0 ? (
                <div className="ws-empty">读取项目会话列表…</div>
              ) : filteredConversations.length === 0 ? (
                <div className="ws-empty">
                  {conversations.length === 0
                    ? '暂未检测到该项目历史会话（可点击上方直接新建专属会话）'
                    : '没有匹配的会话'}
                </div>
              ) : (
                filteredConversations.map((conv) => {
                  const isBoundHere = currentSession?.conversationId === conv.id;
                  const boundOther =
                    conv.boundSegmentId && conv.boundSegmentId !== target.segmentId
                      ? conv.boundSegmentId
                      : null;
                  return (
                    <button
                      key={conv.id}
                      type="button"
                      className={`session-conv-row ${isBoundHere ? 'is-bound-here' : ''}`}
                      disabled={busy || isBoundHere}
                      onClick={() => onBindConversation(conv.id, renameOnBind)}
                    >
                      <span className={`session-row-dot dot-run-${conv.runState}`} />
                      <div className="session-conv-main">
                        <div className="session-conv-title-line">
                          <span className="session-conv-title">{conv.title}</span>
                          {conv.isCurrentConversation && (
                            <span className="session-mini-tag tag-here">当前</span>
                          )}
                          {isBoundHere && (
                            <span className="session-mini-tag tag-ok">
                              <IconCheck size={9} /> 已绑本段
                            </span>
                          )}
                          {boundOther && (
                            <span className="session-mini-tag tag-other mono">
                              已绑 {boundOther}
                            </span>
                          )}
                        </div>
                        <div className="session-conv-sub">
                          <span className="mono">{conv.id.slice(0, 8)}</span>
                          {conv.updatedAt > 0 && <span>· {formatRelativeTime(conv.updatedAt)}</span>}
                          {conv.summary && conv.summary !== conv.title && (
                            <span className="session-conv-summary">· {conv.summary}</span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
