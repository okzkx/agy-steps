import React, { useMemo, useState } from 'react';
import type { FixItem, FixesLedger, FixStatus } from '../types';
import {
  IconAttach,
  IconChat,
  IconChevronDown,
  IconChevronRight,
  IconExternal,
  IconFile,
} from './Icons';

interface FixesViewProps {
  fixes: FixesLedger | null;
  canMessage: boolean;
  canAttach: boolean;
  onOpenDoc: (relPath: string, title?: string) => void;
  onOpenNativeFile: (relPath: string) => void;
  onAttachContext: (label: string, text: string) => void;
  onSendMessage: (text: string) => void;
}

export const FixesView: React.FC<FixesViewProps> = ({
  fixes,
  canMessage,
  canAttach,
  onOpenDoc,
  onOpenNativeFile,
  onAttachContext,
  onSendMessage,
}) => {
  const [statusFilter, setStatusFilter] = useState<'active' | 'open' | 'partial' | 'closed' | 'all'>(
    'active',
  );
  const [priorityFilter, setPriorityFilter] = useState<string>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const priorities = useMemo(() => {
    if (!fixes) return [];
    const set = new Set(fixes.items.map((i) => i.priority).filter(Boolean));
    return ['P1', 'P2', 'P3', '计量', '独立修复'].filter((p) => set.has(p));
  }, [fixes]);

  const filteredItems = useMemo(() => {
    if (!fixes) return [];
    return fixes.items.filter((item) => {
      if (statusFilter === 'active') {
        if (item.status !== 'open' && item.status !== 'in_progress' && item.status !== 'partial') {
          return false;
        }
      } else if (statusFilter === 'open') {
        if (item.status !== 'open' && item.status !== 'in_progress') return false;
      } else if (statusFilter !== 'all' && item.status !== statusFilter) {
        return false;
      }
      if (priorityFilter !== 'all' && item.priority !== priorityFilter) return false;
      return true;
    });
  }, [fixes, statusFilter, priorityFilter]);

  if (!fixes) {
    return (
      <div className="view-scroll">
        <div className="empty-box">当前工作区未找到待修复清单（待修复清单/待修复清单.md）</div>
      </div>
    );
  }

  const renderCard = (item: FixItem) => {
    const isOpen = expandedId === item.id;
    const priClass =
      item.priority === 'P1'
        ? 'pri-p1'
        : item.priority === 'P2'
          ? 'pri-p2'
          : item.priority === 'P3'
            ? 'pri-p3'
            : 'pri-other';

    return (
      <div
        key={item.id}
        className={`fix-card fix-status-${item.status as FixStatus} ${isOpen ? 'is-expanded' : ''}`}
      >
        <button
          type="button"
          className="fix-card-head"
          onClick={() => setExpandedId(isOpen ? null : item.id)}
        >
          <span className="seg-expand-icon">
            {isOpen ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}
          </span>
          <span className="fix-id mono">{item.id}</span>
          <span className={`pri-badge ${priClass}`}>{item.priority}</span>
          <span className="fix-title">{item.title}</span>
          <span className={`fix-status-pill pill-${item.status}`}>{item.statusLabel}</span>
        </button>

        {!isOpen && item.description && item.description !== item.title && (
          <div className="fix-preview">{item.description}</div>
        )}

        {isOpen && (
          <div className="fix-body">
            <div className="fix-meta-tags">
              <span className="micro-tag">{item.category}</span>
            </div>

            {item.description && (
              <div className="fix-field">
                <span className="fix-field-label">问题与现象</span>
                <p className="fix-field-text">{item.description}</p>
              </div>
            )}

            {item.locations.length > 0 && (
              <div className="fix-field">
                <span className="fix-field-label">代码落点</span>
                <div className="loc-chips">
                  {item.locations.map((loc, idx) =>
                    loc.resolvedPath ? (
                      <button
                        key={idx}
                        type="button"
                        className="loc-chip is-clickable mono"
                        title={`在侧栏打开 ${loc.resolvedPath}`}
                        onClick={() => onOpenNativeFile(loc.resolvedPath!)}
                      >
                        <IconExternal size={10} />
                        {loc.text}
                      </button>
                    ) : (
                      <span key={idx} className="loc-chip mono">
                        {loc.text}
                      </span>
                    ),
                  )}
                </div>
              </div>
            )}

            {item.resolution && (
              <div className="fix-field">
                <span className="fix-field-label">
                  {item.status === 'closed' ? '关闭结论与证据' : '修复方向 / 待决方案'}
                </span>
                <p className="fix-field-text">{item.resolution}</p>
              </div>
            )}

            <div className="fix-actions">
              {item.links.map((lk, idx) => (
                <button
                  key={idx}
                  type="button"
                  className="chip-action"
                  onClick={() => onOpenDoc(lk.path, lk.label)}
                >
                  <IconFile size={11} /> {lk.label}
                </button>
              ))}
              {canAttach && (
                <button
                  type="button"
                  className="chip-action"
                  onClick={() =>
                    onAttachContext(
                      `待修复 ${item.id} ${item.title}`,
                      `待修复项 ${item.id}（${item.priority} / ${item.statusLabel}）\n标题：${item.title}\n现象：${item.description}\n落点：${item.locations.map((l) => l.text).join('、')}\n方向/结论：${item.resolution}`,
                    )
                  }
                >
                  <IconAttach size={11} /> 带入对话
                </button>
              )}
              {canMessage && item.status !== 'closed' && (
                <button
                  type="button"
                  className="chip-action chip-run"
                  onClick={() =>
                    onSendMessage(
                      `请结合待修复清单分析并制定 ${item.id}（${item.title}）的修复方案，问题描述、修复目标、改动方案与预期结果请全部用大白话写清楚。`,
                    )
                  }
                >
                  <IconChat size={11} /> 让 AI 分析修复
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="view-scroll">
      {/* KPI Strip */}
      <div className="kpi-grid">
        <button
          type="button"
          className={`kpi-tile kpi-open ${statusFilter === 'open' ? 'is-active' : ''}`}
          onClick={() => setStatusFilter('open')}
        >
          <span className="kpi-num mono">{fixes.counts.open + fixes.counts.in_progress}</span>
          <span className="kpi-label">未修复</span>
        </button>
        <button
          type="button"
          className={`kpi-tile kpi-partial ${statusFilter === 'partial' ? 'is-active' : ''}`}
          onClick={() => setStatusFilter('partial')}
        >
          <span className="kpi-num mono">{fixes.counts.partial}</span>
          <span className="kpi-label">部分闭环</span>
        </button>
        <button
          type="button"
          className={`kpi-tile kpi-closed ${statusFilter === 'closed' ? 'is-active' : ''}`}
          onClick={() => setStatusFilter('closed')}
        >
          <span className="kpi-num mono">{fixes.counts.closed}</span>
          <span className="kpi-label">已关闭</span>
        </button>
        <button
          type="button"
          className={`kpi-tile ${statusFilter === 'all' ? 'is-active' : ''}`}
          onClick={() => setStatusFilter('all')}
        >
          <span className="kpi-num mono">{fixes.counts.total}</span>
          <span className="kpi-label">总台账</span>
        </button>
      </div>

      {/* Filter Bar */}
      <div className="filter-bar">
        <button
          type="button"
          className={`filter-pill ${statusFilter === 'active' ? 'is-active' : ''}`}
          onClick={() => setStatusFilter('active')}
        >
          当前待处理 <span className="pill-num mono">{fixes.counts.open + fixes.counts.in_progress + fixes.counts.partial}</span>
        </button>
        <button
          type="button"
          className={`filter-pill ${statusFilter === 'open' ? 'is-active' : ''}`}
          onClick={() => setStatusFilter('open')}
        >
          未修复 <span className="pill-num mono">{fixes.counts.open}</span>
        </button>
        <button
          type="button"
          className={`filter-pill ${statusFilter === 'closed' ? 'is-active' : ''}`}
          onClick={() => setStatusFilter('closed')}
        >
          已关闭 <span className="pill-num mono">{fixes.counts.closed}</span>
        </button>
        <button
          type="button"
          className={`filter-pill ${statusFilter === 'all' ? 'is-active' : ''}`}
          onClick={() => setStatusFilter('all')}
        >
          全部
        </button>
      </div>

      {priorities.length > 1 && (
        <div className="subfilter-row">
          <button
            type="button"
            className={`mini-filter ${priorityFilter === 'all' ? 'is-active' : ''}`}
            onClick={() => setPriorityFilter('all')}
          >
            全部级别
          </button>
          {priorities.map((p) => (
            <button
              key={p}
              type="button"
              className={`mini-filter ${priorityFilter === p ? 'is-active' : ''}`}
              onClick={() => setPriorityFilter(p)}
            >
              {p}
            </button>
          ))}
        </div>
      )}

      {/* Items */}
      <div className="card-stack">
        {filteredItems.length === 0 ? (
          <div className="empty-box">该筛选条件下暂无缺陷记录</div>
        ) : (
          filteredItems.map(renderCard)
        )}
      </div>

      {/* Archived records & companion docs */}
      {(fixes.archives.length > 0 || fixes.relatedDocs.length > 0) && (
        <section className="companion-card">
          <div className="section-head-row">
            <h3 className="section-heading">归档记录与配套文档</h3>
            <button
              type="button"
              className="legend-doc-btn"
              onClick={() => onOpenDoc(fixes.ledgerPath, '待修复清单原文')}
            >
              <IconFile size={12} /> 清单原文
            </button>
          </div>
          <div className="doc-card-list">
            {fixes.archives.map((ar) => (
              <button
                key={ar.folder}
                type="button"
                className="doc-row-card"
                disabled={!ar.docPath}
                onClick={() => ar.docPath && onOpenDoc(ar.docPath, ar.title)}
              >
                <span className="doc-cat-pill cat-report">已归档</span>
                <div className="doc-row-main">
                  <div className="doc-row-title">{ar.title}</div>
                  <div className="doc-row-path mono">
                    {ar.folder} {ar.date ? `· ${ar.date}` : ''}
                  </div>
                </div>
                <IconChevronRight size={13} className="doc-row-arrow" />
              </button>
            ))}
            {fixes.relatedDocs.map((rd) => (
              <button
                key={rd.path}
                type="button"
                className="doc-row-card"
                onClick={() => onOpenDoc(rd.path, rd.title)}
              >
                <span className={`doc-cat-pill cat-${rd.category === 'plan' ? 'plan' : 'design'}`}>
                  {rd.category === 'plan' ? '计划' : '记录'}
                </span>
                <div className="doc-row-main">
                  <div className="doc-row-title">{rd.title}</div>
                  <div className="doc-row-path mono">{rd.path}</div>
                </div>
                <IconChevronRight size={13} className="doc-row-arrow" />
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
