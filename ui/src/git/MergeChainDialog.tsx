import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MergeChainPreview, RepoOverview } from './gitTypes';
import { IconBranch, IconCheck, IconCopy, IconMerge, IconSparkle, IconX } from './GitIcons';

export interface MergeChainCutoff {
  hash?: string;
  shortHash: string;
  subject: string;
}

export interface MergeChainExecuteParams {
  source?: string;
  target: string;
  commit?: string;
  message?: string;
  ff?: boolean;
  allowDiverged?: boolean;
  keepSource?: boolean;
  push?: boolean;
  deleteSource?: boolean;
}

interface MergeChainDialogProps {
  open: boolean;
  overview: RepoOverview | null;
  initialCutoff: MergeChainCutoff | null;
  canSendMessage: boolean;
  onClose: () => void;
  onPreview: (params: {
    source?: string;
    target?: string;
    commit?: string;
    ff?: boolean;
    allowDiverged?: boolean;
  }) => Promise<MergeChainPreview>;
  onExecute: (params: MergeChainExecuteParams) => Promise<void>;
  onDelegateAi: (params: {
    target?: string | null;
    cutoff?: MergeChainCutoff | null;
    message?: string;
    ff?: boolean;
    keepSource?: boolean;
    push?: boolean;
    deleteSource?: boolean;
  }) => Promise<void>;
}

