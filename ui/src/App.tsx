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
  IconRefresh,
  IconRoadmap,
  IconSearch,
  IconSpark,
  IconSplit,
} from './components/Icons';
import { GitWorkbench } from './git/GitWorkbench';
import type { GitNavigationTarget } from './git/gitTypes';
import { RoadmapView } from './components/RoadmapView';
import { SearchModal } from './components/SearchModal';
import { SessionBindModal } from './components/SessionBindModal';
import { StepDetailView } from './components/StepDetailView';
import { WorkspaceSwitcher } from './components/WorkspaceSwitcher';
import {
  buildCloseoutPrompt,
  buildConstructionPrompt,
  buildSegmentSessionTitle,
  buildStepFinishPrompt,
  buildStepLaunchPrompt,
  extractNewConversationId,
} from './sessionPrompt';
import type {
  DocReadResult,
  GitContextPayload,
  InitialPayload,
  MonitorStateInfo,
  PrimaryTab,
  ProjectConversationEntry,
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
  const [splitLeftWidth, setSplitLeftWidth] = useState<number>(420);

  const hostPathRef = useRef<string>('');
  const monitorSigRef = useRef<string>('');
  const docSigRef = useRef<string>('');
  const sessionsSigRef = useRef<string>('');
  const gitSigRef = useRef<string>('');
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
            resolution: WorkspaceResolutionInfo;
            monitorState: MonitorStateInfo | null;
            sessionContext?: SessionContextPayload | null;
            gitContext?: GitContextPayload | null;
          }>('steps_resolve_active', {
            hostContextPath: hostPathRef.current || undefined,
            watchRootPath: activeRootRef.current,
            watchDocPath: currentDocPathRef.current || undefined,
          });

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
          if (probe.activeRoot && !probe.resolution?.isFallback && autoSig !== lastAutoSigRef.current) {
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
  const canLaunchSession = Boolean(
    canMessage ||
      (sessionContext?.lsApiAvailable && sessionContext?.targetProjectId) ||
      previewBridge,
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

  const copyTextSilently = useCallback((text: string) => {
    const clean = text.trim();
    if (!clean) return;
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(clean).catch(() => {
        try {
          const ta = document.createElement('textarea');
          ta.value = clean;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
        } catch {
          // Ignore clipboard fallback failure
        }
      });
    } else {
      try {
        const ta = document.createElement('textarea');
        ta.value = clean;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {
        // Ignore clipboard fallback failure
      }
    }
  }, []);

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
      const done = () => showToast(`已复制 ${label} 提交 ${text}`);
      if (navigator.clipboard?.writeText) {
        navigator.clipboard
          .writeText(text)
          .then(done)
          .catch(() => {
            try {
              const ta = document.createElement('textarea');
              ta.value = text;
              ta.style.position = 'fixed';
              ta.style.opacity = '0';
              document.body.appendChild(ta);
              ta.select();
              document.execCommand('copy');
              document.body.removeChild(ta);
              done();
            } catch {
              showToast(`${label} 提交：${text}`);
            }
          });
      } else {
        showToast(`${label} 提交：${text}`);
      }
    },
    [showToast],
  );

  const handleCopyStepCommand = useCallback(
    (cmd: string, label: string) => {
      const text = cmd.trim();
      if (!text) return;
      const done = () => showToast(`已复制 ${label}：${text}`);
      if (navigator.clipboard?.writeText) {
        navigator.clipboard
          .writeText(text)
          .then(done)
          .catch(() => {
            try {
              const ta = document.createElement('textarea');
              ta.value = text;
              ta.style.position = 'fixed';
              ta.style.opacity = '0';
              document.body.appendChild(ta);
              ta.select();
              document.execCommand('copy');
              document.body.removeChild(ta);
              done();
            } catch {
              showToast(text);
            }
          });
      } else {
        showToast(text);
      }
    },
    [showToast],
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

      const fallbackMsg = `已复制 ${target.segmentId} 收官指令，请在目标工程会话粘贴发送`;
      if (navigator.clipboard?.writeText) {
        navigator.clipboard
          .writeText(prompt)
          .then(() => showToast(fallbackMsg))
          .catch(() => showToast(`请在对话中发送 /step-finish ${target.segmentId}`));
      } else {
        showToast(`请在对话中发送 /step-finish ${target.segmentId}`);
      }
    },
    [app, canMessage, previewBridge, sessionContext?.workspaceMatchesCurrent, showToast],
  );

  const handleStartStep = useCallback(
    async (target: StepLaunchTarget) => {
      const prompt = buildStepLaunchPrompt(target);
      const sameProject = sessionContext?.workspaceMatchesCurrent !== false;

      if (app && canMessage && sameProject) {
        try {
          await app.sendMessage({
            role: 'user',
            content: [{ type: 'text', text: prompt }],
          });
          showToast(`已发送步骤 ${target.stepId} 启动指令（/step-work ${target.stepId}）`);
          return;
        } catch {
          // Fall through to clipboard fallback
        }
      }

      if (previewBridge) {
        showToast(`已发送步骤 ${target.stepId} 启动指令（/step-work ${target.stepId}）`);
        return;
      }

      const fallbackMsg = `已复制步骤 ${target.stepId} 启动指令，请在目标工程会话粘贴发送`;
      if (navigator.clipboard?.writeText) {
        navigator.clipboard
          .writeText(prompt)
          .then(() => showToast(fallbackMsg))
          .catch(() => showToast(`请在对话中发送 /step-work ${target.stepId}`));
      } else {
        showToast(`请在对话中发送 /step-work ${target.stepId}`);
      }
    },
    [app, canMessage, previewBridge, sessionContext?.workspaceMatchesCurrent, showToast],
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

      const fallbackMsg = `已复制步骤 ${target.stepId} 整步收官指令，请在目标工程会话粘贴发送`;
      if (navigator.clipboard?.writeText) {
        navigator.clipboard
          .writeText(prompt)
          .then(() => showToast(fallbackMsg))
          .catch(() => showToast(`请在对话中发送 /step-finish ${target.stepId}`));
      } else {
        showToast(`请在对话中发送 /step-finish ${target.stepId}`);
      }
    },
    [app, canMessage, previewBridge, sessionContext?.workspaceMatchesCurrent, showToast],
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
              showToast('宿主拒绝创建后台新会话，请稍后重试或手动新建后关联');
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
            showToast(
              sameProject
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

      {/* Row 2.5: Current Conversation Bound Segment Banner */}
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
            viewportWidth={viewportWidth}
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
            onSaveGitPrefs={handleSaveGitPrefs}
            onToast={showToast}
          />
        ) : isSplitMode ? (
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
                  pinningConvId={pinningConvId}
                  canMessage={canMessage}
                  canAttach={canAttach}
                  canLaunchSession={canLaunchSession}
                  onBack={() => setSelectedStepId(null)}
                  onOpenDoc={handleOpenDoc}
                  onOpenNativeFile={handleOpenNativeFile}
                  onAttachContext={handleAttachContext}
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
            pinningConvId={pinningConvId}
            canMessage={canMessage}
            canAttach={canAttach}
            canLaunchSession={canLaunchSession}
            onBack={() => {
              setSelectedStepId(null);
              setFocusSegmentId(null);
            }}
            onOpenDoc={handleOpenDoc}
            onOpenNativeFile={handleOpenNativeFile}
            onAttachContext={handleAttachContext}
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
