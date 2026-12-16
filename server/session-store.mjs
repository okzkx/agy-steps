import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { normalizePathKey, resolveDirectory } from './steps-engine.mjs';

const DEFAULT_LS_TIMEOUT_MS = 1800;
const LIST_CACHE_TTL_MS = 3500;
const CONV_CACHE_TTL_MS = 3500;

function parseIsoTimeMs(iso) {
  if (!iso || typeof iso !== 'string') return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

export function normalizeRunState(rawState, fallbackHint = '') {
  const s = String(rawState || '').toUpperCase().trim();
  if (s === 'RUN_STATE_RUNNING' || s === 'RUNNING') return 'running';
  if (s === 'RUN_STATE_CANCELLING' || s === 'CANCELLING') return 'cancelling';
  if (s === 'RUN_STATE_IDLE' || s === 'IDLE') return 'idle';
  const h = String(fallbackHint || '').toLowerCase().trim();
  if (h === 'running') return 'running';
  if (h === 'cancelling') return 'cancelling';
  if (h === 'idle') return 'idle';
  return 'unknown';
}

export function buildSegmentSessionTitle(segmentId, segmentTitle) {
  const id = String(segmentId || '').trim();
  const title = String(segmentTitle || '').trim();
  const full = title ? `施工 ${id} · ${title}` : `施工 ${id}`;
  return full.length > 72 ? `${full.slice(0, 71)}…` : full;
}

export function buildSegmentSessionTags(segmentId) {
  const id = String(segmentId || '').trim();
  return id ? ['agy-steps', `seg:${id}`] : ['agy-steps'];
}

export function buildConstructionPrompt({
  segmentId,
  segmentTitle,
  stepId,
  stepTitle,
  planDoc,
  readmePath,
  summary,
}) {
  const lines = [`/plan-execute ${segmentId}`];
  lines.push('');
  const stepPart = stepTitle ? `步骤 ${stepId}：${stepTitle}` : `步骤 ${stepId}`;
  lines.push(`施工分段：${segmentId} ${segmentTitle || ''}（${stepPart}）`.trim());
  if (planDoc) lines.push(`施工计划：${planDoc}`);
  if (readmePath) lines.push(`段 README：${readmePath}`);
  if (summary) lines.push(`目标摘要：${summary}`);
  return lines.join('\n');
}

export function extractSegmentIdFromTags(tags, validSegmentIds) {
  if (!Array.isArray(tags) || tags.length === 0) return null;
  for (const rawTag of tags) {
    if (typeof rawTag !== 'string') continue;
    const m = rawTag.trim().match(/^(?:seg|segment):(\d+\.\d+)$/i);
    if (m && (!validSegmentIds || validSegmentIds.has(m[1]))) {
      return { segmentId: m[1], confidence: 100 };
    }
  }
  return null;
}

export function extractSegmentIdFromText(text, validSegmentIds) {
  const s = String(text || '').trim();
  if (!s) return null;

  const patterns = [
    { re: /\/plan-execute\s+(\d+\.\d+)\b/i, confidence: 95 },
    { re: /\bplan[\s_-]+execute\s+(\d+\.\d+)\b/i, confidence: 90 },
    { re: /(?:施工|分段|segment)\s*[:：#]?\s*(\d+\.\d+)\b/i, confidence: 85 },
    { re: /^\[?(\d+\.\d+)\]?(?:\s*[·\-—:：]|\s+)/, confidence: 80 },
  ];

  for (const { re, confidence } of patterns) {
    const m = s.match(re);
    if (m && m[1]) {
      if (!validSegmentIds || validSegmentIds.has(m[1])) {
        return { segmentId: m[1], confidence };
      }
    }
  }
  return null;
}

function detectSegmentMatchForCandidate(candidate, validSegmentIds) {
  const allTags = [
    ...(Array.isArray(candidate.metadataTags) ? candidate.metadataTags : []),
    ...(Array.isArray(candidate.annotationTags) ? candidate.annotationTags : []),
  ];
  const byTag = extractSegmentIdFromTags(allTags, validSegmentIds);
  if (byTag) return byTag;

  if (candidate.detectedSegmentId && validSegmentIds.has(candidate.detectedSegmentId)) {
    return { segmentId: candidate.detectedSegmentId, confidence: 88 };
  }

  const textFields = [
    candidate.firstUserInput,
    candidate.summary,
    candidate.title,
    candidate.lastUserInput,
  ];
  let best = null;
  for (const field of textFields) {
    const hit = extractSegmentIdFromText(field, validSegmentIds);
    if (hit && (!best || hit.confidence > best.confidence)) {
      best = hit;
    }
  }
  return best;
}

function normalizeLsConversation(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id.trim()) {
    return null;
  }
  const meta = raw.metadata && typeof raw.metadata === 'object' ? raw.metadata : {};
  const ann = raw.annotations && typeof raw.annotations === 'object' ? raw.annotations : {};
  const st = raw.state && typeof raw.state === 'object' ? raw.state : {};

  const title =
    (typeof ann.title === 'string' && ann.title.trim()) ||
    (typeof st.summary === 'string' && st.summary.trim()) ||
    '';
  const summary = typeof st.summary === 'string' ? st.summary.trim() : '';

  return {
    id: raw.id.trim(),
    projectId: typeof meta.projectId === 'string' ? meta.projectId.trim() : '',
    environmentId: typeof meta.environmentId === 'string' ? meta.environmentId.trim() : '',
    parentConversationId:
      typeof meta.parentConversationId === 'string' ? meta.parentConversationId.trim() : '',
    rootConversationId:
      typeof meta.rootConversationId === 'string' ? meta.rootConversationId.trim() : '',
    metadataTags: Array.isArray(meta.tags) ? meta.tags.filter((t) => typeof t === 'string') : [],
    annotationTags: Array.isArray(ann.tags) ? ann.tags.filter((t) => typeof t === 'string') : [],
    title,
    summary,
    archived: Boolean(ann.archived),
    pinned: Boolean(ann.pinned),
    starred: Boolean(ann.starred),
    runState: normalizeRunState(st.runState),
    createdAt: parseIsoTimeMs(meta.createTime),
    updatedAt: parseIsoTimeMs(st.updateTime) || parseIsoTimeMs(meta.createTime),
  };
}

export class ConversationServiceClient {
  constructor(options = {}) {
    this.getEnv = options.getEnv || (() => process.env);
    this.fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    this.listCache = new Map();
    this.convCache = new Map();
  }

  _credentials() {
    const env = this.getEnv() || {};
    const addr = String(env.ANTIGRAVITY_LS_ADDRESS || '').trim();
    const csrf = String(env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
    return { addr, csrf };
  }

  isAvailable() {
    const { addr, csrf } = this._credentials();
    return Boolean(addr && csrf && this.fetchImpl);
  }

  invalidateCache(conversationId = '', projectId = '') {
    if (conversationId) this.convCache.delete(conversationId);
    if (projectId) {
      for (const key of this.listCache.keys()) {
        if (key.startsWith(`${projectId}:`)) this.listCache.delete(key);
      }
    } else {
      this.listCache.clear();
    }
  }

  async _post(method, body, timeoutMs = DEFAULT_LS_TIMEOUT_MS) {
    const { addr, csrf } = this._credentials();
    if (!addr || !csrf || !this.fetchImpl) {
      return { ok: false, unavailable: true, status: 0, error: 'ConversationService 不可用' };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await this.fetchImpl(`http://${addr}/product.v1.ConversationService/${method}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': csrf,
        },
        body: JSON.stringify(body || {}),
        signal: controller.signal,
      });
      const text = await resp.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { raw: text };
      }
      if (!resp.ok) {
        const code = String(data?.code || '').toLowerCase();
        const notFound = resp.status === 404 || code === 'not_found';
        return {
          ok: false,
          notFound,
          status: resp.status,
          error: data?.message || `HTTP ${resp.status}`,
        };
      }
      return { ok: true, status: resp.status, data };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async getConversation(conversationId, { forceRefresh = false } = {}) {
    const cid = String(conversationId || '').trim();
    if (!cid || !this.isAvailable()) return { ok: false, unavailable: true };

    if (!forceRefresh) {
      const cached = this.convCache.get(cid);
      if (cached && Date.now() - cached.fetchedAt < CONV_CACHE_TTL_MS) {
        return cached.result;
      }
    }

    const res = await this._post('GetConversation', { conversationId: cid });
    let result;
    if (res.ok) {
      const conv = normalizeLsConversation(res.data?.conversation || res.data);
      result = conv ? { ok: true, missing: false, conversation: conv } : { ok: false, missing: true };
    } else if (res.notFound) {
      result = { ok: false, missing: true, error: res.error };
    } else {
      result = { ok: false, missing: false, error: res.error };
    }

    this.convCache.set(cid, { fetchedAt: Date.now(), result });
    if (this.convCache.size > 150) {
      const oldest = this.convCache.keys().next().value;
      if (oldest) this.convCache.delete(oldest);
    }
    return result;
  }

  async listConversations({ projectId = '', pageSize = 80, includeArchived = false, forceRefresh = false } = {}) {
    if (!this.isAvailable()) return { ok: false, unavailable: true, conversations: [] };

    const cacheKey = `${projectId || '*'}:${pageSize}:${includeArchived ? 1 : 0}`;
    if (!forceRefresh) {
      const cached = this.listCache.get(cacheKey);
      if (cached && Date.now() - cached.fetchedAt < LIST_CACHE_TTL_MS) {
        return cached.result;
      }
    }

    const body = {
      pageSize: Math.min(100, Math.max(1, pageSize)),
      includeArchived: Boolean(includeArchived),
    };
    if (projectId) body.projectId = projectId;

    const res = await this._post('ListConversations', body, 2200);
    if (!res.ok) {
      return { ok: false, error: res.error, conversations: [] };
    }
    const rawList = Array.isArray(res.data?.conversations) ? res.data.conversations : [];
    const conversations = rawList.map(normalizeLsConversation).filter(Boolean);
    const now = Date.now();
    for (const c of conversations) {
      this.convCache.set(c.id, { fetchedAt: now, result: { ok: true, missing: false, conversation: c } });
    }
    const result = { ok: true, conversations };
    this.listCache.set(cacheKey, { fetchedAt: now, result });
    return result;
  }

  async updateConversation(conversationId, annotations) {
    const cid = String(conversationId || '').trim();
    if (!cid || !this.isAvailable()) return { ok: false, unavailable: true };
    const res = await this._post('UpdateConversation', {
      conversationId: cid,
      annotations: annotations || {},
    });
    if (!res.ok) return { ok: false, error: res.error };
    const conv = normalizeLsConversation(res.data?.conversation || res.data);
    this.invalidateCache(cid, conv?.projectId || '');
    return { ok: true, conversation: conv };
  }

  async createConversation({ projectId = '', title = '', tags = [], promptText = '', model = '' } = {}) {
    if (!this.isAvailable()) return { ok: false, unavailable: true, error: 'ConversationService 不可用' };
    const body = {};
    if (projectId) body.projectId = projectId;
    if (title) body.title = title;
    if (Array.isArray(tags) && tags.length > 0) body.tags = tags;
    if (model) body.model = model;
    if (promptText) body.prompt = [{ text: promptText }];

    const res = await this._post('CreateConversation', body, 4000);
    if (!res.ok) return { ok: false, error: res.error };
    const conv = normalizeLsConversation(res.data?.conversation || res.data);
    if (!conv) return { ok: false, error: 'CreateConversation 未返回会话对象' };
    this.invalidateCache(conv.id, conv.projectId || projectId);
    return { ok: true, conversation: conv };
  }
}

export class SegmentSessionStore {
  constructor(dataDir) {
    this.dataDir = path.resolve(dataDir);
    this.filePath = path.join(this.dataDir, 'segment-sessions.json');
  }

  _normalize(raw) {
    const obj = raw && typeof raw === 'object' ? raw : {};
    const byWorkspace = {};
    if (obj.byWorkspace && typeof obj.byWorkspace === 'object') {
      for (const [rawKey, entry] of Object.entries(obj.byWorkspace)) {
        if (!entry || typeof entry !== 'object') continue;
        const key = String(rawKey).trim().toLowerCase();
        if (!key) continue;
        const bindings = {};
        if (entry.bindings && typeof entry.bindings === 'object') {
          for (const [segId, b] of Object.entries(entry.bindings)) {
            if (!b || typeof b !== 'object' || typeof b.conversationId !== 'string' || !b.conversationId.trim()) {
              continue;
            }
            const cleanSegId = String(b.segmentId || segId).trim();
            if (!cleanSegId) continue;
            bindings[cleanSegId] = {
              segmentId: cleanSegId,
              stepId: typeof b.stepId === 'number' ? b.stepId : parseInt(cleanSegId.split('.')[0], 10) || 0,
              segmentTitle: typeof b.segmentTitle === 'string' ? b.segmentTitle : '',
              conversationId: b.conversationId.trim(),
              title: typeof b.title === 'string' ? b.title : '',
              source: b.source === 'launched' || b.source === 'manual' ? b.source : 'manual',
              createdAt: typeof b.createdAt === 'number' ? b.createdAt : Date.now(),
              updatedAt: typeof b.updatedAt === 'number' ? b.updatedAt : Date.now(),
            };
          }
        }
        const dismissedAuto = {};
        if (entry.dismissedAuto && typeof entry.dismissedAuto === 'object') {
          for (const [segId, list] of Object.entries(entry.dismissedAuto)) {
            if (!Array.isArray(list)) continue;
            const cleaned = Array.from(
              new Set(list.filter((c) => typeof c === 'string' && c.trim()).map((c) => c.trim())),
            ).slice(-20);
            if (cleaned.length > 0) dismissedAuto[segId] = cleaned;
          }
        }
        byWorkspace[key] = { bindings, dismissedAuto };
      }
    }
    return { version: 1, byWorkspace };
  }

  async load() {
    try {
      const text = await fs.readFile(this.filePath, 'utf8');
      return this._normalize(JSON.parse(text));
    } catch {
      return this._normalize({});
    }
  }

  async save(data) {
    const normalized = this._normalize(data);
    await fs.mkdir(this.dataDir, { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    await fs
      .writeFile(tmp, JSON.stringify(normalized, null, 2), 'utf8')
      .then(() => fs.rename(tmp, this.filePath))
      .catch(async () => {
        await fs.writeFile(this.filePath, JSON.stringify(normalized, null, 2), 'utf8');
        await fs.rm(tmp, { force: true }).catch(() => {});
      });
    return normalized;
  }

  async getWorkspaceEntry(workspaceRoot) {
    const data = await this.load();
    const key = normalizePathKey(workspaceRoot);
    return data.byWorkspace[key] || { bindings: {}, dismissedAuto: {} };
  }

  async bindSegment(workspaceRoot, { segmentId, stepId, segmentTitle = '', conversationId, title = '', source = 'manual' }) {
    const segId = String(segmentId || '').trim();
    const convId = String(conversationId || '').trim();
    if (!segId) throw new Error('segmentId 不能为空');
    if (!convId) throw new Error('conversationId 不能为空');

    const data = await this.load();
    const key = normalizePathKey(workspaceRoot);
    if (!data.byWorkspace[key]) {
      data.byWorkspace[key] = { bindings: {}, dismissedAuto: {} };
    }
    const ws = data.byWorkspace[key];

    // Enforce strict 1:1 — remove any other segment currently pointing to the same conversationId
    let reassignedFromSegmentId = null;
    for (const [otherSegId, rec] of Object.entries(ws.bindings)) {
      if (otherSegId !== segId && rec.conversationId === convId) {
        reassignedFromSegmentId = otherSegId;
        delete ws.bindings[otherSegId];
      }
    }

    const now = Date.now();
    const existing = ws.bindings[segId];
    ws.bindings[segId] = {
      segmentId: segId,
      stepId: typeof stepId === 'number' && Number.isFinite(stepId) ? stepId : parseInt(segId.split('.')[0], 10) || 0,
      segmentTitle: String(segmentTitle || existing?.segmentTitle || '').trim(),
      conversationId: convId,
      title: String(title || '').trim(),
      source: source === 'launched' ? 'launched' : 'manual',
      createdAt: existing && existing.conversationId === convId ? existing.createdAt : now,
      updatedAt: now,
    };

    // Clear dismissal if user explicitly binds this conversation to this segment
    if (Array.isArray(ws.dismissedAuto[segId])) {
      ws.dismissedAuto[segId] = ws.dismissedAuto[segId].filter((id) => id !== convId);
      if (ws.dismissedAuto[segId].length === 0) delete ws.dismissedAuto[segId];
    }

    await this.save(data);
    return { binding: ws.bindings[segId], reassignedFromSegmentId };
  }

  async unbindSegment(workspaceRoot, segmentId, { dismissConversationId = '' } = {}) {
    const segId = String(segmentId || '').trim();
    if (!segId) throw new Error('segmentId 不能为空');

    const data = await this.load();
    const key = normalizePathKey(workspaceRoot);
    if (!data.byWorkspace[key]) {
      data.byWorkspace[key] = { bindings: {}, dismissedAuto: {} };
    }
    const ws = data.byWorkspace[key];
    const prev = ws.bindings[segId];
    delete ws.bindings[segId];

    const toDismiss = String(dismissConversationId || prev?.conversationId || '').trim();
    if (toDismiss) {
      const cur = Array.isArray(ws.dismissedAuto[segId]) ? ws.dismissedAuto[segId] : [];
      if (!cur.includes(toDismiss)) cur.push(toDismiss);
      ws.dismissedAuto[segId] = cur.slice(-20);
    }

    await this.save(data);
    return { removed: prev || null };
  }
}

async function resolveTargetWorkspaceProjectId(rootPath, { convMeta, convMap, convClient, currentConvWorkspace }) {
  const rootKey = normalizePathKey(rootPath);
  const currentWsMatches =
    !currentConvWorkspace || normalizePathKey(currentConvWorkspace) === rootKey;

  if (currentWsMatches && convMeta?.projectId) {
    return convMeta.projectId;
  }

  // 1. Check byProjectId map
  if (convMap?.byProjectId && typeof convMap.byProjectId === 'object') {
    for (const [pid, entry] of Object.entries(convMap.byProjectId)) {
      if (entry?.workspacePath && normalizePathKey(entry.workspacePath) === rootKey) {
        return pid;
      }
    }
  }

  // 2. Check byConversation map entries for this workspace
  const matchingConvIds = [];
  if (convMap?.byConversation && typeof convMap.byConversation === 'object') {
    const entries = Object.entries(convMap.byConversation)
      .filter(([, entry]) => entry?.workspacePath && normalizePathKey(entry.workspacePath) === rootKey)
      .sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));

    for (const [cid, entry] of entries) {
      if (typeof entry?.projectId === 'string' && entry.projectId.trim()) {
        return entry.projectId.trim();
      }
      matchingConvIds.push(cid);
    }
  }

  // 3. Query ConversationService for current conversation (if workspace matches) or most recent tracked conv in workspace
  if (convClient?.isAvailable()) {
    const probeIds = [];
    if (currentWsMatches && convMeta?.conversationId) probeIds.push(convMeta.conversationId);
    for (const cid of matchingConvIds.slice(0, 2)) {
      if (!probeIds.includes(cid)) probeIds.push(cid);
    }
    for (const cid of probeIds) {
      const res = await convClient.getConversation(cid);
      if (res.ok && res.conversation?.projectId) {
        return res.conversation.projectId;
      }
    }
  }

  return '';
}

function buildValidSegmentsMap(workspaceData) {
  const map = new Map();
  if (!workspaceData?.found || !Array.isArray(workspaceData.steps)) return map;
  for (const step of workspaceData.steps) {
    for (const seg of step.segments || []) {
      if (!seg?.id) continue;
      map.set(seg.id, {
        segmentId: seg.id,
        stepId: step.id,
        stepTitle: step.title || '',
        segmentTitle: seg.title || '',
        status: seg.status || 'planned',
      });
    }
  }
  return map;
}

function computeSessionsSignature(currentConversationId, sessionsBySegment) {
  const h = crypto.createHash('sha1');
  h.update(currentConversationId || '');
  h.update('\0');
  const keys = Object.keys(sessionsBySegment).sort();
  for (const k of keys) {
    const s = sessionsBySegment[k];
    h.update(
      `${k}|${s.conversationId}|${s.runState}|${s.source}|${s.title}|${s.isCurrentConversation ? 1 : 0}|${s.archived ? 1 : 0}\0`,
    );
  }
  return h.digest('hex').slice(0, 16);
}

export async function resolveWorkspaceSessions({
  rootPath,
  workspaceData,
  convMeta,
  convMap,
  currentConvWorkspace = '',
  sessionStore,
  convClient,
  forceRefresh = false,
  includeProjectConversations = false,
}) {
  const currentConversationId = convMeta?.conversationId || '';
  const rootKey = normalizePathKey(rootPath);
  const resolvedCurrentWs = currentConvWorkspace ? await resolveDirectory(currentConvWorkspace) : null;
  const workspaceMatchesCurrent =
    !resolvedCurrentWs || normalizePathKey(resolvedCurrentWs) === rootKey;

  const lsApiAvailable = Boolean(convClient?.isAvailable());
  const validSegments = buildValidSegmentsMap(workspaceData);
  const validSegmentIds = new Set(validSegments.keys());

  const [wsStoreEntry, targetProjectId] = await Promise.all([
    sessionStore.getWorkspaceEntry(rootPath),
    resolveTargetWorkspaceProjectId(rootPath, {
      convMeta,
      convMap,
      convClient,
      currentConvWorkspace: resolvedCurrentWs || '',
    }),
  ]);

  // Build unified candidate pool keyed by conversationId
  const candidatesById = new Map();

  // A. Seed from hook-tracked conversations belonging to this workspace
  if (convMap?.byConversation && typeof convMap.byConversation === 'object') {
    for (const [cid, entry] of Object.entries(convMap.byConversation)) {
      if (!entry?.workspacePath || normalizePathKey(entry.workspacePath) !== rootKey) continue;
      candidatesById.set(cid, {
        id: cid,
        projectId: entry.projectId || targetProjectId || '',
        title: entry.firstUserInput || entry.lastUserInput || '',
        summary: entry.lastUserInput || entry.firstUserInput || '',
        firstUserInput: entry.firstUserInput || '',
        lastUserInput: entry.lastUserInput || '',
        detectedSegmentId: entry.detectedSegmentId || '',
        metadataTags: [],
        annotationTags: [],
        runState: normalizeRunState('', entry.runHint),
        archived: false,
        missing: false,
        createdAt: entry.createdAt || entry.updatedAt || 0,
        updatedAt: entry.updatedAt || 0,
      });
    }
  }

  // B. Enrich with authoritative ConversationService/ListConversations for targetProjectId
  if (lsApiAvailable && targetProjectId) {
    const listed = await convClient.listConversations({
      projectId: targetProjectId,
      pageSize: 80,
      includeArchived: false,
      forceRefresh,
    });
    if (listed.ok) {
      for (const conv of listed.conversations) {
        const existing = candidatesById.get(conv.id);
        candidatesById.set(conv.id, {
          ...(existing || {}),
          id: conv.id,
          projectId: conv.projectId || targetProjectId,
          title: conv.title || existing?.title || '',
          summary: conv.summary || existing?.summary || '',
          firstUserInput: existing?.firstUserInput || '',
          lastUserInput: existing?.lastUserInput || '',
          detectedSegmentId: existing?.detectedSegmentId || '',
          metadataTags: conv.metadataTags,
          annotationTags: conv.annotationTags,
          runState: conv.runState,
          archived: conv.archived,
          missing: false,
          createdAt: conv.createdAt || existing?.createdAt || 0,
          updatedAt: conv.updatedAt || existing?.updatedAt || 0,
        });
      }
    }
  }

  // C. Ensure explicitly stored bindings have live status (even if archived, older than top 80, or deleted)
  const storedBindings = wsStoreEntry.bindings || {};
  if (lsApiAvailable) {
    const missingFromPool = Object.values(storedBindings)
      .map((b) => b.conversationId)
      .filter((cid) => cid && !candidatesById.has(cid));
    if (missingFromPool.length > 0) {
      await Promise.all(
        missingFromPool.slice(0, 12).map(async (cid) => {
          const res = await convClient.getConversation(cid, { forceRefresh });
          if (res.ok && res.conversation) {
            const c = res.conversation;
            candidatesById.set(cid, {
              id: c.id,
              projectId: c.projectId || targetProjectId,
              title: c.title,
              summary: c.summary,
              firstUserInput: '',
              lastUserInput: '',
              detectedSegmentId: '',
              metadataTags: c.metadataTags,
              annotationTags: c.annotationTags,
              runState: c.runState,
              archived: c.archived,
              missing: false,
              createdAt: c.createdAt,
              updatedAt: c.updatedAt,
            });
          } else if (res.missing) {
            candidatesById.set(cid, {
              id: cid,
              projectId: targetProjectId,
              title: '',
              summary: '',
              firstUserInput: '',
              lastUserInput: '',
              detectedSegmentId: '',
              metadataTags: [],
              annotationTags: [],
              runState: 'missing',
              archived: false,
              missing: true,
              createdAt: 0,
              updatedAt: 0,
            });
          }
        }),
      );
    }
  }

  // D. Ensure currentConversationId itself is in candidate pool if workspace matches
  if (workspaceMatchesCurrent && currentConversationId && !candidatesById.has(currentConversationId)) {
    if (lsApiAvailable) {
      const res = await convClient.getConversation(currentConversationId, { forceRefresh });
      if (res.ok && res.conversation) {
        const c = res.conversation;
        candidatesById.set(c.id, {
          id: c.id,
          projectId: c.projectId || targetProjectId,
          title: c.title,
          summary: c.summary,
          firstUserInput: '',
          lastUserInput: '',
          detectedSegmentId: '',
          metadataTags: c.metadataTags,
          annotationTags: c.annotationTags,
          runState: c.runState,
          archived: c.archived,
          missing: false,
          createdAt: c.createdAt,
          updatedAt: c.updatedAt,
        });
      }
    }
  }

  // 1. Apply stored manual/launched bindings first (strict 1:1)
  const sessionsBySegment = {};
  const boundSegmentByConvId = new Map();

  for (const [segId, binding] of Object.entries(storedBindings)) {
    if (validSegmentIds.size > 0 && !validSegmentIds.has(segId)) continue;
    const live = candidatesById.get(binding.conversationId);
    const segMeta = validSegments.get(segId);
    const runState = live ? live.runState : 'unknown';
    const title =
      live?.title ||
      binding.title ||
      buildSegmentSessionTitle(segId, segMeta?.segmentTitle || binding.segmentTitle);

    sessionsBySegment[segId] = {
      segmentId: segId,
      stepId: segMeta?.stepId ?? binding.stepId,
      conversationId: binding.conversationId,
      title,
      summary: live?.summary || '',
      runState,
      source: binding.source,
      isCurrentConversation: Boolean(currentConversationId && binding.conversationId === currentConversationId),
      archived: Boolean(live?.archived),
      updatedAt: live?.updatedAt || binding.updatedAt || binding.createdAt,
      createdAt: live?.createdAt || binding.createdAt,
    };
    boundSegmentByConvId.set(binding.conversationId, segId);
  }

  // 2. Auto-discover existing construction conversations for unbound segments
  const dismissedAuto = wsStoreEntry.dismissedAuto || {};
  const autoMatchesBySeg = new Map();

  for (const cand of candidatesById.values()) {
    if (cand.missing || cand.archived) continue;
    if (boundSegmentByConvId.has(cand.id)) continue;

    const match = detectSegmentMatchForCandidate(cand, validSegmentIds);
    if (!match) continue;

    const { segmentId, confidence } = match;
    if (sessionsBySegment[segmentId]) continue; // Already explicitly bound
    const dismissedList = dismissedAuto[segmentId];
    if (Array.isArray(dismissedList) && dismissedList.includes(cand.id)) continue;

    const prevBest = autoMatchesBySeg.get(segmentId);
    const score = (c, conf) => [
      conf,
      c.runState === 'running' ? 2 : c.runState === 'cancelling' ? 1 : 0,
      c.updatedAt || 0,
    ];
    const isBetter = () => {
      if (!prevBest) return true;
      const a = score(cand, confidence);
      const b = score(prevBest.cand, prevBest.confidence);
      for (let i = 0; i < a.length; i += 1) {
        if (a[i] !== b[i]) return a[i] > b[i];
      }
      return false;
    };
    if (isBetter()) {
      autoMatchesBySeg.set(segmentId, { cand, confidence });
    }
  }

  for (const [segId, { cand }] of autoMatchesBySeg.entries()) {
    if (boundSegmentByConvId.has(cand.id)) continue;
    const segMeta = validSegments.get(segId);
    sessionsBySegment[segId] = {
      segmentId: segId,
      stepId: segMeta?.stepId ?? (parseInt(segId.split('.')[0], 10) || 0),
      conversationId: cand.id,
      title: cand.title || buildSegmentSessionTitle(segId, segMeta?.segmentTitle || ''),
      summary: cand.summary || '',
      runState: cand.runState,
      source: 'auto',
      isCurrentConversation: Boolean(currentConversationId && cand.id === currentConversationId),
      archived: Boolean(cand.archived),
      updatedAt: cand.updatedAt || cand.createdAt || 0,
      createdAt: cand.createdAt || cand.updatedAt || 0,
    };
    boundSegmentByConvId.set(cand.id, segId);
  }

  // 3. Identify if the current conversation corresponds to a bound segment in this workspace
  let currentBoundSegment = null;
  if (currentConversationId) {
    const segId = boundSegmentByConvId.get(currentConversationId);
    if (segId) {
      const segMeta = validSegments.get(segId);
      currentBoundSegment = {
        stepId: segMeta?.stepId ?? sessionsBySegment[segId]?.stepId ?? 0,
        segmentId: segId,
        segmentTitle: segMeta?.segmentTitle || '',
      };
    }
  }

  const sessionsSignature = computeSessionsSignature(currentConversationId, sessionsBySegment);

  const sessionContext = {
    currentConversationId,
    currentConversationWorkspace: resolvedCurrentWs || '',
    workspaceMatchesCurrent,
    targetProjectId,
    lsApiAvailable,
    sessionsBySegment,
    currentBoundSegment,
    sessionsSignature,
  };

  if (!includeProjectConversations) {
    return { sessionContext };
  }

  const projectConversations = Array.from(candidatesById.values())
    .filter((c) => !c.missing && !c.archived)
    .map((c) => ({
      id: c.id,
      title: c.title || c.summary || `会话 ${c.id.slice(0, 8)}`,
      summary: c.summary || '',
      runState: c.runState,
      updatedAt: c.updatedAt || c.createdAt || 0,
      isCurrentConversation: Boolean(currentConversationId && c.id === currentConversationId),
      boundSegmentId: boundSegmentByConvId.get(c.id) || null,
    }))
    .sort((a, b) => {
      if (a.isCurrentConversation !== b.isCurrentConversation) return a.isCurrentConversation ? -1 : 1;
      const aRun = a.runState === 'running' ? 1 : 0;
      const bRun = b.runState === 'running' ? 1 : 0;
      if (aRun !== bRun) return bRun - aRun;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    })
    .slice(0, 60);

  return { sessionContext, projectConversations };
}
