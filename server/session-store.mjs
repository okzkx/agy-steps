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

export function buildStepSessionTitle(stepId, stepTitle) {
  const id = stepId != null ? String(stepId).trim() : '';
  const title = String(stepTitle || '').trim();
  const full = title ? `整步 ${id} · ${title}` : `整步 ${id}`;
  return full.length > 72 ? `${full.slice(0, 71)}…` : full;
}

export function buildStepSessionTags(stepId) {
  const id = stepId != null ? String(stepId).trim() : '';
  return id ? ['agy-steps', `step:${id}`] : ['agy-steps'];
}

export function buildDefaultStepBranch(stepId) {
  const id = stepId != null ? String(stepId).trim() : '';
  return id ? `step/${id}` : '';
}

export function buildDefaultSegmentBranch(segmentId) {
  const id = String(segmentId || '').trim();
  return id ? `step/${id}` : '';
}

export function buildConstructionPrompt({
  segmentId,
  segmentTitle,
  stepId,
  stepTitle,
  planDoc,
  readmePath,
  summary,
  branchName,
  stepBranchName,
  tasks,
}) {
  const segId = String(segmentId || '').trim();
  const resolvedStepId =
    stepId != null
      ? stepId
      : /^\d+\.\d+$/.test(segId)
        ? parseInt(segId.split('.')[0], 10)
        : null;
  const defaultSegBranch = buildDefaultSegmentBranch(segId);
  const segBranch = String(branchName || '').trim() || defaultSegBranch;
  const stepBranch =
    String(stepBranchName || '').trim() ||
    (resolvedStepId != null ? buildDefaultStepBranch(resolvedStepId) : '');

  const lines = [`/step-work ${segId}`];
  lines.push('');
  const stepPart =
    resolvedStepId != null
      ? stepTitle
        ? `步骤 ${resolvedStepId}：${stepTitle}`
        : `步骤 ${resolvedStepId}`
      : '';
  lines.push(
    `中步骤（分段）：${segId} ${segmentTitle || ''}${stepPart ? `（${stepPart}）` : ''}`.trim(),
  );
  if (stepBranch) lines.push(`大步骤分支：${stepBranch}（从 main 分叉，若不存在则自动创建）`);
  if (segBranch) {
    lines.push(
      segBranch !== defaultSegBranch
        ? `中步骤分支：${segBranch}（接续已有分支）`
        : `中步骤分支：${segBranch}（从 ${stepBranch || 'main'} 分叉，若已存在则直接接续）`,
    );
  }
  if (planDoc) lines.push(`施工计划：${planDoc}`);
  if (readmePath) lines.push(`段 README：${readmePath}`);
  if (summary) lines.push(`目标摘要：${summary}`);

  const cleanTasks = Array.isArray(tasks)
    ? tasks
        .filter((t) => t && typeof t.id === 'string' && t.id.trim())
        .map((t) => ({ id: t.id.trim(), plan: String(t.plan || '').trim() }))
    : [];

  lines.push('');
  if (cleanTasks.length > 0) {
    lines.push(`小步骤拆解（共 ${cleanTasks.length} 步，每小步 1:1 对应一笔直接提交）：`);
    for (const t of cleanTasks) {
      lines.push(t.plan ? `- ${t.id}：${t.plan}` : `- ${t.id}`);
    }
    lines.push('');
  }

  lines.push('执行与提交规范：');
  lines.push(
    `1. 按两级分支结构推进：大步骤先从 \`main\` 分叉出 \`${stepBranch || 'step/<N>'}\`，本中步骤 \`${segId}\` 从大步骤分支再分叉出 \`${segBranch}\`（已有分支直接接续；非 Git 仓库自动退化为纯文档模式）。`,
  );
  lines.push(
    `2. 每个小步骤 \`${segId}.K\` 按「实现 → 独立验收（含实跑与视觉验收）→ 直接在 \`${segBranch}\` 上单笔提交」闭环推进；不再为 \`${segId}.K\` 单独新建文档或子文件夹，小步骤摘要记在段 \`${segId}\` README，大白话记录改动要点、关键落点文件与验收结果写入该笔 commit 正文，标题统一使用 \`type(${segId}.K): 摘要\`。`,
  );
  lines.push(
    `3. 全部小步骤与整段回归验收通过后，用大白话列出结果与证据并给出「是否通过并执行 \`/step-finish ${segId}\` 合回 \`${stepBranch || 'main'}\`」编号选择（默认推荐放第 1 项，不提前把文档改完结）。`,
  );
  lines.push(
    '4. **3 分钟超时自动按默认推进**：凡需要用户做方案选择或判断验收是否通过，禁止使用无超时的阻塞询问；统一在正文给出编号选项（默认项为第 1 项）并用 3 分钟定时唤醒（`DurationSeconds: 180`、`TimerCondition: "any"`），3 分钟内有回复按用户意见办，未回复则自动按默认项继续完成直至 `/step-finish` 收官，确保无人值守不会中途断掉。',
  );
  lines.push(
    '5. **全程用大白话写清**：施工计划、段文档摘要、commit 标题与正文以及汇报均用普通人一眼看懂的大白话，不堆术语或代码符号墙。',
  );
  return lines.join('\n');
}

