import React, { useEffect, useMemo, useRef, useState } from 'react';
import { renderMarkdownSafe } from '../markdown';
import type { DocCategory, DocRef, SegmentDetail, SegmentStatus, StepDetail } from '../types';
import {
  IconArrowLeft,
  IconAttach,
  IconBook,
  IconChevronDown,
  IconChevronRight,
  IconExternal,
  IconFile,
  IconPlay,
} from './Icons';

interface StepDetailViewProps {
  step: StepDetail | null;
  loading: boolean;
  error: string;
  initialSubTab?: 'overview' | 'docs' | 'readme';
  focusSegmentId?: string | null;
  showBackButton: boolean;
  canMessage: boolean;
  canAttach: boolean;
  onBack: () => void;
  onOpenDoc: (relPath: string, title?: string) => void;
  onOpenNativeFile: (relPath: string) => void;
  onAttachContext: (label: string, text: string) => void;
  onSendMessage: (text: string) => void;
}

const DOC_GROUP_META: Array<{ key: DocCategory; label: string; badge: string }> = [
  { key: 'plan', label: '施工计划与拆解', badge: '计划' },
  { key: 'research', label: '技术调研与诊断审计', badge: '调研' },
  { key: 'design', label: '架构设计与流程导读', badge: '设计' },
  { key: 'report', label: '验收复核与压测报告', badge: '验收' },
];

