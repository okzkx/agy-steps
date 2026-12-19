import React, { useEffect, useMemo, useState } from 'react';
import type {
  DocRef,
  NoteCategory,
  NotesHubData,
  NoteTopicMeta,
  RoadmapMeta,
  StepOverview,
} from '../types';
import {
  IconBook,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconFile,
  IconFolder,
  IconSearch,
} from './Icons';

interface DocsHubViewProps {
  docsHub: NotesHubData;
  steps: StepOverview[];
  roadmap: RoadmapMeta;
  selectedDocPath: string | null;
  onOpenDoc: (relPath: string, title?: string) => void;
  onJumpToStep?: (stepId: number) => void;
}

type GroupMode = 'topic' | 'step' | 'category';

const NOTE_CAT_ORDER: NoteCategory[] = ['research', 'design', 'guide', 'report'];

const NOTE_CAT_META: Record<
  'all' | NoteCategory,
  { label: string; shortLabel: string; badge: string; groupTitle: string; desc: string }
> = {
  all: {
    label: '全部',
    shortLabel: '全部',
    badge: '全部',
    groupTitle: '全部笔记',
    desc: '',
  },
  research: {
    label: '技术调研',
    shortLabel: '调研',
    badge: '调研',
    groupTitle: '技术调研与诊断',
    desc: '选型对比、竞品源码对照、问题根因审计与局限评估',
  },
  design: {
    label: '原理与架构',
    shortLabel: '原理',
    badge: '原理',
    groupTitle: '原理与架构笔记',
    desc: '核心机制讲解、模块设计契约、数据结构与工程规范',
  },
  guide: {
    label: '流程导读',
    shortLabel: '导读',
    badge: '导读',
    groupTitle: '流程与功能导读',
    desc: '功能串联流程、源码阅读路线、接入指南与速查索引',
  },
  report: {
    label: '验收与复盘',
    shortLabel: '复盘',
    badge: '复盘',
    groupTitle: '验收与复盘报告',
    desc: '压测读数、阶段核销报告、质量复盘与基线快照',
  },
};

interface NoteGroup {
  key: string;
  title: string;
  subtitle?: string;
  items: DocRef[];
  kind: 'topic' | 'step' | 'category' | 'registry';
  section?: 'notes' | 'project' | 'step' | 'registry';
  indexDoc?: string | null;
  step?: StepOverview;
  categoryKey?: NoteCategory;
}

function normalizeNoteCategory(cat: string): NoteCategory {
  if (cat === 'research' || cat === 'design' || cat === 'guide' || cat === 'report') {
    return cat;
  }
  return 'design';
}

function getDominantCategory(items: DocRef[]): NoteCategory {
  const counts: Record<NoteCategory, number> = { research: 0, design: 0, guide: 0, report: 0 };
  for (const item of items) {
    const c = normalizeNoteCategory(item.category);
    counts[c] += 1;
  }
  let best: NoteCategory = 'design';
  let bestCount = -1;
  for (const c of NOTE_CAT_ORDER) {
    if (counts[c] > bestCount) {
      best = c;
      bestCount = counts[c];
    }
  }
  return best;
}

function summarizeCategories(items: DocRef[]): Array<{ cat: NoteCategory; count: number }> {
  const counts: Record<NoteCategory, number> = { research: 0, design: 0, guide: 0, report: 0 };
  for (const item of items) {
    counts[normalizeNoteCategory(item.category)] += 1;
  }
  return NOTE_CAT_ORDER.filter((c) => counts[c] > 0).map((cat) => ({ cat, count: counts[cat] }));
}

function getPathLabel(relPath: string): string {
  const parts = relPath.split('/').filter(Boolean);
  const file = parts[parts.length - 1] || relPath;
  return file.replace(/\.md$/i, '');
}

