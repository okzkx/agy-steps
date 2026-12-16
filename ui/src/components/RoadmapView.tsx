import React, { useMemo } from 'react';
import { getRunStateLabel } from '../sessionPrompt';
import type {
  GlobalStats,
  RoadmapMeta,
  SegmentLaunchTarget,
  SegmentSessionInfo,
  SegmentStatus,
  SessionContextPayload,
  StepOverview,
  StepStatus,
} from '../types';
import {
  IconAttach,
  IconBook,
  IconChat,
  IconCheck,
  IconChevronRight,
  IconCopy,
  IconFile,
  IconLink,
  IconPlay,
  IconPlusChat,
} from './Icons';

interface RoadmapViewProps {
  roadmap: RoadmapMeta;
  stats: GlobalStats;
  steps: StepOverview[];
  filter: 'all' | StepStatus;
  selectedStepId: number | null;
  sessionContext: SessionContextPayload | null;
  launchingSegmentId: string | null;
  canMessage: boolean;
  canAttach: boolean;
  canLaunchSession: boolean;
  onFilterChange: (f: 'all' | StepStatus) => void;
  onSelectStep: (
    stepId: number,
    focusSegmentId?: string,
    initialSubTab?: 'overview' | 'docs' | 'readme',
  ) => void;
  onOpenDoc: (relPath: string, title?: string) => void;
  onAttachContext: (label: string, text: string) => void;
  onLaunchSegmentSession: (target: SegmentLaunchTarget) => void;
  onOpenSessionManager: (target: SegmentLaunchTarget) => void;
  onSendSegmentToCurrent: (target: SegmentLaunchTarget) => void;
  onCopySessionTitle: (title: string) => void;
}

const SEG_STATUS_CLASS: Record<SegmentStatus, string> = {
  completed: 'pip-completed',
  in_progress: 'pip-in_progress',
  planned: 'pip-planned',
  partial: 'pip-partial',
  deferred: 'pip-deferred',
  promoted: 'pip-promoted',
};

