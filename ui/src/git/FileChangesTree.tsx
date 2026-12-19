import React from 'react';
import type { FileTreeFileItem, FileTreeNode } from './fileTree';
import {
  IconChevronDown,
  IconChevronRight,
  IconFileKind,
  IconFolderFilled,
  IconMinus,
  IconOpenExternal,
  IconPlus,
} from './GitIcons';

interface FileChangesTreeProps {
  nodes: FileTreeNode[];
  collapsedDirs: Set<string>;
  selectedPath?: string | null;
  canOpenFile?: boolean;
  busy?: boolean;
  showWorkingActions?: boolean;
  onToggleDir: (dirId: string) => void;
  onSelectFile?: (item: FileTreeFileItem) => void;
  onOpenFile?: (fileUri: string) => void;
  onStageFile?: (path: string) => void;
  onUnstageFile?: (path: string) => void;
}

const INDENT_STEP = 13;

export const FileChangesTree: React.FC<FileChangesTreeProps> = ({
  nodes,
  collapsedDirs,
  selectedPath,
  canOpenFile = false,
  busy = false,
  showWorkingActions = false,
  onToggleDir,
  onSelectFile,
  onOpenFile,
  onStageFile,
  onUnstageFile,
}) => {
  const renderGuides = (depth: number) => {
    if (depth <= 0) return null;
    const guides = [];
    for (let d = 0; d < depth; d++) {
      guides.push(
        <span
          key={d}
          className="tree-guide"
          style={{ left: `${8 + d * INDENT_STEP + 6}px` }}
          aria-hidden="true"
        />,
      );
    }
    return guides;
  };

  const renderNode = (node: FileTreeNode): React.ReactNode => {
    const padLeft = 8 + node.depth * INDENT_STEP;

    if (node.kind === 'dir') {
      const isCollapsed = collapsedDirs.has(node.id);
      return (
        <React.Fragment key={`dir:${node.id}`}>
          <div
            className="tree-row tree-dir-row"
            style={{ paddingLeft: `${padLeft}px` }}
            onClick={() => onToggleDir(node.id)}
            role="button"
            tabIndex={0}
            title={node.id}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onToggleDir(node.id);
              }
            }}
          >
            {renderGuides(node.depth)}
            <span className="tree-chevron">
              {isCollapsed ? <IconChevronRight size={11} /> : <IconChevronDown size={11} />}
            </span>
            <IconFolderFilled size={14} open={!isCollapsed} className="tree-folder-icon" />
            <span className="tree-dir-name">{node.name}</span>
            {isCollapsed && <span className="tree-dir-count mono">{node.fileCount}</span>}
          </div>
          {!isCollapsed && node.children?.map(renderNode)}
        </React.Fragment>
      );
    }

    const file = node.file!;
    const isSelected = selectedPath === file.path;
    const tooltip = file.origPath ? `${file.origPath} → ${file.path}` : file.path;

    return (
      <div
        key={`file:${file.path}`}
        className={`tree-row tree-file-row ${isSelected ? 'is-selected' : ''}`}
        style={{ paddingLeft: `${padLeft + 14}px` }}
        title={tooltip}
        onClick={() => onSelectFile?.(file)}
        onDoubleClick={() => {
          if (canOpenFile && file.fileUri && onOpenFile) {
            onOpenFile(file.fileUri);
          }
        }}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            if (canOpenFile && file.fileUri && onOpenFile) {
              onOpenFile(file.fileUri);
            } else {
              onSelectFile?.(file);
            }
          } else if (e.key === ' ') {
            e.preventDefault();
            onSelectFile?.(file);
          }
        }}
      >
        {renderGuides(node.depth)}
        <span className={`tree-badge badge-${file.tone} mono`} aria-label={`状态 ${file.status}`}>
          {file.badge}
        </span>
        <IconFileKind fileName={file.name} size={13} className="tree-file-icon" />
        <span className="tree-file-name">{file.name}</span>

        {file.stagedState === 'staged' && (
          <span className="tree-stage-dot is-staged" title="已暂存" />
        )}
        {file.stagedState === 'partial' && (
          <span className="tree-stage-dot is-partial" title="部分已暂存（同时含未暂存修改）" />
        )}

        {(file.additions > 0 || file.deletions > 0 || file.isBinary) && (
          <span className="tree-file-stats mono">
            {file.isBinary ? (
              <span className="muted">BIN</span>
            ) : (
              <>
                {file.additions > 0 && <span className="stat-add">+{file.additions}</span>}
                {file.deletions > 0 && <span className="stat-del">-{file.deletions}</span>}
              </>
            )}
          </span>
        )}

        {(showWorkingActions || (canOpenFile && file.fileUri && onOpenFile)) && (
          <div className="tree-row-actions" onClick={(e) => e.stopPropagation()}>
            {showWorkingActions && file.stagedState !== 'conflicted' && (
              file.stagedState === 'staged' ? (
                onUnstageFile && (
                  <button
                    type="button"
                    className="tree-act-btn"
                    disabled={busy}
                    title="取消暂存"
                    onClick={() => onUnstageFile(file.path)}
                  >
                    <IconMinus size={11} />
                  </button>
                )
              ) : (
                onStageFile && (
                  <button
                    type="button"
                    className="tree-act-btn"
                    disabled={busy}
                    title="暂存文件"
                    onClick={() => onStageFile(file.path)}
                  >
                    <IconPlus size={11} />
                  </button>
                )
              )
            )}
            {canOpenFile && file.fileUri && onOpenFile && (
              <button
                type="button"
                className="tree-act-btn"
                title="在 Antigravity 中打开文件"
                onClick={() => onOpenFile(file.fileUri)}
              >
                <IconOpenExternal size={11} />
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  return <div className="file-tree-root">{nodes.map(renderNode)}</div>;
};
