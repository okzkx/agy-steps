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
  IconBranch,
  IconBug,
  IconFolder,
  IconPanelLeft,
  IconRefresh,
  IconRoadmap,
  IconSearch,
  IconSpark,
  IconSplit,
} from './components/Icons';
import { GitWorkbench } from './git/GitWorkbench';
import type { GitNavigationTarget } from './git/gitTypes';
import { ProjectSidebar } from './components/ProjectSidebar';
import { RoadmapView } from './components/RoadmapView';
import { SearchModal } from './components/SearchModal';
import { SessionBindModal } from './components/SessionBindModal';
import { StepDetailView } from './components/StepDetailView';
import {
  buildCloseoutPrompt,
  buildConstructionPrompt,
  buildSegmentSessionTitle,
  buildStepFinishPrompt,
  buildStepLaunchPrompt,
  buildStepSessionTitle,
  extractNewConversationId,
} from './sessionPrompt';
import type {
  DocReadResult,
  GitContextPayload,
  InitialPayload,
  MonitoredWorkspaceEntry,
  MonitorStateInfo,
  PrimaryTab,
  ProjectConversationEntry,
  ProjectSortMode,
  SegmentCloseoutTarget,
  SegmentLaunchTarget,
  SegmentSessionInfo,
  SessionContextPayload,
  StepCloseoutTarget,
  StepDetail,
  StepLaunchTarget,
  StepStatus,
  StepsWorkspaceData,
  UiPrefs,
  WorkspaceEntry,
  WorkspaceHealth,
  WorkspaceQuickSummary,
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

function buildAutoSig(
  root: string | null | undefined,
  resolution?: WorkspaceResolutionInfo | null,
): string {
  const rootKey = normalizePathKey(root);
  const src = resolution?.source || '';
  if (src === 'hook_latest_global') {
    return `${rootKey}:${src}:${resolution?.updatedAt || 0}`;
  }
  return `${rootKey}:${src}`;
}

function toFileUri(absPath: string): string {
  const norm = absPath.replace(/\\/g, '/');
  if (/^[A-Za-z]:\//.test(norm)) {
    return `file:///${encodeURI(norm)}`;
  }
  return `file://${encodeURI(norm.startsWith('/') ? norm : `/${norm}`)}`;
}

function getPathBasename(p: string | null | undefined): string {
  if (!p) return '';
  const cleaned = p.replace(/[\\/]+$/, '');
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || cleaned;
}

function buildLiveWorkspaceSummary(
  rootPath: string,
  workspace: StepsWorkspaceData | null,
  gitContext: GitContextPayload | null,
  gitDirtyCount: number,
  prevParentHint?: string,
): WorkspaceQuickSummary | null {
  if (!rootPath || !workspace) return null;
  const name = getPathBasename(rootPath) || rootPath;
  const hasSteps = Boolean(workspace.found);
  const stats = workspace.stats;
  const roadmap = workspace.roadmap;
  const totalSteps = stats?.totalSteps || 0;
  const completedSteps = stats?.completedSteps || 0;
  const inProgressSteps = stats?.inProgressSteps || 0;
  const plannedSteps = stats?.plannedSteps || 0;
  const totalSegments = stats?.totalSegments || 0;
  const completedSegments = stats?.completedSegments || 0;
  const inProgressSegments = stats?.inProgressSegments || 0;
  const openFixes = stats?.openFixes || 0;
  const totalExtensions = stats?.totalExtensions || 0;

  let health: WorkspaceHealth = 'nosteps';
  if (hasSteps) {
    if (inProgressSteps > 0 || inProgressSegments > 0) health = 'in_progress';
    else if (totalSteps > 0 && completedSteps >= totalSteps) health = 'completed';
    else if (plannedSteps > 0) health = 'planned';
    else health = 'completed';
  }

  const curStepObj = hasSteps
    ? (roadmap?.currentStep != null &&
        (workspace.steps || []).find((s) => s.id === roadmap.currentStep)) ||
      (workspace.steps || []).find((s) => s.status === 'in_progress') ||
      (workspace.steps || []).find((s) => s.status === 'planned') ||
      null
    : null;

  return {
    path: rootPath,
    name,
    parentHint: prevParentHint,
    exists: true,
    hasSteps,
    health,
    projectTitle: roadmap?.project || name,
    stepsRootRel: workspace.stepsRootRel || null,
    totalSteps,
    completedSteps,
    inProgressSteps,
    plannedSteps,
    totalSegments,
    completedSegments,
    inProgressSegments,
    openFixes,
    totalExtensions,
    currentStepId: curStepObj ? curStepObj.id : roadmap?.currentStep ?? null,
    currentStepTitle: curStepObj ? curStepObj.title : '',
    nextSegmentId: stats?.nextFocus?.segmentId || roadmap?.nextSegment || '',
    nextSegmentTitle: stats?.nextFocus?.segmentTitle || '',
    updatedAt: roadmap?.updatedAt || '',
    isGitRepo: Boolean(gitContext?.isGitRepo),
    gitBranch: gitContext?.currentBranch || '',
    gitDirtyCount,
    checkedAt: Date.now(),
    error: null,
  };
}

interface DocStackItem {
  relPath: string;
  title?: string;
}

export default function App() {
  const previewBridge = typeof window !== 'undefined' ? window.__AGY_STEPS_PREVIEW__ : undefined;

  const [activeRoot, setActiveRoot] = useState<string>('');
  const [resolution, setResolution] = useState<WorkspaceResolutionInfo | null>(null);
  const [latestSessionRoot, setLatestSessionRoot] = useState<string | null>(null);
  const [monitoredWorkspaces, setMonitoredWorkspaces] = useState<MonitoredWorkspaceEntry[]>([]);
  const [discoveredWorkspaces, setDiscoveredWorkspaces] = useState<WorkspaceEntry[]>([]);
  const [projectSummaries, setProjectSummaries] = useState<Record<string, WorkspaceQuickSummary>>(
    {},
  );
  const [scanRoots, setScanRoots] = useState<string[]>([]);
  const [workspace, setWorkspace] = useState<StepsWorkspaceData | null>(null);
  const [suggestedScanDir, setSuggestedScanDir] = useState<string>('');
  const [uiPrefs, setUiPrefs] = useState<UiPrefs>({ layoutMode: 'auto' });
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(true);
  const [sidebarWidth, setSidebarWidth] = useState<number>(264);
  const [projectSort, setProjectSort] = useState<ProjectSortMode>('default');
  const [loadingProjectStatuses, setLoadingProjectStatuses] = useState<boolean>(false);
  const [lastStatusUpdatedAt, setLastStatusUpdatedAt] = useState<number | null>(null);
  const [manualLock, setManualLock] = useState(false);

  const [primaryTab, setPrimaryTab] = useState<PrimaryTab>('roadmap');
  const [roadmapFilter, setRoadmapFilter] = useState<'all' | StepStatus>('all');
  const [selectedStepId, setSelectedStepId] = useState<number | null>(null);
  const [stepSubTab, setStepSubTab] = useState<'overview' | 'docs' | 'readme'>('overview');
  const [focusSegmentId, setFocusSegmentId] = useState<string | null>(null);
  const [focusTaskId, setFocusTaskId] = useState<string | null>(null);
  const [focusTaskNonce, setFocusTaskNonce] = useState<number>(0);
  const [gitNavTarget, setGitNavTarget] = useState<GitNavigationTarget | null>(null);
  const [gitDirtyCount, setGitDirtyCount] = useState<number>(0);

  const [stepDetail, setStepDetail] = useState<StepDetail | null>(null);
  const [stepDetailLoading, setStepDetailLoading] = useState(false);
  const [stepDetailError, setStepDetailError] = useState('');

  const [docStack, setDocStack] = useState<DocStackItem[]>([]);
  const [activeDoc, setActiveDoc] = useState<DocReadResult | null>(null);
  const [docLoading, setDocLoading] = useState(false);
  const [docError, setDocError] = useState('');

  const [sessionContext, setSessionContext] = useState<SessionContextPayload | null>(null);
  const [gitContext, setGitContext] = useState<GitContextPayload | null>(null);
  const [launchingSegmentId, setLaunchingSegmentId] = useState<string | null>(null);
  const [launchingStepId, setLaunchingStepId] = useState<number | null>(null);
  const [pinningConvId, setPinningConvId] = useState<string | null>(null);
  const [sessionModalTarget, setSessionModalTarget] = useState<SegmentLaunchTarget | null>(null);
  const [projectConversations, setProjectConversations] = useState<ProjectConversationEntry[]>([]);
  const [sessionModalLoading, setSessionModalLoading] = useState(false);
  const [sessionModalBusy, setSessionModalBusy] = useState(false);

  const [searchOpen, setSearchOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [toast, setToast] = useState<string>('');
  const [viewportWidth, setViewportWidth] = useState<number>(
    typeof window !== 'undefined' ? window.innerWidth : 480,
  );
  const [splitLeftWidth, setSplitLeftWidth] = useState<number>(360);

  const hostPathRef = useRef<string>('');
  const monitorSigRef = useRef<string>('');
  const docSigRef = useRef<string>('');
  const sessionsSigRef = useRef<string>('');
  const gitSigRef = useRef<string>('');
  const manualLockRef = useRef(false);
  const activeRootRef = useRef('');
  const isGlobalSurfaceRef = useRef(false);
  const monitoredWorkspacesRef = useRef<MonitoredWorkspaceEntry[]>([]);
  const refreshingStatusesRef = useRef(false);
  const lastStatusesFetchAtRef = useRef(0);
  const selectedStepIdRef = useRef<number | null>(null);
  const currentDocPathRef = useRef<string | null>(null);
  const lastAutoSigRef = useRef('');

  manualLockRef.current = manualLock;
  activeRootRef.current = activeRoot;
  monitoredWorkspacesRef.current = monitoredWorkspaces;
  selectedStepIdRef.current = selectedStepId;
  currentDocPathRef.current = docStack.length > 0 ? docStack[docStack.length - 1].relPath : null;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((cur) => (cur === msg ? '' : cur));
    }, 2200);
  }, []);

  const mergeMonitoredSummaries = useCallback((list: MonitoredWorkspaceEntry[]) => {
    setProjectSummaries((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const item of list) {
        if (item.summary) {
          const k = normalizePathKey(item.path);
          next[k] = item.summary;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const applyInitialPayload = useCallback(
    (payload: InitialPayload) => {
      setActiveRoot(payload.activeRoot || '');
      if (payload.resolution) setResolution(payload.resolution);
      if (payload.latestSessionRoot !== undefined) {
        setLatestSessionRoot(payload.latestSessionRoot || null);
      }
      if (Array.isArray(payload.monitoredWorkspaces)) {
        setMonitoredWorkspaces(payload.monitoredWorkspaces);
        mergeMonitoredSummaries(payload.monitoredWorkspaces);
      } else if (Array.isArray(payload.workspaces)) {
        setMonitoredWorkspaces(
          payload.workspaces.map((w) => ({
            path: w.path,
            name: w.name,
            parentHint: w.parentHint,
            isPinned: w.isPinned,
            isWorkspaceRoot: w.isWorkspaceRoot,
            hasSteps: w.hasSteps,
            addedAt: w.lastOpened || 0,
            lastOpened: w.lastOpened || 0,
            summary: null,
          })),
        );
      }
      if (Array.isArray(payload.discoveredWorkspaces)) {
        setDiscoveredWorkspaces(payload.discoveredWorkspaces);
      }
      if (Array.isArray(payload.scanRoots)) {
        setScanRoots(payload.scanRoots);
      }
      setWorkspace(payload.workspace || null);
      setSuggestedScanDir(payload.suggestedScanDir || '');
      if (payload.uiPrefs) {
        setUiPrefs(payload.uiPrefs);
        if (typeof payload.uiPrefs.sidebarOpen === 'boolean') {
          setSidebarOpen(payload.uiPrefs.sidebarOpen);
        }
        if (
          typeof payload.uiPrefs.sidebarWidth === 'number' &&
          payload.uiPrefs.sidebarWidth >= 210 &&
          payload.uiPrefs.sidebarWidth <= 420
        ) {
          setSidebarWidth(payload.uiPrefs.sidebarWidth);
        }
        if (payload.uiPrefs.projectSort) {
          setProjectSort(payload.uiPrefs.projectSort);
        }
      }
      if (payload.sessionContext !== undefined) {
        setSessionContext(payload.sessionContext || null);
        sessionsSigRef.current = payload.sessionContext?.sessionsSignature || '';
      }
      if (payload.gitContext !== undefined) {
        setGitContext(payload.gitContext || null);
        gitSigRef.current = payload.gitContext?.gitSignature || '';
        if (typeof payload.gitContext?.workingDirtyCount === 'number') {
          setGitDirtyCount(payload.gitContext.workingDirtyCount);
        }
      }
      if (payload.monitorState?.stepsSignature) {
        monitorSigRef.current = payload.monitorState.stepsSignature;
      }
      lastAutoSigRef.current = buildAutoSig(payload.activeRoot, payload.resolution);

      if (payload.initialTab) setPrimaryTab(payload.initialTab);
      if (payload.initialCommit || payload.initialGitSubTab) {
        setGitNavTarget({
          nonce: Date.now(),
          subTab: payload.initialCommit ? 'history' : payload.initialGitSubTab || 'history',
          commitHash: payload.initialCommit || undefined,
          filePath: payload.initialFilePath || undefined,
        });
      }
      if (payload.initialFilter) setRoadmapFilter(payload.initialFilter);
      if (payload.initialStepId != null) {
        setSelectedStepId(payload.initialStepId);
        setFocusSegmentId(payload.initialSegmentId || null);
      } else if (payload.sessionContext?.currentBoundSegment && window.innerWidth >= 880) {
        setSelectedStepId(payload.sessionContext.currentBoundSegment.stepId);
        setFocusSegmentId(payload.sessionContext.currentBoundSegment.segmentId);
      } else if (payload.workspace?.roadmap?.currentStep && window.innerWidth >= 880) {
        setSelectedStepId(payload.workspace.roadmap.currentStep);
      }
      if (payload.initialDocPath) {
        setDocStack([{ relPath: payload.initialDocPath }]);
      }
    },
    [mergeMonitoredSummaries],
  );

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
        if (res.sessionContext !== undefined) {
          setSessionContext(res.sessionContext || null);
          sessionsSigRef.current = res.sessionContext?.sessionsSignature || '';
        }
        if (res.gitContext !== undefined) {
          setGitContext(res.gitContext || null);
          gitSigRef.current = res.gitContext?.gitSignature || '';
          if (typeof res.gitContext?.workingDirtyCount === 'number') {
            setGitDirtyCount(res.gitContext.workingDirtyCount);
          }
        }
        if (res.resolution) setResolution(res.resolution);
        if (res.latestSessionRoot !== undefined) {
          setLatestSessionRoot(res.latestSessionRoot || null);
        }
        if (Array.isArray(res.monitoredWorkspaces)) {
          setMonitoredWorkspaces(res.monitoredWorkspaces);
          mergeMonitoredSummaries(res.monitoredWorkspaces);
        }
        if (Array.isArray(res.discoveredWorkspaces)) {
          setDiscoveredWorkspaces(res.discoveredWorkspaces);
        }
        if (Array.isArray(res.scanRoots)) {
          setScanRoots(res.scanRoots);
        }
        if (res.suggestedScanDir) setSuggestedScanDir(res.suggestedScanDir);
        if (res.monitorState?.stepsSignature) {
          monitorSigRef.current = res.monitorState.stepsSignature;
        }
        if (manual && isGlobalSurfaceRef.current) {
          setManualLock(true);
        } else if (!isGlobalSurfaceRef.current) {
          setManualLock(false);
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
    [callServerTool, fetchStepDetail, fetchDoc, mergeMonitoredSummaries, showToast],
  );

  // Silent live-change monitor & conversation workspace auto-follow
  useEffect(() => {
    if (previewBridge || !isConnected) return;
    let alive = true;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const scheduleNext = () => {
      if (!alive) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(tick, 1800);
    };

    const tick = async () => {
      if (!alive || inFlight) return;
      if (document.visibilityState === 'visible' && activeRootRef.current) {
        inFlight = true;
        try {
          const probe = await callServerTool<{
            activeRoot: string;
            latestSessionRoot?: string | null;
            resolution: WorkspaceResolutionInfo;
            monitorState: MonitorStateInfo | null;
            sessionContext?: SessionContextPayload | null;
            gitContext?: GitContextPayload | null;
          }>('steps_resolve_active', {
            hostContextPath: hostPathRef.current || undefined,
            watchRootPath: activeRootRef.current,
            watchDocPath: currentDocPathRef.current || undefined,
          });

          if (probe.resolution) setResolution(probe.resolution);
          if (probe.latestSessionRoot !== undefined) {
            setLatestSessionRoot(probe.latestSessionRoot || null);
          }

          if (
            probe.sessionContext &&
            probe.sessionContext.sessionsSignature !== sessionsSigRef.current
          ) {
            sessionsSigRef.current = probe.sessionContext.sessionsSignature;
            setSessionContext(probe.sessionContext);
          }

          let gitChanged = false;
          if (probe.gitContext) {
            if (typeof probe.gitContext.workingDirtyCount === 'number') {
              setGitDirtyCount(probe.gitContext.workingDirtyCount);
            }
            if (probe.gitContext.gitSignature !== gitSigRef.current) {
              gitChanged = Boolean(gitSigRef.current);
              gitSigRef.current = probe.gitContext.gitSignature;
              setGitContext(probe.gitContext);
            }
          }

          const autoSig = buildAutoSig(probe.activeRoot, probe.resolution);
          const sameAsActive =
            normalizePathKey(probe.activeRoot) === normalizePathKey(activeRootRef.current);
          const inGlobalMode = isGlobalSurfaceRef.current;
          const shouldFollowAuto =
            Boolean(probe.activeRoot) &&
            !probe.resolution?.isFallback &&
            (!inGlobalMode || !manualLockRef.current);

          if (
            shouldFollowAuto &&
            (autoSig !== lastAutoSigRef.current || (!inGlobalMode && !sameAsActive))
          ) {
            lastAutoSigRef.current = autoSig;
            if (!sameAsActive) {
              setManualLock(false);
              await reloadWorkspace(probe.activeRoot, { manual: false, silent: true });
            }
          } else if (
            probe.monitorState?.stepsSignature &&
            monitorSigRef.current &&
            probe.monitorState.stepsSignature !== monitorSigRef.current
          ) {
            monitorSigRef.current = probe.monitorState.stepsSignature;
            await reloadWorkspace(activeRootRef.current, { manual: manualLockRef.current, silent: true });
          } else if (gitChanged) {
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
        } finally {
          inFlight = false;
        }
      }
      scheduleNext();
    };

    const triggerImmediate = () => {
      if (!alive || document.visibilityState !== 'visible') return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(tick, 80);
    };

    document.addEventListener('visibilitychange', triggerImmediate);
    window.addEventListener('focus', triggerImmediate);
    scheduleNext();
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', triggerImmediate);
      window.removeEventListener('focus', triggerImmediate);
      if (timer) clearTimeout(timer);
    };
  }, [isConnected, previewBridge, callServerTool, reloadWorkspace, fetchStepDetail, fetchDoc]);

  const hostCaps = isConnected && app ? app.getHostCapabilities() : undefined;
  const hasConvCapabilities = Boolean(hostCaps?.message || hostCaps?.updateModelContext);
  const isAuxPaneSurface = previewBridge
    ? Boolean(resolution?.hasConvId)
    : Boolean(hasConvCapabilities || resolution?.hasConvId);
  const isGlobalSurface = !isAuxPaneSurface;
  isGlobalSurfaceRef.current = isGlobalSurface;

  const canMessage = Boolean(hostCaps?.message) || Boolean(previewBridge && isAuxPaneSurface);
  const canAttach =
    Boolean(hostCaps?.updateModelContext) || Boolean(previewBridge && isAuxPaneSurface);
  const canLaunchSession = Boolean(
    canMessage ||
      (sessionContext?.lsApiAvailable && sessionContext?.targetProjectId) ||
      previewBridge,
  );

  const showProjectSidebar =
    isGlobalSurface && sidebarOpen && Boolean(workspace || activeRoot || isConnected);
  const contentWidth = Math.max(320, viewportWidth - (showProjectSidebar ? sidebarWidth : 0));

  const isSplitMode = useMemo(() => {
    if (uiPrefs.layoutMode === 'split') return true;
    if (uiPrefs.layoutMode === 'tabs') return false;
    return contentWidth >= 820;
  }, [uiPrefs.layoutMode, contentWidth]);

  const toggleLayoutMode = useCallback(() => {
    const next: UiPrefs['layoutMode'] = isSplitMode ? 'tabs' : 'split';
    setUiPrefs((prev) => ({ ...prev, layoutMode: next }));
    callServerTool('steps_save_prefs', { layoutMode: next }).catch(() => {});
  }, [isSplitMode, callServerTool]);

  const handleToggleProjectSidebar = useCallback(() => {
    setSidebarOpen((prev) => {
      const next = !prev;
      setUiPrefs((u) => ({ ...u, sidebarOpen: next }));
      callServerTool('steps_save_prefs', { sidebarOpen: next }).catch(() => {});
      return next;
    });
  }, [callServerTool]);

  const handleResizeProjectSidebarEnd = useCallback(
    (nextWidth: number) => {
      const clamped = Math.max(210, Math.min(420, Math.round(nextWidth)));
      setSidebarWidth(clamped);
      setUiPrefs((u) => ({ ...u, sidebarWidth: clamped }));
      callServerTool('steps_save_prefs', { sidebarWidth: clamped }).catch(() => {});
    },
    [callServerTool],
  );

  const handleChangeProjectSort = useCallback(
    (nextSort: ProjectSortMode) => {
      setProjectSort(nextSort);
      setUiPrefs((u) => ({ ...u, projectSort: nextSort }));
      callServerTool('steps_save_prefs', { projectSort: nextSort }).catch(() => {});
    },
    [callServerTool],
  );

  const refreshMonitoredStatuses = useCallback(
    async (opts?: { rootPaths?: string[]; forceRefresh?: boolean }) => {
      if (!isGlobalSurfaceRef.current) return;
      if (refreshingStatusesRef.current && !opts?.rootPaths) return;
      const targets =
        opts?.rootPaths && opts.rootPaths.length > 0
          ? opts.rootPaths
          : monitoredWorkspacesRef.current.map((w) => w.path);
      if (targets.length === 0) return;

      if (!opts?.rootPaths) {
        refreshingStatusesRef.current = true;
        setLoadingProjectStatuses(true);
      }
      try {
        const res = await callServerTool<{
          summaries: WorkspaceQuickSummary[];
          checkedAt: number;
        }>('steps_workspaces_status', {
          rootPaths: targets,
          forceRefresh: Boolean(opts?.forceRefresh),
        });
        if (Array.isArray(res.summaries)) {
          setProjectSummaries((prev) => {
            const next = { ...prev };
            for (const s of res.summaries) {
              if (!s?.path) continue;
              next[normalizePathKey(s.path)] = s;
            }
            return next;
          });
          setLastStatusUpdatedAt(res.checkedAt || Date.now());
          lastStatusesFetchAtRef.current = Date.now();
        }
      } catch {
        // Non-fatal
      } finally {
        if (!opts?.rootPaths) {
          refreshingStatusesRef.current = false;
          setLoadingProjectStatuses(false);
        }
      }
    },
    [callServerTool],
  );

  // Sync live summary for the currently active workspace into projectSummaries
  useEffect(() => {
    if (!isGlobalSurface || !activeRoot || !workspace) return;
    const key = normalizePathKey(activeRoot);
    setProjectSummaries((prev) => {
      const live = buildLiveWorkspaceSummary(
        activeRoot,
        workspace,
        gitContext,
        gitDirtyCount,
        prev[key]?.parentHint,
      );
      if (!live) return prev;
      return { ...prev, [key]: live };
    });
  }, [isGlobalSurface, activeRoot, workspace, gitContext, gitDirtyCount]);

  // Fetch monitored project summaries in global mode once monitored list is known
  const monitoredKeysSignature = useMemo(
    () =>
      monitoredWorkspaces
        .map((w) => normalizePathKey(w.path))
        .sort()
        .join('|'),
    [monitoredWorkspaces],
  );

  useEffect(() => {
    if (!isGlobalSurface || !monitoredKeysSignature) return;
    if (!isConnected && !previewBridge) return;
    void refreshMonitoredStatuses({ forceRefresh: false });
  }, [isGlobalSurface, monitoredKeysSignature, isConnected, previewBridge, refreshMonitoredStatuses]);

  // Periodic light refresh of monitored project summaries in global mode (every 30s)
  useEffect(() => {
    if (!isGlobalSurface || !isConnected || previewBridge) return;
    const timer = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastStatusesFetchAtRef.current < 25_000) return;
      if (monitoredWorkspacesRef.current.length === 0) return;
      void refreshMonitoredStatuses({ forceRefresh: false });
    }, 30_000);
    return () => clearInterval(timer);
  }, [isGlobalSurface, isConnected, previewBridge, refreshMonitoredStatuses]);

  // Global keyboard shortcut: 'B' toggles left monitored projects sidebar in global mode
  useEffect(() => {
    if (!isGlobalSurface) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (e.key.toLowerCase() !== 'b') return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      handleToggleProjectSidebar();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isGlobalSurface, handleToggleProjectSidebar]);

  const handleSelectProjectFromSidebar = useCallback(
    async (rootPath: string, opts?: { openTab?: PrimaryTab }) => {
      if (opts?.openTab) {
        setPrimaryTab(opts.openTab);
      }
      if (normalizePathKey(rootPath) === normalizePathKey(activeRootRef.current)) {
        return;
      }
      await reloadWorkspace(rootPath, { manual: true });
    },
    [reloadWorkspace],
  );

  const handleAddMonitoredWorkspace = useCallback(
    async (dirPath: string, opts?: { openAfterAdd?: boolean }) => {
      const res = await callServerTool<{
        addedPath: string | null;
        monitoredWorkspaces: MonitoredWorkspaceEntry[];
        discoveredWorkspaces: WorkspaceEntry[];
        latestSessionRoot?: string | null;
        scanRoots?: string[];
      }>('steps_list_workspaces', { addPath: dirPath });
      if (Array.isArray(res.monitoredWorkspaces)) {
        setMonitoredWorkspaces(res.monitoredWorkspaces);
        mergeMonitoredSummaries(res.monitoredWorkspaces);
      }
      if (Array.isArray(res.discoveredWorkspaces)) {
        setDiscoveredWorkspaces(res.discoveredWorkspaces);
      }
      if (res.latestSessionRoot !== undefined) {
        setLatestSessionRoot(res.latestSessionRoot || null);
      }
      if (Array.isArray(res.scanRoots)) setScanRoots(res.scanRoots);
      if (res.addedPath) {
        if (opts?.openAfterAdd) {
          await reloadWorkspace(res.addedPath, { manual: true });
        } else {
          void refreshMonitoredStatuses({ rootPaths: [res.addedPath], forceRefresh: true });
        }
        showToast(`已加入监控：${getPathBasename(res.addedPath)}`);
      }
    },
    [callServerTool, mergeMonitoredSummaries, refreshMonitoredStatuses, reloadWorkspace, showToast],
  );

  const handleAddMonitoredBatch = useCallback(
    async (dirPaths: string[]) => {
      if (dirPaths.length === 0) return;
      const res = await callServerTool<{
        addedPaths: string[];
        monitoredWorkspaces: MonitoredWorkspaceEntry[];
        discoveredWorkspaces: WorkspaceEntry[];
        latestSessionRoot?: string | null;
        scanRoots?: string[];
      }>('steps_list_workspaces', { addPaths: dirPaths });
      if (Array.isArray(res.monitoredWorkspaces)) {
        setMonitoredWorkspaces(res.monitoredWorkspaces);
        mergeMonitoredSummaries(res.monitoredWorkspaces);
      }
      if (Array.isArray(res.discoveredWorkspaces)) {
        setDiscoveredWorkspaces(res.discoveredWorkspaces);
      }
      if (Array.isArray(res.scanRoots)) setScanRoots(res.scanRoots);
      const count = Array.isArray(res.addedPaths) ? res.addedPaths.length : dirPaths.length;
      if (count > 0) {
        showToast(`已批量加入 ${count} 个监控项目`);
        void refreshMonitoredStatuses({
          rootPaths: res.addedPaths && res.addedPaths.length > 0 ? res.addedPaths : dirPaths,
          forceRefresh: true,
        });
      }
    },
    [callServerTool, mergeMonitoredSummaries, refreshMonitoredStatuses, showToast],
  );

  const handleRemoveMonitoredWorkspace = useCallback(
    async (rootPath: string, name: string) => {
      const res = await callServerTool<{
        monitoredWorkspaces: MonitoredWorkspaceEntry[];
        discoveredWorkspaces: WorkspaceEntry[];
      }>('steps_list_workspaces', { removePath: rootPath });
      if (Array.isArray(res.monitoredWorkspaces)) {
        setMonitoredWorkspaces(res.monitoredWorkspaces);
      }
      if (Array.isArray(res.discoveredWorkspaces)) {
        setDiscoveredWorkspaces(res.discoveredWorkspaces);
      }
      showToast(`已移出监控：${name}`);
    },
    [callServerTool, showToast],
  );

  const handleTogglePinWorkspace = useCallback(
    async (rootPath: string) => {
      const res = await callServerTool<{
        monitoredWorkspaces: MonitoredWorkspaceEntry[];
        discoveredWorkspaces: WorkspaceEntry[];
      }>('steps_list_workspaces', { togglePinPath: rootPath });
      if (Array.isArray(res.monitoredWorkspaces)) {
        setMonitoredWorkspaces(res.monitoredWorkspaces);
        mergeMonitoredSummaries(res.monitoredWorkspaces);
      }
      if (Array.isArray(res.discoveredWorkspaces)) {
        setDiscoveredWorkspaces(res.discoveredWorkspaces);
      }
    },
    [callServerTool, mergeMonitoredSummaries],
  );

  const handleScanDir = useCallback(
    async (dirPath: string) => {
      const res = await callServerTool<{
        scannedFolders: Array<{ path: string; name: string; hasSteps: boolean }>;
        scanRoots?: string[];
      }>('steps_list_workspaces', { scanDir: dirPath });
      if (Array.isArray(res.scanRoots)) setScanRoots(res.scanRoots);
      return res.scannedFolders || [];
    },
    [callServerTool],
  );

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
    (
      stepId: number,
      segId?: string,
      subTab: 'overview' | 'docs' | 'readme' = 'overview',
      taskId?: string,
    ) => {
      setPrimaryTab('roadmap');
      setSelectedStepId(stepId);
      setStepSubTab(subTab);
      setFocusSegmentId(segId || null);
      setFocusTaskId(taskId || null);
      if (taskId) {
        setFocusTaskNonce((n) => n + 1);
      }
      setDocStack([]);
    },
    [],
  );

  const handleJumpToGit = useCallback(
    (target: Omit<GitNavigationTarget, 'nonce'>) => {
      setGitNavTarget({ ...target, nonce: Date.now() + Math.random() });
      setPrimaryTab('git');
      if (!isSplitMode) setDocStack([]);
      if (target.sourceLabel) {
        showToast(`已在 Git 页签定位：${target.sourceLabel}`);
      }
    },
    [isSplitMode, showToast],
  );

  const handleJumpFromGitToTask = useCallback(
    (stepId: number, segmentId?: string, taskId?: string) => {
      const cleanSeg = (segmentId || '').trim();
      handleSelectStep(stepId, cleanSeg || undefined, 'overview', taskId);
      showToast(
        taskId && cleanSeg
          ? `已跳转任务单：小步 ${taskId}（分段 ${cleanSeg}）`
          : cleanSeg
            ? `已跳转任务单：步骤 ${stepId} · 分段 ${cleanSeg}`
            : `已跳转任务单：步骤 ${stepId}`,
      );
    },
    [handleSelectStep, showToast],
  );

  const handleSaveGitPrefs = useCallback(
    (patch: Partial<UiPrefs>) => {
      setUiPrefs((prev) => ({ ...prev, ...patch }));
      callServerTool('steps_save_prefs', patch).catch(() => {});
    },
    [callServerTool],
  );

  const handleOpenNativeFileUri = useCallback(
    async (fileUri: string) => {
      if (!app || !fileUri) {
        showToast('当前视图不支持直接打开文件标签页');
        return;
      }
      try {
        const res = await app.request(
          {
            method: 'com.google.antigravity/toggle-aux-pane',
            params: { tabType: 'fileView', uri: fileUri },
          },
          ToggleAuxPaneResultSchema,
        );
        if (res?.isError) {
          showToast('当前视图不支持直接打开文件标签页');
        }
      } catch {
        showToast('当前视图不支持直接打开文件标签页');
      }
    },
    [app, showToast],
  );

  const handleReadWorkspaceDoc = useCallback(
    async (relPath: string): Promise<DocReadResult> => {
      if (!activeRoot) throw new Error('尚未加载工作区');
      return callServerTool<DocReadResult>('steps_read_doc', {
        rootPath: activeRoot,
        relPath,
      });
    },
    [activeRoot, callServerTool],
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

  const copyTextToClipboard = useCallback(
    async (text: string): Promise<boolean> => {
      const clean = text.trim();
      if (!clean) return false;

      if (navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(clean);
          return true;
        } catch {
          // Sandboxed MCP App iframe often blocks Async Clipboard API; continue to fallbacks
        }
      }

      try {
        const ta = document.createElement('textarea');
        ta.value = clean;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.top = '-9999px';
        ta.style.left = '-9999px';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        const copied = document.execCommand('copy');
        document.body.removeChild(ta);
        if (copied) return true;
      } catch {
        // Fall through to server-side OS clipboard fallback
      }

      if (!previewBridge && app) {
        try {
          const res = await callServerTool<{ ok?: boolean }>('steps_copy_clipboard', {
            text: clean,
          });
          if (res?.ok) return true;
        } catch {
          // Ignore server clipboard failure
        }
      }

      return false;
    },
    [app, callServerTool, previewBridge],
  );

  const copyTextSilently = useCallback(
    (text: string) => {
      void copyTextToClipboard(text);
    },
    [copyTextToClipboard],
  );

  const handleOpenNativeFile = useCallback(
    async (relPath: string) => {
      if (!activeRoot || !app) {
        showToast(`文件路径：${relPath}`);
        return;
      }
      const abs = `${activeRoot.replace(/[\\/]+$/, '')}/${relPath.replace(/^\/+/, '')}`;
      try {
        const res = await app.request(
          {
            method: 'com.google.antigravity/toggle-aux-pane',
            params: { tabType: 'fileView', uri: toFileUri(abs) },
          },
          ToggleAuxPaneResultSchema,
        );
        if (res?.isError) {
          copyTextSilently(relPath);
          showToast(`当前视图无侧栏，已复制路径：${relPath}`);
        }
      } catch {
        copyTextSilently(relPath);
        showToast(`无法在侧栏打开，已复制路径：${relPath}`);
      }
    },
    [activeRoot, app, copyTextSilently, showToast],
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

  const handleTogglePinSession = useCallback(
    async (session: SegmentSessionInfo, nextPinned: boolean) => {
      if (!activeRoot || !session.conversationId) return;
      if (!sessionContext?.lsApiAvailable) {
        showToast('当前环境未暴露 Antigravity 会话置顶接口');
        return;
      }
      setPinningConvId(session.conversationId);
      try {
        const res = await callServerTool<{
          ok?: boolean;
          pinned?: boolean;
          unavailable?: boolean;
          error?: string;
          sessionContext?: SessionContextPayload;
          projectConversations?: ProjectConversationEntry[];
        }>('steps_pin_session', {
          rootPath: activeRoot,
          conversationId: session.conversationId,
          pinned: nextPinned,
          includeProjectConversations: Boolean(sessionModalTarget),
        });
        if (res.sessionContext) {
          setSessionContext(res.sessionContext);
          sessionsSigRef.current = res.sessionContext.sessionsSignature || '';
        }
        if (Array.isArray(res.projectConversations)) {
          setProjectConversations(res.projectConversations);
        }
        if (res.ok) {
          showToast(
            nextPinned
              ? `已置顶「${session.title}」到左侧会话栏顶部，点击即可切入`
              : `已取消「${session.title}」的左侧置顶`,
          );
        } else {
          showToast(res.error || '更新会话置顶状态失败');
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : '更新会话置顶状态失败');
      } finally {
        setPinningConvId(null);
      }
    },
    [activeRoot, callServerTool, sessionContext?.lsApiAvailable, sessionModalTarget, showToast],
  );

  const handleFocusBoundSession = useCallback(
    async (session: SegmentSessionInfo) => {
      const title = session.title.trim();
      if (session.isCurrentConversation) {
        showToast(`已在当前会话「${title}」中`);
        return;
      }
      if (title) copyTextSilently(title);
      if (session.runState === 'missing') {
        showToast(`会话「${title}」已不存在，可在「管理 / 换绑」中重新关联或新开会话`);
        return;
      }
      if (!activeRoot || !sessionContext?.lsApiAvailable) {
        showToast(`已复制「${title}」，可在左侧会话列表切换`);
        return;
      }
      if (session.pinned) {
        showToast(`「${title}」已在左侧会话栏顶部，点击即可切入（已复制标题）`);
        return;
      }
      setPinningConvId(session.conversationId);
      try {
        const res = await callServerTool<{
          ok?: boolean;
          pinned?: boolean;
          unavailable?: boolean;
          sessionContext?: SessionContextPayload;
          projectConversations?: ProjectConversationEntry[];
        }>('steps_pin_session', {
          rootPath: activeRoot,
          conversationId: session.conversationId,
          pinned: true,
          includeProjectConversations: Boolean(sessionModalTarget),
        });
        if (res.sessionContext) {
          setSessionContext(res.sessionContext);
          sessionsSigRef.current = res.sessionContext.sessionsSignature || '';
        }
        if (Array.isArray(res.projectConversations)) {
          setProjectConversations(res.projectConversations);
        }
        if (res.ok) {
          showToast(`已置顶「${title}」到左侧会话栏顶部，点击即可切入（已复制标题）`);
        } else {
          showToast(`已复制「${title}」，可在左侧会话列表切换`);
        }
      } catch {
        showToast(`已复制「${title}」，可在左侧会话列表切换`);
      } finally {
        setPinningConvId(null);
      }
    },
    [
      activeRoot,
      callServerTool,
      copyTextSilently,
      sessionContext?.lsApiAvailable,
      sessionModalTarget,
      showToast,
    ],
  );

  const handleCopyCommitSha = useCallback(
    (sha: string, label: string) => {
      const text = sha.trim();
      if (!text) return;
      void copyTextToClipboard(text).then((ok) => {
        showToast(ok ? `已复制 ${label} 提交 ${text}` : `${label} 提交：${text}`);
      });
    },
    [copyTextToClipboard, showToast],
  );

  const handleCopyStepCommand = useCallback(
    (cmd: string, label: string) => {
      const text = cmd.trim();
      if (!text) return;
      void copyTextToClipboard(text).then((ok) => {
        showToast(ok ? `已复制 ${label}：${text}` : text);
      });
    },
    [copyTextToClipboard, showToast],
  );

  const handleCloseoutSegment = useCallback(
    async (target: SegmentCloseoutTarget) => {
      const prompt = buildCloseoutPrompt(target);
      const sameProject = sessionContext?.workspaceMatchesCurrent !== false;

      if (app && canMessage && sameProject) {
        try {
          await app.sendMessage({
            role: 'user',
            content: [{ type: 'text', text: prompt }],
          });
          showToast(`已发送 ${target.segmentId} 收官指令（/step-finish ${target.segmentId}）`);
          return;
        } catch {
          // Fall through to clipboard fallback
        }
      }

      if (previewBridge) {
        showToast(`已发送 ${target.segmentId} 收官指令（/step-finish ${target.segmentId}）`);
        return;
      }

      const copied = await copyTextToClipboard(prompt);
      if (copied) {
        showToast(`已复制 ${target.segmentId} 收官指令到剪贴板，请在目标工程会话粘贴发送`);
      } else {
        showToast(`请在对话中发送 /step-finish ${target.segmentId}`);
      }
    },
    [
      app,
      canMessage,
      copyTextToClipboard,
      previewBridge,
      sessionContext?.workspaceMatchesCurrent,
      showToast,
    ],
  );

  const handleStartStep = useCallback(
    async (target: StepLaunchTarget) => {
      const prompt = buildStepLaunchPrompt(target);
      const expectedTitle = buildStepSessionTitle(target.stepId, target.stepTitle || '');
      const sameProject = sessionContext?.workspaceMatchesCurrent !== false;
      setLaunchingStepId(target.stepId);

      try {
        if (app && canMessage && sameProject) {
          try {
            const sendRes = await app.sendMessage({
              role: 'user',
              content: [{ type: 'text', text: prompt }],
              _meta: {
                'com.google.antigravity/message': {
                  target: 'new',
                },
              },
            } as Parameters<McpAppInstance['sendMessage']>[0]);
            if (!sendRes?.isError) {
              const newConvId = extractNewConversationId(sendRes);
              if (newConvId && activeRoot && sessionContext?.lsApiAvailable) {
                void callServerTool('steps_pin_session', {
                  rootPath: activeRoot,
                  conversationId: newConvId,
                  pinned: true,
                }).catch(() => {});
              }
              showToast(
                `已自动发起步骤 ${target.stepId} 新会话（/step-work ${target.stepId}），可在左侧会话栏切换`,
              );
              return;
            }
          } catch {
            // Fall through to server create or clipboard fallback
          }
        }

        if (activeRoot && sessionContext?.lsApiAvailable && sessionContext?.targetProjectId) {
          try {
            const launched = await callServerTool<{
              conversationId: string;
              title: string;
              pinned?: boolean;
              sessionContext?: SessionContextPayload;
            }>('steps_launch_step_session', {
              rootPath: activeRoot,
              stepId: target.stepId,
              stepTitle: target.stepTitle,
              stepBranchName: target.stepBranchName,
              readmePath: target.readmePath,
              summary: target.summary,
              pendingSegments: target.pendingSegments,
              prompt,
            });
            if (launched.sessionContext) {
              setSessionContext(launched.sessionContext);
              sessionsSigRef.current = launched.sessionContext.sessionsSignature || '';
            }
            const finalTitle = launched.title || expectedTitle;
            showToast(
              launched.pinned
                ? `已开启并置顶「${finalTitle}」，请在左侧会话栏顶部点击切入`
                : `已开启新会话「${finalTitle}」，可在左侧会话列表切换`,
            );
            return;
          } catch {
            // Fall through to clipboard fallback
          }
        }

        if (previewBridge) {
          showToast(`已自动发起步骤 ${target.stepId} 新会话（/step-work ${target.stepId}）`);
          return;
        }

        const copied = await copyTextToClipboard(prompt);
        if (copied) {
          showToast(
            `当前视图无法自动新建会话，已复制步骤 ${target.stepId} 启动指令到剪贴板，请在新会话粘贴发送`,
          );
        } else {
          showToast(`请在对话中发送 /step-work ${target.stepId}`);
        }
      } finally {
        setLaunchingStepId(null);
      }
    },
    [
      activeRoot,
      app,
      callServerTool,
      canMessage,
      copyTextToClipboard,
      previewBridge,
      sessionContext?.lsApiAvailable,
      sessionContext?.targetProjectId,
      sessionContext?.workspaceMatchesCurrent,
      showToast,
    ],
  );

  const handleCloseoutStep = useCallback(
    async (target: StepCloseoutTarget) => {
      const prompt = buildStepFinishPrompt(target);
      const sameProject = sessionContext?.workspaceMatchesCurrent !== false;

      if (app && canMessage && sameProject) {
        try {
          await app.sendMessage({
            role: 'user',
            content: [{ type: 'text', text: prompt }],
          });
          showToast(`已发送步骤 ${target.stepId} 整步收官指令（/step-finish ${target.stepId}）`);
          return;
        } catch {
          // Fall through to clipboard fallback
        }
      }

      if (previewBridge) {
        showToast(`已发送步骤 ${target.stepId} 整步收官指令（/step-finish ${target.stepId}）`);
        return;
      }

      const copied = await copyTextToClipboard(prompt);
      if (copied) {
        showToast(`已复制步骤 ${target.stepId} 整步收官指令到剪贴板，请在目标工程会话粘贴发送`);
      } else {
        showToast(`请在对话中发送 /step-finish ${target.stepId}`);
      }
    },
    [
      app,
      canMessage,
      copyTextToClipboard,
      previewBridge,
      sessionContext?.workspaceMatchesCurrent,
      showToast,
    ],
  );

  const refreshSessionsModalData = useCallback(
    async (forceRefresh = true) => {
      if (!activeRoot) return;
      setSessionModalLoading(true);
      try {
        const res = await callServerTool<{
          sessionContext: SessionContextPayload;
          projectConversations?: ProjectConversationEntry[];
        }>('steps_get_sessions', {
          rootPath: activeRoot,
          forceRefresh,
          includeProjectConversations: true,
        });
        if (res.sessionContext) {
          setSessionContext(res.sessionContext);
          sessionsSigRef.current = res.sessionContext.sessionsSignature || '';
        }
        if (Array.isArray(res.projectConversations)) {
          setProjectConversations(res.projectConversations);
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : '读取会话列表失败');
      } finally {
        setSessionModalLoading(false);
      }
    },
    [activeRoot, callServerTool, showToast],
  );

  const handleOpenSessionManager = useCallback(
    (target: SegmentLaunchTarget) => {
      setSessionModalTarget(target);
      refreshSessionsModalData(true);
    },
    [refreshSessionsModalData],
  );

  const handleSendSegmentToCurrent = useCallback(
    async (target: SegmentLaunchTarget) => {
      const prompt = buildConstructionPrompt(target);
      await handleSendMessage(prompt);
    },
    [handleSendMessage],
  );

  const handleBindConversation = useCallback(
    async (conversationId: string, renameTitle: boolean) => {
      if (!activeRoot || !sessionModalTarget) return;
      setSessionModalBusy(true);
      try {
        const prevSession =
          sessionContext?.sessionsBySegment?.[sessionModalTarget.segmentId] || null;
        const res = await callServerTool<{
          sessionContext: SessionContextPayload;
          projectConversations?: ProjectConversationEntry[];
          reassignedFromSegmentId?: string | null;
        }>('steps_bind_segment_session', {
          rootPath: activeRoot,
          segmentId: sessionModalTarget.segmentId,
          stepId: sessionModalTarget.stepId,
          segmentTitle: sessionModalTarget.segmentTitle,
          conversationId,
          source: 'manual',
          renameTitle,
          previousConversationId: prevSession?.conversationId,
        });
        if (res.sessionContext) {
          setSessionContext(res.sessionContext);
          sessionsSigRef.current = res.sessionContext.sessionsSignature || '';
        }
        if (Array.isArray(res.projectConversations)) {
          setProjectConversations(res.projectConversations);
        }
        const suffix = res.reassignedFromSegmentId
          ? `（已从 ${res.reassignedFromSegmentId} 改绑）`
          : '';
        showToast(`已关联分段 ${sessionModalTarget.segmentId} 的专属会话${suffix}`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : '关联会话失败');
      } finally {
        setSessionModalBusy(false);
      }
    },
    [activeRoot, sessionModalTarget, sessionContext, callServerTool, showToast],
  );

  const handleUnbindSegment = useCallback(async () => {
    if (!activeRoot || !sessionModalTarget) return;
    setSessionModalBusy(true);
    try {
      const prevSession =
        sessionContext?.sessionsBySegment?.[sessionModalTarget.segmentId] || null;
      const res = await callServerTool<{
        sessionContext: SessionContextPayload;
        projectConversations?: ProjectConversationEntry[];
      }>('steps_unbind_segment_session', {
        rootPath: activeRoot,
        segmentId: sessionModalTarget.segmentId,
        conversationId: prevSession?.conversationId,
      });
      if (res.sessionContext) {
        setSessionContext(res.sessionContext);
        sessionsSigRef.current = res.sessionContext.sessionsSignature || '';
      }
      if (Array.isArray(res.projectConversations)) {
        setProjectConversations(res.projectConversations);
      }
      showToast(`已解除分段 ${sessionModalTarget.segmentId} 的会话绑定`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '解绑失败');
    } finally {
      setSessionModalBusy(false);
    }
  }, [activeRoot, sessionModalTarget, sessionContext, callServerTool, showToast]);

  const handleLaunchSegmentSession = useCallback(
    async (target: SegmentLaunchTarget, { replaceExisting = false } = {}) => {
      if (!activeRoot) return;
      const existing = sessionContext?.sessionsBySegment?.[target.segmentId] || null;
      if (existing && !replaceExisting) {
        handleOpenSessionManager(target);
        showToast(`分段 ${target.segmentId} 已有专属会话，已打开管理视图`);
        return;
      }

      const prompt = buildConstructionPrompt(target);
      const expectedTitle = buildSegmentSessionTitle(target.segmentId, target.segmentTitle);
      setLaunchingSegmentId(target.segmentId);
      setSessionModalBusy(true);

      const fallbackServerCreate = async (): Promise<boolean> => {
        if (!sessionContext?.lsApiAvailable || !sessionContext?.targetProjectId) {
          return false;
        }
        const launched = await callServerTool<{
          conversationId: string;
          title: string;
          pinned?: boolean;
          sessionContext: SessionContextPayload;
          projectConversations?: ProjectConversationEntry[];
        }>('steps_launch_segment_session', {
          rootPath: activeRoot,
          segmentId: target.segmentId,
          stepId: target.stepId,
          stepTitle: target.stepTitle,
          segmentTitle: target.segmentTitle,
          planDoc: target.planDoc,
          readmePath: target.readmePath,
          summary: target.summary,
          branchName: target.branchName,
          stepBranchName: target.stepBranchName,
          tasks: target.tasks,
          prompt,
          previousConversationId: replaceExisting ? existing?.conversationId : undefined,
        });
        if (launched.sessionContext) {
          setSessionContext(launched.sessionContext);
          sessionsSigRef.current = launched.sessionContext.sessionsSignature || '';
        }
        if (Array.isArray(launched.projectConversations)) {
          setProjectConversations(launched.projectConversations);
        }
        const finalTitle = launched.title || expectedTitle;
        showToast(
          launched.pinned
            ? `已开启并置顶「${finalTitle}」，请在左侧会话栏顶部点击切入`
            : `已开启专属会话「${finalTitle}」，可在左侧列表切换`,
        );
        return true;
      };

      try {
        const sameProject = sessionContext?.workspaceMatchesCurrent !== false;

        if (app && canMessage && sameProject) {
          let newConvId = '';
          let hostRejected = false;
          try {
            const sendRes = await app.sendMessage({
              role: 'user',
              content: [{ type: 'text', text: prompt }],
              _meta: {
                'com.google.antigravity/message': {
                  target: 'new',
                },
              },
            } as Parameters<McpAppInstance['sendMessage']>[0]);
            if (sendRes?.isError) {
              hostRejected = true;
            } else {
              newConvId = extractNewConversationId(sendRes);
            }
          } catch {
            hostRejected = true;
          }

          if (hostRejected) {
            const ok = await fallbackServerCreate();
            if (!ok) {
              const copied = await copyTextToClipboard(prompt);
              showToast(
                copied
                  ? `宿主拒绝自动新建会话，已复制分段 ${target.segmentId} 施工指令到剪贴板`
                  : '宿主拒绝创建后台新会话，请稍后重试或手动新建后关联',
              );
            }
          } else if (newConvId) {
            const bound = await callServerTool<{
              pinned?: boolean;
              sessionContext: SessionContextPayload;
              projectConversations?: ProjectConversationEntry[];
            }>('steps_bind_segment_session', {
              rootPath: activeRoot,
              segmentId: target.segmentId,
              stepId: target.stepId,
              segmentTitle: target.segmentTitle,
              conversationId: newConvId,
              source: 'launched',
              renameTitle: true,
              pin: true,
              previousConversationId: replaceExisting ? existing?.conversationId : undefined,
            });
            if (bound.sessionContext) {
              setSessionContext(bound.sessionContext);
              sessionsSigRef.current = bound.sessionContext.sessionsSignature || '';
            }
            if (Array.isArray(bound.projectConversations)) {
              setProjectConversations(bound.projectConversations);
            }
            showToast(
              bound.pinned
                ? `已开启并置顶「${expectedTitle}」，请在左侧会话栏顶部点击切入`
                : `已开启专属会话「${expectedTitle}」，可在左侧会话列表切换`,
            );
          } else {
            await refreshSessionsModalData(true);
            showToast(`已发起分段 ${target.segmentId} 新会话施工`);
          }
        } else if (previewBridge) {
          const mockId = `preview-${target.segmentId}-${Date.now().toString(36)}`;
          const res = await callServerTool<{
            sessionContext: SessionContextPayload;
            projectConversations?: ProjectConversationEntry[];
          }>('steps_bind_segment_session', {
            rootPath: activeRoot,
            segmentId: target.segmentId,
            stepId: target.stepId,
            segmentTitle: target.segmentTitle,
            conversationId: mockId,
            source: 'launched',
            renameTitle: true,
          });
          if (res.sessionContext) setSessionContext(res.sessionContext);
          if (Array.isArray(res.projectConversations)) {
            setProjectConversations(res.projectConversations);
          }
          showToast(`已开启专属会话「${expectedTitle}」`);
        } else {
          const ok = await fallbackServerCreate();
          if (!ok) {
            const copied = await copyTextToClipboard(prompt);
            showToast(
              copied
                ? `当前视图无法自动新建会话，已复制分段 ${target.segmentId} 施工指令到剪贴板，请在新会话粘贴发送`
                : sameProject
                  ? '当前视图不支持直接新建会话，请在对话侧栏中使用'
                  : '当前面板已切换到其他工程，请先切到该工程会话后再一键开启专属会话',
            );
          }
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : '开启施工会话失败');
      } finally {
        setLaunchingSegmentId(null);
        setSessionModalBusy(false);
      }
    },
    [
      activeRoot,
      sessionContext,
      app,
      canMessage,
      copyTextToClipboard,
      previewBridge,
      callServerTool,
      handleOpenSessionManager,
      refreshSessionsModalData,
      showToast,
    ],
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
          <p className="muted-tiny">
            {isGlobalSurface
              ? '可在左侧「监控项目」栏切换到包含开发步骤的工程，或点击 + 添加本地工程。'
              : '当前会话工程尚未建档开发步骤目录；可在对话中使用 /doc-plan-register 初始化路线图。'}
          </p>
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
          sessionContext={sessionContext}
          gitContext={gitContext}
          launchingSegmentId={launchingSegmentId}
          pinningConvId={pinningConvId}
          canMessage={canMessage}
          canAttach={canAttach}
          canLaunchSession={canLaunchSession}
          onFilterChange={setRoadmapFilter}
          onSelectStep={handleSelectStep}
          onOpenDoc={handleOpenDoc}
          onAttachContext={handleAttachContext}
          onLaunchSegmentSession={(target) => handleLaunchSegmentSession(target)}
          onOpenSessionManager={handleOpenSessionManager}
          onSendSegmentToCurrent={handleSendSegmentToCurrent}
          onFocusBoundSession={handleFocusBoundSession}
          onCopyStepCommand={handleCopyStepCommand}
          onCloseoutSegment={handleCloseoutSegment}
          onJumpToGit={handleJumpToGit}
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
        docsHub={workspace.docsHub}
        steps={workspace.steps}
        roadmap={workspace.roadmap}
        selectedDocPath={currentDocEntry?.relPath || null}
        onOpenDoc={handleOpenDoc}
        onJumpToStep={(sid) => handleSelectStep(sid, undefined, 'overview')}
      />
    );
  };

  // Narrow mode overlay priority: DocReader > StepDetailView (on roadmap tab) > PrimaryPane
  const showNarrowDoc = !isSplitMode && docStack.length > 0;
  const showNarrowStep = !isSplitMode && !showNarrowDoc && primaryTab === 'roadmap' && selectedStepId != null;
  const activeProjectName =
    workspace?.roadmap?.project || getPathBasename(activeRoot) || '当前工程';
  const effectiveSplitLeftWidth = Math.max(
    280,
    Math.min(splitLeftWidth, Math.max(280, Math.floor(contentWidth * 0.48))),
  );

  return (
    <div className={`shell-root ${isGlobalSurface ? 'is-global-surface' : 'is-aux-surface'}`}>
      {/* Row 1: Top Navigation & Primary Tab Strip */}
      <header className="tab-strip">
        <div className="tab-strip-left">
          {isGlobalSurface && (
            <>
              <button
                type="button"
                className={`icon-btn ${sidebarOpen ? 'is-active' : ''}`}
                onClick={handleToggleProjectSidebar}
                aria-pressed={sidebarOpen}
                title={
                  sidebarOpen
                    ? '收起左侧项目监控栏 (快捷键 B)'
                    : '展开左侧项目监控栏 (快捷键 B)'
                }
              >
                <IconPanelLeft size={14} />
              </button>
              <button
                type="button"
                className="global-project-chip"
                onClick={() => {
                  if (!sidebarOpen) handleToggleProjectSidebar();
                }}
                title={
                  activeRoot
                    ? `${activeRoot}${workspace?.stepsRootRel ? `\n${workspace.stepsRootRel}` : ''}`
                    : '选择监控项目'
                }
              >
                <IconFolder size={13} className="global-project-chip-icon" />
                <span className="global-project-chip-name">{getPathBasename(activeRoot) || '开发步骤'}</span>
              </button>
              <span className="tab-strip-divider" aria-hidden="true" />
            </>
          )}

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
              <span>笔记</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={primaryTab === 'git'}
              className={`tab-pill ${primaryTab === 'git' ? 'is-active' : ''}`}
              onClick={() => {
                setPrimaryTab('git');
                if (!isSplitMode) setDocStack([]);
              }}
            >
              <IconBranch size={13} />
              <span>Git</span>
              {gitDirtyCount > 0 && <span className="tab-badge mono">{gitDirtyCount}</span>}
            </button>
          </div>
        </div>

        <div className="tab-strip-right">
          {isGlobalSurface && workspace?.stepsRootRel && viewportWidth >= 1080 && (
            <span className="tab-strip-root-hint mono" title={workspace.stepsRootAbs || ''}>
              {workspace.stepsRootRel}
            </span>
          )}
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
            title={isGlobalSurface ? '刷新当前项目与所有监控项目进度' : '刷新当前会话工程开发步骤'}
            onClick={() => {
              if (isGlobalSurface) {
                void reloadWorkspace(activeRoot || undefined, { manual: manualLock });
                if (monitoredWorkspacesRef.current.length > 0) {
                  void refreshMonitoredStatuses({ forceRefresh: true });
                }
              } else {
                void reloadWorkspace(undefined, { manual: false });
              }
            }}
          >
            <IconRefresh size={14} />
          </button>
        </div>
      </header>

      {/* Row 2: Right Aux Pane Anchored Workspace Bar (no project list / switcher) */}
      {!isGlobalSurface && (
        <div className="workspace-bar">
          <div className="anchored-ws" title={activeRoot || ''}>
            <IconFolder size={13} className="anchored-ws-icon" />
            <span className="anchored-ws-name">{getPathBasename(activeRoot) || '当前会话工程'}</span>
            <span className="anchored-ws-tag">当前会话</span>
            {activeRoot && viewportWidth >= 560 && (
              <span className="anchored-ws-path mono">{activeRoot}</span>
            )}
          </div>
          {workspace?.stepsRootRel && (
            <span className="steps-root-pill mono" title={workspace.stepsRootAbs || ''}>
              {workspace.stepsRootRel}
            </span>
          )}
        </div>
      )}

      {/* Main Horizontal Workbench Body */}
      <div className={`workbench-body ${showProjectSidebar ? 'has-project-sidebar' : ''}`}>
        {showProjectSidebar && (
          <ProjectSidebar
            width={sidebarWidth}
            activeRoot={activeRoot}
            activeProjectName={activeProjectName}
            monitoredWorkspaces={monitoredWorkspaces}
            discoveredWorkspaces={discoveredWorkspaces}
            projectSummaries={projectSummaries}
            latestSessionRoot={latestSessionRoot}
            scanRoots={scanRoots}
            suggestedScanDir={suggestedScanDir}
            sortMode={projectSort}
            loadingStatuses={loadingProjectStatuses}
            lastStatusUpdatedAt={lastStatusUpdatedAt}
            onResizeWidth={setSidebarWidth}
            onResizeEnd={handleResizeProjectSidebarEnd}
            onSelectWorkspace={handleSelectProjectFromSidebar}
            onAddWorkspace={handleAddMonitoredWorkspace}
            onAddWorkspacesBatch={handleAddMonitoredBatch}
            onRemoveWorkspace={handleRemoveMonitoredWorkspace}
            onTogglePin={handleTogglePinWorkspace}
            onScanDir={handleScanDir}
            onRefreshAllStatuses={() => refreshMonitoredStatuses({ forceRefresh: true })}
            onRefreshOneStatus={(rp) =>
              refreshMonitoredStatuses({ rootPaths: [rp], forceRefresh: true })
            }
            onChangeSort={handleChangeProjectSort}
          />
        )}

        <div className="workbench-main">
          {/* Current Conversation Bound Segment Banner */}
          {sessionContext?.currentBoundSegment && workspace?.found && (
            <div className="current-session-strip">
              <span className="current-session-dot" />
              <span className="current-session-label">
                当前会话对应分段{' '}
                <b className="mono">{sessionContext.currentBoundSegment.segmentId}</b>{' '}
                {sessionContext.currentBoundSegment.segmentTitle}
              </span>
              <button
                type="button"
                className="current-session-jump"
                onClick={() =>
                  handleSelectStep(
                    sessionContext.currentBoundSegment!.stepId,
                    sessionContext.currentBoundSegment!.segmentId,
                    'overview',
                  )
                }
              >
                定位本段
              </button>
            </div>
          )}

          {/* Main Content Area */}
          <main className="pane-body">
            {primaryTab === 'git' ? (
              <GitWorkbench
                activeRoot={activeRoot}
                workspace={workspace}
                gitContext={gitContext}
                currentStepDetail={stepDetail}
                uiPrefs={uiPrefs}
                viewportWidth={contentWidth}
                canAttachContext={canAttach}
                canSendMessage={canMessage}
                canOpenFile={canAttach || canMessage}
                navigationTarget={gitNavTarget}
                callServerTool={callServerTool}
                onJumpToTask={handleJumpFromGitToTask}
                onGitMutated={() => {
                  void reloadWorkspace(activeRootRef.current || undefined, {
                    manual: manualLockRef.current,
                    silent: true,
                  });
                }}
                onDirtyCountChange={setGitDirtyCount}
                onOpenNativeFileUri={handleOpenNativeFileUri}
                onAttachContext={handleAttachContext}
                onSendMessage={handleSendMessage}
                onCopyText={copyTextToClipboard}
                onSaveGitPrefs={handleSaveGitPrefs}
                onToast={showToast}
              />
            ) : isSplitMode ? (
              <div className="split-layout">
                <div className="split-sidebar" style={{ width: `${effectiveSplitLeftWidth}px` }}>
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
                  onCopyText={copyTextToClipboard}
                />
              ) : (
                <StepDetailView
                  step={stepDetail}
                  roadmapDoc={workspace?.roadmap?.roadmapDoc || null}
                  loading={stepDetailLoading}
                  error={stepDetailError}
                  initialSubTab={stepSubTab}
                  focusSegmentId={focusSegmentId}
                  focusTaskId={focusTaskId}
                  focusTaskNonce={focusTaskNonce}
                  workingDirtyCount={gitDirtyCount}
                  showBackButton={false}
                  sessionContext={sessionContext}
                  launchingSegmentId={launchingSegmentId}
                  launchingStepId={launchingStepId}
                  pinningConvId={pinningConvId}
                  canMessage={canMessage}
                  canAttach={canAttach}
                  canLaunchSession={canLaunchSession}
                  onBack={() => setSelectedStepId(null)}
                  onOpenDoc={handleOpenDoc}
                  onReadDoc={handleReadWorkspaceDoc}
                  onLoadLocalAsset={handleLoadLocalAsset}
                  onOpenExternalUrl={handleOpenExternalUrl}
                  onOpenNativeFile={handleOpenNativeFile}
                  onAttachContext={handleAttachContext}
                  onSendMessage={handleSendMessage}
                  onCopyText={copyTextToClipboard}
                  onLaunchSegmentSession={(target) => handleLaunchSegmentSession(target)}
                  onOpenSessionManager={handleOpenSessionManager}
                  onSendSegmentToCurrent={handleSendSegmentToCurrent}
                  onFocusBoundSession={handleFocusBoundSession}
                  onTogglePinSession={handleTogglePinSession}
                  onCopyCommitSha={handleCopyCommitSha}
                  onCopyStepCommand={handleCopyStepCommand}
                  onCloseoutSegment={handleCloseoutSegment}
                  onStartStep={handleStartStep}
                  onCloseoutStep={handleCloseoutStep}
                  onJumpToGit={handleJumpToGit}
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
            onCopyText={copyTextToClipboard}
          />
        ) : showNarrowStep ? (
          <StepDetailView
            step={stepDetail}
            roadmapDoc={workspace?.roadmap?.roadmapDoc || null}
            loading={stepDetailLoading}
            error={stepDetailError}
            initialSubTab={stepSubTab}
            focusSegmentId={focusSegmentId}
            focusTaskId={focusTaskId}
            focusTaskNonce={focusTaskNonce}
            workingDirtyCount={gitDirtyCount}
            showBackButton={true}
            sessionContext={sessionContext}
            launchingSegmentId={launchingSegmentId}
            launchingStepId={launchingStepId}
            pinningConvId={pinningConvId}
            canMessage={canMessage}
            canAttach={canAttach}
            canLaunchSession={canLaunchSession}
            onBack={() => {
              setSelectedStepId(null);
              setFocusSegmentId(null);
            }}
            onOpenDoc={handleOpenDoc}
            onReadDoc={handleReadWorkspaceDoc}
            onLoadLocalAsset={handleLoadLocalAsset}
            onOpenExternalUrl={handleOpenExternalUrl}
            onOpenNativeFile={handleOpenNativeFile}
            onAttachContext={handleAttachContext}
            onSendMessage={handleSendMessage}
            onCopyText={copyTextToClipboard}
            onLaunchSegmentSession={(target) => handleLaunchSegmentSession(target)}
            onOpenSessionManager={handleOpenSessionManager}
            onSendSegmentToCurrent={handleSendSegmentToCurrent}
            onFocusBoundSession={handleFocusBoundSession}
            onTogglePinSession={handleTogglePinSession}
            onCopyCommitSha={handleCopyCommitSha}
            onCopyStepCommand={handleCopyStepCommand}
            onCloseoutSegment={handleCloseoutSegment}
            onStartStep={handleStartStep}
            onCloseoutStep={handleCloseoutStep}
            onJumpToGit={handleJumpToGit}
          />
        ) : (
          renderPrimaryPane()
        )}
          </main>
        </div>
      </div>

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

      {/* Segment Session Manager Modal */}
      <SessionBindModal
        open={Boolean(sessionModalTarget)}
        target={sessionModalTarget}
        currentSession={
          sessionModalTarget
            ? sessionContext?.sessionsBySegment?.[sessionModalTarget.segmentId] || null
            : null
        }
        segmentGit={
          sessionModalTarget
            ? gitContext?.segmentsById?.[sessionModalTarget.segmentId] || null
            : null
        }
        sessionContext={sessionContext}
        conversations={projectConversations}
        loading={sessionModalLoading}
        busy={sessionModalBusy}
        canLaunch={canLaunchSession}
        canMessage={canMessage}
        onClose={() => setSessionModalTarget(null)}
        onRefresh={() => refreshSessionsModalData(true)}
        onBindConversation={handleBindConversation}
        onUnbind={handleUnbindSegment}
        onLaunchNew={async (replaceExisting) => {
          if (!sessionModalTarget) return;
          await handleLaunchSegmentSession(sessionModalTarget, { replaceExisting });
          setSessionModalTarget(null);
        }}
        pinningConvId={pinningConvId}
        onFocusBoundSession={handleFocusBoundSession}
        onTogglePinSession={handleTogglePinSession}
        onSendToCurrent={async (target) => {
          await handleSendSegmentToCurrent(target);
          setSessionModalTarget(null);
        }}
      />

      {/* Toast */}
      {toast && <div className="toast-banner">{toast}</div>}
    </div>
  );
}
