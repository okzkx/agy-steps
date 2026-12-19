import type { GitContextPayload, SegmentSummary, StepOverview } from '../types';
import type { CommitMergeBodyItem, CommitSummary } from './gitTypes';

export interface IndexedSegmentRef {
  kind: 'segment';
  stepId: number;
  stepTitle: string;
  segment: SegmentSummary;
}

export interface IndexedStepRef {
  kind: 'step';
  stepId: number;
  stepTitle: string;
  step: StepOverview;
}

export type IndexedBranchLink = IndexedSegmentRef | IndexedStepRef;

export interface StepLinkIndex {
  validStepIds: Set<number>;
  stepById: Map<number, StepOverview>;
  stepMergeShaToId: Map<string, number>;
  branchToStepId: Map<string, number>;
  validSegmentIds: Set<string>;
  segById: Map<string, IndexedSegmentRef>;
  mergeShaToSegId: Map<string, string>;
  branchToSegId: Map<string, string>;
}

export interface ResolvedCommitLink {
  kind: 'task' | 'merge' | 'segment' | 'branch' | 'step_merge' | 'step_branch' | 'step';
  stepId: number;
  stepTitle: string;
  stepStatus?: string;
  stepStatusLabel?: string;
  segmentId: string;
  segmentTitle: string;
  segmentStatus: string;
  segmentStatusLabel: string;
  taskIds: string[];
  branchName?: string;
  badgeText: string;
  tooltip: string;
}

export function extractStepIdFromBranch(
  branchName: string,
  validStepIds?: Set<number> | null,
): number | null {
  const name = String(branchName || '').trim();
  if (!name) return null;

  const patterns = [
    /^step\/(\d+)(?!\.\d)$/i,
    /^step\/(\d+)(?!\.\d)[-_]/i,
    /^goal\/(\d+)(?!\.\d)$/i,
    /^goal\/(\d+)(?!\.\d)[-_]/i,
    /^(?:milestone|stage|phase)\/(\d+)(?!\.\d)(?:$|[-_])/i,
  ];

  for (const re of patterns) {
    const m = name.match(re);
    if (m && m[1]) {
      const stepId = parseInt(m[1], 10);
      if (Number.isInteger(stepId) && (!validStepIds || validStepIds.size === 0 || validStepIds.has(stepId))) {
        return stepId;
      }
    }
  }
  return null;
}

export function extractSegmentIdFromBranch(
  branchName: string,
  validSegmentIds?: Set<string> | null,
): string | null {
  const name = String(branchName || '').trim();
  if (!name) return null;

  const patterns = [
    /^step\/(\d+\.\d+)(?!\.\d)$/i,
    /^goal\/(\d+\.\d+)(?!\.\d)$/i,
    /^step\/(\d+\.\d+)(?!\.\d)[-_\/]/i,
    /^goal\/(\d+\.\d+)(?!\.\d)[-_\/]/i,
    /^(?:seg|segment|feat|fix|task|work)\/(\d+\.\d+)(?!\.\d)(?:$|[-_\/])/i,
    /(?:^|\/)(\d+\.\d+)(?!\.\d)(?:$|[-_])/i,
  ];

  for (const re of patterns) {
    const m = name.match(re);
    if (m && m[1]) {
      if (!validSegmentIds || validSegmentIds.size === 0 || validSegmentIds.has(m[1])) {
        return m[1];
      }
    }
  }
  return null;
}

