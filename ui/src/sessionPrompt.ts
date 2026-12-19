import type {
  SegmentCloseoutTarget,
  SegmentLaunchTarget,
  SessionRunState,
  StepCloseoutTarget,
  StepLaunchTarget,
} from './types';

export function buildDefaultStepBranch(stepId: number | string): string {
  const id = String(stepId ?? '').trim();
  return id ? `step/${id}` : '';
}

export function buildDefaultSegmentBranch(segmentId: string): string {
  const id = segmentId.trim();
  return id ? `step/${id}` : '';
}

export function buildConstructionPrompt(target: SegmentLaunchTarget): string {
  const segId = target.segmentId.trim();
  const defaultSegBranch = buildDefaultSegmentBranch(segId);
  const segBranch = (target.branchName || '').trim() || defaultSegBranch;
  const stepBranch =
    (target.stepBranchName || '').trim() || buildDefaultStepBranch(target.stepId);

  const lines = [`/step-work ${segId}`];
  lines.push('');
  const stepPart = target.stepTitle
    ? `步骤 ${target.stepId}：${target.stepTitle}`
    : `步骤 ${target.stepId}`;
  lines.push(`中步骤（分段）：${segId} ${target.segmentTitle}（${stepPart}）`.trim());
  if (stepBranch) lines.push(`大步骤分支：${stepBranch}（从 main 分叉，若不存在则自动创建）`);
  if (segBranch) {
    lines.push(
      segBranch !== defaultSegBranch
        ? `中步骤分支：${segBranch}（接续已有分支）`
        : `中步骤分支：${segBranch}（从 ${stepBranch || 'main'} 分叉，若已存在则直接接续）`,
    );
  }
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

export function buildStepLaunchPrompt(target: StepLaunchTarget): string {
  const stepBranch =
    (target.stepBranchName || '').trim() || buildDefaultStepBranch(target.stepId);
  const lines = [`/step-work ${target.stepId}`];
  lines.push('');
  lines.push(
    `大步骤：步骤 ${target.stepId}${target.stepTitle ? ` · ${target.stepTitle}` : ''}`,
  );
  if (stepBranch) lines.push(`大步骤分支：${stepBranch}（从 main 分叉，若已存在则直接接续）`);
  if (target.readmePath) lines.push(`步骤 README：${target.readmePath}`);
  if (target.summary) lines.push(`目标摘要：${target.summary}`);

  const cleanPending = Array.isArray(target.pendingSegments)
    ? target.pendingSegments.filter((s) => s && s.id)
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
    `3. 本大步骤全部中步骤在 \`${stepBranch}\` 汇总并跑完回归后，给出大白话整步验收选择（默认项为通过并执行 \`/step-finish ${target.stepId}\` 合并回 \`main\`）。`,
  );
  lines.push(
    '4. **3 分钟超时自动按默认推进**：执行期间凡遇待定方案选择或验收「是否通过」判断，禁止使用无超时的阻塞询问；统一在正文给编号选项（默认项放第 1 项）并设 3 分钟定时唤醒，3 分钟未回复自动按默认项执行直至整步收官，确保无人值守完整做完不中断。全程使用大白话记录。',
  );
  return lines.join('\n');
}

export function buildStepFinishCommand({
  stepId,
  segmentId,
}: {
  stepId?: number | string;
  segmentId?: string;
} = {}): string {
  const segId = (segmentId || '').trim();
  if (segId) return `/step-finish ${segId}`;
  if (stepId != null && String(stepId).trim()) return `/step-finish ${String(stepId).trim()}`;
  return '/step-finish';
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
  const resolvedTarget =
    (target.targetBranch || '').trim() ||
    (target.stepBranchName || '').trim() ||
    buildDefaultStepBranch(target.stepId) ||
    (target.baseBranch || 'main').trim() ||
    'main';
  const isTrunkTarget = /^(?:main|master|develop)$/i.test(resolvedTarget);
  const msg = title ? `feat(${segId}): ${title}` : `feat(${segId}): 收官合入`;

  const lines = [
    `/step-finish ${segId}`,
    '',
    `请对中步骤（分段）${segId}${title ? ` ${title}` : ''}（步骤 ${target.stepId}${
      target.stepTitle ? `：${target.stepTitle}` : ''
    }）执行验收收官并合并回 ${resolvedTarget}：`,
    `- 源分支：${sourceBranch} → 目标分支：${resolvedTarget}${
      target.commitSha ? `（当前分支最新提交：${target.commitSha}）` : ''
    }`,
  ];
  if (target.readmePath) lines.push(`- 段 README：${target.readmePath}`);
  if (target.stepReadmePath) lines.push(`- 步骤 README：${target.stepReadmePath}`);
  if (target.roadmapDoc) lines.push(`- 路线图：${target.roadmapDoc}`);
  if (target.planDoc) lines.push(`- 施工计划：${target.planDoc}`);

  lines.push('');
  lines.push('收官执行步骤（按 /step-finish 规范顺序执行）：');
  lines.push(
    `1. **检查与验收**：确认当前处于 \`${sourceBranch}\` 且工作区干净（有未提交变更先核对提交），复核本段所有小步骤 \`${segId}.K\` 已实现并验收通过。`,
  );
  lines.push(
    `2. **大白话同步段文档**：更新段 \`${segId}\` README（\`status: completed\` / \`status_label: 收官\`、\`## 结果\` 与小步摘要）、步骤 README 段列表与路线图 \`next_segment\` 指针（注意：${
      isTrunkTarget
        ? '仅同步本段状态，若大步骤还有未完成段则步骤保持进行中'
        : `大步骤 \`步骤 ${target.stepId}\` 在全部中步骤合入 \`${resolvedTarget}\` 并执行 \`/step-finish ${target.stepId}\` 前保持进行中`
    }）；如有改动则在 \`${sourceBranch}\` 提交 \`docs(${segId}): 同步段收官文档\`。`,
  );
  lines.push(
    `3. **保留分支结构合入目标分支**：切换到 \`${resolvedTarget}\`（兼容旧单级历史时若无大步骤分支且明确合主干则合入 \`${target.baseBranch || 'main'}\`），执行 \`git merge --no-ff ${sourceBranch}\`（标题 \`${msg}\`，正文列出本段合入提交清单），合入后用 \`git branch -d ${sourceBranch}\` 安全删除已合入的中步骤分支；${
      isTrunkTarget
        ? '合入主干后按需推送。'
        : '中步骤合入大步骤分支默认不推送远端，留待整步收官时统一合并回 main 并推送。'
    }`,
  );
  return lines.join('\n');
}

