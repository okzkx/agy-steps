import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  MonitoredWorkspaceEntry,
  PrimaryTab,
  ProjectSortMode,
  WorkspaceEntry,
  WorkspaceHealth,
  WorkspaceQuickSummary,
} from '../types';
import {
  IconAlert,
  IconBranch,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconClose,
  IconFolder,
  IconFolderSearch,
  IconPin,
  IconPinFilled,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconSort,
} from './Icons';

type ProjectFilterMode = 'all' | 'roadmap' | 'active' | 'fixes';

interface ProjectSidebarProps {
  width: number;
  activeRoot: string;
  activeProjectName?: string;
  monitoredWorkspaces: MonitoredWorkspaceEntry[];
  discoveredWorkspaces: WorkspaceEntry[];
  projectSummaries: Record<string, WorkspaceQuickSummary>;
  latestSessionRoot: string | null;
  scanRoots: string[];
  suggestedScanDir: string;
  sortMode: ProjectSortMode;
  loadingStatuses: boolean;
  lastStatusUpdatedAt: number | null;
  onResizeWidth: (width: number) => void;
  onResizeEnd: (width: number) => void;
  onSelectWorkspace: (rootPath: string, opts?: { openTab?: PrimaryTab }) => Promise<void>;
  onAddWorkspace: (rootPath: string, opts?: { openAfterAdd?: boolean }) => Promise<void>;
  onAddWorkspacesBatch: (rootPaths: string[]) => Promise<void>;
  onRemoveWorkspace: (rootPath: string, name: string) => Promise<void>;
  onTogglePin: (rootPath: string) => Promise<void>;
  onScanDir: (dirPath: string) => Promise<Array<{ path: string; name: string; hasSteps: boolean }>>;
  onRefreshAllStatuses: () => Promise<void>;
  onRefreshOneStatus: (rootPath: string) => Promise<void>;
  onChangeSort: (sort: ProjectSortMode) => void;
}

function normKey(p: string | null | undefined): string {
  return (p || '').replace(/[\\/]+$/, '').toLowerCase();
}