export const DocsHubView: React.FC<DocsHubViewProps> = ({
  docsHub,
  steps,
  roadmap,
  selectedDocPath,
  onOpenDoc,
  onJumpToStep,
}) => {
  const [groupMode, setGroupMode] = useState<GroupMode>('topic');
  const [catFilter, setCatFilter] = useState<'all' | NoteCategory>('all');
  const [query, setQuery] = useState('');
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [completedFoldByMode, setCompletedFoldByMode] = useState<Record<GroupMode, boolean | null>>({
    topic: null,
    step: null,
    category: null,
  });

  // Reset expand/filter state when switching workspaces
  useEffect(() => {
    setExpandedGroups({});
    setCompletedFoldByMode({ topic: null, step: null, category: null });
    setCatFilter('all');
    setQuery('');
  }, [roadmap.project, roadmap.roadmapDoc]);

  // Defensive exclusion of any construction plans (施工计划)
  const notes = useMemo(() => {
    return (docsHub.items || []).filter(
      (d) =>
        d.category !== 'plan' &&
        d.category !== 'log' &&
        !d.title.includes('施工计划') &&
        !d.path.includes('施工计划'),
    );
  }, [docsHub.items]);

  const stepById = useMemo(() => {
    const map = new Map<number, StepOverview>();
    for (const s of steps) map.set(s.id, s);
    return map;
  }, [steps]);

  const topicMetaById = useMemo(() => {
    const map = new Map<string, NoteTopicMeta>();
    for (const t of docsHub.topics || []) map.set(t.id, t);
    return map;
  }, [docsHub.topics]);

  const counts = useMemo(() => {
    const c: Record<'all' | NoteCategory, number> = {
      all: notes.length,
      research: 0,
      design: 0,
      guide: 0,
      report: 0,
    };
    for (const d of notes) {
      const nc = normalizeNoteCategory(d.category);
      c[nc] += 1;
    }
    return c;
  }, [notes]);

  const heroMeta = useMemo(() => {
    const topicSet = new Set<string>();
    const stepSet = new Set<number>();
    for (const d of notes) {
      if ((d.scope === 'notes' || d.scope === 'project') && d.topic) {
        topicSet.add(`${d.scope}:${d.topic}`);
      } else if (d.scope === 'step' || d.scope === 'segment') {
        const sid = d.primaryStepId ?? d.stepIds[0];
        if (sid != null) stepSet.add(sid);
      }
    }
    return {
      topicCount: topicSet.size,
      stepCount: stepSet.size,
    };
  }, [notes]);

  const trimmedQuery = query.trim();
  const isSearching = trimmedQuery.length > 0;

  const filteredNotes = useMemo(() => {
    const q = trimmedQuery.toLowerCase();
    return notes.filter((d) => {
      const nc = normalizeNoteCategory(d.category);
      if (catFilter !== 'all' && nc !== catFilter) return false;
      if (q) {
        const stepRefs = d.stepIds
          .map((sid) => {
            const st = stepById.get(sid);
            return `s${sid} 步骤${sid} ${st?.title || ''}`;
          })
          .join(' ');
        const hay = `${d.title} ${d.topic || ''} ${d.subtopic || ''} ${d.segmentId || ''} ${d.path} ${stepRefs}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [notes, catFilter, trimmedQuery, stepById]);

  // Build categorized groups based on groupMode
  const groupedData = useMemo(() => {
    if (groupMode === 'topic') {
      const notesMap = new Map<string, DocRef[]>();
      const projectMap = new Map<string, DocRef[]>();
      const stepMap = new Map<number, DocRef[]>();
      const registryItems: DocRef[] = [];

      for (const doc of filteredNotes) {
        if (doc.scope === 'notes') {
          const topic = doc.topic || '专题笔记';
          if (!notesMap.has(topic)) notesMap.set(topic, []);
          notesMap.get(topic)!.push(doc);
        } else if (doc.scope === 'project') {
          const topic = doc.topic || '项目专题';
          if (!projectMap.has(topic)) projectMap.set(topic, []);
          projectMap.get(topic)!.push(doc);
        } else if (doc.scope === 'step' || doc.scope === 'segment') {
          const sid = doc.primaryStepId ?? (doc.stepIds.length > 0 ? Math.max(...doc.stepIds) : -1);
          if (sid >= 0) {
            if (!stepMap.has(sid)) stepMap.set(sid, []);
            stepMap.get(sid)!.push(doc);
          } else {
            registryItems.push(doc);
          }
        } else {
          registryItems.push(doc);
        }
      }

      const buildTopicGroups = (
        map: Map<string, DocRef[]>,
        section: 'notes' | 'project',
      ): NoteGroup[] => {
        const groups: Array<NoteGroup & { order: number }> = [];
        for (const [topicName, items] of map.entries()) {
          const meta = topicMetaById.get(`${section}:${topicName}`);
          groups.push({
            key: `topic:${section}:${topicName}`,
            title: meta?.name || topicName,
            subtitle: meta?.description || '',
            items,
            kind: 'topic',
            section,
            indexDoc: meta?.indexDoc || null,
            order: meta?.order ?? 500,
          });
        }
        groups.sort((a, b) => {
          if (a.order !== b.order) return a.order - b.order;
          if (b.items.length !== a.items.length) return b.items.length - a.items.length;
          return a.title.localeCompare(b.title, 'zh-Hans-CN', { numeric: true });
        });
        return groups;
      };

      const notesTopics = buildTopicGroups(notesMap, 'notes');
      const projectTopics = buildTopicGroups(projectMap, 'project');

      const activeStepGroups: NoteGroup[] = [];
      const completedStepGroups: NoteGroup[] = [];
      const sortedStepIds = [...stepMap.keys()].sort((a, b) => a - b);
      for (const sid of sortedStepIds) {
        const st = stepById.get(sid);
        const grp: NoteGroup = {
          key: `topic:step:${sid}`,
          title: st?.title || `步骤 ${sid}`,
          subtitle: st?.summary || '',
          items: stepMap.get(sid)!,
          kind: 'step',
          section: 'step',
          step: st,
        };
        if (st?.status === 'completed') {
          completedStepGroups.push(grp);
        } else {
          activeStepGroups.push(grp);
        }
      }
      // Inside completed steps, show newest completed steps first for quick access
      completedStepGroups.reverse();

      const registryGroups: NoteGroup[] =
        registryItems.length > 0
          ? [
              {
                key: 'topic:registry',
                title: '台账归档与复盘',
                subtitle: '待修复清单归档记录与专项复盘文档',
                items: registryItems,
                kind: 'registry',
                section: 'registry',
              },
            ]
          : [];

      const shouldFoldCompleted =
        completedStepGroups.length >= 4 ||
        (completedStepGroups.length > 0 &&
          (activeStepGroups.length > 0 || notesTopics.length + projectTopics.length > 0));

      return {
        mode: 'topic' as const,
        notesTopics,
        projectTopics,
        activeStepGroups,
        completedStepGroups,
        registryGroups,
        shouldFoldCompleted,
      };
    }

    if (groupMode === 'step') {
      const byStep = new Map<number, DocRef[]>();
      const unlinked: DocRef[] = [];

      for (const doc of filteredNotes) {
        const linkedIds = new Set<number>();
        if (doc.primaryStepId != null) linkedIds.add(doc.primaryStepId);
        for (const sid of doc.stepIds) linkedIds.add(sid);
        if (linkedIds.size === 0) {
          unlinked.push(doc);
        } else {
          for (const sid of linkedIds) {
            if (!byStep.has(sid)) byStep.set(sid, []);
            byStep.get(sid)!.push(doc);
          }
        }
      }

      const activeStepGroups: NoteGroup[] = [];
      const completedStepGroups: NoteGroup[] = [];
      for (const sid of [...byStep.keys()].sort((a, b) => a - b)) {
        const st = stepById.get(sid);
        const grp: NoteGroup = {
          key: `step:${sid}`,
          title: st?.title || `步骤 ${sid}`,
          subtitle: st?.summary || '',
          items: byStep.get(sid)!,
          kind: 'step',
          section: 'step',
          step: st,
        };
        if (st?.status === 'completed') {
          completedStepGroups.push(grp);
        } else {
          activeStepGroups.push(grp);
        }
      }
      completedStepGroups.reverse();

      // Group unlinked general notes by their topic
      const generalByTopic = new Map<string, DocRef[]>();
      for (const doc of unlinked) {
        const key = doc.topic || (doc.scope === 'registry' ? '台账归档与复盘' : '通用专题笔记');
        if (!generalByTopic.has(key)) generalByTopic.set(key, []);
        generalByTopic.get(key)!.push(doc);
      }
      const generalGroups: NoteGroup[] = [...generalByTopic.entries()]
        .map(([topicName, items]) => {
          const meta =
            topicMetaById.get(`notes:${topicName}`) || topicMetaById.get(`project:${topicName}`);
          return {
            key: `step:general:${topicName}`,
            title: meta?.name || topicName,
            subtitle: meta?.description || '',
            items,
            kind: 'topic' as const,
            section: meta?.section || 'notes',
            indexDoc: meta?.indexDoc || null,
            order: meta?.order ?? 500,
          };
        })
        .sort((a, b) => a.order - b.order || b.items.length - a.items.length);

      const shouldFoldCompleted =
        completedStepGroups.length >= 4 ||
        (completedStepGroups.length > 0 && activeStepGroups.length > 0);

      return {
        mode: 'step' as const,
        activeStepGroups,
        completedStepGroups,
        generalGroups,
        shouldFoldCompleted,
      };
    }

    // groupMode === 'category'
    const catGroups: NoteGroup[] = NOTE_CAT_ORDER.map((cat) => {
      const items = filteredNotes.filter((d) => normalizeNoteCategory(d.category) === cat);
      return {
        key: `cat:${cat}`,
        title: NOTE_CAT_META[cat].groupTitle,
        subtitle: NOTE_CAT_META[cat].desc,
        items,
        kind: 'category' as const,
        categoryKey: cat,
      };
    }).filter((g) => g.items.length > 0);

    return {
      mode: 'category' as const,
      catGroups,
    };
  }, [groupMode, filteredNotes, topicMetaById, stepById]);

  // All visible groups for Expand All / Collapse All
  const { allVisibleGroups, allVisibleGroupKeys, hasCompletedFoldBar, isCompletedFoldExpanded } =
    useMemo(() => {
      let topLevelGroups: NoteGroup[] = [];
      let completedGroups: NoteGroup[] = [];
      let foldBar = false;

      if (groupedData.mode === 'topic') {
        topLevelGroups = [
          ...groupedData.notesTopics,
          ...groupedData.projectTopics,
          ...groupedData.activeStepGroups,
          ...groupedData.registryGroups,
        ];
        completedGroups = groupedData.completedStepGroups;
        foldBar = groupedData.shouldFoldCompleted && completedGroups.length > 0;
      } else if (groupedData.mode === 'step') {
        topLevelGroups = [...groupedData.activeStepGroups, ...groupedData.generalGroups];
        completedGroups = groupedData.completedStepGroups;
        foldBar = groupedData.shouldFoldCompleted && completedGroups.length > 0;
      } else {
        topLevelGroups = groupedData.catGroups;
      }

      const selectedInCompleted = completedGroups.some(
        (g) => Boolean(selectedDocPath && g.items.some((d) => d.path === selectedDocPath)),
      );
      const explicitFold = completedFoldByMode[groupMode];
      const foldOpen = foldBar
        ? isSearching || (explicitFold !== null ? explicitFold : selectedInCompleted)
        : false;

      const visibleGroups = foldBar && !foldOpen ? topLevelGroups : [...topLevelGroups, ...completedGroups];
      const allKeys = [...topLevelGroups, ...completedGroups].map((g) => g.key);

      return {
        allVisibleGroups: visibleGroups,
        allVisibleGroupKeys: allKeys,
        hasCompletedFoldBar: foldBar,
        isCompletedFoldExpanded: foldOpen,
      };
    }, [groupedData, completedFoldByMode, groupMode, selectedDocPath, isSearching]);

  const isSmallCatalog = allVisibleGroupKeys.length <= 3 && filteredNotes.length <= 15;

  const isGroupExpanded = (grp: NoteGroup): boolean => {
    if (isSearching) return true;
    const explicit = expandedGroups[grp.key];
    if (explicit !== undefined) return explicit;
    if (isSmallCatalog) return true;
    if (selectedDocPath && grp.items.some((d) => d.path === selectedDocPath)) return true;
    // Active / planned step groups with few notes open nicely by default
    if (grp.kind === 'step' && grp.step?.status !== 'completed' && grp.items.length <= 8) {
      return true;
    }
    // In category mode, expand compact categories automatically
    if (grp.kind === 'category' && grp.items.length <= 12) return true;
    return false;
  };

  const toggleGroup = (key: string, currentOpen: boolean) => {
    setExpandedGroups((prev) => ({ ...prev, [key]: !currentOpen }));
  };

  const anyExpanded = useMemo(() => {
    if (isSearching) return true;
    if (hasCompletedFoldBar && isCompletedFoldExpanded) return true;
    return allVisibleGroups.some((grp) => isGroupExpanded(grp));
  }, [
    allVisibleGroups,
    hasCompletedFoldBar,
    isCompletedFoldExpanded,
    expandedGroups,
    selectedDocPath,
    isSearching,
    isSmallCatalog,
  ]);

  const handleToggleAll = () => {
    if (anyExpanded) {
      const next: Record<string, boolean> = {};
      for (const k of allVisibleGroupKeys) next[k] = false;
      setExpandedGroups(next);
      setCompletedFoldByMode((prev) => ({ ...prev, [groupMode]: false }));
    } else {
      const next: Record<string, boolean> = {};
      for (const k of allVisibleGroupKeys) next[k] = true;
      setExpandedGroups(next);
      setCompletedFoldByMode((prev) => ({ ...prev, [groupMode]: true }));
    }
  };

  const renderNoteRow = (doc: DocRef, grp: NoteGroup) => {
    const isSelected = selectedDocPath === doc.path;
    const nc = normalizeNoteCategory(doc.category);
    const badge = NOTE_CAT_META[nc].badge;
    const showSteps = grp.kind !== 'step' && doc.stepIds.length > 0;
    const visibleStepIds = showSteps ? doc.stepIds.slice(0, 3) : [];
    const extraStepCount = showSteps ? Math.max(0, doc.stepIds.length - visibleStepIds.length) : 0;
    const showTopicChip =
      (grp.kind === 'category' || grp.kind === 'step') &&
      Boolean(doc.topic) &&
      doc.scope !== 'step' &&
      doc.scope !== 'segment';
    const showSubtopic =
      grp.kind === 'topic' && Boolean(doc.subtopic) && doc.subtopic !== grp.title;
    const showSegment = Boolean(doc.segmentId);

    const hasMeta =
      showTopicChip || showSubtopic || showSegment || visibleStepIds.length > 0 || isSearching;

    return (
      <button
        key={`${grp.key}:${doc.path}`}
        type="button"
        className={`note-item-row ${isSelected ? 'is-selected' : ''}`}
        title={doc.path}
        onClick={() => onOpenDoc(doc.path, doc.title)}
      >
        <span className={`doc-cat-pill cat-${nc}`}>{badge}</span>
        <div className="note-item-main">
          <div className="note-item-title">{doc.title}</div>
          {hasMeta && (
            <div className="note-item-meta">
              {showTopicChip && <span className="note-meta-topic">{doc.topic}</span>}
              {showSubtopic && <span className="note-meta-sub">{doc.subtopic}</span>}
              {showSegment && <span className="step-ref-chip mono">{doc.segmentId}</span>}
              {visibleStepIds.map((sid) => (
                <span
                  key={sid}
                  className="step-ref-chip mono"
                  title={stepById.get(sid)?.title || `步骤 ${sid}`}
                >
                  S{sid}
                </span>
              ))}
              {extraStepCount > 0 && (
                <span className="step-ref-chip mono">+{extraStepCount}</span>
              )}
              {isSearching && <span className="doc-row-path mono">{doc.path}</span>}
            </div>
          )}
        </div>
        <IconChevronRight size={13} className="doc-row-arrow" />
      </button>
    );
  };

  const renderGroupCard = (grp: NoteGroup) => {
    const isOpen = isGroupExpanded(grp);
    const hasSelected = Boolean(selectedDocPath && grp.items.some((d) => d.path === selectedDocPath));
    const dominantCat = grp.categoryKey || getDominantCategory(grp.items);
    const catBreakdown = grp.kind === 'category' ? [] : summarizeCategories(grp.items);
    const stepObj = grp.step;

    return (
      <div
        key={grp.key}
        className={`note-group-card kind-${grp.kind} ${
          stepObj ? `step-st-${stepObj.status}` : ''
        } ${isOpen ? 'is-expanded' : ''} ${hasSelected ? 'has-selected-inside' : ''}`}
      >
        <div className="note-group-head-row">
          <button
            type="button"
            className="note-group-head"
            aria-expanded={isOpen}
            onClick={() => toggleGroup(grp.key, isOpen)}
          >
            <span className="note-group-chevron">
              {isOpen ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}
            </span>

            {grp.kind === 'step' && stepObj ? (
              <span className={`step-num mono step-num-${stepObj.status}`}>
                {String(stepObj.id).padStart(2, '0')}
              </span>
            ) : (
              <span className={`note-group-accent dot-cat-${dominantCat}`} aria-hidden="true" />
            )}

            <span className="note-group-title">{grp.title}</span>

            {grp.kind === 'step' && stepObj && stepObj.status !== 'completed' && (
              <span className={`status-badge badge-${stepObj.status} note-step-badge`}>
                {stepObj.statusLabel}
              </span>
            )}

            {hasSelected && !isOpen && <span className="fold-selected-pill">当前</span>}

            <span className="note-group-count mono">{grp.items.length}</span>
          </button>

          {grp.indexDoc && (
            <button
              type="button"
              className="note-group-action-btn"
              title={`打开「${grp.title}」专题导览`}
              onClick={() => onOpenDoc(grp.indexDoc!, `${grp.title} 导览`)}
            >
              <IconFile size={11} />
              <span>导览</span>
            </button>
          )}

          {grp.kind === 'step' && stepObj && onJumpToStep && (
            <button
              type="button"
              className="note-group-action-btn"
              title={`跳转到路线图「步骤 ${stepObj.id}：${stepObj.title}」`}
              onClick={() => onJumpToStep(stepObj.id)}
            >
              <span>步骤</span>
              <IconChevronRight size={10} />
            </button>
          )}
        </div>

        {!isOpen && (grp.subtitle || catBreakdown.length > 1) && (
          <div
            className="note-group-preview"
            onClick={() => toggleGroup(grp.key, isOpen)}
            role="presentation"
          >
            {grp.subtitle && (
              <p className="note-group-desc" title={grp.subtitle}>
                {grp.subtitle}
              </p>
            )}
            {catBreakdown.length > 0 && (
              <div className="note-group-pills">
                {catBreakdown.map(({ cat, count }) => (
                  <span key={cat} className={`note-mini-stat cat-text-${cat}`}>
                    <i className={`note-mini-dot dot-cat-${cat}`} />
                    {NOTE_CAT_META[cat].shortLabel} <b className="mono">{count}</b>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {isOpen && (
          <div className="note-group-body">
            {grp.subtitle && <p className="note-group-desc is-open">{grp.subtitle}</p>}
            <div className="note-group-list">
              {grp.items.map((doc) => renderNoteRow(doc, grp))}
            </div>
          </div>
        )}
      </div>
    );
  };

  const renderCompletedStepFold = (completedGroups: NoteGroup[], shouldFold: boolean) => {
    if (completedGroups.length === 0) return null;
    if (!shouldFold || isSearching) {
      return <div className="note-group-stack">{completedGroups.map(renderGroupCard)}</div>;
    }

    const stepIds = completedGroups
      .map((g) => g.step?.id)
      .filter((id): id is number => typeof id === 'number');
    const minId = stepIds.length > 0 ? Math.min(...stepIds) : 0;
    const maxId = stepIds.length > 0 ? Math.max(...stepIds) : 0;
    const rangeLabel =
      stepIds.length === 0
        ? ''
        : minId === maxId
          ? String(minId).padStart(2, '0')
          : `${String(minId).padStart(2, '0')}–${String(maxId).padStart(2, '0')}`;
    const totalInCompleted = completedGroups.reduce((acc, g) => acc + g.items.length, 0);
    const selectedStepInside = completedGroups.find(
      (g) => selectedDocPath && g.items.some((d) => d.path === selectedDocPath),
    );
    const isExpanded = isCompletedFoldExpanded;

    return (
      <div className="notes-completed-fold">
        <button
          type="button"
          className={`completed-fold-bar notes-fold-bar ${isExpanded ? 'is-expanded' : ''} ${
            selectedStepInside && !isExpanded ? 'has-selected-inside' : ''
          }`}
          aria-expanded={isExpanded}
          onClick={() =>
            setCompletedFoldByMode((prev) => ({ ...prev, [groupMode]: !isExpanded }))
          }
        >
          <span className="fold-main">
            <span className="fold-chevron">
              {isExpanded ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}
            </span>
            <span className="notes-fold-check" aria-hidden="true">
              <IconCheck size={9} />
            </span>
            <span className="fold-label">已收官步骤笔记</span>
            {rangeLabel && <span className="fold-range mono">{rangeLabel}</span>}
            <span className="fold-meta mono">
              {completedGroups.length} 步 · {totalInCompleted} 篇
            </span>
            {selectedStepInside && !isExpanded && (
              <span className="fold-selected-pill mono">
                已选 {String(selectedStepInside.step?.id ?? '').padStart(2, '0')}
              </span>
            )}
          </span>
          <span className="fold-action">{isExpanded ? '收起' : '展开'}</span>
        </button>

        {isExpanded && (
          <div className="note-group-stack notes-fold-children">
            {completedGroups.map(renderGroupCard)}
          </div>
        )}
      </div>
    );
  };

  const notesIndexLabel = useMemo(() => {
    if (!docsHub.notesIndexDoc) return '';
    if (docsHub.notesIndexDoc.includes('技术模块')) return '技术模块目录';
    return '专题笔记目录';
  }, [docsHub.notesIndexDoc]);

  const researchIndexLabel = useMemo(() => {
    if (!roadmap.researchIndexDoc) return '';
    return getPathLabel(roadmap.researchIndexDoc);
  }, [roadmap.researchIndexDoc]);

  const heroSubParts: string[] = [];
  if (heroMeta.topicCount > 0) heroSubParts.push(`${heroMeta.topicCount} 专题`);
  if (heroMeta.stepCount > 0) heroSubParts.push(`${heroMeta.stepCount} 步骤`);

  return (
    <div className="view-scroll">
      {/* Notes Hero Card — Mirrors RoadmapView's hero-card */}
      <section className="hero-card notes-hero">
        <div className="hero-top">
          <div className="hero-title-group">
            <span className="hero-eyebrow mono">{roadmap.project}</span>
            <h2 className="hero-title">项目笔记</h2>
          </div>
          <div className="hero-ratio mono">
            <span className="notes-hero-total">{notes.length} 篇</span>
            {heroSubParts.length > 0 && (
              <span className="hero-ratio-sub">{heroSubParts.join(' · ')}</span>
            )}
          </div>
        </div>

        {/* 4-Category Proportional Composition Bar */}
        {notes.length > 0 && (
          <>
            <div className="progress-track notes-dist-track" aria-label="笔记分类占比">
              {NOTE_CAT_ORDER.map((cat) => {
                const cnt = counts[cat];
                if (cnt === 0) return null;
                const pct = Math.max(3, (cnt / notes.length) * 100);
                return (
                  <button
                    key={cat}
                    type="button"
                    className={`progress-seg seg-cat-${cat} ${
                      catFilter !== 'all' && catFilter !== cat ? 'is-dimmed' : ''
                    }`}
                    style={{ width: `${pct}%` }}
                    title={`${NOTE_CAT_META[cat].label}：${cnt} 篇（${Math.round(
                      (cnt / notes.length) * 100,
                    )}%）`}
                    onClick={() => setCatFilter((cur) => (cur === cat ? 'all' : cat))}
                  />
                );
              })}
            </div>

            <div className="hero-legend notes-hero-legend">
              {NOTE_CAT_ORDER.map((cat) => {
                const cnt = counts[cat];
                if (cnt === 0) return null;
                const active = catFilter === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    className={`notes-legend-btn ${active ? 'is-active' : ''}`}
                    onClick={() => setCatFilter((cur) => (cur === cat ? 'all' : cat))}
                  >
                    <i className={`dot dot-cat-${cat}`} />
                    <span>{NOTE_CAT_META[cat].shortLabel}</span>
                    <b className="mono">{cnt}</b>
                  </button>
                );
              })}
            </div>
          </>
        )}

        {/* Quick Index Anchors inside Hero */}
        {(docsHub.notesIndexDoc || roadmap.researchIndexDoc) && (
          <div className="notes-index-strip">
            {docsHub.notesIndexDoc && (
              <button
                type="button"
                className={`notes-index-pill ${
                  selectedDocPath === docsHub.notesIndexDoc ? 'is-selected' : ''
                }`}
                onClick={() => onOpenDoc(docsHub.notesIndexDoc!, notesIndexLabel)}
              >
                <IconFolder size={12} />
                <span>{notesIndexLabel}</span>
                <IconChevronRight size={11} />
              </button>
            )}
            {roadmap.researchIndexDoc && (
              <button
                type="button"
                className={`notes-index-pill ${
                  selectedDocPath === roadmap.researchIndexDoc ? 'is-selected' : ''
                }`}
                onClick={() => onOpenDoc(roadmap.researchIndexDoc!, researchIndexLabel)}
              >
                <IconBook size={12} />
                <span>{researchIndexLabel}</span>
                <IconChevronRight size={11} />
              </button>
            )}
          </div>
        )}
      </section>

      {notes.length === 0 ? (
        <div className="notes-empty-card">
          <div className="notes-empty-icon">
            <IconBook size={20} />
          </div>
          <h3 className="notes-empty-title">当前工程暂无笔记文档</h3>
          <p className="notes-empty-desc">
            施工计划已保留在「路线图」各步骤详情内，不混入笔记库。可在{' '}
            <code>.agents/docs/笔记/</code> 按主题目录沉淀跨步笔记，或在各步骤下编写调研、流程导读与验收复盘文档，面板将自动归类展示。
          </p>
        </div>
      ) : (
        <>
          {/* Inline Search */}
          <div className="inline-search notes-search">
            <IconSearch size={13} className="inline-search-icon" />
            <input
              type="text"
              className="inline-search-input"
              placeholder="搜索笔记标题、专题、步骤 (如 S17 / SCGI)..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {isSearching && (
              <span className="notes-match-chip mono">{filteredNotes.length} 篇</span>
            )}
            {query && (
              <button
                type="button"
                className="inline-search-clear"
                aria-label="清空搜索"
                onClick={() => setQuery('')}
              >
                ×
              </button>
            )}
          </div>

          {/* Grouping Mode Toolbar */}
          <div className="notes-toolbar">
            <div className="notes-group-switch" role="tablist" aria-label="笔记分类方式">
              {(
                [
                  { id: 'topic', label: '按专题' },
                  { id: 'step', label: '按步骤' },
                  { id: 'category', label: '按类型' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  role="tab"
                  aria-selected={groupMode === m.id}
                  className={`notes-mode-btn ${groupMode === m.id ? 'is-active' : ''}`}
                  onClick={() => setGroupMode(m.id)}
                >
                  {m.label}
                </button>
              ))}
            </div>

            {!isSearching && allVisibleGroupKeys.length > 0 && (
              <button
                type="button"
                className="notes-expand-all-btn"
                onClick={handleToggleAll}
              >
                {anyExpanded ? '全部收起' : '全部展开'}
              </button>
            )}
          </div>

          {/* Category Filter Pills (Zero construction plans) */}
          <div className="filter-bar">
            {(['all', ...NOTE_CAT_ORDER] as const).map((cat) => {
              if (cat !== 'all' && counts[cat] === 0) return null;
              return (
                <button
                  key={cat}
                  type="button"
                  className={`filter-pill ${cat !== 'all' ? `filter-cat-${cat}` : ''} ${
                    catFilter === cat ? 'is-active' : ''
                  }`}
                  onClick={() => setCatFilter(cat)}
                >
                  {cat !== 'all' && <i className={`filter-cat-dot dot-cat-${cat}`} />}
                  {NOTE_CAT_META[cat].label}{' '}
                  <span className="pill-num mono">{counts[cat]}</span>
                </button>
              );
            })}
          </div>

          {/* Categorized Content Body */}
          {filteredNotes.length === 0 ? (
            <div className="empty-box">未找到匹配的笔记，试试切换分类或放宽关键词</div>
          ) : groupedData.mode === 'topic' ? (
            <div className="notes-sections">
              {groupedData.notesTopics.length > 0 && (
                <section className="notes-section">
                  <div className="notes-section-head">
                    <span className="notes-section-title">专题笔记</span>
                    <span className="notes-section-meta mono">
                      {groupedData.notesTopics.length} 专题 ·{' '}
                      {groupedData.notesTopics.reduce((a, g) => a + g.items.length, 0)} 篇
                    </span>
                  </div>
                  <div className="note-group-stack">
                    {groupedData.notesTopics.map(renderGroupCard)}
                  </div>
                </section>
              )}

              {groupedData.projectTopics.length > 0 && (
                <section className="notes-section">
                  <div className="notes-section-head">
                    <span className="notes-section-title">项目专栏</span>
                    <span className="notes-section-meta mono">
                      {groupedData.projectTopics.length} 专题 ·{' '}
                      {groupedData.projectTopics.reduce((a, g) => a + g.items.length, 0)} 篇
                    </span>
                  </div>
                  <div className="note-group-stack">
                    {groupedData.projectTopics.map(renderGroupCard)}
                  </div>
                </section>
              )}

              {(groupedData.activeStepGroups.length > 0 ||
                groupedData.completedStepGroups.length > 0) && (
                <section className="notes-section">
                  <div className="notes-section-head">
                    <span className="notes-section-title">步骤沉淀</span>
                    <span className="notes-section-meta mono">
                      {groupedData.activeStepGroups.length + groupedData.completedStepGroups.length}{' '}
                      步 ·{' '}
                      {[
                        ...groupedData.activeStepGroups,
                        ...groupedData.completedStepGroups,
                      ].reduce((a, g) => a + g.items.length, 0)}{' '}
                      篇
                    </span>
                  </div>
                  {groupedData.activeStepGroups.length > 0 && (
                    <div className="note-group-stack">
                      {groupedData.activeStepGroups.map(renderGroupCard)}
                    </div>
                  )}
                  {renderCompletedStepFold(
                    groupedData.completedStepGroups,
                    groupedData.shouldFoldCompleted,
                  )}
                </section>
              )}

              {groupedData.registryGroups.length > 0 && (
                <section className="notes-section">
                  <div className="notes-section-head">
                    <span className="notes-section-title">台账归档</span>
                    <span className="notes-section-meta mono">
                      {groupedData.registryGroups.reduce((a, g) => a + g.items.length, 0)} 篇
                    </span>
                  </div>
                  <div className="note-group-stack">
                    {groupedData.registryGroups.map(renderGroupCard)}
                  </div>
                </section>
              )}
            </div>
          ) : groupedData.mode === 'step' ? (
            <div className="notes-sections">
              {groupedData.activeStepGroups.length > 0 && (
                <section className="notes-section">
                  <div className="notes-section-head">
                    <span className="notes-section-title">当前与计划中步骤</span>
                    <span className="notes-section-meta mono">
                      {groupedData.activeStepGroups.length} 步
                    </span>
                  </div>
                  <div className="note-group-stack">
                    {groupedData.activeStepGroups.map(renderGroupCard)}
                  </div>
                </section>
              )}

              {groupedData.completedStepGroups.length > 0 && (
                <section className="notes-section">
                  {groupedData.activeStepGroups.length === 0 && (
                    <div className="notes-section-head">
                      <span className="notes-section-title">步骤关联笔记</span>
                      <span className="notes-section-meta mono">
                        {groupedData.completedStepGroups.length} 步
                      </span>
                    </div>
                  )}
                  {renderCompletedStepFold(
                    groupedData.completedStepGroups,
                    groupedData.shouldFoldCompleted,
                  )}
                </section>
              )}

              {groupedData.generalGroups.length > 0 && (
                <section className="notes-section">
                  <div className="notes-section-head">
                    <span className="notes-section-title">跨步通用专题</span>
                    <span className="notes-section-meta mono">
                      {groupedData.generalGroups.length} 专题 ·{' '}
                      {groupedData.generalGroups.reduce((a, g) => a + g.items.length, 0)} 篇
                    </span>
                  </div>
                  <div className="note-group-stack">
                    {groupedData.generalGroups.map(renderGroupCard)}
                  </div>
                </section>
              )}
            </div>
          ) : (
            <div className="notes-sections">
              <div className="note-group-stack">
                {groupedData.catGroups.map(renderGroupCard)}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};