export const StepDetailView: React.FC<StepDetailViewProps> = ({
  step,
  loading,
  error,
  initialSubTab = 'overview',
  focusSegmentId,
  showBackButton,
  canMessage,
  canAttach,
  onBack,
  onOpenDoc,
  onOpenNativeFile,
  onAttachContext,
  onSendMessage,
}) => {
  const [subTab, setSubTab] = useState<'overview' | 'docs' | 'readme'>(initialSubTab);
  const [segFilter, setSegFilter] = useState<'all' | 'pending' | 'done'>('all');
  const [expandedSegId, setExpandedSegId] = useState<string | null>(focusSegmentId || null);
  const [proseMode, setProseMode] = useState<'plan' | 'result'>('plan');
  const [proseExpanded, setProseExpanded] = useState<boolean>(false);
  const focusedRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setProseExpanded(false);
  }, [step?.id]);

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [step?.id, initialSubTab]);

  useEffect(() => {
    if (focusSegmentId) {
      setExpandedSegId(focusSegmentId);
      setSegFilter('all');
      setTimeout(() => {
        focusedRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 80);
    } else if (step) {
      // Auto-expand first non-completed segment if any
      const firstOpen = step.segments.find(
        (s) => s.status === 'in_progress' || s.status === 'planned',
      );
      setExpandedSegId(firstOpen ? firstOpen.id : null);
    }
  }, [step?.id, focusSegmentId]);

  const filteredSegments = useMemo(() => {
    if (!step) return [];
    if (segFilter === 'all') return step.segments;
    if (segFilter === 'pending') {
      return step.segments.filter(
        (s) => s.status === 'in_progress' || s.status === 'planned' || s.status === 'partial',
      );
    }
    return step.segments.filter((s) => s.status === 'completed');
  }, [step, segFilter]);

  const docsByGroup = useMemo(() => {
    if (!step) return [];
    return DOC_GROUP_META.map((meta) => ({
      ...meta,
      items: step.docs.filter((d) => d.category === meta.key),
    })).filter((g) => g.items.length > 0);
  }, [step]);

  const planHtml = useMemo(
    () => (step?.planProse ? renderMarkdownSafe(step.planProse).html : ''),
    [step?.planProse],
  );
  const resultHtml = useMemo(
    () => (step?.resultProse ? renderMarkdownSafe(step.resultProse).html : ''),
    [step?.resultProse],
  );

  if (loading && !step) {
    return (
      <div className="detail-loading">
        <span className="mini-spinner" />
        <span>加载步骤详情…</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="detail-error">
        {showBackButton && (
          <button type="button" className="btn-subtle-sm" onClick={onBack}>
            <IconArrowLeft size={13} /> 返回路线图
          </button>
        )}
        <p>{error}</p>
      </div>
    );
  }

  if (!step) {
    return (
      <div className="detail-empty">
        <p>在左侧选择一个开发步骤以查看分段详情、设计与调研文档。</p>
      </div>
    );
  }

  const pendingCount = step.counts.in_progress + step.counts.planned + step.counts.partial;

  const renderSegCard = (seg: SegmentDetail) => {
    const isOpen = expandedSegId === seg.id;
    const isFocused = focusSegmentId === seg.id;
    const nonLogDocs = seg.docs.filter(
      (d) => d.category !== 'log' && d.path !== seg.planDoc && d.path !== seg.guideDoc,
    );
    const logDocs = seg.docs.filter((d) => d.category === 'log');

    return (
      <div
        key={seg.id}
        ref={isFocused ? focusedRef : undefined}
        className={`seg-card seg-status-${seg.status} ${isOpen ? 'is-expanded' : ''} ${
          isFocused ? 'is-highlighted' : ''
        }`}
      >
        <button
          type="button"
          className="seg-card-head"
          onClick={() => setExpandedSegId(isOpen ? null : seg.id)}
        >
          <span className="seg-expand-icon">
            {isOpen ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}
          </span>
          <span className="seg-id mono">{seg.id}</span>
          <span className="seg-name">{seg.title}</span>
          <span className={`seg-badge seg-badge-${seg.status as SegmentStatus}`}>
            {seg.statusLabel}
          </span>
        </button>

        {!isOpen && seg.summary && <div className="seg-preview-summary">{seg.summary}</div>}

        {isOpen && (
          <div className="seg-body">
            {seg.summary && (
              <div className="seg-kv">
                <span className="seg-kv-label">计划</span>
                <p className="seg-kv-text">{seg.summary}</p>
              </div>
            )}
            {seg.resultSummary && seg.resultSummary !== '尚未开工' && (
              <div className="seg-kv">
                <span className="seg-kv-label">结果</span>
                <p className="seg-kv-text">{seg.resultSummary}</p>
              </div>
            )}

            {/* Quick action row */}
            <div className="seg-actions">
              {seg.planDoc && (
                <button
                  type="button"
                  className="chip-action chip-plan"
                  onClick={() => onOpenDoc(seg.planDoc!, `${seg.id} 施工计划`)}
                >
                  <IconBook size={12} /> 施工计划
                </button>
              )}
              {seg.guideDoc && (
                <button
                  type="button"
                  className="chip-action chip-design"
                  onClick={() => onOpenDoc(seg.guideDoc!, `${seg.id} 流程导读`)}
                >
                  <IconFile size={12} /> 流程导读
                </button>
              )}
              {seg.readmePath && (
                <button
                  type="button"
                  className="chip-action"
                  onClick={() => onOpenDoc(seg.readmePath!, `${seg.id} README`)}
                >
                  <IconFile size={12} /> 段 README
                </button>
              )}
              {canAttach && (
                <button
                  type="button"
                  className="chip-action"
                  onClick={() =>
                    onAttachContext(
                      `分段 ${seg.id} ${seg.title}`,
                      `分段 ${seg.id} ${seg.title}（状态：${seg.statusLabel}）\n摘要：${seg.summary}\n${
                        seg.readmePath ? `README：${seg.readmePath}\n` : ''
                      }${seg.planDoc ? `施工计划：${seg.planDoc}` : ''}`,
                    )
                  }
                >
                  <IconAttach size={12} /> 带入对话
                </button>
              )}
              {canMessage && (seg.status === 'planned' || seg.status === 'in_progress') && (
                <button
                  type="button"
                  className="chip-action chip-run"
                  onClick={() => onSendMessage(`/plan-execute ${seg.id}`)}
                >
                  <IconPlay size={11} /> 启动施工
                </button>
              )}
            </div>

            {/* N.M.K Tasks Table */}
            {seg.tasks.length > 0 && (
              <div className="seg-tasks">
                <div className="seg-sub-label">任务与施工记录（{seg.tasks.length}）</div>
                <div className="task-list">
                  {seg.tasks.map((t) => (
                    <div key={t.id} className="task-row">
                      <span className="task-id mono">{t.id}</span>
                      <div className="task-content">
                        <div className="task-plan">{t.plan}</div>
                        {t.result && t.result !== '尚未开工' && (
                          <div className="task-result">{t.result}</div>
                        )}
                      </div>
                      {t.docPath ? (
                        <button
                          type="button"
                          className="task-doc-link"
                          onClick={() => onOpenDoc(t.docPath!, `${t.id} ${t.docLabel}`)}
                        >
                          {t.docLabel || '记录'}
                        </button>
                      ) : (
                        <span className="task-pending-tag">{t.docLabel || '待施工'}</span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Extra docs in segment */}
            {(nonLogDocs.length > 0 || logDocs.length > 0) && (
              <div className="seg-docs">
                {nonLogDocs.length > 0 && (
                  <div className="seg-doc-chips">
                    {nonLogDocs.map((d: DocRef) => (
                      <button
                        key={d.path}
                        type="button"
                        className={`doc-chip cat-${d.category}`}
                        onClick={() => onOpenDoc(d.path, d.title)}
                      >
                        <IconFile size={11} />
                        <span>{d.title}</span>
                      </button>
                    ))}
                  </div>
                )}
                {logDocs.length > 0 && seg.tasks.length === 0 && (
                  <div className="seg-doc-chips">
                    {logDocs.map((d: DocRef) => (
                      <button
                        key={d.path}
                        type="button"
                        className="doc-chip cat-log"
                        onClick={() => onOpenDoc(d.path, d.title)}
                      >
                        <IconFile size={11} />
                        <span>{d.title}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="step-detail">
      {/* Header */}
      <div className="detail-header">
        <div className="detail-header-top">
          {showBackButton && (
            <button type="button" className="icon-btn" onClick={onBack} title="返回路线图">
              <IconArrowLeft size={15} />
            </button>
          )}
          <span className="step-num-lg mono">{String(step.id).padStart(2, '0')}</span>
          <div className="detail-title-wrap">
            <div className="detail-title-line">
              <h2 className="detail-title">{step.title}</h2>
              {step.milestone && <span className="milestone-badge mono">{step.milestone}</span>}
            </div>
            <div className="detail-meta-line">
              <span className={`status-badge badge-${step.status}`}>{step.statusLabel}</span>
              <span className="mono muted-tiny">
                {step.counts.completed}/{step.counts.total} 段已完成
              </span>
              {step.updatedAt && <span className="mono muted-tiny">更新 {step.updatedAt}</span>}
            </div>
          </div>
          <div className="detail-header-actions">
            {canAttach && (
              <button
                type="button"
                className="icon-btn"
                title="附带步骤上下文到对话"
                onClick={() =>
                  onAttachContext(
                    `步骤 ${step.id}：${step.title}`,
                    `步骤 ${step.id}：${step.title}（${step.statusLabel}）\n摘要：${step.summary}\nREADME：${step.readmePath}`,
                  )
                }
              >
                <IconAttach size={14} />
              </button>
            )}
            {step.readmePath && (
              <button
                type="button"
                className="icon-btn"
                title="在 AGY 侧栏打开 README 源文件"
                onClick={() => onOpenNativeFile(step.readmePath)}
              >
                <IconExternal size={14} />
              </button>
            )}
          </div>
        </div>

        {/* Sub-tabs */}
        <div className="subtab-bar">
          <button
            type="button"
            className={`subtab-btn ${subTab === 'overview' ? 'is-active' : ''}`}
            onClick={() => setSubTab('overview')}
          >
            概览与分段 <span className="pill-num mono">{step.segments.length}</span>
          </button>
          <button
            type="button"
            className={`subtab-btn ${subTab === 'docs' ? 'is-active' : ''}`}
            onClick={() => setSubTab('docs')}
          >
            设计与调研 <span className="pill-num mono">{step.docs.length}</span>
          </button>
          <button
            type="button"
            className={`subtab-btn ${subTab === 'readme' ? 'is-active' : ''}`}
            onClick={() => {
              if (step.readmePath) onOpenDoc(step.readmePath, `步骤 ${step.id} README`);
            }}
          >
            完整 README
          </button>
        </div>
      </div>

      {/* Sub-tab body */}
      <div className="view-scroll detail-scroll">
        {subTab === 'overview' && (
          <>
            {/* Plan vs Result Switcher Card */}
            {(planHtml || resultHtml) && (
              <section className="prose-switch-card">
                <div className="prose-switch-head">
                  <button
                    type="button"
                    className={`prose-tab ${proseMode === 'plan' ? 'is-active' : ''}`}
                    onClick={() => setProseMode('plan')}
                  >
                    计划（目标 / 做法 / 红线）
                  </button>
                  <button
                    type="button"
                    className={`prose-tab ${proseMode === 'result' ? 'is-active' : ''}`}
                    onClick={() => setProseMode('result')}
                  >
                    结果（实测与现状）
                  </button>
                </div>
                <div
                  className={`md-body md-compact ${proseExpanded ? '' : 'is-clamped'}`}
                  dangerouslySetInnerHTML={{
                    __html: proseMode === 'plan' ? planHtml : resultHtml || '<p>尚未开工。</p>',
                  }}
                />
                <button
                  type="button"
                  className="prose-expand-btn"
                  onClick={() => setProseExpanded((v) => !v)}
                >
                  {proseExpanded ? '收起正文' : '展开全部计划 / 结果'}
                </button>
              </section>
            )}

            {/* Segments section */}
            <section className="detail-section">
              <div className="section-head-row">
                <h3 className="section-heading">施工分段</h3>
                <div className="mini-filter-row">
                  <button
                    type="button"
                    className={`mini-filter ${segFilter === 'all' ? 'is-active' : ''}`}
                    onClick={() => setSegFilter('all')}
                  >
                    全部 {step.counts.total}
                  </button>
                  {pendingCount > 0 && (
                    <button
                      type="button"
                      className={`mini-filter ${segFilter === 'pending' ? 'is-active' : ''}`}
                      onClick={() => setSegFilter('pending')}
                    >
                      未完 {pendingCount}
                    </button>
                  )}
                  <button
                    type="button"
                    className={`mini-filter ${segFilter === 'done' ? 'is-active' : ''}`}
                    onClick={() => setSegFilter('done')}
                  >
                    已收官 {step.counts.completed}
                  </button>
                </div>
              </div>

              <div className="seg-list">
                {filteredSegments.length === 0 ? (
                  <div className="empty-box">该筛选下无分段</div>
                ) : (
                  filteredSegments.map(renderSegCard)
                )}
              </div>
            </section>
          </>
        )}

        {subTab === 'docs' && (
          <div className="docs-group-stack">
            {docsByGroup.length === 0 ? (
              <div className="empty-box">本步骤暂无登记的设计或调研文档</div>
            ) : (
              docsByGroup.map((grp) => (
                <section key={grp.key} className="doc-group-section">
                  <div className="doc-group-title">
                    <span className={`cat-dot cat-dot-${grp.key}`} />
                    <span>{grp.label}</span>
                    <span className="pill-num mono">{grp.items.length}</span>
                  </div>
                  <div className="doc-card-list">
                    {grp.items.map((doc) => (
                      <button
                        key={doc.path}
                        type="button"
                        className="doc-row-card"
                        onClick={() => onOpenDoc(doc.path, doc.title)}
                      >
                        <span className={`doc-cat-pill cat-${doc.category}`}>{grp.badge}</span>
                        <div className="doc-row-main">
                          <div className="doc-row-title">{doc.title}</div>
                          <div className="doc-row-path mono">
                            {doc.segmentId ? `[${doc.segmentId}] ` : ''}
                            {doc.scope === 'notes' ? '专题笔记 · ' : ''}
                            {doc.path}
                          </div>
                        </div>
                        <IconChevronRight size={13} className="doc-row-arrow" />
                      </button>
                    ))}
                  </div>
                </section>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
};