export function buildStepLaunchPrompt({
  stepId,
  stepTitle = '',
  stepBranchName = '',
  readmePath = '',
  summary = '',
  pendingSegments = [],
}) {
  const stepBranch = String(stepBranchName || '').trim() || buildDefaultStepBranch(stepId);
  const lines = [`/step-work ${stepId}`];
  lines.push('');
  lines.push(`大步骤：步骤 ${stepId}${stepTitle ? ` · ${stepTitle}` : ''}`);
  if (stepBranch) lines.push(`大步骤分支：${stepBranch}（从 main 分叉，若已存在则直接接续）`);
  if (readmePath) lines.push(`步骤 README：${readmePath}`);
  if (summary) lines.push(`目标摘要：${summary}`);

  const cleanPending = Array.isArray(pendingSegments)
    ? pendingSegments.filter((s) => s && s.id)
    : [];
  if (cleanPending.length > 0) {
    lines.push('');
    lines.push(`待推进中步骤（共 ${cleanPending.length} 段）：`);
    for (const seg of cleanPending) {
      lines.push(`- ${seg.id} ${seg.title || ''}`.trim());
    }
  }

  lines.push('');
  lines.push('执行规范：');
  lines.push(
    `1. 从 \`main\` 分叉并切换到 \`${stepBranch}\`（已存在则直接接续），按顺序为每个未完成中步骤 \`N.M\` 从 \`${stepBranch}\` 分叉出 \`step/N.M\`，小步骤 \`N.M.K\` 在 \`step/N.M\` 上直接单笔提交。`,
  );
  lines.push(
    `2. 每个中步骤验收通过后，同步该段文档为收官并用 \`git merge --no-ff\` 合并回 \`${stepBranch}\`（删除已合入的 \`step/N.M\`），下一段再从更新后的 \`${stepBranch}\` 分叉。`,
  );
  lines.push(
    `3. 本大步骤全部中步骤在 \`${stepBranch}\` 汇总并跑完回归后，给出大白话整步验收选择（默认项为通过并执行 \`/step-finish ${stepId}\` 合并回 \`main\`）。`,
  );
  lines.push(
    '4. **3 分钟超时自动按默认推进**：执行期间凡遇待定方案选择或验收「是否通过」判断，禁止使用无超时的阻塞询问；统一在正文给编号选项（默认项放第 1 项）并设 3 分钟定时唤醒，3 分钟未回复自动按默认项执行直至整步收官，确保无人值守完整做完不中断。全程使用大白话记录。',
  );
  return lines.join('\n');
}

export function buildStepFinishCommand({ stepId, segmentId } = {}) {
  const segId = String(segmentId || '').trim();
  if (segId) return `/step-finish ${segId}`;
  if (stepId != null && String(stepId).trim()) return `/step-finish ${String(stepId).trim()}`;
  return '/step-finish';
}

