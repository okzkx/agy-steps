import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  applyDocumentTheme,
  applyHostStyleVariables,
  useApp,
  type App as McpAppInstance,
} from '@modelcontextprotocol/ext-apps/react-with-deps';
import { z } from 'zod';
import { DocReader } from './components/DocReader';
import { DocsHubView } from './components/DocsHubView';
import { ExtensionsView } from './components/ExtensionsView';
import { FixesView } from './components/FixesView';
import {
  IconBook,
  IconBug,
  IconRefresh,
  IconRoadmap,
  IconSearch,
  IconSpark,
  IconSplit,
} from './components/Icons';
import { RoadmapView } from './components/RoadmapView';
import { SearchModal } from './components/SearchModal';
import { StepDetailView } from './components/StepDetailView';
import { WorkspaceSwitcher } from './components/WorkspaceSwitcher';
import type {
  DocReadResult,
  InitialPayload,
  MonitorStateInfo,
  PrimaryTab,
  StepDetail,
  StepStatus,
  StepsWorkspaceData,
  UiPrefs,
  WorkspaceEntry,
  WorkspaceResolutionInfo,
} from './types';

declare global {
  interface Window {
    __AGY_STEPS_PREVIEW__?: {
      initialPayload: InitialPayload;
      callTool: (name: string, args: Record<string, unknown>) => Promise<unknown>;
    };
  }
}

const ToggleAuxPaneResultSchema = z.object({ isError: z.boolean().optional() }).passthrough();

function extractStructured<T>(result: unknown): T {
  const res = result as {
    isError?: boolean;
    structuredContent?: T & { error?: string };
    content?: Array<{ type: string; text?: string }>;
  };
  if (res?.isError) {
    const msg =
      res.structuredContent?.error ||
      res.content?.find((c) => c.type === 'text')?.text ||
      '操作失败';
    throw new Error(msg);
  }
  if (res?.structuredContent) return res.structuredContent;
  const text = res?.content?.find((c) => c.type === 'text')?.text;
  if (text) return JSON.parse(text) as T;
  throw new Error('服务器未返回结构化数据');
}

