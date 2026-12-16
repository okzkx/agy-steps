import React, { useMemo } from 'react';
import type { GlobalStats, RoadmapMeta, SegmentStatus, StepOverview, StepStatus } from '../types';
import {
  IconBook,
  IconCheck,
  IconChevronRight,
  IconFile,
  IconPlay,
} from './Icons';

interface RoadmapViewProps {
  roadmap: RoadmapMeta;
  stats: GlobalStats;
  steps: StepOverview[];
  filter: 'all' | StepStatus;
  selectedStepId: number | null;
  canMessage: boolean;
  onFilterChange: (f: 'all' | StepStatus) => void;
  onSelectStep: (stepId: number, focusSegmentId?: string, initialSubTab?: 'overview' | 'docs' | 'readme') => void;
  onOpenDoc: (relPath: string, title?: string) => void;
  onSendMessage: (text: string) => void;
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
  canMessage,
  onFilterChange,
  onSelectStep,
  onOpenDoc,
  onSendMessage,
}) => {
  const filteredSteps = useMemo(() => {
    if (filter === 'all') return steps;
    return steps.filter((s) => s.status === filter);
  }, [steps, filter]);

  // Display order: when viewing "all", show active & planned near top? No — architectural sequence 1..15 is true order,
  // with an explicit "当前推进锚点" hero card at the top jumping straight to the active step & next segment!
  const donePct =
    stats.totalSegments > 0
      ? Math.round((stats.completedSegments / stats.totalSegments) * 100)
      : 0;
  const partialPct =
    stats.totalSegments > 0
      ? Math.round(((stats.inProgressSegments + stats.partialSegments) / stats.totalSegments) * 100)
      : 0;

  const focus = stats.nextFocus;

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
              {stats.completedSteps}/{stats.totalSteps} 步 · {stats.completedSegments}/{stats.totalSegments} 段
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
        {focus && (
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
              {canMessage && (
                <button
                  type="button"
                  className="btn-subtle-sm"
                  onClick={() => onSendMessage(`/plan-execute ${focus.segmentId}`)}
                  title={`发送 /plan-execute ${focus.segmentId} 到当前对话`}
                >
                  <IconPlay size={11} />
                  启动施工
                </button>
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
              step.docCounts.plan + step.docCounts.design + step.docCounts.research + step.docCounts.report;
            return (
              <div
                key={step.id}
                className={`spine-row status-${step.status} ${isSelected ? 'is-selected' : ''} ${isCurrent ? 'is-current' : ''}`}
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
                      {step.milestone && <span className="milestone-badge mono">{step.milestone}</span>}
                    </div>
                    <span className={`status-badge badge-${step.status}`}>{step.statusLabel}</span>
                  </div>

                  <p className="step-summary">{step.summary}</p>

                  {/* Interactive Segment Pip Rail */}
                  {step.segments.length > 0 && (
                    <div className="seg-pips-row">
                      <div className="seg-pips" role="list" aria-label={`步骤 ${step.id} 分段`}>
                        {step.segments.map((seg) => (
                          <button
                            key={seg.id}
                            type="button"
                            className={`seg-pip ${SEG_STATUS_CLASS[seg.status]} ${
                              focus?.segmentId === seg.id ? 'is-next' : ''
                            }`}
                            title={`${seg.id} ${seg.title} · ${seg.statusLabel}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectStep(step.id, seg.id, 'overview');
                            }}
                          />
                        ))}
                      </div>
                      <span className="seg-count mono">
                        {step.counts.completed}/{step.counts.total} 段
                      </span>
                    </div>
                  )}

                  {/* Footer metadata & quick Design/Research shortcut */}
                  <div className="step-card-foot">
                    <div className="step-doc-chips">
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
                      {designResearchTotal === 0 && (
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
