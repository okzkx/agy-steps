import React, { useEffect, useRef, useState } from 'react';
import type { WorkspaceEntry } from '../types';
import { IconChevronDown, IconFolder, IconPin } from './Icons';

interface WorkspaceSwitcherProps {
  activeRoot: string;
  workspaces: WorkspaceEntry[];
  manualLock: boolean;
  suggestedScanDir: string;
  onSelectWorkspace: (rootPath: string, manual: boolean) => void;
  onResetAutoFollow: () => void;
  onTogglePin: (rootPath: string) => void;
  onAddCustomPath: (dirPath: string) => Promise<void>;
  onScanDir: (dirPath: string) => Promise<Array<{ path: string; name: string; hasSteps: boolean }>>;
}

export const WorkspaceSwitcher: React.FC<WorkspaceSwitcherProps> = ({
  activeRoot,
  workspaces,
  manualLock,
  suggestedScanDir,
  onSelectWorkspace,
  onResetAutoFollow,
  onTogglePin,
  onAddCustomPath,
  onScanDir,
}) => {
  const [open, setOpen] = useState(false);
  const [inputPath, setInputPath] = useState('');
  const [error, setError] = useState('');
  const [scanning, setScanning] = useState(false);
  const [scanned, setScanned] = useState<Array<{ path: string; name: string; hasSteps: boolean }>>([]);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const handleOpenPath = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = inputPath.trim();
    if (!trimmed) return;
    setError('');
    try {
      await onAddCustomPath(trimmed);
      setInputPath('');
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleScan = async () => {
    setScanning(true);
    setError('');
    try {
      const target = inputPath.trim() || suggestedScanDir;
      const list = await onScanDir(target);
      setScanned(list);
      if (list.length === 0) setError(`目录下未找到子文件夹：${target}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
    }
  };

  const displayPath = activeRoot || '选择工作区';
  const activeKey = displayPath.replace(/[\\/]+$/, '').toLowerCase();

  return (
    <div className="ws-switcher" ref={containerRef}>
      <button
        type="button"
        className="ws-trigger"
        onClick={() => setOpen((v) => !v)}
        title={activeRoot}
      >
        <span className="ws-path mono">{displayPath}</span>
        {manualLock && <span className="ws-tag ws-tag-manual">手动</span>}
        <IconChevronDown size={12} className={`ws-chevron ${open ? 'is-open' : ''}`} />
      </button>

      {open && (
        <div className="ws-popover">
          <form className="ws-form" onSubmit={handleOpenPath}>
            <input
              type="text"
              className="ws-input"
              placeholder="输入本地工程路径..."
              value={inputPath}
              onChange={(e) => setInputPath(e.target.value)}
            />
            <button type="submit" className="ws-btn">
              打开
            </button>
          </form>

          {error && <div className="ws-error">{error}</div>}

          <div className="ws-section-row">
            <span className="ws-section-label">工作区列表</span>
            {manualLock && (
              <button
                type="button"
                className="ws-link-btn"
                onClick={() => {
                  onResetAutoFollow();
                  setOpen(false);
                }}
              >
                恢复自动跟随
              </button>
            )}
          </div>

          <div className="ws-list">
            {workspaces.length === 0 ? (
              <div className="ws-empty">暂无记录的工作区</div>
            ) : (
              workspaces.map((ws) => {
                const isActive = ws.path.replace(/[\\/]+$/, '').toLowerCase() === activeKey;
                return (
                  <div
                    key={ws.path}
                    className={`ws-item ${isActive ? 'is-active' : ''}`}
                    onClick={() => {
                      onSelectWorkspace(ws.path, true);
                      setOpen(false);
                    }}
                  >
                    <IconFolder size={14} className="ws-item-icon" />
                    <div className="ws-item-body">
                      <div className="ws-item-name">
                        <span>{ws.name}</span>
                        {ws.hasSteps && <span className="ws-tag ws-tag-ok">路线图</span>}
                        {ws.isWorkspaceRoot && <span className="ws-tag">当前</span>}
                      </div>
                      <div className="ws-item-path mono">{ws.path}</div>
                    </div>
                    <button
                      type="button"
                      className={`ws-pin-btn ${ws.isPinned ? 'is-pinned' : ''}`}
                      title={ws.isPinned ? '取消置顶' : '置顶工作区'}
                      onClick={(e) => {
                        e.stopPropagation();
                        onTogglePin(ws.path);
                      }}
                    >
                      <IconPin size={12} />
                    </button>
                  </div>
                );
              })
            )}
          </div>

          <div className="ws-divider" />

          <div className="ws-section-row">
            <span className="ws-section-label">扫描同级工程</span>
            <button
              type="button"
              className="ws-link-btn"
              disabled={scanning}
              onClick={handleScan}
            >
              {scanning ? '扫描中…' : `扫描 ${suggestedScanDir}`}
            </button>
          </div>

          {scanned.length > 0 && (
            <div className="ws-list ws-list-compact">
              {scanned.map((s) => (
                <div
                  key={s.path}
                  className="ws-item"
                  onClick={() => {
                    onSelectWorkspace(s.path, true);
                    setOpen(false);
                  }}
                >
                  <IconFolder size={13} className="ws-item-icon" />
                  <div className="ws-item-body">
                    <div className="ws-item-name">
                      <span>{s.name}</span>
                      {s.hasSteps && <span className="ws-tag ws-tag-ok">路线图</span>}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