export const RoadmapView: React.FC<RoadmapViewProps> = ({
  roadmap,
  stats,
  steps,
  filter,
  selectedStepId,
  sessionContext,
  launchingSegmentId,
  canMessage,
  canAttach,
  canLaunchSession,
  onFilterChange,
  onSelectStep,
  onOpenDoc,
  onAttachContext,
  onLaunchSegmentSession,
  onOpenSessionManager,
  onSendSegmentToCurrent,
  onCopySessionTitle,
}) => {
  const filteredSteps = useMemo(() => {
    if (filter === 'all') return steps;
    return steps.filter((s) => s.status === filter);
  }, [steps, filter]);

  const donePct =
    stats.totalSegments > 0
      ? Math.round((stats.completedSegments / stats.totalSegments) * 100)
      : 0;
  const partialPct =
    stats.totalSegments > 0
      ? Math.round(((stats.inProgressSegments + stats.partialSegments) / stats.totalSegments) * 100)
      : 0;

  const focus = stats.nextFocus;
  const sessionsBySegment = sessionContext?.sessionsBySegment || {};
  const focusSession: SegmentSessionInfo | null = focus
    ? sessionsBySegment[focus.segmentId] || null
    : null;
  const focusTarget: SegmentLaunchTarget | null = focus
    ? {
        stepId: focus.stepId,
        stepTitle: focus.stepTitle,
        segmentId: focus.segmentId,
        segmentTitle: focus.segmentTitle,
        planDoc: focus.planDoc,
        readmePath: focus.readmeDoc,
        summary: focus.summary,
      }
    : null;

  return (
    <div className="view-scroll">
      {/* Project Hero & Progress Rail */}
      <section className="hero-card">
        <div className="hero-top">
          <div className="hero-title-group">
            <span className="hero-eyebrow mono">{roadmap.project}</span>
            <h2 className="hero-title">{roadmap.title}</h2>
          </div>
          <div className="hero-ratio mono">
            <span className="hero-pct">{donePct}%</span>
            <span className="hero-ratio-sub">
              {stats.completedSteps}/{stats.totalSteps} 步 · {stats.completedSegments}/
              {stats.totalSegments} 段
            </span>
          </div>
        </div>

        {/* Segmented Progress Bar */}
        <div className="progress-track" aria-label="总体进度">
          <div className="progress-seg progress-done" style={{ width: `${donePct}%` }} />
          {partialPct > 0 && (
            <div className="progress-seg progress-active" style={{ width: `${partialPct}%` }} />
          )}
        </div>

        <div className="hero-legend">
          <span className="legend-item">
            <i className="dot dot-completed" />
            已完成 <b>{stats.completedSteps}</b> 步
          </span>
          <span className="legend-item">
            <i className="dot dot-in_progress" />
            进行中 <b>{stats.inProgressSteps}</b> 步
          </span>
          <span className="legend-item">
            <i className="dot dot-planned" />
            已计划 <b>{stats.plannedSteps}</b> 步
          </span>
          {roadmap.roadmapDoc && (
            <button
              type="button"
              className="legend-doc-btn"
              onClick={() => onOpenDoc(roadmap.roadmapDoc!, '学习目标实现步骤')}
              title="查看总路线图原文"
            >
              <IconFile size={12} />
              路线图原文
            </button>
          )}
        </div>

        {/* Active Focus Anchor Card */}
        {focus && focusTarget && (
          <div className="focus-anchor">
            <div className="focus-anchor-head">
              <span className="focus-tag">
                <span className="pulse-dot" />
                下一步推进
              </span>
              <span className="focus-step-ref mono">
                步骤 {focus.stepId} · {focus.stepTitle}
              </span>
            </div>
            <div className="focus-main">
              <span className="focus-seg-id mono">{focus.segmentId}</span>
              <span className="focus-seg-title">{focus.segmentTitle}</span>
            </div>
            {focus.summary && <p className="focus-summary">{focus.summary}</p>}

            {/* Bound 1:1 session indicator inside focus anchor */}
            {focusSession && (
              <div className={`focus-session-strip run-${focusSession.runState}`}>
                <span className={`session-state-pill state-${focusSession.runState}`}>
                  <i className="session-state-dot" />
                  {getRunStateLabel(focusSession.runState, focusSession.archived)}
                </span>
                <span className="focus-session-title" title={focusSession.title}>
                  {focusSession.title}
                </span>
                {focusSession.isCurrentConversation && (
                  <span className="session-here-pill">当前会话</span>
                )}
                {focusSession.source === 'auto' && !focusSession.isCurrentConversation && (
                  <span className="session-source-pill">自动识别</span>
                )}
              </div>
            )}

            <div className="focus-actions">
              <button
                type="button"
                className="btn-primary-sm"
                onClick={() => onSelectStep(focus.stepId, focus.segmentId, 'overview')}
              >
                打开本段
              </button>
              {focus.planDoc && (
                <button
                  type="button"
                  className="btn-subtle-sm"
                  onClick={() => onOpenDoc(focus.planDoc!, `${focus.segmentId} 施工计划`)}
                >
                  <IconBook size={12} />
                  看施工计划
                </button>
              )}

              {focusSession ? (
                <>
                  {focusSession.isCurrentConversation && canMessage ? (
                    <button
                      type="button"
                      className="btn-subtle-sm"
                      onClick={() => onSendSegmentToCurrent(focusTarget)}
                      title={`向当前专属会话发送 /plan-execute ${focus.segmentId}`}
                    >
                      <IconPlay size={11} />
                      发施工指令
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn-subtle-sm"
                      onClick={() => onCopySessionTitle(focusSession.title)}
                      title="复制专属会话标题，便于在左侧会话列表切入"
                    >
                      <IconCopy size={11} />
                      复制会话名
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-subtle-sm"
                    onClick={() => onOpenSessionManager(focusTarget)}
                    title="查看、改绑、重开或解绑本段专属会话"
                  >
                    <IconLink size={11} />
                    管理会话
                  </button>
                </>
              ) : (
                <>
                  {canLaunchSession && (
                    <button
                      type="button"
                      className="btn-subtle-sm btn-session-launch"
                      disabled={launchingSegmentId === focus.segmentId}
                      onClick={() => onLaunchSegmentSession(focusTarget)}
                      title={`为分段 ${focus.segmentId} 新建独立会话并发送 /plan-execute ${focus.segmentId}`}
                    >
                      <IconPlusChat size={12} />
                      {launchingSegmentId === focus.segmentId ? '开启中…' : '新会话施工'}
                    </button>
                  )}
                  {canAttach && (
                    <button
                      type="button"
                      className="btn-subtle-sm"
                      onClick={() =>
                        onAttachContext(
                          `分段 ${focus.segmentId} ${focus.segmentTitle}`,
                          `分段 ${focus.segmentId} ${focus.segmentTitle}（${focus.statusLabel}）\n摘要：${focus.summary}\n${
                            focus.readmeDoc ? `README：${focus.readmeDoc}\n` : ''
                          }${focus.planDoc ? `施工计划：${focus.planDoc}` : ''}`,
                        )
                      }
                      title="仅作为上下文附带到当前对话输入框"
                    >
                      <IconAttach size={11} />
                      带入当前
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-subtle-sm"
                    onClick={() => onOpenSessionManager(focusTarget)}
                    title="将当前会话或已有会话关联到此分段"
                  >
                    <IconLink size={11} />
                    关联会话
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Filter Bar */}
      <div className="filter-bar">
        <button
          type="button"
          className={`filter-pill ${filter === 'all' ? 'is-active' : ''}`}
          onClick={() => onFilterChange('all')}
        >
          全部 <span className="pill-num mono">{stats.totalSteps}</span>
        </button>
        <button
          type="button"
          className={`filter-pill filter-in_progress ${filter === 'in_progress' ? 'is-active' : ''}`}
          onClick={() => onFilterChange('in_progress')}
        >
          进行中 <span className="pill-num mono">{stats.inProgressSteps}</span>
        </button>
        <button
          type="button"
          className={`filter-pill filter-planned ${filter === 'planned' ? 'is-active' : ''}`}
          onClick={() => onFilterChange('planned')}
        >
          已计划 <span className="pill-num mono">{stats.plannedSteps}</span>
        </button>
        <button
          type="button"
          className={`filter-pill filter-completed ${filter === 'completed' ? 'is-active' : ''}`}
          onClick={() => onFilterChange('completed')}
        >
          已完成 <span className="pill-num mono">{stats.completedSteps}</span>
        </button>
      </div>

      {/* Vertical Engineering Spine */}
      <div className="step-spine">
        {filteredSteps.length === 0 ? (
          <div className="empty-box">当前筛选条件下没有匹配步骤</div>
        ) : (
          filteredSteps.map((step, idx) => {
            const isSelected = selectedStepId === step.id;
            const isCurrent = roadmap.currentStep === step.id;
            const designResearchTotal =
              step.docCounts.plan +
              step.docCounts.design +
              step.docCounts.research +
              step.docCounts.report;

            const stepSessions = step.segments
              .map((seg) => sessionsBySegment[seg.id])
              .filter((s): s is SegmentSessionInfo => Boolean(s));
            const runningSession =
              stepSessions.find((s) => s.runState === 'running') ||
              stepSessions.find((s) => s.isCurrentConversation) ||
              stepSessions[0] ||
              null;

            return (
              <div
                key={step.id}
                className={`spine-row status-${step.status} ${isSelected ? 'is-selected' : ''} ${
                  isCurrent ? 'is-current' : ''
                }`}
              >
                {/* Left Vertical Rail */}
                <div className="spine-rail" aria-hidden="true">
                  <span className={`spine-node node-${step.status}`}>
                    {step.status === 'completed' ? (
                      <IconCheck size={10} />
                    ) : step.status === 'in_progress' ? (
                      <span className="node-inner-dot" />
                    ) : (
                      <span className="node-hollow" />
                    )}
                  </span>
                  {idx < filteredSteps.length - 1 && <span className="spine-line" />}
                </div>

                {/* Step Card */}
                <article
                  className="step-card"
                  onClick={() => onSelectStep(step.id, undefined, 'overview')}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectStep(step.id, undefined, 'overview');
                    }
                  }}
                >
                  <div className="step-card-head">
                    <div className="step-card-title-row">
                      <span className="step-num mono">{String(step.id).padStart(2, '0')}</span>
                      <h3 className="step-title">{step.title}</h3>
                      {step.milestone && (
                        <span className="milestone-badge mono">{step.milestone}</span>
                      )}
                    </div>
                    <span className={`status-badge badge-${step.status}`}>{step.statusLabel}</span>
                  </div>

                  <p className="step-summary">{step.summary}</p>

                  {/* Interactive Segment Pip Rail */}
                  {step.segments.length > 0 && (
                    <div className="seg-pips-row">
                      <div className="seg-pips" role="list" aria-label={`步骤 ${step.id} 分段`}>
                        {step.segments.map((seg) => {
                          const segSess = sessionsBySegment[seg.id];
                          const pipTitle = segSess
                            ? `${seg.id} ${seg.title} · ${seg.statusLabel} · 会话(${getRunStateLabel(segSess.runState, segSess.archived)}): ${segSess.title}`
                            : `${seg.id} ${seg.title} · ${seg.statusLabel}`;
                          return (
                            <button
                              key={seg.id}
                              type="button"
                              className={`seg-pip ${SEG_STATUS_CLASS[seg.status]} ${
                                focus?.segmentId === seg.id ? 'is-next' : ''
                              } ${segSess ? 'has-session' : ''} ${
                                segSess?.runState === 'running' ? 'has-session-running' : ''
                              } ${segSess?.isCurrentConversation ? 'is-current-conv' : ''}`}
                              title={pipTitle}
                              onClick={(e) => {
                                e.stopPropagation();
                                onSelectStep(step.id, seg.id, 'overview');
                              }}
                            />
                          );
                        })}
                      </div>
                      <span className="seg-count mono">
                        {step.counts.completed}/{step.counts.total} 段
                      </span>
                    </div>
                  )}

                  {/* Footer metadata, active session badge & quick Design/Research shortcut */}
                  <div className="step-card-foot">
                    <div className="step-doc-chips">
                      {runningSession && (
                        <button
                          type="button"
                          className={`micro-chip chip-session ${
                            runningSession.runState === 'running'
                              ? 'is-running'
                              : runningSession.isCurrentConversation
                                ? 'is-here'
                                : ''
                          }`}
                          title={`跳转至已关联会话的分段 ${runningSession.segmentId}（共 ${stepSessions.length} 个关联会话）`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectStep(step.id, runningSession.segmentId, 'overview');
                          }}
                        >
                          <IconChat size={10} />
                          <span>
                            {runningSession.runState === 'running'
                              ? `${runningSession.segmentId} 运行中`
                              : runningSession.isCurrentConversation
                                ? `${runningSession.segmentId} 当前会话`
                                : `会话 ${stepSessions.length}`}
                          </span>
                        </button>
                      )}
                      {step.docCounts.plan > 0 && (
                        <button
                          type="button"
                          className="micro-chip chip-plan"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectStep(step.id, undefined, 'docs');
                          }}
                        >
                          计划 {step.docCounts.plan}
                        </button>
                      )}
                      {step.docCounts.design > 0 && (
                        <button
                          type="button"
                          className="micro-chip chip-design"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectStep(step.id, undefined, 'docs');
                          }}
                        >
                          设计 {step.docCounts.design}
                        </button>
                      )}
                      {step.docCounts.research > 0 && (
                        <button
                          type="button"
                          className="micro-chip chip-research"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectStep(step.id, undefined, 'docs');
                          }}
                        >
                          调研 {step.docCounts.research}
                        </button>
                      )}
                      {step.docCounts.report > 0 && (
                        <button
                          type="button"
                          className="micro-chip chip-report"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectStep(step.id, undefined, 'docs');
                          }}
                        >
                          验收 {step.docCounts.report}
                        </button>
                      )}
                      {designResearchTotal === 0 && !runningSession && (
                        <span className="muted-tiny">点击查看步骤详情</span>
                      )}
                    </div>
                    <IconChevronRight size={13} className="step-chevron" />
                  </div>
                </article>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