function applyThemeContext(ctx: ReturnType<McpAppInstance['getHostContext']>) {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.dataset.theme = ctx.theme;
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

function extractHostContextWorkspacePath(ctx: unknown): string {
  if (!ctx || typeof ctx !== 'object') return '';
  const rec = ctx as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const firstArr = (v: unknown) => (Array.isArray(v) ? v.map(str).find(Boolean) || '' : '');
  const wsObj = (rec['com.google.antigravity/workspace'] || rec.workspace) as
    | Record<string, unknown>
    | undefined;
  return (
    [
      rec.workspacePath,
      rec.workspaceUri,
      rec.rootPath,
      rec.cwd,
      firstArr(rec.workspacePaths),
      firstArr(rec.workspaceUris),
      rec['antigravity.google/workspace_path'],
      rec['antigravity.google/workspace_uri'],
      wsObj?.path,
      wsObj?.uri,
    ]
      .map(str)
      .find(Boolean) || ''
  );
}

function normalizePathKey(p: string | null | undefined): string {
  return (p || '').replace(/[\\/]+$/, '').toLowerCase();
}

function toFileUri(absPath: string): string {
  const norm = absPath.replace(/\\/g, '/');
  if (/^[A-Za-z]:\//.test(norm)) {
    return `file:///${encodeURI(norm)}`;
  }
  return `file://${encodeURI(norm.startsWith('/') ? norm : `/${norm}`)}`;
}

interface DocStackItem {
  relPath: string;
  title?: string;
}

export default function App() {
  const previewBridge = typeof window !== 'undefined' ? window.__AGY_STEPS_PREVIEW__ : undefined;

  const [activeRoot, setActiveRoot] = useState<string>('');
  const [workspaces, setWorkspaces] = useState<WorkspaceEntry[]>([]);
  const [workspace, setWorkspace] = useState<StepsWorkspaceData | null>(null);
  const [suggestedScanDir, setSuggestedScanDir] = useState<string>('');
  const [uiPrefs, setUiPrefs] = useState<UiPrefs>({ layoutMode: 'auto' });
  const [manualLock, setManualLock] = useState(false);

  const [primaryTab, setPrimaryTab] = useState<PrimaryTab>('roadmap');
  const [roadmapFilter, setRoadmapFilter] = useState<'all' | StepStatus>('all');
  const [selectedStepId, setSelectedStepId] = useState<number | null>(null);
  const [stepSubTab, setStepSubTab] = useState<'overview' | 'docs' | 'readme'>('overview');
  const [focusSegmentId, setFocusSegmentId] = useState<string | null>(null);

  const [stepDetail, setStepDetail] = useState<StepDetail | null>(null);
  const [stepDetailLoading, setStepDetailLoading] = useState(false);
  const [stepDetailError, setStepDetailError] = useState('');

  const [docStack, setDocStack] = useState<DocStackItem[]>([]);
  const [activeDoc, setActiveDoc] = useState<DocReadResult | null>(null);
  const [docLoading, setDocLoading] = useState(false);
  const [docError, setDocError] = useState('');

  const [searchOpen, setSearchOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [toast, setToast] = useState<string>('');
  const [viewportWidth, setViewportWidth] = useState<number>(
    typeof window !== 'undefined' ? window.innerWidth : 480,
  );
  const [splitLeftWidth, setSplitLeftWidth] = useState<number>(420);

  const hostPathRef = useRef<string>('');
  const monitorSigRef = useRef<string>('');
  const docSigRef = useRef<string>('');
  const manualLockRef = useRef(false);
  const activeRootRef = useRef('');
  const selectedStepIdRef = useRef<number | null>(null);
  const currentDocPathRef = useRef<string | null>(null);
  const lastAutoSigRef = useRef('');

  manualLockRef.current = manualLock;
  activeRootRef.current = activeRoot;
  selectedStepIdRef.current = selectedStepId;
  currentDocPathRef.current = docStack.length > 0 ? docStack[docStack.length - 1].relPath : null;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((cur) => (cur === msg ? '' : cur));
    }, 2200);
  }, []);

  const applyInitialPayload = useCallback((payload: InitialPayload) => {
    setActiveRoot(payload.activeRoot || '');
    setWorkspaces(payload.workspaces || []);
    setWorkspace(payload.workspace || null);
    setSuggestedScanDir(payload.suggestedScanDir || '');
    if (payload.uiPrefs) setUiPrefs(payload.uiPrefs);
    if (payload.monitorState?.stepsSignature) {
      monitorSigRef.current = payload.monitorState.stepsSignature;
    }
    lastAutoSigRef.current = `${normalizePathKey(payload.activeRoot)}:${payload.resolution?.source || ''}`;

    if (payload.initialTab) setPrimaryTab(payload.initialTab);
    if (payload.initialFilter) setRoadmapFilter(payload.initialFilter);
    if (payload.initialStepId != null) {
      setSelectedStepId(payload.initialStepId);
      setFocusSegmentId(payload.initialSegmentId || null);
    } else if (payload.workspace?.roadmap?.currentStep && window.innerWidth >= 880) {
      setSelectedStepId(payload.workspace.roadmap.currentStep);
    }
    if (payload.initialDocPath) {
      setDocStack([{ relPath: payload.initialDocPath }]);
    }
  }, []);

  const { app, isConnected } = useApp({
    appInfo: { name: 'Agy Steps', version: '0.1.0' },
    capabilities: {},
    onAppCreated: (instance) => {
      instance.ontoolresult = (result) => {
        try {
          const payload = extractStructured<InitialPayload>(result);
          applyInitialPayload(payload);
        } catch {
          // Non-fatal
        }
      };
      instance.onhostcontextchanged = (ctx) => {
        applyThemeContext(ctx);
        const hp = extractHostContextWorkspacePath(ctx);
        if (hp) hostPathRef.current = hp;
      };
    },
  });

  useEffect(() => {
    if (!app || !isConnected) return;
    const ctx = app.getHostContext();
    applyThemeContext(ctx);
    const hp = extractHostContextWorkspacePath(ctx);
    if (hp) hostPathRef.current = hp;
  }, [app, isConnected]);

  // Preview harness bootstrap (only active outside AGY during visual verification)
  useEffect(() => {
    if (previewBridge?.initialPayload) {
      applyInitialPayload(previewBridge.initialPayload);
    }
  }, [previewBridge, applyInitialPayload]);

  const callServerTool = useCallback(
    async <T,>(name: string, args: Record<string, unknown> = {}): Promise<T> => {
      if (previewBridge) {
        const res = await previewBridge.callTool(name, args);
        return extractStructured<T>(res);
      }
      if (!app) throw new Error('未连接到 MCP 服务');
      const res = await app.callServerTool({ name, arguments: args });
      return extractStructured<T>(res);
    },
    [app, previewBridge],
  );

  // If opened without ontoolresult firing yet (e.g. cold side pane), load default workspace
  useEffect(() => {
    if (previewBridge || !isConnected || !app || workspace) return;
    callServerTool<InitialPayload>('steps_load_workspace', {
      hostContextPath: hostPathRef.current || undefined,
    })
      .then((payload) => applyInitialPayload(payload))
      .catch(() => {});
  }, [isConnected, app, workspace, previewBridge, callServerTool, applyInitialPayload]);

  // Track viewport width
  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Global Ctrl+K shortcut
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Load Step Detail on demand
  const fetchStepDetail = useCallback(
    async (root: string, stepId: number, silent = false) => {
      if (!root) return;
      if (!silent) {
        setStepDetailLoading(true);
        setStepDetailError('');
      }
      try {
        const res = await callServerTool<{ step: StepDetail }>('steps_get_step_detail', {
          rootPath: root,
          stepId,
        });
        setStepDetail(res.step);
      } catch (err) {
        if (!silent) {
          setStepDetailError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!silent) setStepDetailLoading(false);
      }
    },
    [callServerTool],
  );

  useEffect(() => {
    if (selectedStepId != null && activeRoot && workspace?.found) {
      fetchStepDetail(activeRoot, selectedStepId);
    } else {
      setStepDetail(null);
    }
  }, [selectedStepId, activeRoot, workspace?.found, fetchStepDetail]);

  // Load Active Doc on demand
  const currentDocEntry = docStack.length > 0 ? docStack[docStack.length - 1] : null;
  const fetchDoc = useCallback(
    async (root: string, relPath: string, silent = false) => {
      if (!root || !relPath) return;
      if (!silent) {
        setDocLoading(true);
        setDocError('');
      }
      try {
        const res = await callServerTool<DocReadResult>('steps_read_doc', {
          rootPath: root,
          relPath,
        });
        setActiveDoc(res);
        docSigRef.current = `${res.size}:${Math.floor(res.mtimeMs)}`;
      } catch (err) {
        if (!silent) setDocError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!silent) setDocLoading(false);
      }
    },
    [callServerTool],
  );

  useEffect(() => {
    if (currentDocEntry && activeRoot) {
      fetchDoc(activeRoot, currentDocEntry.relPath);
    } else {
      setActiveDoc(null);
    }
  }, [currentDocEntry?.relPath, activeRoot, fetchDoc]);

  // Reload workspace
  const reloadWorkspace = useCallback(
    async (targetRoot?: string, { manual = false, silent = false } = {}) => {
      if (!silent) setRefreshing(true);
      try {
        const res = await callServerTool<InitialPayload>('steps_load_workspace', {
          rootPath: targetRoot,
          hostContextPath: hostPathRef.current || undefined,
          lightweight: silent,
        });
        const rootChanged = normalizePathKey(res.activeRoot) !== normalizePathKey(activeRootRef.current);
        setActiveRoot(res.activeRoot);
        setWorkspace(res.workspace);
        if (res.workspaces) setWorkspaces(res.workspaces);
        if (res.suggestedScanDir) setSuggestedScanDir(res.suggestedScanDir);
        if (res.monitorState?.stepsSignature) {
          monitorSigRef.current = res.monitorState.stepsSignature;
        }
        if (manual) {
          setManualLock(true);
        }
        if (rootChanged) {
          setDocStack([]);
          setSelectedStepId(
            res.workspace?.roadmap?.currentStep && window.innerWidth >= 880
              ? res.workspace.roadmap.currentStep
              : null,
          );
          setFocusSegmentId(null);
        } else {
          if (selectedStepIdRef.current != null && res.workspace?.found) {
            fetchStepDetail(res.activeRoot, selectedStepIdRef.current, true);
          }
          if (currentDocPathRef.current) {
            fetchDoc(res.activeRoot, currentDocPathRef.current, true);
          }
        }
        if (!silent && !rootChanged) showToast('已刷新最新开发步骤');
      } catch (err) {
        if (!silent) showToast(err instanceof Error ? err.message : '刷新失败');
      } finally {
        if (!silent) setRefreshing(false);
      }
    },
    [callServerTool, fetchStepDetail, fetchDoc, showToast],
  );

  // Silent live-change monitor & conversation workspace auto-follow
  useEffect(() => {
    if (previewBridge || !isConnected) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const tick = async () => {
      if (!alive) return;
      if (document.visibilityState === 'visible' && activeRootRef.current) {
        try {
          const probe = await callServerTool<{
            activeRoot: string;
            resolution: WorkspaceResolutionInfo;
            monitorState: MonitorStateInfo | null;
          }>('steps_resolve_active', {
            hostContextPath: hostPathRef.current || undefined,
            watchRootPath: activeRootRef.current,
            watchDocPath: currentDocPathRef.current || undefined,
          });

          const autoSig = `${normalizePathKey(probe.activeRoot)}:${probe.resolution?.source || ''}`;
          if (
            probe.activeRoot &&
            !probe.resolution?.isFallback &&
            normalizePathKey(probe.activeRoot) !== normalizePathKey(activeRootRef.current) &&
            autoSig !== lastAutoSigRef.current
          ) {
            lastAutoSigRef.current = autoSig;
            setManualLock(false);
            await reloadWorkspace(probe.activeRoot, { manual: false, silent: true });
          } else if (
            probe.monitorState?.stepsSignature &&
            monitorSigRef.current &&
            probe.monitorState.stepsSignature !== monitorSigRef.current
          ) {
            monitorSigRef.current = probe.monitorState.stepsSignature;
            await reloadWorkspace(activeRootRef.current, { manual: manualLockRef.current, silent: true });
          } else if (
            currentDocPathRef.current &&
            probe.monitorState?.docSignature &&
            docSigRef.current &&
            probe.monitorState.docSignature !== docSigRef.current
          ) {
            docSigRef.current = probe.monitorState.docSignature;
            await fetchDoc(activeRootRef.current, currentDocPathRef.current, true);
          }
        } catch {
          // Ignore transient probe errors
        }
      }
      if (alive) {
        timer = setTimeout(tick, 1800);
      }
    };

    timer = setTimeout(tick, 1800);
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [isConnected, previewBridge, callServerTool, reloadWorkspace, fetchDoc]);

  const isSplitMode = useMemo(() => {
    if (uiPrefs.layoutMode === 'split') return true;
    if (uiPrefs.layoutMode === 'tabs') return false;
    return viewportWidth >= 880;
  }, [uiPrefs.layoutMode, viewportWidth]);

  const toggleLayoutMode = useCallback(() => {
    const next: UiPrefs['layoutMode'] = isSplitMode ? 'tabs' : 'split';
    setUiPrefs({ layoutMode: next });
    callServerTool('steps_save_prefs', { layoutMode: next }).catch(() => {});
  }, [isSplitMode, callServerTool]);

  const hostCaps = app?.getHostCapabilities?.();
  const canMessage = Boolean(hostCaps?.message) || Boolean(previewBridge);
  const canAttach = Boolean(hostCaps?.updateModelContext) || Boolean(previewBridge);

  const handleOpenDoc = useCallback((relPath: string, title?: string) => {
    setDocStack((prev) => {
      const top = prev[prev.length - 1];
      if (top && top.relPath === relPath) return prev;
      return [...prev.slice(-14), { relPath, title }];
    });
  }, []);

  const handleDocBack = useCallback(() => {
    setDocStack((prev) => (prev.length > 1 ? prev.slice(0, -1) : []));
  }, []);

  const handleCloseDoc = useCallback(() => {
    setDocStack([]);
  }, []);

  const handleSelectStep = useCallback(
    (stepId: number, segId?: string, subTab: 'overview' | 'docs' | 'readme' = 'overview') => {
      setPrimaryTab('roadmap');
      setSelectedStepId(stepId);
      setStepSubTab(subTab);
      setFocusSegmentId(segId || null);
      if (!isSplitMode) {
        setDocStack([]);
      } else {
        setDocStack([]);
      }
    },
    [isSplitMode],
  );

  const handleLoadLocalAsset = useCallback(
    async (baseRelPath: string, assetHref: string): Promise<string | null> => {
      if (!activeRoot) return null;
      try {
        const res = await callServerTool<{ dataUrl: string }>('steps_read_asset', {
          rootPath: activeRoot,
          baseFileRelPath: baseRelPath,
          assetHref,
        });
        return res.dataUrl || null;
      } catch {
        return null;
      }
    },
    [activeRoot, callServerTool],
  );

  const handleOpenNativeFile = useCallback(
    async (relPath: string) => {
      if (!activeRoot || !app) {
        showToast(`文件路径：${relPath}`);
        return;
      }
      const abs = `${activeRoot.replace(/[\\/]+$/, '')}/${relPath.replace(/^\/+/, '')}`;
      try {
        await app.request(
          {
            method: 'com.google.antigravity/toggle-aux-pane',
            params: { tabType: 'fileView', uri: toFileUri(abs) },
          },
          ToggleAuxPaneResultSchema,
        );
      } catch {
        showToast(`无法在侧栏打开：${relPath}`);
      }
    },
    [activeRoot, app, showToast],
  );

  const handleOpenExternalUrl = useCallback(
    (url: string) => {
      if (app && hostCaps?.openLinks) {
        app.openLink({ url }).catch(() => {});
      } else {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    },
    [app, hostCaps],
  );

  const handleAttachContext = useCallback(
    async (label: string, text: string) => {
      if (!app) {
        showToast(`已附带：${label}`);
        return;
      }
      try {
        await app.updateModelContext({
          content: [
            {
              type: 'text',
              text,
              _meta: { 'com.google.antigravity/ui': { label } },
            } as { type: 'text'; text: string },
          ],
        });
        showToast(`已附带到下条对话：${label}`);
      } catch {
        showToast('附带上下文失败');
      }
    },
    [app, showToast],
  );

  const handleSendMessage = useCallback(
    async (text: string) => {
      if (!app) {
        showToast(`已发送到对话：${text.slice(0, 24)}…`);
        return;
      }
      try {
        await app.sendMessage({
          role: 'user',
          content: [{ type: 'text', text }],
        });
        showToast('已发送到当前对话');
      } catch {
        showToast('发送消息失败');
      }
    },
    [app, showToast],
  );

  // Split resizer drag
  const startSplitResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = splitLeftWidth;
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(300, Math.min(620, startW + (ev.clientX - startX)));
      setSplitLeftWidth(next);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const openFixesCount = workspace?.stats?.openFixes || 0;
  const extensionsCount = workspace?.stats?.totalExtensions || 0;

  // Render primary navigator pane
  const renderPrimaryPane = () => {
    if (!workspace) {
      return (
        <div className="detail-loading">
          <span className="mini-spinner" />
          <span>加载开发步骤…</span>
        </div>
      );
    }

    if (!workspace.found || !workspace.roadmap || !workspace.stats) {
      return (
        <div className="not-found-panel">
          <h3>当前工作区未发现开发步骤目录</h3>
          <p>
            默认检测路径：<code>.agents/docs/开发步骤</code>（亦支持 <code>.agents/steps</code>、
            <code>docs/steps</code> 或 <code>.agents/steps.json</code>）。
          </p>
          <p className="muted-tiny">可在上方路径切换器中切换到包含开发步骤的工程（例如 bevy）。</p>
        </div>
      );
    }

    if (primaryTab === 'roadmap') {
      return (
        <RoadmapView
          roadmap={workspace.roadmap}
          stats={workspace.stats}
          steps={workspace.steps}
          filter={roadmapFilter}
          selectedStepId={selectedStepId}
          canMessage={canMessage}
          onFilterChange={setRoadmapFilter}
          onSelectStep={handleSelectStep}
          onOpenDoc={handleOpenDoc}
          onSendMessage={handleSendMessage}
        />
      );
    }

    if (primaryTab === 'fixes') {
      return (
        <FixesView
          fixes={workspace.fixes}
          canMessage={canMessage}
          canAttach={canAttach}
          onOpenDoc={handleOpenDoc}
          onOpenNativeFile={handleOpenNativeFile}
          onAttachContext={handleAttachContext}
          onSendMessage={handleSendMessage}
        />
      );
    }

    if (primaryTab === 'extensions') {
      return (
        <ExtensionsView
          extensions={workspace.extensions}
          canMessage={canMessage}
          canAttach={canAttach}
          onOpenDoc={handleOpenDoc}
          onJumpToStep={(sid) => handleSelectStep(sid)}
          onAttachContext={handleAttachContext}
          onSendMessage={handleSendMessage}
        />
      );
    }

    return (
      <DocsHubView
        docs={workspace.docsHub.items}
        steps={workspace.steps}
        roadmap={workspace.roadmap}
        selectedDocPath={currentDocEntry?.relPath || null}
        onOpenDoc={handleOpenDoc}
      />
    );
  };

  // Narrow mode overlay priority: DocReader > StepDetailView (on roadmap tab) > PrimaryPane
  const showNarrowDoc = !isSplitMode && docStack.length > 0;
  const showNarrowStep = !isSplitMode && !showNarrowDoc && primaryTab === 'roadmap' && selectedStepId != null;

  return (
    <div className="shell-root">
      {/* Row 1: Primary Tab Strip */}
      <header className="tab-strip">
        <div className="tab-strip-scroll" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={primaryTab === 'roadmap'}
            className={`tab-pill ${primaryTab === 'roadmap' ? 'is-active' : ''}`}
            onClick={() => {
              setPrimaryTab('roadmap');
              if (!isSplitMode) {
                setDocStack([]);
                setSelectedStepId(null);
              }
            }}
          >
            <IconRoadmap size={13} />
            <span>路线图</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={primaryTab === 'fixes'}
            className={`tab-pill ${primaryTab === 'fixes' ? 'is-active' : ''}`}
            onClick={() => {
              setPrimaryTab('fixes');
              if (!isSplitMode) setDocStack([]);
            }}
          >
            <IconBug size={13} />
            <span>待修复</span>
            {openFixesCount > 0 && <span className="tab-badge badge-danger mono">{openFixesCount}</span>}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={primaryTab === 'extensions'}
            className={`tab-pill ${primaryTab === 'extensions' ? 'is-active' : ''}`}
            onClick={() => {
              setPrimaryTab('extensions');
              if (!isSplitMode) setDocStack([]);
            }}
          >
            <IconSpark size={13} />
            <span>拓展</span>
            {extensionsCount > 0 && <span className="tab-badge mono">{extensionsCount}</span>}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={primaryTab === 'docs'}
            className={`tab-pill ${primaryTab === 'docs' ? 'is-active' : ''}`}
            onClick={() => {
              setPrimaryTab('docs');
              if (!isSplitMode) setDocStack([]);
            }}
          >
            <IconBook size={13} />
            <span>设计调研</span>
          </button>
        </div>

        <div className="tab-strip-right">
          <button
            type="button"
            className="icon-btn"
            title="快速搜索 (Ctrl+K)"
            onClick={() => setSearchOpen(true)}
          >
            <IconSearch size={14} />
          </button>
          <button
            type="button"
            className={`icon-btn ${isSplitMode ? 'is-active' : ''}`}
            title={isSplitMode ? '切换为单栏视图' : '切换为左右分栏视图'}
            onClick={toggleLayoutMode}
          >
            <IconSplit size={14} />
          </button>
          <button
            type="button"
            className={`icon-btn ${refreshing ? 'is-spinning' : ''}`}
            title="刷新开发步骤"
            onClick={() => reloadWorkspace(activeRoot || undefined, { manual: manualLock })}
          >
            <IconRefresh size={14} />
          </button>
        </div>
      </header>

      {/* Row 2: Workspace Bar */}
      <div className="workspace-bar">
        <WorkspaceSwitcher
          activeRoot={activeRoot}
          workspaces={workspaces}
          manualLock={manualLock}
          suggestedScanDir={suggestedScanDir}
          onSelectWorkspace={(p, manual) => reloadWorkspace(p, { manual })}
          onResetAutoFollow={() => {
            setManualLock(false);
            reloadWorkspace(undefined, { manual: false });
          }}
          onTogglePin={async (p) => {
            const res = await callServerTool<{ workspaces: WorkspaceEntry[] }>('steps_list_workspaces', {
              togglePinPath: p,
            });
            setWorkspaces(res.workspaces || []);
          }}
          onAddCustomPath={async (dirPath) => {
            const res = await callServerTool<{ addedPath: string; workspaces: WorkspaceEntry[] }>(
              'steps_list_workspaces',
              { addPath: dirPath },
            );
            setWorkspaces(res.workspaces || []);
            if (res.addedPath) await reloadWorkspace(res.addedPath, { manual: true });
          }}
          onScanDir={async (dirPath) => {
            const res = await callServerTool<{
              scannedFolders: Array<{ path: string; name: string; hasSteps: boolean }>;
            }>('steps_list_workspaces', { scanDir: dirPath });
            return res.scannedFolders || [];
          }}
        />
        {workspace?.stepsRootRel && (
          <span className="steps-root-pill mono" title={workspace.stepsRootAbs || ''}>
            {workspace.stepsRootRel}
          </span>
        )}
      </div>

      {/* Main Content Area */}
      <main className="pane-body">
        {isSplitMode ? (
          <div className="split-layout">
            <div className="split-sidebar" style={{ width: `${splitLeftWidth}px` }}>
              {renderPrimaryPane()}
            </div>
            <div className="split-resizer" onMouseDown={startSplitResize} />
            <div className="split-main">
              {docStack.length > 0 ? (
                <DocReader
                  doc={activeDoc}
                  titleOverride={currentDocEntry?.title}
                  loading={docLoading}
                  error={docError}
                  canGoBack={docStack.length > 1}
                  canMessage={canMessage}
                  canAttach={canAttach}
                  showCloseButton={true}
                  onGoBack={handleDocBack}
                  onClose={handleCloseDoc}
                  onNavigateRelativeDoc={(rel) => handleOpenDoc(rel)}
                  onLoadLocalAsset={handleLoadLocalAsset}
                  onOpenExternalUrl={handleOpenExternalUrl}
                  onOpenNativeFile={handleOpenNativeFile}
                  onAttachContext={handleAttachContext}
                  onSendMessage={handleSendMessage}
                />
              ) : (
                <StepDetailView
                  step={stepDetail}
                  loading={stepDetailLoading}
                  error={stepDetailError}
                  initialSubTab={stepSubTab}
                  focusSegmentId={focusSegmentId}
                  showBackButton={false}
                  canMessage={canMessage}
                  canAttach={canAttach}
                  onBack={() => setSelectedStepId(null)}
                  onOpenDoc={handleOpenDoc}
                  onOpenNativeFile={handleOpenNativeFile}
                  onAttachContext={handleAttachContext}
                  onSendMessage={handleSendMessage}
                />
              )}
            </div>
          </div>
        ) : showNarrowDoc ? (
          <DocReader
            doc={activeDoc}
            titleOverride={currentDocEntry?.title}
            loading={docLoading}
            error={docError}
            canGoBack={true}
            canMessage={canMessage}
            canAttach={canAttach}
            showCloseButton={false}
            onGoBack={handleDocBack}
            onClose={handleCloseDoc}
            onNavigateRelativeDoc={(rel) => handleOpenDoc(rel)}
            onLoadLocalAsset={handleLoadLocalAsset}
            onOpenExternalUrl={handleOpenExternalUrl}
            onOpenNativeFile={handleOpenNativeFile}
            onAttachContext={handleAttachContext}
            onSendMessage={handleSendMessage}
          />
        ) : showNarrowStep ? (
          <StepDetailView
            step={stepDetail}
            loading={stepDetailLoading}
            error={stepDetailError}
            initialSubTab={stepSubTab}
            focusSegmentId={focusSegmentId}
            showBackButton={true}
            canMessage={canMessage}
            canAttach={canAttach}
            onBack={() => {
              setSelectedStepId(null);
              setFocusSegmentId(null);
            }}
            onOpenDoc={handleOpenDoc}
            onOpenNativeFile={handleOpenNativeFile}
            onAttachContext={handleAttachContext}
            onSendMessage={handleSendMessage}
          />
        ) : (
          renderPrimaryPane()
        )}
      </main>

      {/* Quick Search Modal */}
      {workspace && (
        <SearchModal
          open={searchOpen}
          workspace={workspace}
          onClose={() => setSearchOpen(false)}
          onSelectStep={(sid, segId) => handleSelectStep(sid, segId, 'overview')}
          onSelectTab={(tab) => {
            setPrimaryTab(tab);
            if (!isSplitMode) setDocStack([]);
          }}
          onOpenDoc={handleOpenDoc}
        />
      )}

      {/* Toast */}
      {toast && <div className="toast-banner">{toast}</div>}
    </div>
  );
}