export function extractTaskIdsFromSubject(
  subject: string,
  validSegmentIds?: Set<string> | null,
): string[] {
  const text = String(subject || '').trim();
  if (!text) return [];

  const found: string[] = [];
  const seen = new Set<string>();

  const pushIfValid = (id: string) => {
    if (!id || seen.has(id)) return;
    const parts = id.split('.');
    if (parts.length !== 3) return;
    const segId = `${parts[0]}.${parts[1]}`;
    if (validSegmentIds && validSegmentIds.size > 0 && !validSegmentIds.has(segId)) {
      return;
    }
    seen.add(id);
    found.push(id);
  };

  const ccMatch = text.match(/^([a-zA-Z][a-zA-Z0-9_-]*)(?:\(([^)]+)\))?!?\s*[:：]\s*(.*)$/);
  if (ccMatch) {
    const scopeText = (ccMatch[2] || '').trim();
    const descText = (ccMatch[3] || '').trim();
    if (scopeText) {
      const scopeRe = /(?<![\d.a-zA-Z])(\d+\.\d+\.\d+)(?![\d.])/g;
      let m: RegExpExecArray | null;
      while ((m = scopeRe.exec(scopeText)) !== null) {
        pushIfValid(m[1]);
      }
      if (found.length > 0) return found;
      if (/^\d+\.\d+$/.test(scopeText)) {
        if (/^[\[(【]?\d+\.\d+\.\d+[\])】]?\s*[～~—–-]\s*\d+\.\d+\.\d+/.test(descText)) {
          return found;
        }
        const leading = descText.match(
          /^[\[(【]?(\d+\.\d+\.\d+)(?![\d.])[\])】]?(?:\s*[:：—\-]|\s+(?![～~—–-]))/,
        );
        if (leading && leading[1]) {
          pushIfValid(leading[1]);
        }
        return found;
      }
    }
    const cleanedDesc = descText.replace(/\d+\.\d+\.\d+\s*[～~—–-]\s*\d+\.\d+\.\d+/g, ' ');
    const descRe = /(?<![\d.a-zA-Z])(\d+\.\d+\.\d+)(?![\d.])/g;
    let dm: RegExpExecArray | null;
    while ((dm = descRe.exec(cleanedDesc)) !== null) {
      pushIfValid(dm[1]);
    }
    return found;
  }

  const cleaned = text.replace(/\d+\.\d+\.\d+\s*[～~—–-]\s*\d+\.\d+\.\d+/g, ' ');
  const generalRe = /(?<![\d.a-zA-Z])(\d+\.\d+\.\d+)(?![\d.])/g;
  let gm: RegExpExecArray | null;
  while ((gm = generalRe.exec(cleaned)) !== null) {
    pushIfValid(gm[1]);
  }
  return found;
}

export function extractStepIdFromSubject(
  subject: string,
  validStepIds?: Set<number> | null,
  { allowDocsKickoff = true }: { allowDocsKickoff?: boolean } = {},
): number | null {
  const text = String(subject || '').trim();
  if (!text) return null;

  const isValidStep = (n: number) =>
    Number.isInteger(n) && n >= 0 && (!validStepIds || validStepIds.size === 0 || validStepIds.has(n));

  const gitMergeMatch = text.match(
    /^Merge\s+(?:remote-tracking\s+)?branch\s+['"](?:[^/'"]+\/)?(?:step|goal)\/(\d+)(?:[-_][^'"]*)?['"]/i,
  );
  if (gitMergeMatch) {
    const stepId = parseInt(gitMergeMatch[1], 10);
    if (isValidStep(stepId)) return stepId;
  }

  const ccMatch = text.match(/^([a-zA-Z][a-zA-Z0-9_-]*)(?:\(([^)]+)\))?!?\s*[:：]\s*(.*)$/);
  const commitType = ccMatch ? ccMatch[1].toLowerCase() : '';
  const scopeText = ccMatch ? (ccMatch[2] || '').trim() : '';
  const descText = ccMatch ? (ccMatch[3] || '').trim() : text;
  const isDocs = commitType === 'docs';

  if (/^\d+\.\d+(?:\.\d+)?$/.test(scopeText)) return null;

  const stepScopeMatch = scopeText.match(/^(?:step[-_/]?|步骤\s*)(\d+)$/i);
  if (stepScopeMatch) {
    const stepId = parseInt(stepScopeMatch[1], 10);
    if (isValidStep(stepId)) {
      if (!allowDocsKickoff && isDocs && /^(?:立案|规划|登记|启动)/.test(descText)) return null;
      return stepId;
    }
  }

  if (/^\d+$/.test(scopeText)) {
    const stepId = parseInt(scopeText, 10);
    if (isValidStep(stepId)) {
      if (!allowDocsKickoff && isDocs && /^(?:立案|规划|登记|启动)/.test(descText)) return null;
      return stepId;
    }
  }

  const planningScope = /^(?:开发步骤|路线图|文档|文档重构|规范|登记处|外置拓展|笔记)$/.test(
    scopeText,
  );
  if (isDocs && planningScope) return null;

  const cleanedDesc = descText.replace(/步骤\s*\d+\s*[～~—–-]\s*(?:步骤\s*)?\d+/g, ' ');
  if (/^(?:立案|规划|登记)/.test(cleanedDesc)) return null;

  if (!/(?<![\d.a-zA-Z])\d+\.\d+(?![\d.])/.test(cleanedDesc)) {
    const stepDescMatch = cleanedDesc.match(/步骤\s*(\d+)(?!\.\d)[^\r\n]*(?:收官|全段|合入|完成|启动)/);
    if (stepDescMatch) {
      const stepId = parseInt(stepDescMatch[1], 10);
      if (isValidStep(stepId)) return stepId;
    }
  }

  return null;
}