export function buildStepFinishPrompt(target: StepCloseoutTarget): string {
  const sourceBranch =
    target.branchName.trim() || buildDefaultStepBranch(target.stepId);
  const targetBranch = (target.baseBranch || 'main').trim() || 'main';
  const title = (target.stepTitle || '').trim();
  const msg = title
    ? `feat(step-${target.stepId}): 步骤 ${target.stepId} ${title} 全段收官`
    : `feat(step-${target.stepId}): 步骤 ${target.stepId} 全段收官`;

  const lines = [
    `/step-finish ${target.stepId}`,
    '',
    `请对大步骤「步骤 ${target.stepId}${title ? ` · ${title}` : ''}」执行整步验收并合并回 ${targetBranch}：`,
    `- 源分支：${sourceBranch} → 目标主干：${targetBranch}${
      target.commitSha ? `（当前最新提交：${target.commitSha}）` : ''
    }`,
  ];
  if (target.totalSegmentCount && target.totalSegmentCount > 0) {
    lines.push(
      `- 中步骤合入参考：${target.mergedSegmentCount || 0}/${target.totalSegmentCount} 段`,
    );
  }
  if (Array.isArray(target.activeSegmentBranches) && target.activeSegmentBranches.length > 0) {
    lines.push(
      `- 注意：检测到尚未合入的关联子分支 ${target.activeSegmentBranches.join('、')}，请先确认是否需先执行对应段 /step-finish。`,
    );
  }
  if (target.stepReadmePath) lines.push(`- 步骤 README：${target.stepReadmePath}`);
  if (target.roadmapDoc) lines.push(`- 路线图：${target.roadmapDoc}`);

  lines.push('');
  lines.push('整步收官执行步骤（按 /step-finish 规范顺序执行）：');
  lines.push(
    `1. **全段完备性与回归验收**：确认步骤 ${target.stepId} 下的所有中步骤均已完成并合入 \`${sourceBranch}\`（无残留未合入 \`step/${target.stepId}.*\` 分支），在 \`${sourceBranch}\` 上跑一轮整步构建/测试回归。`,
  );
  lines.push(
    `2. **大白话同步整步收官文档**：更新步骤 ${target.stepId} README（\`status: completed\` / \`status_label: 全段收官\` 与整步总结）及路线图（更新 \`current_step\` 与 \`next_segment\`），如有改动在 \`${sourceBranch}\` 提交 \`docs(step-${target.stepId}): 同步步骤 ${target.stepId} 全段收官文档\`。`,
  );
  lines.push(
    `3. **保留分支结构合并回 ${targetBranch}**：切换到 \`${targetBranch}\`，执行 \`git merge --no-ff ${sourceBranch}\`（标题 \`${msg}\`，正文按 \`合入步骤 ${target.stepId} 共 M 个分段：\` 列出各中步骤合并提交），用 \`git branch -d ${sourceBranch}\` 安全删除大步骤分支，并推送 \`${targetBranch}\`（若未配置远端或加 \`no-push\` 则跳过推送）。`,
  );
  return lines.join('\n');
}

export function buildSegmentSessionTitle(segmentId: string, segmentTitle: string): string {
  const id = segmentId.trim();
  const title = segmentTitle.trim();
  const full = title ? `施工 ${id} · ${title}` : `施工 ${id}`;
  return full.length > 72 ? `${full.slice(0, 71)}…` : full;
}

export function buildStepSessionTitle(stepId: number | string, stepTitle: string): string {
  const id = String(stepId ?? '').trim();
  const title = stepTitle.trim();
  const full = title ? `整步 ${id} · ${title}` : `整步 ${id}`;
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
