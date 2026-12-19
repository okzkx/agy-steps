import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { StepsWorkspaceData } from '../types';
import { IconClose, IconSearch } from './Icons';

interface SearchResult {
  kind: 'step' | 'segment' | 'fix' | 'ext' | 'doc';
  badge: string;
  title: string;
  subtitle: string;
  onSelect: () => void;
}

interface SearchModalProps {
  open: boolean;
  workspace: StepsWorkspaceData;
  onClose: () => void;
  onSelectStep: (stepId: number, segmentId?: string) => void;
  onSelectTab: (tab: 'fixes' | 'extensions') => void;
  onOpenDoc: (relPath: string, title?: string) => void;
}

export const SearchModal: React.FC<SearchModalProps> = ({
  open,
  workspace,
  onClose,
  onSelectStep,
  onSelectTab,
  onOpenDoc,
}) => {
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIdx(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const results = useMemo<SearchResult[]>(() => {
    if (!open || !workspace.found) return [];
    const q = query.trim().toLowerCase();
    const out: SearchResult[] = [];

    for (const s of workspace.steps) {
      const hay = `步骤 ${s.id} ${s.title} ${s.milestone} ${s.summary}`.toLowerCase();
      if (!q || hay.includes(q)) {
        out.push({
          kind: 'step',
          badge: `S${s.id}`,
          title: `步骤 ${s.id}：${s.title}`,
          subtitle: `${s.statusLabel} · ${s.summary}`,
          onSelect: () => {
            onSelectStep(s.id);
            onClose();
          },
        });
      }
      for (const seg of s.segments) {
        const shay = `${seg.id} ${seg.title} ${seg.summary}`.toLowerCase();
        if (q && shay.includes(q)) {
          out.push({
            kind: 'segment',
            badge: seg.id,
            title: seg.title,
            subtitle: `步骤 ${s.id} · ${seg.statusLabel} · ${seg.summary}`,
            onSelect: () => {
              onSelectStep(s.id, seg.id);
              onClose();
            },
          });
        }
      }
    }

    if (workspace.fixes && q) {
      for (const f of workspace.fixes.items) {
        const fhay = `${f.id} ${f.title} ${f.description} ${f.category}`.toLowerCase();
        if (fhay.includes(q)) {
          out.push({
            kind: 'fix',
            badge: f.id,
            title: f.title,
            subtitle: `待修复 · ${f.priority} · ${f.statusLabel}`,
            onSelect: () => {
              onSelectTab('fixes');
              onClose();
            },
          });
        }
      }
    }

    if (workspace.extensions && q) {
      for (const grp of workspace.extensions.groups) {
        for (const ex of grp.items) {
          const ehay = `${ex.id} ${ex.title} ${ex.pain} ${ex.goal}`.toLowerCase();
          if (ehay.includes(q)) {
            out.push({
              kind: 'ext',
              badge: ex.id,
              title: ex.title,
              subtitle: `拓展需求 · ${ex.statusLabel} · ${grp.title}`,
              onSelect: () => {
                onSelectTab('extensions');
                onClose();
              },
            });
          }
        }
      }
    }

    if (q) {
      for (const d of workspace.docsHub.items) {
        const dhay = `${d.title} ${d.topic || ''} ${d.subtopic || ''} ${d.path}`.toLowerCase();
        if (dhay.includes(q)) {
          const badge =
            d.category === 'research'
              ? '调研'
              : d.category === 'guide'
                ? '导读'
                : d.category === 'report'
                  ? '复盘'
                  : '原理';
          out.push({
            kind: 'doc',
            badge,
            title: d.title,
            subtitle: d.topic ? `${d.topic} · ${d.path}` : d.path,
            onSelect: () => {
              onOpenDoc(d.path, d.title);
              onClose();
            },
          });
        }
      }
    }

    return out.slice(0, 40);
  }, [open, workspace, query, onSelectStep, onSelectTab, onOpenDoc, onClose]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  if (!open) return null;

  return (
    <div className="search-backdrop" onMouseDown={onClose}>
      <div className="search-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <div className="search-input-row">
          <IconSearch size={14} className="inline-search-icon" />
          <input
            ref={inputRef}
            type="text"
            className="search-modal-input"
            placeholder="搜索步骤、分段 (如 13.12)、缺陷 (如 F22)、拓展 (#12) 或笔记..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIdx((i) => Math.min(results.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIdx((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter' && results[activeIdx]) {
                e.preventDefault();
                results[activeIdx].onSelect();
              }
            }}
          />
          <button type="button" className="icon-btn" onClick={onClose}>
            <IconClose size={13} />
          </button>
        </div>

        <div className="search-results">
          {results.length === 0 ? (
            <div className="empty-box">没有匹配结果</div>
          ) : (
            results.map((r, idx) => (
              <button
                key={`${r.kind}-${r.badge}-${idx}`}
                type="button"
                className={`search-row ${idx === activeIdx ? 'is-active' : ''}`}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={r.onSelect}
              >
                <span className={`search-badge sb-${r.kind} mono`}>{r.badge}</span>
                <div className="search-row-text">
                  <div className="search-row-title">{r.title}</div>
                  <div className="search-row-sub">{r.subtitle}</div>
                </div>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