export function extractSegmentIdFromSubject(
  subject: string,
  validSegmentIds?: Set<string> | null,
): string | null {
  const text = String(subject || '').trim();
  if (!text) return null;

  const isValidSeg = (id: string) =>
    Boolean(
      id &&
        /^\d+\.\d+$/.test(id) &&
        (!validSegmentIds || validSegmentIds.size === 0 || validSegmentIds.has(id)),
    );

  const gitMergeMatch = text.match(
    /^Merge\s+(?:remote-tracking\s+)?branch\s+['"](?:[^/'"]+\/)?(?:step|goal|seg|segment)\/(\d+\.\d+)(?!\.\d)(?:[-_][^'"]*)?['"]/i,
  );
  if (gitMergeMatch && isValidSeg(gitMergeMatch[1])) {
    return gitMergeMatch[1];
  }

  const ccMatch = text.match(/^([a-zA-Z][a-zA-Z0-9_-]*)(?:\(([^)]+)\))?!?\s*[:：]\s*(.*)$/);
  const commitType = ccMatch ? ccMatch[1].toLowerCase() : '';
  const scopeText = ccMatch ? (ccMatch[2] || '').trim() : '';
  const descText = ccMatch ? (ccMatch[3] || '').trim() : text;
  const isDocs = commitType === 'docs';

  if (scopeText && /^\d+\.\d+$/.test(scopeText) && isValidSeg(scopeText)) {
    return scopeText;
  }

  const planningScope = /^(?:开发步骤|路线图|文档|文档重构|规范|登记处|外置拓展|步骤\d+|step-?\d+|笔记)$/i.test(
    scopeText,
  );
  if (isDocs && planningScope) {
    return null;
  }

  const cleanedDesc = descText.replace(/\d+\.\d+\s*[～~—–-]\s*\d+\.\d+/g, ' ');
  const closeMatch = cleanedDesc.match(/(?<![\d.a-zA-Z])(\d+\.\d+)(?![\d.])\s*收官/);
  if (closeMatch && isValidSeg(closeMatch[1])) {
    return closeMatch[1];
  }

  const leadMatch = cleanedDesc.match(/^[\[(【]?(\d+\.\d+)(?![\d.])[\])】]?(?:\s+|[:：—\-])/);
  if (leadMatch && isValidSeg(leadMatch[1]) && !/^(?:立案|规划|登记)/.test(cleanedDesc)) {
    return leadMatch[1];
  }

  return null;
}

export function parseMergeBodyCommits(
  body: string,
  validSegmentIds?: Set<string> | null,
): CommitMergeBodyItem[] {
  const raw = String(body || '');
  const commits: CommitMergeBodyItem[] = [];
  const seen = new Set<string>();
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^\s*[-*]\s+([0-9a-f]{6,40})\s+(.+)$/i);
    if (!m) continue;
    const shortSha = m[1].trim();
    const subject = m[2].trim();
    const key = shortSha.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const taskIds = extractTaskIdsFromSubject(subject, validSegmentIds);
    const segmentId =
      taskIds.length === 0 ? extractSegmentIdFromSubject(subject, validSegmentIds) : null;
    commits.push({
      shortSha,
      subject,
      taskIds,
      segmentId,
    });
  }
  return commits;
}