function formatClockTime(tsMs: number | null): string {
  if (!tsMs) return '';
  const d = new Date(tsMs);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function healthSortRank(summary: WorkspaceQuickSummary | undefined): number {
  if (!summary) return 6;
  switch (summary.health) {
    case 'in_progress':
      return 0;
    case 'planned':
      return 1;
    case 'completed':
      return 2;
    case 'nosteps':
      return 4;
    case 'missing':
      return 5;
    default:
      return 6;
  }
}

const SORT_LABELS: Record<ProjectSortMode, string> = {
  default: '默认顺序',
  status: '按进度状态',
  recent: '按最近打开',
  name: '按名称 A-Z',
};

const SORT_CYCLE: ProjectSortMode[] = ['default', 'status', 'recent', 'name'];

export const ProjectSidebar: React.FC<ProjectSidebarProps> = ({
  width,
  activeRoot,
  activeProjectName,
  monitoredWorkspaces,
  discoveredWorkspaces,
  projectSummaries,
  latestSessionRoot,
  scanRoots,
  suggestedScanDir,
  sortMode,
  loadingStatuses,
  lastStatusUpdatedAt,
  onResizeWidth,
  onResizeEnd,
  onSelectWorkspace,
  onAddWorkspace,
  onAddWorkspacesBatch,
  onRemoveWorkspace,
  onTogglePin,
  onScanDir,
  onRefreshAllStatuses,
  onRefreshOneStatus,
  onChangeSort,
}) => {
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState<ProjectFilterMode>('all');
  const [addOpen, setAddOpen] = useState(false);
  const [addMode, setAddMode] = useState<'path' | 'scan'>('path');
  const [pathInput, setPathInput] = useState('');
  const [scanInput, setScanInput] = useState(suggestedScanDir);
  const [scanning, setScanning] = useState(false);
  const [scannedList, setScannedList] = useState<Array<{
    path: string;
    name: string;
    hasSteps: boolean;
  }> | null>(null);
  const [selectedScanKeys, setSelectedScanKeys] = useState<Set<string>>(() => new Set());
  const [addingBusy, setAddingBusy] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [discoveredExpanded, setDiscoveredExpanded] = useState(false);
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const [resizing, setResizing] = useState(false);

  const sortMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!scanInput && suggestedScanDir) {
      setScanInput(suggestedScanDir);
    }
  }, [scanInput, suggestedScanDir]);

  useEffect(() => {
    if (!sortMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (sortMenuRef.current && !sortMenuRef.current.contains(e.target as Node)) {
        setSortMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [sortMenuOpen]);

  const activeKey = normKey(activeRoot);
  const sessionKey = normKey(latestSessionRoot);

  const monitoredKeySet = useMemo(
    () => new Set(monitoredWorkspaces.map((w) => normKey(w.path))),
    [monitoredWorkspaces],
  );

  const activeIsMonitored = !activeKey || monitoredKeySet.has(activeKey);

  const duplicateNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const w of monitoredWorkspaces) {
      const k = w.name.toLowerCase();
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    const dups = new Set<string>();
    for (const [k, c] of counts.entries()) {
      if (c > 1) dups.add(k);
    }
    return dups;
  }, [monitoredWorkspaces]);

  const fleetStats = useMemo(() => {
    let roadmap = 0;
    let active = 0;
    let fixes = 0;
    for (const w of monitoredWorkspaces) {
      const sum = projectSummaries[normKey(w.path)] || w.summary || undefined;
      if (sum ? sum.hasSteps : Boolean(w.hasSteps)) roadmap += 1;
      if (sum && (sum.health === 'in_progress' || sum.inProgressSteps > 0 || sum.inProgressSegments > 0)) {
        active += 1;
      }
      if (sum && sum.openFixes > 0) fixes += 1;
    }
    return {
      total: monitoredWorkspaces.length,
      roadmap,
      active,
      fixes,
    };
  }, [monitoredWorkspaces, projectSummaries]);

  useEffect(() => {
    if (filterMode === 'fixes' && fleetStats.fixes === 0) {
      setFilterMode('all');
    }
  }, [fleetStats.fixes, filterMode]);

  const visibleMonitored = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = monitoredWorkspaces.filter((w) => {
      const sum = projectSummaries[normKey(w.path)] || w.summary || undefined;
      const hasSteps = sum ? sum.hasSteps : Boolean(w.hasSteps);
      if (filterMode === 'roadmap' && !hasSteps) return false;
      if (
        filterMode === 'active' &&
        !(sum && (sum.health === 'in_progress' || sum.inProgressSteps > 0 || sum.inProgressSegments > 0))
      ) {
        return false;
      }
      if (filterMode === 'fixes' && !(sum && sum.openFixes > 0)) return false;

      if (!q) return true;
      return (
        w.name.toLowerCase().includes(q) ||
        w.path.toLowerCase().includes(q) ||
        (sum?.projectTitle || '').toLowerCase().includes(q) ||
        (sum?.currentStepTitle || '').toLowerCase().includes(q) ||
        (sum?.nextSegmentId || '').toLowerCase().includes(q) ||
        (sum?.nextSegmentTitle || '').toLowerCase().includes(q) ||
        (sum?.gitBranch || '').toLowerCase().includes(q)
      );
    });

    const originalIndex = new Map(monitoredWorkspaces.map((w, idx) => [normKey(w.path), idx]));
    const sorted = [...list];
    sorted.sort((a, b) => {
      if (Boolean(a.isPinned) !== Boolean(b.isPinned)) {
        return a.isPinned ? -1 : 1;
      }
      const keyA = normKey(a.path);
      const keyB = normKey(b.path);
      const sumA = projectSummaries[keyA] || a.summary || undefined;
      const sumB = projectSummaries[keyB] || b.summary || undefined;

      if (sortMode === 'status') {
        const rankDiff = healthSortRank(sumA) - healthSortRank(sumB);
        if (rankDiff !== 0) return rankDiff;
        const fixDiff = (sumB?.openFixes || 0) - (sumA?.openFixes || 0);
        if (fixDiff !== 0) return fixDiff;
        return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
      }
      if (sortMode === 'recent') {
        const tsA = a.lastOpened || a.addedAt || 0;
        const tsB = b.lastOpened || b.addedAt || 0;
        if (tsA !== tsB) return tsB - tsA;
        return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
      }
      if (sortMode === 'name') {
        return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
      }
      return (originalIndex.get(keyA) ?? 0) - (originalIndex.get(keyB) ?? 0);
    });
    return sorted;
  }, [monitoredWorkspaces, projectSummaries, search, filterMode, sortMode]);

  const filteredDiscovered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return discoveredWorkspaces;
    return discoveredWorkspaces.filter(
      (w) => w.name.toLowerCase().includes(q) || w.path.toLowerCase().includes(q),
    );
  }, [discoveredWorkspaces, search]);

  const unmonitoredScanned = useMemo(
    () => (scannedList || []).filter((r) => !monitoredKeySet.has(normKey(r.path))),
    [monitoredKeySet, scannedList],
  );

  const handleResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = width;
    let latestWidth = startWidth;
    setResizing(true);

    const onMove = (ev: PointerEvent) => {
      latestWidth = Math.max(210, Math.min(420, Math.round(startWidth + (ev.clientX - startX))));
      onResizeWidth(latestWidth);
    };

    const onUp = () => {
      setResizing(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      onResizeEnd(latestWidth);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const handleSubmitAddPath = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = pathInput.trim();
    if (!trimmed || addingBusy) return;
    setAddError(null);
    setAddingBusy(true);
    try {
      await onAddWorkspace(trimmed, { openAfterAdd: true });
      setPathInput('');
      setAddOpen(false);
    } catch (err) {
      setAddError(err instanceof Error ? err.message : String(err));
    } finally {
      setAddingBusy(false);
    }
  };

  const handleRunScan = async (dirOverride?: string) => {
    const targetDir = (dirOverride ?? scanInput).trim();
    if (!targetDir || scanning) return;
    setScanInput(targetDir);
    setAddError(null);
    setScanning(true);
    try {
      const found = await onScanDir(targetDir);
      setScannedList(found);
      const nextSel = new Set<string>();
      for (const r of found) {
        const k = normKey(r.path);
        if (!monitoredKeySet.has(k) && r.hasSteps) nextSel.add(k);
      }
      if (nextSel.size === 0) {
        for (const r of found) {
          const k = normKey(r.path);
          if (!monitoredKeySet.has(k)) nextSel.add(k);
        }
      }
      setSelectedScanKeys(nextSel);
      if (found.length === 0) {
        setAddError('该目录下未发现子文件夹');
      }
    } catch (err) {
      setAddError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
    }
  };

  const handleAddSelectedScanned = async () => {
    if (!scannedList || addingBusy) return;
    const paths = scannedList
      .filter((r) => selectedScanKeys.has(normKey(r.path)) && !monitoredKeySet.has(normKey(r.path)))
      .map((r) => r.path);
    if (paths.length === 0) return;
    setAddError(null);
    setAddingBusy(true);
    try {
      await onAddWorkspacesBatch(paths);
      setSelectedScanKeys(new Set());
      setAddOpen(false);
    } catch (err) {
      setAddError(err instanceof Error ? err.message : String(err));
    } finally {
      setAddingBusy(false);
    }
  };

  const showDiscoveredSection = discoveredWorkspaces.length > 0;
  const isDiscoveredOpen = discoveredExpanded || monitoredWorkspaces.length === 0;

  return (
    <aside
      className={`project-sidebar ${resizing ? 'is-resizing' : ''}`}
      style={{ width }}
      aria-label="本地项目监控栏"
    >
      {/* Header Bar */}
      <div className="ps-header">
        <div className="ps-header-title-wrap">
          <span className="ps-header-title">监控项目</span>
          <span className="ps-header-count mono">{monitoredWorkspaces.length}</span>
        </div>

        <div className="ps-header-actions">
          <button
            type="button"
            className={`icon-btn ps-icon-btn ${addOpen ? 'is-active' : ''}`}
            onClick={() => {
              setAddError(null);
              setAddOpen((v) => !v);
            }}
            title="添加本地工程路径，或扫描目录批量加入"
          >
            <IconPlus size={13} />
          </button>

          <button
            type="button"
            className={`icon-btn ps-icon-btn ${loadingStatuses ? 'is-spinning' : ''}`}
            onClick={() => void onRefreshAllStatuses()}
            disabled={loadingStatuses || monitoredWorkspaces.length === 0}
            title="立即刷新全部监控项目进度"
          >
            <IconRefresh size={13} />
          </button>

          <div className="ps-sort-wrap" ref={sortMenuRef}>
            <button
              type="button"
              className={`icon-btn ps-icon-btn ${sortMode !== 'default' || sortMenuOpen ? 'is-active' : ''}`}
              onClick={() => setSortMenuOpen((v) => !v)}
              title={`排序方式：${SORT_LABELS[sortMode]}`}
            >
              <IconSort size={13} />
            </button>
            {sortMenuOpen && (
              <div className="ps-sort-menu" role="menu">
                <div className="ps-sort-menu-label">排序方式（置顶始终优先）</div>
                {SORT_CYCLE.map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    role="menuitemradio"
                    aria-checked={sortMode === mode}
                    className={`ps-sort-item ${sortMode === mode ? 'is-active' : ''}`}
                    onClick={() => {
                      onChangeSort(mode);
                      setSortMenuOpen(false);
                    }}
                  >
                    <span>{SORT_LABELS[mode]}</span>
                    {sortMode === mode && <IconCheck size={12} />}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Inline Add / Batch Scan Drawer */}
      {addOpen && (
        <div className="ps-add-drawer">
          <div className="ps-add-tabs">
            <button
              type="button"
              className={`ps-add-tab ${addMode === 'path' ? 'is-active' : ''}`}
              onClick={() => {
                setAddMode('path');
                setAddError(null);
              }}
            >
              <IconFolder size={11} />
              <span>添加路径</span>
            </button>
            <button
              type="button"
              className={`ps-add-tab ${addMode === 'scan' ? 'is-active' : ''}`}
              onClick={() => {
                setAddMode('scan');
                setAddError(null);
              }}
            >
              <IconFolderSearch size={11} />
              <span>扫描目录</span>
            </button>
            <button
              type="button"
              className="icon-btn ps-drawer-close"
              onClick={() => setAddOpen(false)}
              title="关闭"
            >
              <IconClose size={11} />
            </button>
          </div>

          {addMode === 'path' ? (
            <form className="ps-add-form" onSubmit={handleSubmitAddPath}>
              <input
                type="text"
                className="ps-text-input mono"
                value={pathInput}
                autoFocus
                onChange={(e) => setPathInput(e.target.value)}
                placeholder="粘贴本地工程路径..."
              />
              <button
                type="submit"
                className="ps-submit-btn is-primary"
                disabled={addingBusy || !pathInput.trim()}
              >
                {addingBusy ? '加入中' : '加入'}
              </button>
            </form>
          ) : (
            <div className="ps-scan-box">
              <form
                className="ps-add-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleRunScan();
                }}
              >
                <input
                  type="text"
                  className="ps-text-input mono"
                  value={scanInput}
                  onChange={(e) => setScanInput(e.target.value)}
                  placeholder="输入父目录路径扫描..."
                />
                <button
                  type="submit"
                  className="ps-submit-btn"
                  disabled={scanning || !scanInput.trim()}
                >
                  {scanning ? '扫描中' : '扫描'}
                </button>
              </form>

              {scanRoots.length > 0 && (
                <div className="ps-scan-roots">
                  {scanRoots.slice(0, 4).map((rootDir) => (
                    <button
                      key={rootDir}
                      type="button"
                      className="ps-scan-root-chip mono"
                      title={rootDir}
                      onClick={() => void handleRunScan(rootDir)}
                    >
                      {rootDir.split(/[\\/]/).filter(Boolean).pop() || rootDir}
                    </button>
                  ))}
                </div>
              )}

              {scannedList && scannedList.length > 0 && (
                <div className="ps-scan-results">
                  <div className="ps-scan-results-head">
                    <span>
                      发现 {scannedList.length} 个目录（{unmonitoredScanned.length} 个未监控）
                    </span>
                    {unmonitoredScanned.length > 0 && (
                      <button
                        type="button"
                        className="ps-link-btn"
                        onClick={() => {
                          if (selectedScanKeys.size === unmonitoredScanned.length) {
                            setSelectedScanKeys(new Set());
                          } else {
                            setSelectedScanKeys(
                              new Set(unmonitoredScanned.map((r) => normKey(r.path))),
                            );
                          }
                        }}
                      >
                        {selectedScanKeys.size === unmonitoredScanned.length ? '全不选' : '全选'}
                      </button>
                    )}
                  </div>
                  <div className="ps-scan-list">
                    {scannedList.map((r) => {
                      const k = normKey(r.path);
                      const already = monitoredKeySet.has(k);
                      const checked = selectedScanKeys.has(k);
                      return (
                        <label
                          key={r.path}
                          className={`ps-scan-row ${already ? 'is-already' : ''}`}
                          title={r.path}
                        >
                          <input
                            type="checkbox"
                            disabled={already}
                            checked={already || checked}
                            onChange={() => {
                              setSelectedScanKeys((prev) => {
                                const next = new Set(prev);
                                if (next.has(k)) next.delete(k);
                                else next.add(k);
                                return next;
                              });
                            }}
                          />
                          <span className="ps-scan-name">{r.name}</span>
                          {r.hasSteps && <span className="ws-tag ws-tag-ok">路线图</span>}
                          {already && <span className="ps-already-tag">已监控</span>}
                        </label>
                      );
                    })}
                  </div>
                  {unmonitoredScanned.length > 0 && (
                    <button
                      type="button"
                      className="ps-submit-btn is-primary ps-scan-batch-btn"
                      disabled={addingBusy || selectedScanKeys.size === 0}
                      onClick={() => void handleAddSelectedScanned()}
                    >
                      {addingBusy ? '正在加入...' : `加入选中的 ${selectedScanKeys.size} 个项目`}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {addError && <div className="ws-error">{addError}</div>}
        </div>
      )}

      {/* Search & Status Filters */}
      <div className="ps-controls">
        <div className="ps-search-box">
          <IconSearch size={12} className="ps-search-icon" />
          <input
            type="text"
            className="ps-search-input"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索项目、步骤或路径..."
          />
          {search && (
            <button
              type="button"
              className="icon-btn ps-clear-btn"
              onClick={() => setSearch('')}
              title="清除搜索"
            >
              <IconClose size={11} />
            </button>
          )}
        </div>

        <div className="ps-filter-row" role="tablist" aria-label="按状态筛选监控项目">
          <button
            type="button"
            role="tab"
            aria-selected={filterMode === 'all'}
            className={`ps-filter-chip ${filterMode === 'all' ? 'is-active' : ''}`}
            onClick={() => setFilterMode('all')}
          >
            <span>全部</span>
            <span className="mono ps-filter-num">{fleetStats.total}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={filterMode === 'roadmap'}
            className={`ps-filter-chip ${fleetStats.roadmap > 0 ? 'has-roadmap' : ''} ${
              filterMode === 'roadmap' ? 'is-active' : ''
            }`}
            onClick={() => setFilterMode(filterMode === 'roadmap' ? 'all' : 'roadmap')}
            title="筛选已建档开发步骤路线图的项目"
          >
            <span>路线图</span>
            <span className="mono ps-filter-num">{fleetStats.roadmap}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={filterMode === 'active'}
            className={`ps-filter-chip ${fleetStats.active > 0 ? 'has-active' : ''} ${
              filterMode === 'active' ? 'is-active' : ''
            }`}
            onClick={() => setFilterMode(filterMode === 'active' ? 'all' : 'active')}
            title="筛选存在进行中步骤/分段的项目"
          >
            <span>进行中</span>
            <span className="mono ps-filter-num">{fleetStats.active}</span>
          </button>

          {fleetStats.fixes > 0 && (
            <button
              type="button"
              role="tab"
              aria-selected={filterMode === 'fixes'}
              className={`ps-filter-chip has-fixes ${filterMode === 'fixes' ? 'is-active' : ''}`}
              onClick={() => setFilterMode(filterMode === 'fixes' ? 'all' : 'fixes')}
              title="筛选存在未闭环待修复项的项目"
            >
              <span>待修</span>
              <span className="mono ps-filter-num">{fleetStats.fixes}</span>
            </button>
          )}
        </div>
      </div>

      {/* Main Scrollable Project List */}
      <div className="ps-scroll">
        {activeRoot && !activeIsMonitored && (
          <div className="ps-unmonitored-banner">
            <div className="ps-unmonitored-info">
              <span className="ps-unmonitored-eyebrow">当前打开 · 未监控</span>
              <span className="ps-unmonitored-name" title={activeRoot}>
                {activeProjectName || activeRoot.split(/[\\/]/).filter(Boolean).pop() || activeRoot}
              </span>
            </div>
            <button
              type="button"
              className="ps-join-btn"
              onClick={() => void onAddWorkspace(activeRoot, { openAfterAdd: false })}
              title="将当前打开的工程加入左侧监控列表"
            >
              <IconPlus size={10} />
              <span>加入监控</span>
            </button>
          </div>
        )}

        {monitoredWorkspaces.length === 0 ? (
          <div className="ps-empty">
            <div className="ps-empty-title">暂无监控中的项目</div>
            <div className="ps-empty-sub">点击上方 + 添加本地工程路径、扫描目录，或从下方一键加入</div>
            <button
              type="button"
              className="ps-submit-btn is-primary"
              onClick={() => {
                setAddMode('scan');
                setAddOpen(true);
              }}
            >
              <IconFolderSearch size={12} />
              <span>扫描本地工程</span>
            </button>
          </div>
        ) : visibleMonitored.length === 0 ? (
          <div className="ps-empty compact">
            <div className="ps-empty-sub">没有符合当前筛选条件的项目</div>
            <button
              type="button"
              className="ps-submit-btn"
              onClick={() => {
                setSearch('');
                setFilterMode('all');
              }}
            >
              重置筛选
            </button>
          </div>
        ) : (
          <div className="ps-card-list" role="listbox" aria-label="监控项目列表">
            {visibleMonitored.map((ws) => {
              const key = normKey(ws.path);
              const summary = projectSummaries[key] || ws.summary || null;
              const isActive = key === activeKey;
              const isSession = Boolean(sessionKey && key === sessionKey);
              const health: WorkspaceHealth | 'loading' = summary ? summary.health : 'loading';
              const showParentHint = duplicateNames.has(ws.name.toLowerCase()) && ws.parentHint;

              const progressPct =
                summary && summary.hasSteps && summary.totalSegments > 0
                  ? Math.round((summary.completedSegments / summary.totalSegments) * 100)
                  : summary && summary.hasSteps && summary.totalSteps > 0
                    ? Math.round((summary.completedSteps / summary.totalSteps) * 100)
                    : 0;

              const cardTooltip = [
                ws.path,
                summary
                  ? summary.health === 'missing'
                    ? `状态：${summary.error || '目录不可访问'}`
                    : !summary.hasSteps
                      ? '状态：未发现开发步骤目录（默认 .agents/docs/开发步骤）'
                      : [
                          `步骤进度：${summary.completedSteps}/${summary.totalSteps} 已完成 · ${summary.inProgressSteps} 进行中 · ${summary.plannedSteps} 待开工`,
                          summary.totalSegments > 0
                            ? `分段进度：${summary.completedSegments}/${summary.totalSegments}（${progressPct}%）`
                            : '',
                          summary.nextSegmentId
                            ? `下一推进段：${summary.nextSegmentId} ${summary.nextSegmentTitle}`
                            : '',
                          summary.openFixes > 0 ? `待修复：${summary.openFixes} 项` : '',
                        ]
                          .filter(Boolean)
                          .join('\n')
                  : '正在读取项目开发步骤状态...',
              ].join('\n');

              return (
                <div
                  key={ws.path}
                  role="option"
                  aria-selected={isActive}
                  tabIndex={0}
                  data-health={health}
                  title={cardTooltip}
                  className={`project-card ${isActive ? 'is-active' : ''} ${
                    ws.isPinned ? 'is-pinned' : ''
                  } ${summary?.health === 'missing' ? 'is-missing' : ''}`}
                  onClick={() => void onSelectWorkspace(ws.path)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      void onSelectWorkspace(ws.path);
                    }
                  }}
                >
                  {/* Row 1: Name + Session Tag + Status Pill / Hover Actions */}
                  <div className="pc-row-top">
                    <span className={`pc-status-dot is-${health}`} />
                    {ws.isPinned && <IconPinFilled size={10} className="pc-pin-indicator" />}
                    <span className="pc-name">{ws.name}</span>
                    {showParentHint && <span className="pc-parent-hint mono">{ws.parentHint}</span>}
                    {isSession && (
                      <span className="pc-session-tag" title="当前 Antigravity 最近活跃会话所在工程">
                        会话
                      </span>
                    )}

                    <div className="pc-right-status">
                      {!summary ? (
                        <span className="pc-loading-dot" />
                      ) : summary.health === 'missing' ? (
                        <span className="pc-pill is-missing">失效</span>
                      ) : !summary.hasSteps ? (
                        <span className="pc-pill is-nosteps">无路线图</span>
                      ) : summary.totalSteps > 0 && summary.completedSteps >= summary.totalSteps ? (
                        <span
                          className="pc-clean-mark"
                          title={`全部 ${summary.totalSteps} 步已收官`}
                        >
                          <IconCheck size={11} />
                        </span>
                      ) : (
                        <span
                          className={`pc-pill mono ${
                            summary.inProgressSteps > 0 || summary.inProgressSegments > 0
                              ? 'is-active'
                              : 'is-planned'
                          }`}
                          title={`已完成 ${summary.completedSteps} / 共 ${summary.totalSteps} 步`}
                        >
                          {summary.completedSteps}/{summary.totalSteps}
                        </span>
                      )}
                    </div>

                    <div className="pc-hover-actions" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        className={`pc-act-btn ${ws.isPinned ? 'is-pinned' : ''}`}
                        title={ws.isPinned ? '取消置顶' : '置顶项目'}
                        onClick={() => void onTogglePin(ws.path)}
                      >
                        {ws.isPinned ? <IconPinFilled size={11} /> : <IconPin size={11} />}
                      </button>
                      <button
                        type="button"
                        className="pc-act-btn"
                        title="刷新此项目进度"
                        onClick={() => void onRefreshOneStatus(ws.path)}
                      >
                        <IconRefresh size={11} />
                      </button>
                      <button
                        type="button"
                        className="pc-act-btn is-danger"
                        title="从监控列表移除（不删除磁盘文件）"
                        onClick={() => void onRemoveWorkspace(ws.path, ws.name)}
                      >
                        <IconClose size={11} />
                      </button>
                    </div>
                  </div>

                  {/* Row 2: Progress / Branch / Fixes Badges */}
                  <div className="pc-row-meta">
                    {!summary ? (
                      <span className="pc-skeleton-line short" />
                    ) : summary.health === 'missing' ? (
                      <span className="pc-missing-path mono">{ws.path}</span>
                    ) : summary.hasSteps ? (
                      <>
                        <span className="pc-progress-track" title={`分段进度 ${progressPct}%`}>
                          <span
                            className={`pc-progress-fill is-${health}`}
                            style={{ width: `${Math.max(progressPct, summary.totalSteps > 0 ? 4 : 0)}%` }}
                          />
                        </span>
                        <span className="pc-pct mono">{progressPct}%</span>
                        {summary.openFixes > 0 && (
                          <button
                            type="button"
                            className="pc-meta-chip is-fix mono"
                            title={`${summary.openFixes} 项待修复，点击直达待修复清单`}
                            onClick={(e) => {
                              e.stopPropagation();
                              void onSelectWorkspace(ws.path, { openTab: 'fixes' });
                            }}
                          >
                            修{summary.openFixes}
                          </button>
                        )}
                        {summary.isGitRepo && summary.gitBranch && (
                          <span
                            className="pc-branch-hint mono"
                            title={`Git 分支：${summary.gitBranch}${summary.gitDirtyCount > 0 ? `（${summary.gitDirtyCount} 个本地变更）` : ''}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              void onSelectWorkspace(ws.path, { openTab: 'git' });
                            }}
                          >
                            <IconBranch size={9} />
                            <span>{summary.gitBranch}</span>
                            {summary.gitDirtyCount > 0 && (
                              <span className="pc-dirty-num">·{summary.gitDirtyCount}</span>
                            )}
                          </span>
                        )}
                      </>
                    ) : (
                      <>
                        <span className="pc-nosteps-hint">未建开发步骤</span>
                        {summary.isGitRepo && summary.gitBranch && (
                          <span
                            className="pc-branch-hint mono"
                            onClick={(e) => {
                              e.stopPropagation();
                              void onSelectWorkspace(ws.path, { openTab: 'git' });
                            }}
                          >
                            <IconBranch size={9} />
                            <span>{summary.gitBranch}</span>
                            {summary.gitDirtyCount > 0 && (
                              <span className="pc-dirty-num">·{summary.gitDirtyCount}</span>
                            )}
                          </span>
                        )}
                      </>
                    )}
                  </div>

                  {/* Row 3: Next Focus / Current Step / Path Hint */}
                  <div className="pc-row-bottom">
                    {!summary ? (
                      <span className="pc-skeleton-line long" />
                    ) : summary.health === 'missing' ? (
                      <div className="pc-missing-msg">
                        <IconAlert size={11} />
                        <span>{summary.error || '目录不存在'}</span>
                      </div>
                    ) : summary.hasSteps ? (
                      summary.nextSegmentId ? (
                        <span className="pc-focus-preview">
                          <span className="pc-focus-tag mono">{summary.nextSegmentId}</span>
                          <span className="pc-focus-text">
                            {summary.nextSegmentTitle || summary.currentStepTitle}
                          </span>
                        </span>
                      ) : summary.currentStepId != null ? (
                        <span className="pc-focus-preview">
                          <span className="pc-focus-tag mono">
                            {String(summary.currentStepId).padStart(2, '0')}
                          </span>
                          <span className="pc-focus-text">{summary.currentStepTitle}</span>
                        </span>
                      ) : (
                        <span className="pc-focus-empty">
                          {summary.completedSteps > 0 ? '全部步骤已收官' : '暂无步骤条目'}
                        </span>
                      )
                    ) : (
                      <span className="pc-focus-empty mono" title={ws.path}>
                        {ws.parentHint ? `${ws.parentHint}/${ws.name}` : ws.path}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Discovered Unmonitored Local Projects */}
        {showDiscoveredSection && (
          <div className="ps-discovered-section">
            <button
              type="button"
              className="ps-discovered-toggle"
              onClick={() => setDiscoveredExpanded((v) => !v)}
            >
              {isDiscoveredOpen ? <IconChevronDown size={11} /> : <IconChevronRight size={11} />}
              <span>发现的本地项目</span>
              <span className="ps-discovered-count mono">{filteredDiscovered.length}</span>
            </button>

            {isDiscoveredOpen && (
              <div className="ps-discovered-list">
                {filteredDiscovered.length === 0 ? (
                  <div className="ps-discovered-empty">无匹配的未监控项目</div>
                ) : (
                  filteredDiscovered.map((w) => {
                    const isCurr = normKey(w.path) === activeKey;
                    return (
                      <div
                        key={w.path}
                        className={`ps-discovered-row ${isCurr ? 'is-active' : ''}`}
                        title={w.path}
                        onClick={() => void onSelectWorkspace(w.path)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            void onSelectWorkspace(w.path);
                          }
                        }}
                      >
                        <IconFolder size={12} className="ps-discovered-icon" />
                        <div className="ps-discovered-meta">
                          <div className="ps-discovered-name-row">
                            <span className="ps-discovered-name">{w.name}</span>
                            {w.hasSteps && <span className="ws-tag ws-tag-ok">路线图</span>}
                          </div>
                          <span className="ps-discovered-path mono">
                            {w.parentHint || w.path}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="ps-quick-add-btn"
                          title="加入左侧监控列表"
                          onClick={(e) => {
                            e.stopPropagation();
                            void onAddWorkspace(w.path, { openAfterAdd: false });
                          }}
                        >
                          + 加入
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom Fleet Summary Footer */}
      <div className="ps-footer">
        <div className="ps-footer-summary">
          {fleetStats.total === 0 ? (
            <span className="muted">尚未加入监控项目</span>
          ) : (
            <>
              <span className="ps-foot-stat is-roadmap">{fleetStats.roadmap} 路线图</span>
              {fleetStats.active > 0 && (
                <span className="ps-foot-stat is-active">{fleetStats.active} 进行中</span>
              )}
              {fleetStats.fixes > 0 && (
                <span className="ps-foot-stat is-fixes">{fleetStats.fixes} 待修</span>
              )}
            </>
          )}
        </div>
        {lastStatusUpdatedAt && (
          <span
            className="ps-footer-time mono"
            title={`上次状态检查：${new Date(lastStatusUpdatedAt).toLocaleTimeString()}`}
          >
            {formatClockTime(lastStatusUpdatedAt)}
          </span>
        )}
      </div>

      {/* Right Edge Draggable Resizer */}
      <div
        className="ps-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label="调整左侧项目监控栏宽度"
        title="拖动调整宽度，双击还原"
        onPointerDown={handleResizePointerDown}
        onDoubleClick={() => {
          onResizeWidth(264);
          onResizeEnd(264);
        }}
      />
    </aside>
  );
};