export function buildMergeChainCommand({
  branchName,
  commitSha,
  baseBranch = 'main',
  segmentId,
  segmentTitle = '',
}) {
  const target = String(baseBranch || 'main').trim() || 'main';
  const title = String(segmentTitle || '').trim();
  const msg = title ? `feat(${segmentId}): ${title}` : `feat(${segmentId}): 收官合入`;
  return `/merge-chain --source ${branchName} --commit ${commitSha} --target ${target} --message "${msg}"`;
}

export function buildCloseoutPrompt({
  segmentId,
  segmentTitle = '',
  stepId,
  stepTitle = '',
  branchName,
  stepBranchName = '',
  targetBranch = '',
  baseBranch = 'main',
  commitSha = '',
  readmePath = '',
  stepReadmePath = '',
  roadmapDoc = '',
  planDoc = '',
}) {
  const segId = String(segmentId || '').trim();
  const title = String(segmentTitle || '').trim();
  const resolvedStepId =
    stepId != null
      ? stepId
      : /^\d+\.\d+$/.test(segId)
        ? parseInt(segId.split('.')[0], 10)
        : null;
  const sourceBranch = String(branchName || '').trim() || buildDefaultSegmentBranch(segId);
  const resolvedTarget =
    String(targetBranch || '').trim() ||
    String(stepBranchName || '').trim() ||
    (resolvedStepId != null ? buildDefaultStepBranch(resolvedStepId) : '') ||
    String(baseBranch || 'main').trim() ||
    'main';
  const isTrunkTarget = /^(?:main|master|develop)$/i.test(resolvedTarget);
  const msg = title ? `feat(${segId}): ${title}` : `feat(${segId}): 收官合入`;

  const lines = [
    `/step-finish ${segId}`,
    '',
    `请对中步骤（分段）${segId}${title ? ` ${title}` : ''}${
      resolvedStepId != null ? `（步骤 ${resolvedStepId}${stepTitle ? `：${stepTitle}` : ''}）` : ''
    }执行验收收官并合并回 ${resolvedTarget}：`,
    `- 源分支：${sourceBranch} → 目标分支：${resolvedTarget}${
      commitSha ? `（当前分支最新提交：${commitSha}）` : ''
    }`,
  ];
  if (readmePath) lines.push(`- 段 README：${readmePath}`);
  if (stepReadmePath) lines.push(`- 步骤 README：${stepReadmePath}`);
  if (roadmapDoc) lines.push(`- 路线图：${roadmapDoc}`);
  if (planDoc) lines.push(`- 施工计划：${planDoc}`);

  lines.push('');
  lines.push('收官执行步骤（按 /step-finish 规范顺序执行）：');
  lines.push(
    `1. **检查与验收**：确认当前处于 \`${sourceBranch}\` 且工作区干净（有未提交变更先核对提交），复核本段所有小步骤 \`${segId}.K\` 已实现并验收通过。`,
  );
  lines.push(
    `2. **大白话同步段文档**：更新段 \`${segId}\` README（\`status: completed\` / \`status_label: 收官\`、\`## 结果\` 与小步摘要）、步骤 README 段列表与路线图 \`next_segment\` 指针（注意：${
      isTrunkTarget
        ? '仅同步本段状态，若大步骤还有未完成段则步骤保持进行中'
        : `大步骤 \`步骤 ${resolvedStepId}\` 在全部中步骤合入 \`${resolvedTarget}\` 并执行 \`/step-finish ${resolvedStepId}\` 前保持进行中`
    }）；如有改动则在 \`${sourceBranch}\` 提交 \`docs(${segId}): 同步段收官文档\`。`,
  );
  lines.push(
    `3. **保留分支结构合入目标分支**：切换到 \`${resolvedTarget}\`（兼容旧单级历史时若无大步骤分支且明确合主干则合入 \`${baseBranch || 'main'}\`），执行 \`git merge --no-ff ${sourceBranch}\`（标题 \`${msg}\`，正文列出本段合入提交清单），合入后用 \`git branch -d ${sourceBranch}\` 安全删除已合入的中步骤分支；${
      isTrunkTarget ? '合入主干后按需推送。' : '中步骤合入大步骤分支默认不推送远端，留待整步收官时统一合并回 main 并推送。'
    }`,
  );
  return lines.join('\n');
}