export function buildStepLinkIndex(
  steps: StepOverview[] | undefined | null,
  gitContext: GitContextPayload | null | undefined,
): StepLinkIndex {
  const validStepIds = new Set<number>();
  const stepById = new Map<number, StepOverview>();
  const stepMergeShaToId = new Map<string, number>();
  const branchToStepId = new Map<string, number>();
  const validSegmentIds = new Set<string>();
  const segById = new Map<string, IndexedSegmentRef>();
  const mergeShaToSegId = new Map<string, string>();
  const branchToSegId = new Map<string, string>();

  for (const step of steps || []) {
    if (typeof step?.id === 'number' && Number.isInteger(step.id)) {
      validStepIds.add(step.id);
      stepById.set(step.id, step);
    }
    for (const seg of step.segments || []) {
      if (!seg?.id) continue;
      validSegmentIds.add(seg.id);
      segById.set(seg.id, {
        kind: 'segment',
        stepId: step.id,
        stepTitle: step.title,
        segment: seg,
      });
    }
  }

  if (gitContext?.stepsById) {
    for (const [rawId, info] of Object.entries(gitContext.stepsById)) {
      const stepId = Number(rawId);
      if (!stepById.has(stepId)) continue;
      if (info.mergeCommit?.sha) {
        stepMergeShaToId.set(info.mergeCommit.sha.toLowerCase(), stepId);
      }
      if (info.mergeCommit?.shortSha) {
        stepMergeShaToId.set(info.mergeCommit.shortSha.toLowerCase(), stepId);
      }
      if (info.branchName) {
        branchToStepId.set(info.branchName.toLowerCase(), stepId);
      }
    }
  }

  if (gitContext?.segmentsById) {
    for (const [segId, info] of Object.entries(gitContext.segmentsById)) {
      if (!segById.has(segId)) continue;
      if (info.mergeCommit?.sha) {
        mergeShaToSegId.set(info.mergeCommit.sha.toLowerCase(), segId);
      }
      if (info.mergeCommit?.shortSha) {
        mergeShaToSegId.set(info.mergeCommit.shortSha.toLowerCase(), segId);
      }
      if (info.branchName) {
        branchToSegId.set(info.branchName.toLowerCase(), segId);
      }
    }
  }

  return {
    validStepIds,
    stepById,
    stepMergeShaToId,
    branchToStepId,
    validSegmentIds,
    segById,
    mergeShaToSegId,
    branchToSegId,
  };
}

