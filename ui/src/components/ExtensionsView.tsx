import React, { useMemo, useRef, useState } from 'react';
import { renderMarkdownSafe } from '../markdown';
import type { ExtensionItem, ExtensionsLedger, ExtensionStatus } from '../types';
import {
  IconAttach,
  IconBook,
  IconChat,
  IconChevronDown,
  IconChevronRight,
  IconFile,
} from './Icons';

interface ExtensionsViewProps {
  extensions: ExtensionsLedger | null;
  canMessage: boolean;
  canAttach: boolean;
  onOpenDoc: (relPath: string, title?: string) => void;
  onJumpToStep: (stepId: number) => void;
  onAttachContext: (label: string, text: string) => void;
  onSendMessage: (text: string) => void;
}

const STATUS_FILTERS: Array<{ key: 'all' | ExtensionStatus; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'backlog', label: '挂起' },
  { key: 'partial_done', label: '部分已落地' },
  { key: 'partial_mitigated', label: '部分已缓解' },
  { key: 'no_plan', label: '暂无计划' },
  { key: 'frozen', label: '永久挂起' },
];

export const ExtensionsView: React.FC<ExtensionsViewProps> = ({
  extensions,
  canMessage,
  canAttach,
  onOpenDoc,
  onJumpToStep,
  onAttachContext,
  onSendMessage,
}) => {
  const [statusFilter, setStatusFilter] = useState<'all' | ExtensionStatus>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [showPromoted, setShowPromoted] = useState(false);
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const filteredGroups = useMemo(() => {
    if (!extensions) return [];
    return extensions.groups
      .map((g) => ({
        ...g,
        items:
          statusFilter === 'all'
            ? g.items
            : g.items.filter((it) => it.status === statusFilter),
      }))
      .filter((g) => g.items.length > 0);
  }, [extensions, statusFilter]);

  const jumpToItem = (targetId: string) => {
    setStatusFilter('all');
    setExpandedId(targetId);
    setHighlightId(targetId);
    setTimeout(() => {
      const el = cardRefs.current[targetId];
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 50);
    setTimeout(() => setHighlightId((cur) => (cur === targetId ? null : cur)), 1800);
  };

  if (!extensions) {
    return (
      <div className="view-scroll">
        <div className="empty-box">当前工作区未找到外置拓展需求（外置拓展需求/外置拓展需求.md）</div>
      </div>
    );
  }

  const renderCard = (item: ExtensionItem) => {
    const isOpen = expandedId === item.id;
    const isHighlighted = highlightId === item.id;

    return (
      <div
        key={item.id}
        ref={(el) => {
          cardRefs.current[item.id] = el;
        }}
        className={`ext-card ext-status-${item.status} ${isOpen ? 'is-expanded' : ''} ${
          isHighlighted ? 'is-highlighted' : ''
        }`}
      >
        <button
          type="button"
          className="ext-card-head"
          onClick={() => setExpandedId(isOpen ? null : item.id)}
        >
          <span className="seg-expand-icon">
            {isOpen ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}
          </span>
          <span className="ext-id mono">{item.id}</span>
          <span className="ext-title">{item.title}</span>
          <span className={`ext-badge ext-badge-${item.status}`}>{item.statusLabel}</span>
        </button>

        {/* Compact relation & deps bar */}
        {(item.relationText || item.deps.length > 0) && (
          <div className="ext-meta-row">
            {item.relationText && <span className="ext-relation">{item.relationText}</span>}
            {item.deps.length > 0 && (
              <div className="ext-dep-chips">
                {item.deps.map((dep) => (
                  <button
                    key={dep}
                    type="button"
                    className="dep-chip mono"
                    title={`跳转到 ${dep}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      jumpToItem(dep);
                    }}
                  >
                    {dep}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {isOpen && (
          <div className="ext-body">
            {item.pain && (
              <div className="ext-section">
                <span className="ext-label">现状与痛点</span>
                <div
                  className="md-body md-inline-prose"
                  dangerouslySetInnerHTML={{ __html: renderMarkdownSafe(item.pain).html }}
                />
              </div>
            )}
            {item.goal && (
              <div className="ext-section">
                <span className="ext-label">想做成什么</span>
                <div
                  className="md-body md-inline-prose"
                  dangerouslySetInnerHTML={{ __html: renderMarkdownSafe(item.goal).html }}
                />
              </div>
            )}
            {item.when && (
              <div className="ext-section">
                <span className="ext-label">什么时候值得做</span>
                <div
                  className="md-body md-inline-prose"
                  dangerouslySetInnerHTML={{ __html: renderMarkdownSafe(item.when).html }}
                />
              </div>
            )}
            {item.boundaries && (
              <div className="ext-section">
                <span className="ext-label">边界与开工前敲定</span>
                <div
                  className="md-body md-inline-prose"
                  dangerouslySetInnerHTML={{ __html: renderMarkdownSafe(item.boundaries).html }}
                />
              </div>
            )}

            <div className="ext-actions">
              {item.docs.map((d) => (
                <button
                  key={d.path}
                  type="button"
                  className="chip-action chip-research"
                  onClick={() => onOpenDoc(d.path, d.title)}
                >
                  <IconBook size={11} /> {d.title}
                </button>
              ))}
              {canAttach && (
                <button
                  type="button"
                  className="chip-action"
                  onClick={() =>
                    onAttachContext(
                      `外置拓展 ${item.id} ${item.title}`,
                      `外置拓展需求 ${item.id} ${item.title}（${item.statusLabel}）\n所属方向：${item.groupTitle}\n痛点：${item.pain}\n目标：${item.goal}\n边界：${item.boundaries}`,
                    )
                  }
                >
                  <IconAttach size={11} /> 带入对话
                </button>
              )}
              {canMessage && item.status !== 'frozen' && (
                <button
                  type="button"
                  className="chip-action chip-run"
                  onClick={() =>
                    onSendMessage(
                      `请评估外置拓展需求 ${item.id}（${item.title}），帮我整理成纯文档立案计划（不改代码）；施工计划、目标、边界与验收标准请全部用大白话写清楚，让人一眼看懂。`,
                    )
                  }
                >
                  <IconChat size={11} /> 发给 AI 评估立案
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
      {/* Header Summary Card */}
      <section className="ext-hero">
        <div className="ext-hero-row">
          <div>
            <h2 className="hero-title">{extensions.title}</h2>
            <p className="ext-hero-sub">
              共 <b className="mono">{extensions.counts.total}</b> 项候选储备
              {extensions.nextId ? ` · 新增顺延 #${extensions.nextId}` : ''}
            </p>
          </div>
          <button
            type="button"
            className="legend-doc-btn"
            onClick={() => onOpenDoc(extensions.ledgerPath, '外置拓展需求原文')}
          >
            <IconFile size={12} /> 清单原文
          </button>
        </div>

        {/* Promoted history drawer */}
        {extensions.promotedHistory.length > 0 && (
          <div className="promoted-box">
            <button
              type="button"
              className="promoted-toggle"
              onClick={() => setShowPromoted((v) => !v)}
            >
              {showPromoted ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
              <span>已转正 / 已移出历史（{extensions.promotedHistory.length} 批）</span>
            </button>
            {showPromoted && (
              <div className="promoted-list">
                {extensions.promotedHistory.map((p, idx) => (
                  <div key={idx} className="promoted-row">
                    <span className="promoted-ids mono">{p.ids.join(' ')}</span>
                    <span className="promoted-title">{p.title}</span>
                    {p.step ? (
                      <button
                        type="button"
                        className="promoted-jump"
                        onClick={() => onJumpToStep(p.step!)}
                      >
                        → {p.target}
                      </button>
                    ) : (
                      <span className="promoted-target">→ {p.target}</span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Filter Bar */}
      <div className="filter-bar">
        {STATUS_FILTERS.map((f) => {
          const count =
            f.key === 'all'
              ? extensions.counts.total
              : extensions.counts.byStatus[f.key] || 0;
          if (f.key !== 'all' && count === 0) return null;
          return (
            <button
              key={f.key}
              type="button"
              className={`filter-pill ${statusFilter === f.key ? 'is-active' : ''}`}
              onClick={() => setStatusFilter(f.key)}
            >
              {f.label} <span className="pill-num mono">{count}</span>
            </button>
          );
        })}
      </div>

      {/* Groups */}
      <div className="ext-groups">
        {filteredGroups.length === 0 ? (
          <div className="empty-box">该状态下暂无拓展需求</div>
        ) : (
          filteredGroups.map((grp) => (
            <section key={grp.id} className="ext-group">
              <div className="ext-group-head">
                <h3 className="ext-group-title">{grp.title}</h3>
                <span className="pill-num mono">{grp.items.length} 项</span>
              </div>
              {grp.description && <p className="ext-group-desc">{grp.description}</p>}
              <div className="card-stack">{grp.items.map(renderCard)}</div>
            </section>
          ))
        )}
      </div>
    </div>
  );
};
