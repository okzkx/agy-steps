import type { SegmentLaunchTarget, SessionRunState } from './types';

export function buildConstructionPrompt(target: SegmentLaunchTarget): string {
  const lines = [`/plan-execute ${target.segmentId}`];
  lines.push('');
  const stepPart = target.stepTitle
    ? `步骤 ${target.stepId}：${target.stepTitle}`
    : `步骤 ${target.stepId}`;
  lines.push(`施工分段：${target.segmentId} ${target.segmentTitle}（${stepPart}）`);
  if (target.planDoc) lines.push(`施工计划：${target.planDoc}`);
  if (target.readmePath) lines.push(`段 README：${target.readmePath}`);
  if (target.summary) lines.push(`目标摘要：${target.summary}`);
  return lines.join('\n');
}

export function buildSegmentSessionTitle(segmentId: string, segmentTitle: string): string {
  const id = segmentId.trim();
  const title = segmentTitle.trim();
  const full = title ? `施工 ${id} · ${title}` : `施工 ${id}`;
  return full.length > 72 ? `${full.slice(0, 71)}…` : full;
}

export function getRunStateLabel(runState: SessionRunState, archived?: boolean): string {
  if (archived) return '已归档';
  if (runState === 'running') return '运行中';
  if (runState === 'cancelling') return '取消中';
  if (runState === 'idle') return '空闲';
  if (runState === 'missing') return '已失效';
  return '已关联';
}

export function formatRelativeTime(ms: number): string {
  if (!ms || !Number.isFinite(ms)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const days = Math.floor(diffSec / 86400);
  if (days < 30) return `${days} 天前`;
  return new Date(ms).toLocaleDateString('zh-CN');
}

export function extractNewConversationId(result: unknown): string {
  if (!result || typeof result !== 'object') return '';
  const rec = result as Record<string, unknown>;
  const meta = rec._meta as Record<string, unknown> | undefined;
  const agyMeta = meta?.['com.google.antigravity/message'] as Record<string, unknown> | undefined;
  if (typeof agyMeta?.conversationId === 'string' && agyMeta.conversationId.trim()) {
    return agyMeta.conversationId.trim();
  }
  if (typeof rec.conversationId === 'string' && rec.conversationId.trim()) {
    return rec.conversationId.trim();
  }
  return '';
}