export function resolveBranchStepLink(
  branchName: string | null | undefined,
  index: StepLinkIndex,
): IndexedBranchLink | null {
  const clean = String(branchName || '').trim();
  if (!clean || (index.segById.size === 0 && index.stepById.size === 0)) return null;

  const lower = clean.toLowerCase();
  const directSeg = index.branchToSegId.get(lower);
  if (directSeg && index.segById.has(directSeg)) {
    return index.segById.get(directSeg)!;
  }
  const directStep = index.branchToStepId.get(lower);
  if (directStep != null && index.stepById.has(directStep)) {
    const step = index.stepById.get(directStep)!;
    return { kind: 'step', stepId: step.id, stepTitle: step.title, step };
  }

  const stripped = clean.replace(/^[^/]+\//, '');
  const segId =
    extractSegmentIdFromBranch(clean, index.validSegmentIds) ||
    extractSegmentIdFromBranch(stripped, index.validSegmentIds);
  if (segId && index.segById.has(segId)) {
    return index.segById.get(segId)!;
  }

  const stepId =
    extractStepIdFromBranch(clean, index.validStepIds) ??
    extractStepIdFromBranch(stripped, index.validStepIds);
  if (stepId != null && index.stepById.has(stepId)) {
    const step = index.stepById.get(stepId)!;
    return { kind: 'step', stepId: step.id, stepTitle: step.title, step };
  }

  return null;
}

export function resolveCommitStepLink(
  commit: CommitSummary,
  index: StepLinkIndex,
): ResolvedCommitLink | null {
  if (!commit || (index.segById.size === 0 && index.stepById.size === 0)) return null;

  const isMerge = commit.parents.length > 1;
  const hashLower = commit.hash.toLowerCase();
  const shortLower = commit.shortHash.toLowerCase();

  // 1a. Exact tracked major-step merge commit into main
  const trackedStepMergeId =
    index.stepMergeShaToId.get(hashLower) ?? index.stepMergeShaToId.get(shortLower);
  if (trackedStepMergeId != null && index.stepById.has(trackedStepMergeId)) {
    const step = index.stepById.get(trackedStepMergeId)!;
    return {
      kind: 'step_merge',
      stepId: step.id,
      stepTitle: step.title,
      stepStatus: step.status,
      stepStatusLabel: step.statusLabel,
      segmentId: '',
      segmentTitle: '',
      segmentStatus: '',
      segmentStatusLabel: '',
      taskIds: [],
      badgeText: `合入步 ${step.id}`,
      tooltip: `跳转步骤 · 步骤 ${step.id} ${step.title}（大步骤全段收官合入）`,
    };
  }

  // 1b. Exact tracked segment merge commit
  const trackedMergeSegId =
    index.mergeShaToSegId.get(hashLower) || index.mergeShaToSegId.get(shortLower);
  if (trackedMergeSegId && index.segById.has(trackedMergeSegId)) {
    const ref = index.segById.get(trackedMergeSegId)!;
    return {
      kind: 'merge',
      stepId: ref.stepId,
      stepTitle: ref.stepTitle,
      segmentId: ref.segment.id,
      segmentTitle: ref.segment.title,
      segmentStatus: ref.segment.status,
      segmentStatusLabel: ref.segment.statusLabel,
      taskIds: [],
      badgeText: `合入 ${ref.segment.id}`,
      tooltip: `跳转任务单 · 步骤 ${ref.stepId} / 分段 ${ref.segment.id} ${ref.segment.title}（中步骤收官合入）`,
    };
  }

  // 2. Direct N.M.K task commit
  const taskIds = extractTaskIdsFromSubject(commit.subject, index.validSegmentIds);
  if (taskIds.length > 0) {
    const parts = taskIds[0].split('.');
    const segId = `${parts[0]}.${parts[1]}`;
    const ref = index.segById.get(segId);
    if (ref) {
      const extra = taskIds.length > 1 ? ` +${taskIds.length - 1}` : '';
      return {
        kind: 'task',
        stepId: ref.stepId,
        stepTitle: ref.stepTitle,
        segmentId: ref.segment.id,
        segmentTitle: ref.segment.title,
        segmentStatus: ref.segment.status,
        segmentStatusLabel: ref.segment.statusLabel,
        taskIds,
        badgeText: `${taskIds[0]}${extra}`,
        tooltip: `跳转任务单 · 小步 ${taskIds.join(', ')}（步骤 ${ref.stepId} / ${ref.segment.id} ${ref.segment.title}）`,
      };
    }
  }

  // 3. Segment-level or merge commit subject
  const subjSegId = extractSegmentIdFromSubject(commit.subject, index.validSegmentIds);
  if (subjSegId && index.segById.has(subjSegId)) {
    const ref = index.segById.get(subjSegId)!;
    const kind = isMerge ? 'merge' : 'segment';
    return {
      kind,
      stepId: ref.stepId,
      stepTitle: ref.stepTitle,
      segmentId: ref.segment.id,
      segmentTitle: ref.segment.title,
      segmentStatus: ref.segment.status,
      segmentStatusLabel: ref.segment.statusLabel,
      taskIds: [],
      badgeText: isMerge ? `合入 ${ref.segment.id}` : ref.segment.id,
      tooltip: `跳转任务单 · 步骤 ${ref.stepId} / 分段 ${ref.segment.id} ${ref.segment.title}`,
    };
  }

  // 4. Major-step merge or step-level commit subject
  const subjStepId = extractStepIdFromSubject(commit.subject, index.validStepIds, {
    allowDocsKickoff: !isMerge,
  });
  if (subjStepId != null && index.stepById.has(subjStepId)) {
    const step = index.stepById.get(subjStepId)!;
    return {
      kind: isMerge ? 'step_merge' : 'step',
      stepId: step.id,
      stepTitle: step.title,
      stepStatus: step.status,
      stepStatusLabel: step.statusLabel,
      segmentId: '',
      segmentTitle: '',
      segmentStatus: '',
      segmentStatusLabel: '',
      taskIds: [],
      badgeText: isMerge ? `合入步 ${step.id}` : `步骤 ${step.id}`,
      tooltip: `跳转步骤 · 步骤 ${step.id} ${step.title}`,
    };
  }

  // 5. Branch ref attached to commit (e.g. step/5.5, goal/5.5, or step/5)
  for (const r of commit.refs || []) {
    if (r.type !== 'branch' && r.type !== 'remote') continue;
    const ref = resolveBranchStepLink(r.label, index);
    if (!ref) continue;
    if (ref.kind === 'segment') {
      return {
        kind: 'branch',
        stepId: ref.stepId,
        stepTitle: ref.stepTitle,
        segmentId: ref.segment.id,
        segmentTitle: ref.segment.title,
        segmentStatus: ref.segment.status,
        segmentStatusLabel: ref.segment.statusLabel,
        taskIds: [],
        branchName: r.label,
        badgeText: ref.segment.id,
        tooltip: `跳转任务单 · 分支 ${r.label} → 步骤 ${ref.stepId} / 分段 ${ref.segment.id} ${ref.segment.title}`,
      };
    }
    return {
      kind: 'step_branch',
      stepId: ref.stepId,
      stepTitle: ref.stepTitle,
      stepStatus: ref.step.status,
      stepStatusLabel: ref.step.statusLabel,
      segmentId: '',
      segmentTitle: '',
      segmentStatus: '',
      segmentStatusLabel: '',
      taskIds: [],
      branchName: r.label,
      badgeText: `步骤 ${ref.stepId}`,
      tooltip: `跳转步骤 · 分支 ${r.label} → 步骤 ${ref.stepId} ${ref.stepTitle}`,
    };
  }

  return null;
}