export const MergeChainDialog: React.FC<MergeChainDialogProps> = ({
  open,
  overview,
  initialCutoff,
  canSendMessage,
  onClose,
  onPreview,
  onExecute,
  onDelegateAi,
}) => {
  const [target, setTarget] = useState('');
  const [useCutoff, setUseCutoff] = useState(Boolean(initialCutoff));
  const [ffMode, setFfMode] = useState(false);
  const [keepSource, setKeepSource] = useState(false);
  const [allowDiverged, setAllowDiverged] = useState(false);
  const [pushTarget, setPushTarget] = useState(false);
  const [pushTouched, setPushTouched] = useState(false);
  const [deleteSource, setDeleteSource] = useState(true);
  const [customTitle, setCustomTitle] = useState('');
  const [titleDirty, setTitleDirty] = useState(false);

  const [preview, setPreview] = useState<MergeChainPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [sendingAi, setSendingAi] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reqSeqRef = useRef(0);
  const activeCutoff = useCutoff ? initialCutoff : null;

  useEffect(() => {
    if (!open) return;
    setTarget('');
    setUseCutoff(Boolean(initialCutoff));
    setFfMode(false);
    setKeepSource(false);
    setAllowDiverged(false);
    setPushTarget(false);
    setPushTouched(false);
    setDeleteSource(true);
    setCustomTitle('');
    setTitleDirty(false);
    setPreview(null);
    setError(null);
    setCopiedCmd(false);
  }, [open, initialCutoff]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !running) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, running]);

  const fetchPreview = useCallback(async () => {
    if (!open || !overview) return;
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const data = await onPreview({
        source: overview.branch,
        target: target || undefined,
        commit: activeCutoff?.hash || activeCutoff?.shortHash || undefined,
        ff: ffMode,
        allowDiverged,
      });
      if (seq !== reqSeqRef.current) return;
      setPreview(data);
      if (!target && data.target) {
        setTarget(data.target);
      }
      if (!pushTouched) {
        setPushTarget(Boolean(data.isTrunkTarget ?? /^(?:main|master|develop)$/i.test(data.target || '')));
      }
      if (!titleDirty) {
        setCustomTitle(data.suggestedTitle || '');
      }
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      setPreview(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false);
      }
    }
  }, [activeCutoff?.hash, activeCutoff?.shortHash, allowDiverged, ffMode, onPreview, open, overview, pushTouched, target, titleDirty]);

  useEffect(() => {
    if (!open) return;
    void fetchPreview();
  }, [fetchPreview, open]);

  const effectiveDeleteSource = Boolean(preview?.canDeleteSource && deleteSource);
  const effectivePushTarget = Boolean(preview?.pushRemote && pushTarget);

  const cliCommandPreview = useMemo(() => {
    const src = preview?.source || overview?.branch || '';
    const tgt = target || preview?.target || '';
    const segM = src.match(/^(?:step|goal|seg|segment)\/(\d+\.\d+)(?!\.\d)(?:[-_\/].*)?$/i);
    const stepM = !segM ? src.match(/^(?:step|goal)\/(\d+)(?!\.\d)(?:[-_].*)?$/i) : null;
    if (segM) {
      return `/step-finish ${segM[1]}${pushTarget ? ' push' : ''}`;
    }
    if (stepM) {
      return `/step-finish ${stepM[1]}${!pushTarget ? ' no-push' : ''}`;
    }
    const cut = activeCutoff?.shortHash || preview?.cutoffShort || overview?.headHash || '';
    const delNote = effectiveDeleteSource ? `，合并后删除源分支 \`${src}\`` : '';
    const pushNote = pushTarget ? '并推送目标分支' : '（不推送）';
    return `请将仓库 \`${overview?.repoPath || ''}\` 的 \`${src}\`（截止 \`${cut}\`）以 ${
      ffMode ? '--ff-only' : '--no-ff'
    } 合并到 \`${tgt}\`${delNote}${pushNote}`;
  }, [
    activeCutoff?.shortHash,
    effectiveDeleteSource,
    ffMode,
    overview?.branch,
    overview?.headHash,
    overview?.repoPath,
    preview?.cutoffShort,
    preview?.source,
    preview?.target,
    pushTarget,
    target,
  ]);

  if (!open || !overview) return null;

  const effectiveTarget = target || preview?.target || '';
  const effectiveSource = preview?.source || overview.branch;

  const handleRunExecute = async () => {
    if (!preview || !preview.canExecute || !effectiveTarget || running) return;
    setRunning(true);
    setError(null);
    try {
      await onExecute({
        source: effectiveSource,
        target: effectiveTarget,
        commit: activeCutoff?.hash || activeCutoff?.shortHash || preview.cutoffHash,
        message: ffMode ? undefined : customTitle.trim() || preview.suggestedTitle || undefined,
        ff: ffMode,
        allowDiverged,
        keepSource: effectiveDeleteSource ? false : keepSource,
        push: effectivePushTarget,
        deleteSource: effectiveDeleteSource,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  const handleDelegateAiClick = async () => {
    if (sendingAi || running) return;
    setSendingAi(true);
    try {
      await onDelegateAi({
        target: effectiveTarget || null,
        cutoff: activeCutoff,
        message: customTitle.trim() || undefined,
        ff: ffMode,
        keepSource: effectiveDeleteSource ? false : keepSource,
        push: pushTarget,
        deleteSource: effectiveDeleteSource,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSendingAi(false);
    }
  };

  const handleCopyCommand = async () => {
    try {
      await navigator.clipboard.writeText(cliCommandPreview);
      setCopiedCmd(true);
      window.setTimeout(() => setCopiedCmd(false), 1500);
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = cliCommandPreview;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        setCopiedCmd(true);
        window.setTimeout(() => setCopiedCmd(false), 1500);
      } catch {
        // Ignore
      }
    }
  };

  return (
    <div
      className="mc-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="分支合并"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !running) onClose();
      }}
    >
      <div className="mc-card">
        <div className="mc-header">
          <div className="mc-title-wrap">
            <IconMerge size={14} className="mc-title-icon" />
            <span className="mc-title">合并分支</span>
            <span className="mc-subtitle">保留分支结构的 --no-ff 合并</span>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            disabled={running}
            title="关闭 (Esc)"
          >
            <IconX size={13} />
          </button>
        </div>

        <div className="mc-body">
          <div className="mc-flow-row">
            <div className="mc-branch-box">
              <span className="mc-field-label">源分支</span>
              <div className="mc-branch-pill mono" title={effectiveSource}>
                <IconBranch size={11} />
                <span>{effectiveSource}</span>
              </div>
            </div>
            <span className="mc-arrow" aria-hidden="true">
              →
            </span>
            <div className="mc-branch-box">
              <span className="mc-field-label">目标分支</span>
              {preview && preview.candidateTargets.length > 0 ? (
                <select
                  className="mc-select mono"
                  value={effectiveTarget}
                  disabled={running}
                  onChange={(e) => {
                    setTarget(e.target.value);
                    setPushTouched(false);
                    setTitleDirty(false);
                  }}
                >
                  {preview.candidateTargets.map((b) => (
                    <option key={b.name} value={b.name}>
                      {b.name}
                    </option>
                  ))}
                </select>
              ) : (
                <div className="mc-branch-pill is-empty mono">无可用目标分支</div>
              )}
            </div>
          </div>

          <div className="mc-cutoff-row">
            <span className="mc-field-label">截止提交</span>
            <div className="mc-cutoff-val">
              <span className="mc-sha-chip mono">
                {preview?.cutoffShort || activeCutoff?.shortHash || overview.headHash}
              </span>
              <span className="mc-cutoff-subj" title={preview?.cutoffSubject || activeCutoff?.subject}>
                {preview?.cutoffSubject || activeCutoff?.subject || '当前分支 HEAD'}
              </span>
              {activeCutoff && (
                <button
                  type="button"
                  className="mini-btn"
                  disabled={running}
                  onClick={() => {
                    setUseCutoff(false);
                    setTitleDirty(false);
                  }}
                  title="改为合入当前分支 HEAD 为止的全部提交"
                >
                  改用 HEAD
                </button>
              )}
            </div>
          </div>

          {loading && !preview ? (
            <div className="mc-status-box is-muted">正在预检提交链...</div>
          ) : preview ? (
            <>
              <div
                className={`mc-status-box ${
                  preview.canExecute
                    ? 'is-ok'
                    : preview.alreadyIncluded
                      ? 'is-muted'
                      : 'is-warn'
                }`}
              >
                {preview.canExecute ? (
                  <>
                    <strong>
                      {preview.sameChain
                        ? '同链可合并'
                        : preview.divergedBlocked
                          ? '分叉强制合并'
                          : '常规 MR 合并'}
                    </strong>
                    <span>
                      将合入 {preview.incomingCommits.length} 个提交到 {preview.target}
                      {preview.remainingCount > 0
                        ? `；源分支剩余 ${preview.remainingCount} 个提交${keepSource ? '（保留原链）' : '将自动变基到端点'}`
                        : effectiveDeleteSource
                          ? '；完成后删除源分支'
                          : keepSource
                            ? '（不推进源分支）'
                            : preview.sourceIsLocal
                              ? '；源分支将推进到合并端点'
                              : ''}
                      {effectivePushTarget ? `，并推送到 ${preview.pushRemote}/${preview.target}` : ''}
                    </span>
                  </>
                ) : (
                  <span>{preview.blockReason}</span>
                )}
              </div>

              {preview.divergedBlocked && (
                <label className="mc-check-row is-warn-opt">
                  <input
                    type="checkbox"
                    checked={allowDiverged}
                    disabled={running}
                    onChange={(e) => setAllowDiverged(e.target.checked)}
                  />
                  <span>
                    允许分叉合并（<code>--allow-diverged</code>，可能触发冲突；建议先变基再合并）
                  </span>
                </label>
              )}

              {preview.incomingCommits.length > 0 && (
                <div className="mc-commits-box">
                  <div className="mc-commits-head">
                    <span>待合入提交 ({preview.incomingCommits.length})</span>
                    <span className="mono muted">
                      {preview.target}..{preview.cutoffShort}
                    </span>
                  </div>
                  <div className="mc-commits-list">
                    {preview.incomingCommits.map((c) => (
                      <div key={c.hash} className="mc-commit-item" title={`${c.shortHash} ${c.subject}`}>
                        <span className="mc-commit-sha mono">{c.shortHash}</span>
                        <span className="mc-commit-subj">{c.subject}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {!ffMode && preview.incomingCommits.length > 0 && (
                <div className="mc-field-col">
                  <label className="mc-field-label" htmlFor="mc-title-input">
                    合并提交标题（正文自动列出全部提交）
                  </label>
                  <input
                    id="mc-title-input"
                    type="text"
                    className="text-input"
                    value={customTitle}
                    disabled={running}
                    onChange={(e) => {
                      setTitleDirty(true);
                      setCustomTitle(e.target.value);
                    }}
                    placeholder={preview.suggestedTitle || '输入本批合并概括标题...'}
                  />
                </div>
              )}

              <div className="mc-options">
                <div className="mc-mode-row">
                  <span className="mc-field-label">合并方式</span>
                  <div className="mini-segment" role="group" aria-label="合并方式">
                    <button
                      type="button"
                      className={!ffMode ? 'is-active' : ''}
                      disabled={running}
                      onClick={() => setFfMode(false)}
                      title="生成 GitLab MR 风格合并提交（推荐，保留批次台阶）"
                    >
                      MR 台阶 (--no-ff)
                    </button>
                    <button
                      type="button"
                      className={ffMode ? 'is-active' : ''}
                      disabled={running || !preview.sameChain}
                      onClick={() => setFfMode(true)}
                      title={
                        preview.sameChain
                          ? '纯 fast-forward 推进目标分支，不产生合并提交'
                          : '目标分支与源分支不同链，无法 fast-forward'
                      }
                    >
                      Fast-Forward (--ff)
                    </button>
                  </div>
                </div>

                {preview.canDeleteSource && (
                  <label className="mc-check-row">
                    <input
                      type="checkbox"
                      checked={deleteSource}
                      disabled={running}
                      onChange={(e) => {
                        setDeleteSource(e.target.checked);
                        if (e.target.checked) setKeepSource(false);
                      }}
                    />
                    <span>
                      全部合入后删除源分支 <code className="mc-inline-code">{preview.source}</code>
                    </span>
                  </label>
                )}

                {preview.sourceIsLocal && !effectiveDeleteSource && (
                  <label className="mc-check-row">
                    <input
                      type="checkbox"
                      checked={!keepSource}
                      disabled={running}
                      onChange={(e) => setKeepSource(!e.target.checked)}
                    />
                    <span>
                      推进源分支到合并端点
                      {preview.remainingCount > 0 ? '（剩余提交自动变基）' : ''}
                    </span>
                  </label>
                )}

                <label className="mc-check-row">
                  <input
                    type="checkbox"
                    checked={effectivePushTarget}
                    disabled={running || !preview.pushRemote}
                    onChange={(e) => {
                      setPushTouched(true);
                      setPushTarget(e.target.checked);
                    }}
                  />
                  <span>
                    合并后推送目标分支
                    {preview.pushRemote ? (
                      <code className="mc-inline-code">
                        {preview.pushRemote}/{preview.target}
                      </code>
                    ) : (
                      <span className="muted">（无远端）</span>
                    )}
                  </span>
                </label>
              </div>
            </>
          ) : null}

          {error && <div className="mc-error-box">{error}</div>}
        </div>

        <div className="mc-footer">
          {canSendMessage ? (
            <button
              type="button"
              className="btn mc-ai-btn"
              disabled={running || sendingAi}
              onClick={() => void handleDelegateAiClick()}
              title="交由当前对话 AI 执行验收与合并（步骤/分段分支自动走 /step-finish）"
            >
              <IconSparkle size={12} />
              <span>{sendingAi ? '已发送...' : '交给 AI'}</span>
            </button>
          ) : (
            <button
              type="button"
              className="btn"
              disabled={running}
              onClick={() => void handleCopyCommand()}
              title="复制合并指令"
            >
              {copiedCmd ? <IconCheck size={12} /> : <IconCopy size={12} />}
              <span>{copiedCmd ? '已复制指令' : '复制指令'}</span>
            </button>
          )}

          <button
            type="button"
            className="btn mc-exec-btn"
            disabled={running || loading || !preview?.canExecute}
            onClick={() => void handleRunExecute()}
          >
            <IconMerge size={12} />
            <span>{running ? '合并中...' : '执行合并'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
