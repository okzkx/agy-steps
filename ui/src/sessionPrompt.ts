import type { SegmentCloseoutTarget, SegmentLaunchTarget, SessionRunState } from './types';

export function buildDefaultSegmentBranch(segmentId: string): string {
  const id = segmentId.trim();
  return id ? `goal/${id}` : '';
}

export function buildConstructionPrompt(target: SegmentLaunchTarget): string {
  const segId = target.segmentId.trim();
  const branch = (target.branchName || '').trim() || buildDefaultSegmentBranch(segId);
  const headParts = ['/branch-execute'];
  if (branch) headParts.push(`branch=${branch}`);
  if (target.planDoc) headParts.push(target.planDoc);

  const lines = [headParts.join(' ')];
  lines.push('');
  const stepPart = target.stepTitle
    ? `步骤 ${target.stepId}：${target.stepTitle}`
    : `步骤 ${target.stepId}`;
  lines.push(`中步骤（分段）：${segId} ${target.segmentTitle}（${stepPart}）`.trim());
  if (target.planDoc) lines.push(`施工计划：${target.planDoc}`);
  if (target.readmePath) lines.push(`段 README：${target.readmePath}`);
  if (target.summary) lines.push(`目标摘要：${target.summary}`);

  const cleanTasks = Array.isArray(target.tasks)
    ? target.tasks
        .filter((t) => t && typeof t.id === 'string' && t.id.trim())
        .map((t) => ({ id: t.id.trim(), plan: (t.plan || '').trim() }))
    : [];

  lines.push('');
  if (cleanTasks.length > 0) {
    lines.push(`小步骤拆解（共 ${cleanTasks.length} 步，每小步 1:1 对应一笔独立验收后的提交）：`);
    for (const t of cleanTasks) {
      lines.push(t.plan ? `- ${t.id}：${t.plan}` : `- ${t.id}`);
    }
    lines.push('');
  }

  lines.push('执行与提交规范：');
  lines.push(
    `1. 本中步骤 ${segId} 对应独立任务分支 \`${branch}\`（若项目有既有分支命名规范则优先遵循，同名分支已存在则直接接续）。`,
  );
  lines.push(
    `2. 每个小步骤 \`${segId}.K\` 按「实现 → 独立验收（含实跑与视觉验收）→ 立即单笔提交」闭环推进；不再为 \`${segId}.K\` 单独新建文档（\`${segId}.K-*.md\`）或子文件夹（\`${segId}.K-*/\`），小步骤摘要记在段 \`${segId}\` 文档中，用大白话把改动要点、关键落点文件、验收结果与取舍直接写入该笔 Git commit 正文（message body），标题统一使用 \`type(${segId}.K): 摘要\`（如 \`feat(${segId}.1): ...\`），由开发步骤面板直接渲染展示并确保任意小步可配合 \`/merge-chain\` 截断合入。`,
  );
  lines.push(
    '3. 仅在任务分支完成本地提交，不默认推送、不并回主干；未通过 `/merge-chain` 合入主干前，段/步骤 README 与路线图保持进行中（不提前标完结），待合入主干时再流转为收官。',
  );
  lines.push(
    '4. **全程用大白话写清**：涉及施工计划、目标说明、段文档小步结果摘要、各笔 Git commit 标题与正文（改了什么、为什么改、效果如何、怎么验的、还差什么）以及收尾汇报，全部使用普通人一眼能看懂的大白话，不堆砌晦涩术语、黑话或代码符号墙；必须提到文件名、配置项或技术词时，紧跟一句人话说明它的作用。',
  );
  return lines.join('\n');
}

export function buildMergeChainCommand({
  branchName,
  commitSha,
  baseBranch,
  segmentId,
  segmentTitle,
}: {
  branchName: string;
  commitSha: string;
  baseBranch?: string;
  segmentId: string;
  segmentTitle?: string;
}): string {
  const target = (baseBranch || 'main').trim() || 'main';
  const title = (segmentTitle || '').trim();
  const msg = title ? `feat(${segmentId}): ${title}` : `feat(${segmentId}): 收官合入`;
  return `/merge-chain --source ${branchName} --commit ${commitSha} --target ${target} --message "${msg}"`;
}

export function buildCloseoutPrompt(target: SegmentCloseoutTarget): string {
  const segId = target.segmentId.trim();
  const title = (target.segmentTitle || '').trim();
  const sourceBranch = target.branchName.trim() || buildDefaultSegmentBranch(segId);
  const targetBranch = (target.baseBranch || 'main').trim() || 'main';
  const msg = title ? `feat(${segId}): ${title}` : `feat(${segId}): 收官合入`;

  const lines = [
    `/merge-chain --source ${sourceBranch} --target ${targetBranch} --message "${msg}"`,
    '',
    `请对中步骤（分段）${segId}${title ? ` ${title}` : ''}（步骤 ${target.stepId}${
      target.stepTitle ? `：${target.stepTitle}` : ''
    }）执行正式收官并合入主干：`,
    `- 源分支：${sourceBranch} → 目标主干：${targetBranch}${
      target.commitSha ? `（当前分支最新提交：${target.commitSha}）` : ''
    }`,
  ];
  if (target.readmePath) lines.push(`- 段 README：${target.readmePath}`);
  if (target.stepReadmePath) lines.push(`- 步骤 README：${target.stepReadmePath}`);
  if (target.roadmapDoc) lines.push(`- 路线图：${target.roadmapDoc}`);
  if (target.planDoc) lines.push(`- 施工计划：${target.planDoc}`);

  lines.push('');
  lines.push('收官执行步骤（顺序执行）：');
  lines.push(
    `1. **流转文档为正式收官状态（全部用大白话）**：确认当前位于任务分支 \`${sourceBranch}\`，无需为小步骤补建 \`${segId}.K\` 独立文档或文件夹（小步明细已由各笔 \`${segId}.K\` commit message 承载），只需同步更新段 \`${segId}\` README（含 \`## 结果\` 与 \`## 任务与记录\` 小步结果摘要）、步骤 README、路线图（含顶部 \`agy-steps/v1\` YAML Frontmatter 的 \`status: completed\` / \`status_label: 收官\` 及路线图 \`next_segment\` 指针）与施工计划头部；写入的目标、计划补充、结果信息与小步摘要**全部必须用大白话写清楚**（说清做成了什么、实际效果和边界，不堆术语与代码符号墙，让人一眼看懂）。若文档有改动则在 \`${sourceBranch}\` 上提交 \`docs(${segId}): 同步段/步骤/路线图收官状态\`（若文档已是收官态且工作区干净，直接跳过本步）。`,
  );
  lines.push(
    `2. **执行 \`/merge-chain\` 合入主干**：以 \`${sourceBranch}\` 最新提交为 \`--commit\`，按 \`/merge-chain\` 技能先 \`--dry-run\` 校验，再将整段提交链灯笼合入 \`${targetBranch}\`（合并标题 \`${msg}\`）。`,
  );
  lines.push(
    `3. **清理临时分支**：合入成功后确认 \`${sourceBranch}\` 已推进到合并端点，安全删除临时分支 \`git branch -d ${sourceBranch}\`，让开发步骤面板自动刷新为「收官」并关联该次 \`/merge-chain\` 合并提交。`,
  );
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
