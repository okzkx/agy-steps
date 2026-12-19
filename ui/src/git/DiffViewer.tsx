import React, { useMemo } from 'react';
import type { DiffHunk, DiffLine, ParsedDiffData } from './gitTypes';
import {
  IconHistory,
  IconOpenExternal,
  IconPaperclip,
  IconSparkle,
  IconSplit,
  IconUnified,
} from './GitIcons';

interface DiffViewerProps {
  diff: ParsedDiffData | null;
  loading: boolean;
  error: string | null;
  diffMode: 'unified' | 'split';
  ignoreWhitespace: boolean;
  canAttachContext: boolean;
  canSendMessage: boolean;
  canOpenFile: boolean;
  extraHeaderActions?: React.ReactNode;
  onChangeDiffMode: (mode: 'unified' | 'split') => void;
  onToggleIgnoreWhitespace: () => void;
  onLoadFullDiff?: () => void;
  onOpenInAgy?: (fileUri: string) => void;
  onAttachToChat?: (diff: ParsedDiffData) => void;
  onAskAiReview?: (diff: ParsedDiffData) => void;
  onViewFileHistory?: (filePath: string) => void;
}

interface SplitRow {
  left: DiffLine | null;
  right: DiffLine | null;
}

function buildSplitRows(hunk: DiffHunk): SplitRow[] {
  const rows: SplitRow[] = [];
  const lines = hunk.lines;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.type === 'ctx' || line.type === 'meta') {
      rows.push({ left: line, right: line });
      i++;
      continue;
    }
    if (line.type === 'del') {
      const dels: DiffLine[] = [];
      while (i < lines.length && lines[i].type === 'del') {
        dels.push(lines[i++]);
      }
      const adds: DiffLine[] = [];
      while (i < lines.length && lines[i].type === 'add') {
        adds.push(lines[i++]);
      }
      const count = Math.max(dels.length, adds.length);
      for (let k = 0; k < count; k++) {
        rows.push({ left: dels[k] || null, right: adds[k] || null });
      }
      continue;
    }
    if (line.type === 'add') {
      rows.push({ left: null, right: line });
      i++;
    }
  }
  return rows;
}

function splitFilePath(fullPath: string): { dir: string; base: string } {
  const idx = fullPath.lastIndexOf('/');
  if (idx === -1) return { dir: '', base: fullPath };
  return { dir: fullPath.slice(0, idx + 1), base: fullPath.slice(idx + 1) };
}

const LineContent: React.FC<{ line: DiffLine }> = ({ line }) => {
  if (!line.spans || line.spans.length === 0) {
    return <>{line.content || '\u00a0'}</>;
  }
  const markClass = line.type === 'del' ? 'diff-word-del' : 'diff-word-add';
  return (
    <>
      {line.spans.map((span, idx) =>
        span.changed ? (
          <mark key={idx} className={markClass}>
            {span.text}
          </mark>
        ) : (
          <React.Fragment key={idx}>{span.text}</React.Fragment>
        ),
      )}
    </>
  );
};

