import React, { useMemo, useState } from 'react';
import type { DocCategory, DocRef, RoadmapMeta, StepOverview } from '../types';
import { IconBook, IconChevronRight, IconFile, IconSearch } from './Icons';

interface DocsHubViewProps {
  docs: DocRef[];
  steps: StepOverview[];
  roadmap: RoadmapMeta;
  selectedDocPath: string | null;
  onOpenDoc: (relPath: string, title?: string) => void;
}

const CAT_META: Record<string, { label: string; badge: string }> = {
  all: { label: '全部', badge: '全部' },
  plan: { label: '施工计划', badge: '计划' },
  research: { label: '技术调研与诊断', badge: '调研' },
  design: { label: '架构设计与导读', badge: '设计' },
  report: { label: '验收与压测报告', badge: '验收' },
};

export const DocsHubView: React.FC<DocsHubViewProps> = ({
  docs,
  steps,
  roadmap,
  selectedDocPath,
  onOpenDoc,
}) => {
  const [catFilter, setCatFilter] = useState<'all' | DocCategory>('all');
  const [stepFilter, setStepFilter] = useState<string>('all');
  const [query, setQuery] = useState('');

  const counts = useMemo(() => {
    const c = { all: docs.length, plan: 0, research: 0, design: 0, report: 0 };
    for (const d of docs) {
      if (d.category === 'plan') c.plan += 1;
      else if (d.category === 'research') c.research += 1;
      else if (d.category === 'design') c.design += 1;
      else if (d.category === 'report') c.report += 1;
    }
    return c;
  }, [docs]);

  const filteredDocs = useMemo(() => {
    const q = query.trim().toLowerCase();
    return docs.filter((d) => {
      if (catFilter !== 'all' && d.category !== catFilter) return false;
      if (stepFilter === 'notes') {
        if (d.scope !== 'notes') return false;
      } else if (stepFilter !== 'all') {
        const sid = Number(stepFilter);
        if (!d.stepIds.includes(sid)) return false;
      }
      if (q) {
        const hay = `${d.title} ${d.path} ${d.segmentId || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [docs, catFilter, stepFilter, query]);

  const stepTitleById = useMemo(() => {
    const map = new Map<number, string>();
    for (const s of steps) map.set(s.id, s.title);
    return map;
  }, [steps]);

  return (
    <div className="view-scroll">
      {/* Quick Reference Shortcuts */}
      {(roadmap.researchIndexDoc || roadmap.roadmapDoc || roadmap.archiveDoc) && (
        <div className="hub-shortcuts">
          {roadmap.researchIndexDoc && (
            <button
              type="button"
              className="shortcut-card"
              onClick={() => onOpenDoc(roadmap.researchIndexDoc!, '渲染调研索引')}
            >
              <IconBook size={14} />
              <div className="shortcut-text">
                <span className="shortcut-title">渲染调研索引</span>
                <span className="shortcut-sub">选型基准与已落地机制总览</span>
              </div>
              <IconChevronRight size={13} />
            </button>
          )}
          {roadmap.roadmapDoc && (
            <button
              type="button"
              className="shortcut-card"
              onClick={() => onOpenDoc(roadmap.roadmapDoc!, '学习目标实现步骤')}
            >
              <IconFile size={14} />
              <div className="shortcut-text">
                <span className="shortcut-title">总执行路线图</span>
                <span className="shortcut-sub">验收口径与编号规范</span>
              </div>
              <IconChevronRight size={13} />
            </button>
          )}
        </div>
      )}

      {/* Search + Step Selector */}
      <div className="hub-controls">
        <div className="inline-search">
          <IconSearch size={13} className="inline-search-icon" />
          <input
            type="text"
            className="inline-search-input"
            placeholder="筛选计划、调研、导读、报告..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button
              type="button"
              className="inline-search-clear"
              onClick={() => setQuery('')}
            >
              ×
            </button>
          )}
        </div>

        <select
          className="step-select"
          value={stepFilter}
          onChange={(e) => setStepFilter(e.target.value)}
          aria-label="按步骤筛选"
        >
          <option value="all">全部步骤与笔记</option>
          <option value="notes">跨步专题笔记（笔记/）</option>
          {[...steps].reverse().map((s) => (
            <option key={s.id} value={String(s.id)}>
              步骤 {s.id}：{s.title}
            </option>
          ))}
        </select>
      </div>

      {/* Category pills */}
      <div className="filter-bar">
        {(['all', 'research', 'plan', 'design', 'report'] as const).map((cat) => (
          <button
            key={cat}
            type="button"
            className={`filter-pill ${catFilter === cat ? 'is-active' : ''}`}
            onClick={() => setCatFilter(cat)}
          >
            {CAT_META[cat].label} <span className="pill-num mono">{counts[cat]}</span>
          </button>
        ))}
      </div>

      {/* Doc List */}
      <div className="doc-card-list">
        {filteredDocs.length === 0 ? (
          <div className="empty-box">未找到匹配的设计或调研文档</div>
        ) : (
          filteredDocs.map((doc) => {
            const isSelected = selectedDocPath === doc.path;
            const badge = CAT_META[doc.category]?.badge || '文档';
            return (
              <button
                key={doc.path}
                type="button"
                className={`doc-row-card ${isSelected ? 'is-selected' : ''}`}
                onClick={() => onOpenDoc(doc.path, doc.title)}
              >
                <span className={`doc-cat-pill cat-${doc.category}`}>{badge}</span>
                <div className="doc-row-main">
                  <div className="doc-row-title">{doc.title}</div>
                  <div className="doc-row-meta">
                    {doc.stepIds.map((sid) => (
                      <span
                        key={sid}
                        className="step-ref-chip mono"
                        title={stepTitleById.get(sid) || `步骤 ${sid}`}
                      >
                        S{sid}
                      </span>
                    ))}
                    {doc.segmentId && <span className="step-ref-chip mono">{doc.segmentId}</span>}
                    {doc.scope === 'notes' && <span className="step-ref-chip">专题笔记</span>}
                    <span className="doc-row-path mono">{doc.path}</span>
                  </div>
                </div>
                <IconChevronRight size={13} className="doc-row-arrow" />
              </button>
            );
          })
        )}
      </div>
    </div>
  );
};