export function buildStepFinishPrompt({
  stepId,
  stepTitle = '',
  branchName = '',
  baseBranch = 'main',
  commitSha = '',
  stepReadmePath = '',
  roadmapDoc = '',
  mergedSegmentCount = 0,
  totalSegmentCount = 0,
  activeSegmentBranches = [],
}) {
  const sourceBranch = String(branchName || '').trim() || buildDefaultStepBranch(stepId);
  const targetBranch = String(baseBranch || 'main').trim() || 'main';
  const title = String(stepTitle || '').trim();
  const msg = title
    ? `feat(step-${stepId}): 步骤 ${stepId} ${title} 全段收官`
    : `feat(step-${stepId}): 步骤 ${stepId} 全段收官`;

  const lines = [
    `/step-finish ${stepId}`,
    '',
    `请对大步骤「步骤 ${stepId}${title ? ` · ${title}` : ''}」执行整步验收并合并回 ${targetBranch}：`,
    `- 源分支：${sourceBranch} → 目标主干：${targetBranch}${
      commitSha ? `（当前最新提交：${commitSha}）` : ''
    }`,
  ];
  if (totalSegmentCount > 0) {
    lines.push(`- 中步骤合入参考：${mergedSegmentCount}/${totalSegmentCount} 段`);
  }
  if (Array.isArray(activeSegmentBranches) && activeSegmentBranches.length > 0) {
    lines.push(`- 注意：检测到尚未合入的关联子分支 ${activeSegmentBranches.join('、')}，请先确认是否需先执行对应段 /step-finish。`);
  }
  if (stepReadmePath) lines.push(`- 步骤 README：${stepReadmePath}`);
  if (roadmapDoc) lines.push(`- 路线图：${roadmapDoc}`);

  lines.push('');
  lines.push('整步收官执行步骤（按 /step-finish 规范顺序执行）：');
  lines.push(
    `1. **全段完备性与回归验收**：确认步骤 ${stepId} 下的所有中步骤均已完成并合入 \`${sourceBranch}\`（无残留未合入 \`step/${stepId}.*\` 分支），在 \`${sourceBranch}\` 上跑一轮整步构建/测试回归。`,
  );
  lines.push(
    `2. **大白话同步整步收官文档**：更新步骤 ${stepId} README（\`status: completed\` / \`status_label: 全段收官\` 与整步总结）及路线图（更新 \`current_step\` 与 \`next_segment\`），如有改动在 \`${sourceBranch}\` 提交 \`docs(step-${stepId}): 同步步骤 ${stepId} 全段收官文档\`。`,
  );
  lines.push(
    `3. **保留分支结构合并回 ${targetBranch}**：切换到 \`${targetBranch}\`，执行 \`git merge --no-ff ${sourceBranch}\`（标题 \`${msg}\`，正文按 \`合入步骤 ${stepId} 共 M 个分段：\` 列出各中步骤合并提交），用 \`git branch -d ${sourceBranch}\` 安全删除大步骤分支，并推送 \`${targetBranch}\`（若未配置远端或加 \`no-push\` 则跳过推送）。`,
  );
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
    { re: /\/step-(?:work|finish)\b[^\r\n]*?(?:^|[\s:：#])(\d+\.\d+)(?!\.\d)\b/i, confidence: 99 },
    { re: /\/branch-execute\b[^\r\n]*?\bbranch=(?:goal|step|seg|segment|feat|fix)\/(\d+\.\d+)(?!\.\d)\b/i, confidence: 98 },
    { re: /\bbranch=(?:goal|step|seg|segment|feat|fix)\/(\d+\.\d+)(?!\.\d)\b/i, confidence: 96 },
    { re: /\/branch-execute\b[^\r\n]*?(?:[\/\\](\d+\.\d+)-|(?:^|[\s:：#])(\d+\.\d+)(?!\.\d)\b)/i, confidence: 95 },
    { re: /\/plan-execute\s+(\d+\.\d+)(?!\.\d)\b/i, confidence: 95 },
    { re: /\b(?:branch|plan)[\s_-]+execute\b[^\r\n]*?(?:goal\/|step\/|中步骤\s*|分段\s*|段\s*)?(\d+\.\d+)(?!\.\d)\b/i, confidence: 90 },
    { re: /\b(?:step|goal)\/(\d+\.\d+)(?!\.\d)\b/i, confidence: 88 },
    { re: /(?:中步骤（分段）|中步骤|施工分段|施工|分段|segment)\s*[:：#]?\s*(\d+\.\d+)(?!\.\d)\b/i, confidence: 85 },
    { re: /^\[?(\d+\.\d+)(?!\.\d)\]?(?:\s*[·\-—:：]|\s+)/, confidence: 80 },
  ];

  for (const { re, confidence } of patterns) {
    const m = s.match(re);
    const segId = m ? m[1] || m[2] : '';
    if (segId) {
      if (!validSegmentIds || validSegmentIds.has(segId)) {
        return { segmentId: segId, confidence };
      }
    }
  }
  return null;
}

export function sanitizeSingleLineTitle(text, maxLen = 72) {
  const s = String(text || '');
  if (!s.trim()) return '';
  const firstLine =
    s
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .find(Boolean) || '';
  if (!firstLine) return '';
  return firstLine.length > maxLen ? `${firstLine.slice(0, maxLen - 1)}…` : firstLine;
}

export function isRawPromptLikeText(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  const firstLine = s.split(/\r?\n/)[0].trim();
  if (/^\/[a-zA-Z][a-zA-Z0-9_-]*(?:\s|$)/.test(firstLine)) return true;
  if (/(?:^|\s)branch=(?:goal|step|seg|segment|feat|fix)\/\d+(?:\.\d+)?/i.test(firstLine)) return true;
  if (/\.agents[\/\\]docs[\/\\]开发步骤[\/\\]/i.test(firstLine)) return true;
  if (/^(?:大步骤|中步骤（分段）|施工计划|段\s*README|步骤\s*README|执行与提交规范)\s*[:：]/.test(firstLine)) return true;
  return false;
}

function pickReadableSessionTitle(candidate) {
  if (!candidate || typeof candidate !== 'object') return '';
  if (typeof candidate.annotationTitle === 'string' && candidate.annotationTitle.trim()) {
    return sanitizeSingleLineTitle(candidate.annotationTitle);
  }
  if (
    typeof candidate.title === 'string' &&
    candidate.title.trim() &&
    !isRawPromptLikeText(candidate.title)
  ) {
    return sanitizeSingleLineTitle(candidate.title);
  }
  if (
    typeof candidate.firstUserInput === 'string' &&
    candidate.firstUserInput.trim() &&
    !isRawPromptLikeText(candidate.firstUserInput)
  ) {
    return sanitizeSingleLineTitle(candidate.firstUserInput);
  }
  if (
    typeof candidate.summary === 'string' &&
    candidate.summary.trim() &&
    !isRawPromptLikeText(candidate.summary)
  ) {
    return sanitizeSingleLineTitle(candidate.summary);
  }
  return '';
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
    candidate.annotationTitle,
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

  const annotationTitle = typeof ann.title === 'string' ? ann.title.trim() : '';
  const summary = typeof st.summary === 'string' ? st.summary.trim() : '';
  const title =
    annotationTitle || (!isRawPromptLikeText(summary) ? sanitizeSingleLineTitle(summary) : '');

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
    annotationTitle,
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
      `${k}|${s.conversationId}|${s.runState}|${s.source}|${s.title}|${s.isCurrentConversation ? 1 : 0}|${s.archived ? 1 : 0}|${s.pinned ? 1 : 0}\0`,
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
  let resolvedTargetProjectId = targetProjectId;
  const metaCurrentTitle =
    typeof convMeta?.conversationTitle === 'string' ? convMeta.conversationTitle.trim() : '';

  // A. Seed from hook-tracked conversations belonging to this workspace
  if (convMap?.byConversation && typeof convMap.byConversation === 'object') {
    for (const [cid, entry] of Object.entries(convMap.byConversation)) {
      if (!entry?.workspacePath || normalizePathKey(entry.workspacePath) !== rootKey) continue;
      const hookTitle =
        (typeof entry.title === 'string' && entry.title.trim()) ||
        (cid === currentConversationId ? metaCurrentTitle : '') ||
        '';
      candidatesById.set(cid, {
        id: cid,
        projectId: entry.projectId || resolvedTargetProjectId || '',
        annotationTitle: hookTitle,
        title: hookTitle,
        summary: entry.lsSummary || entry.lastUserInput || entry.firstUserInput || '',
        firstUserInput: entry.firstUserInput || '',
        lastUserInput: entry.lastUserInput || '',
        detectedSegmentId: entry.detectedSegmentId || '',
        metadataTags: [],
        annotationTags: [],
        runState: normalizeRunState('', entry.runHint),
        archived: Boolean(entry.archived),
        pinned: Boolean(entry.pinned),
        missing: false,
        fromLsApi: false,
        createdAt: entry.createdAt || entry.updatedAt || 0,
        updatedAt: entry.updatedAt || 0,
      });
    }
  }

  // B. Enrich with authoritative ConversationService/ListConversations for targetProjectId
  if (lsApiAvailable && resolvedTargetProjectId) {
    const listed = await convClient.listConversations({
      projectId: resolvedTargetProjectId,
      pageSize: 80,
      includeArchived: false,
      forceRefresh,
    });
    if (listed.ok) {
      for (const conv of listed.conversations) {
        const existing = candidatesById.get(conv.id);
        const annotationTitle = conv.annotationTitle || existing?.annotationTitle || '';
        const title =
          annotationTitle ||
          conv.title ||
          (existing?.title && !isRawPromptLikeText(existing.title) ? existing.title : '');
        candidatesById.set(conv.id, {
          ...(existing || {}),
          id: conv.id,
          projectId: conv.projectId || resolvedTargetProjectId,
          annotationTitle,
          title,
          summary: conv.summary || existing?.summary || '',
          firstUserInput: existing?.firstUserInput || '',
          lastUserInput: existing?.lastUserInput || '',
          detectedSegmentId: existing?.detectedSegmentId || '',
          metadataTags: conv.metadataTags,
          annotationTags: conv.annotationTags,
          runState: conv.runState,
          archived: conv.archived,
          pinned: Boolean(conv.pinned),
          missing: false,
          fromLsApi: true,
          createdAt: conv.createdAt || existing?.createdAt || 0,
          updatedAt: conv.updatedAt || existing?.updatedAt || 0,
        });
      }
    }
  }

  // C. Hydrate stored bindings, currentConversationId, and unhydrated hook candidates via GetConversation
  // (important when a conversation was seeded from hooks before ListConversations ran or wasn't in top 80)
  const storedBindings = wsStoreEntry.bindings || {};
  if (lsApiAvailable) {
    const toHydrate = [];
    const enqueueHydrate = (cid) => {
      if (!cid || toHydrate.includes(cid)) return;
      if (candidatesById.get(cid)?.fromLsApi) return;
      toHydrate.push(cid);
    };

    for (const b of Object.values(storedBindings)) {
      enqueueHydrate(b.conversationId);
    }
    if (workspaceMatchesCurrent && currentConversationId) {
      enqueueHydrate(currentConversationId);
    }
    const unhydratedHook = Array.from(candidatesById.values())
      .filter((c) => !c.fromLsApi)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    for (const c of unhydratedHook) {
      if (toHydrate.length >= 16) break;
      enqueueHydrate(c.id);
    }

    if (toHydrate.length > 0) {
      await Promise.all(
        toHydrate.slice(0, 16).map(async (cid) => {
          const existing = candidatesById.get(cid);
          const res = await convClient.getConversation(cid, { forceRefresh });
          if (res.ok && res.conversation) {
            const c = res.conversation;
            if (!resolvedTargetProjectId && c.projectId) {
              resolvedTargetProjectId = c.projectId;
            }
            const annotationTitle = c.annotationTitle || existing?.annotationTitle || '';
            const title =
              annotationTitle ||
              c.title ||
              (existing?.title && !isRawPromptLikeText(existing.title) ? existing.title : '');
            candidatesById.set(cid, {
              ...(existing || {}),
              id: c.id,
              projectId: c.projectId || existing?.projectId || resolvedTargetProjectId,
              annotationTitle,
              title,
              summary: c.summary || existing?.summary || '',
              firstUserInput: existing?.firstUserInput || '',
              lastUserInput: existing?.lastUserInput || '',
              detectedSegmentId: existing?.detectedSegmentId || '',
              metadataTags: c.metadataTags,
              annotationTags: c.annotationTags,
              runState: c.runState,
              archived: c.archived,
              pinned: Boolean(c.pinned),
              missing: false,
              fromLsApi: true,
              createdAt: c.createdAt || existing?.createdAt || 0,
              updatedAt: c.updatedAt || existing?.updatedAt || 0,
            });
          } else if (res.missing) {
            candidatesById.set(cid, {
              ...(existing || {}),
              id: cid,
              projectId: existing?.projectId || resolvedTargetProjectId,
              annotationTitle: existing?.annotationTitle || '',
              title: existing?.title || '',
              summary: existing?.summary || '',
              firstUserInput: existing?.firstUserInput || '',
              lastUserInput: existing?.lastUserInput || '',
              detectedSegmentId: existing?.detectedSegmentId || '',
              metadataTags: [],
              annotationTags: [],
              runState: 'missing',
              archived: false,
              pinned: false,
              missing: true,
              fromLsApi: true,
              createdAt: existing?.createdAt || 0,
              updatedAt: existing?.updatedAt || 0,
            });
          }
        }),
      );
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
    const liveTitle = pickReadableSessionTitle(live);
    const storedTitle =
      binding.title && !isRawPromptLikeText(binding.title)
        ? sanitizeSingleLineTitle(binding.title)
        : '';
    const title =
      liveTitle ||
      storedTitle ||
      buildSegmentSessionTitle(segId, segMeta?.segmentTitle || binding.segmentTitle);

    sessionsBySegment[segId] = {
      segmentId: segId,
      stepId: segMeta?.stepId ?? binding.stepId,
      conversationId: binding.conversationId,
      title,
      summary: sanitizeSingleLineTitle(live?.summary || '', 120),
      runState,
      source: binding.source,
      isCurrentConversation: Boolean(currentConversationId && binding.conversationId === currentConversationId),
      archived: Boolean(live?.archived),
      pinned: Boolean(live?.pinned),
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
    const title =
      pickReadableSessionTitle(cand) ||
      buildSegmentSessionTitle(segId, segMeta?.segmentTitle || '');
    sessionsBySegment[segId] = {
      segmentId: segId,
      stepId: segMeta?.stepId ?? (parseInt(segId.split('.')[0], 10) || 0),
      conversationId: cand.id,
      title,
      summary: sanitizeSingleLineTitle(cand.summary || '', 120),
      runState: cand.runState,
      source: 'auto',
      isCurrentConversation: Boolean(currentConversationId && cand.id === currentConversationId),
      archived: Boolean(cand.archived),
      pinned: Boolean(cand.pinned),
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
    targetProjectId: resolvedTargetProjectId,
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
    .map((c) => {
      const boundSegId = boundSegmentByConvId.get(c.id) || null;
      const boundTitle = boundSegId ? sessionsBySegment[boundSegId]?.title || '' : '';
      const detectedSegMeta =
        !boundSegId && c.detectedSegmentId ? validSegments.get(c.detectedSegmentId) : null;
      const detectedSegTitle = detectedSegMeta
        ? buildSegmentSessionTitle(detectedSegMeta.segmentId, detectedSegMeta.segmentTitle)
        : '';
      const displayTitle =
        pickReadableSessionTitle(c) ||
        boundTitle ||
        detectedSegTitle ||
        sanitizeSingleLineTitle(c.summary || c.firstUserInput || '') ||
        `会话 ${c.id.slice(0, 8)}`;

      return {
        id: c.id,
        title: displayTitle,
        summary: sanitizeSingleLineTitle(c.summary || '', 120),
        runState: c.runState,
        pinned: Boolean(c.pinned),
        updatedAt: c.updatedAt || c.createdAt || 0,
        isCurrentConversation: Boolean(currentConversationId && c.id === currentConversationId),
        boundSegmentId: boundSegId,
      };
    })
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