export const DiffViewer: React.FC<DiffViewerProps> = ({
  diff,
  loading,
  error,
  diffMode,
  ignoreWhitespace,
  canAttachContext,
  canSendMessage,
  canOpenFile,
  extraHeaderActions,
  onChangeDiffMode,
  onToggleIgnoreWhitespace,
  onLoadFullDiff,
  onOpenInAgy,
  onAttachToChat,
  onAskAiReview,
  onViewFileHistory,
}) => {
  const splitHunks = useMemo(() => {
    if (!diff || diffMode !== 'split') return [];
    return diff.hunks.map((h) => ({ hunk: h, rows: buildSplitRows(h) }));
  }, [diff, diffMode]);

  if (loading) {
    return (
      <div className="diff-pane">
        <div className="empty-state">正在加载差异...</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="diff-pane">
        <div className="empty-state is-error">{error}</div>
      </div>
    );
  }

  if (!diff) {
    return (
      <div className="diff-pane">
        <div className="empty-state">
          <div className="empty-title">选择一个文件查看变更详情</div>
          <div className="empty-sub">支持 Unified / Split 对比、行内词级高亮及发送到对话</div>
        </div>
      </div>
    );
  }

  const { dir, base } = splitFilePath(diff.filePath);

  return (
    <div className="diff-pane">
      <div className="diff-header">
        <div className="diff-title-group" title={diff.filePath}>
          {diff.staged && <span className="diff-badge staged">已暂存</span>}
          {diff.untracked && <span className="diff-badge untracked">新文件</span>}
          {diff.hash && <span className="diff-badge mono">{diff.hash.slice(0, 7)}</span>}
          <span className="diff-path mono">
            {dir && <span className="path-dir">{dir}</span>}
            <span className="path-base">{base}</span>
          </span>
          {diff.origPath && (
            <span className="diff-rename mono" title={`Renamed from ${diff.origPath}`}>
              ← {diff.origPath}
            </span>
          )}
          <span className="diff-stat mono">
            {diff.additions > 0 && <span className="stat-add">+{diff.additions}</span>}
            {diff.deletions > 0 && <span className="stat-del">-{diff.deletions}</span>}
          </span>
        </div>

        <div className="diff-toolbar">
          {extraHeaderActions}

          <div className="segmented-mini" role="group" aria-label="Diff 布局">
            <button
              type="button"
              className={diffMode === 'unified' ? 'is-active' : ''}
              onClick={() => onChangeDiffMode('unified')}
              title="统一视图 (Unified)"
            >
              <IconUnified size={12} />
            </button>
            <button
              type="button"
              className={diffMode === 'split' ? 'is-active' : ''}
              onClick={() => onChangeDiffMode('split')}
              title="双栏对比 (Split)"
            >
              <IconSplit size={12} />
            </button>
          </div>

          <button
            type="button"
            className={`tool-btn mono ${ignoreWhitespace ? 'is-active' : ''}`}
            onClick={onToggleIgnoreWhitespace}
            title="忽略空白字符变更 (-w)"
          >
            -w
          </button>

          {onViewFileHistory && (
            <button
              type="button"
              className="tool-btn"
              onClick={() => onViewFileHistory(diff.filePath)}
              title="查看此文件的提交历史"
            >
              <IconHistory size={12} />
              <span className="btn-label">历史</span>
            </button>
          )}

          {canOpenFile && diff.fileUri && onOpenInAgy && (
            <button
              type="button"
              className="tool-btn"
              onClick={() => onOpenInAgy(diff.fileUri)}
              title="在 Antigravity 侧栏打开文件"
            >
              <IconOpenExternal size={12} />
              <span className="btn-label">打开</span>
            </button>
          )}

          {canAttachContext && onAttachToChat && (
            <button
              type="button"
              className="tool-btn"
              onClick={() => onAttachToChat(diff)}
              title="将此 Diff 附带到下条对话上下文"
            >
              <IconPaperclip size={12} />
              <span className="btn-label">附带</span>
            </button>
          )}

          {canSendMessage && onAskAiReview && (
            <button
              type="button"
              className="tool-btn accent"
              onClick={() => onAskAiReview(diff)}
              title="让 AI 审查当前文件变更"
            >
              <IconSparkle size={12} />
              <span className="btn-label">AI 审查</span>
            </button>
          )}
        </div>
      </div>

      {diff.truncated && (
        <div className="diff-banner">
          <span>
            差异较大（总计 {(diff.totalBytes / 1024).toFixed(0)} KB），当前仅展示前段内容以保持流畅。
          </span>
          {onLoadFullDiff && (
            <button type="button" className="mini-btn" onClick={onLoadFullDiff}>
              加载完整 Diff
            </button>
          )}
        </div>
      )}

      <div className="diff-scroll">
        {diff.isBinary ? (
          <div className="empty-state">
            <div className="empty-title">二进制文件</div>
            <div className="empty-sub">无法逐行预览文本差异</div>
          </div>
        ) : diff.hunks.length === 0 ? (
          <div className="empty-state">
            <div className="empty-title">无文本行变更</div>
            <div className="empty-sub">可能是仅文件权限、空白变更或空文件</div>
          </div>
        ) : diffMode === 'unified' ? (
          <table className="diff-table unified mono">
            <tbody>
              {diff.hunks.map((hunk, hIdx) => (
                <React.Fragment key={hIdx}>
                  <tr className="diff-hunk-row">
                    <td className="ln" colSpan={2}>
                      ⋯
                    </td>
                    <td className="sign" />
                    <td className="code hunk-header">{hunk.header}</td>
                  </tr>
                  {hunk.lines.map((line, lIdx) => (
                    <tr key={`${hIdx}-${lIdx}`} className={`diff-row is-${line.type}`}>
                      <td className="ln">{line.oldLine ?? ''}</td>
                      <td className="ln">{line.newLine ?? ''}</td>
                      <td className="sign">
                        {line.type === 'add' ? '+' : line.type === 'del' ? '-' : ''}
                      </td>
                      <td className="code">
                        <LineContent line={line} />
                      </td>
                    </tr>
                  ))}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        ) : (
          <table className="diff-table split mono">
            <colgroup>
              <col className="col-ln" />
              <col className="col-code" />
              <col className="col-ln" />
              <col className="col-code" />
            </colgroup>
            <tbody>
              {splitHunks.map(({ hunk, rows }, hIdx) => (
                <React.Fragment key={hIdx}>
                  <tr className="diff-hunk-row">
                    <td className="ln">⋯</td>
                    <td className="code hunk-header" colSpan={3}>
                      {hunk.header}
                    </td>
                  </tr>
                  {rows.map((row, rIdx) => (
                    <tr key={`${hIdx}-${rIdx}`} className="diff-split-row">
                      <td className={`ln ${row.left ? `is-${row.left.type}` : 'is-empty'}`}>
                        {row.left?.oldLine ?? ''}
                      </td>
                      <td className={`code ${row.left ? `is-${row.left.type}` : 'is-empty'}`}>
                        {row.left ? <LineContent line={row.left} /> : '\u00a0'}
                      </td>
                      <td className={`ln split-mid ${row.right ? `is-${row.right.type}` : 'is-empty'}`}>
                        {row.right?.newLine ?? ''}
                      </td>
                      <td className={`code ${row.right ? `is-${row.right.type}` : 'is-empty'}`}>
                        {row.right ? <LineContent line={row.right} /> : '\u00a0'}
                      </td>
                    </tr>
                  ))}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};
