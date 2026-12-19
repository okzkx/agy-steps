import React from 'react';
import type { GraphRowLayout } from './graph';
import type { CommitRefBadge } from './gitTypes';
import type { ResolvedCommitLink } from './stepLinks';
import { IconCheck, IconMerge, IconRemote, IconStepLink } from './GitIcons';

export interface GraphGeometry {
  rowHeight: number;
  laneWidth: number;
  padX: number;
}

export const COMPACT_GRAPH_GEO: GraphGeometry = {
  rowHeight: 26,
  laneWidth: 12,
  padX: 9,
};

export const WORKBENCH_GRAPH_GEO: GraphGeometry = {
  rowHeight: 38,
  laneWidth: 14,
  padX: 11,
};

export function computeGraphWidth(rows: GraphRowLayout[], geo: GraphGeometry): number {
  const maxLanes = rows.reduce((m, r) => Math.max(m, r.lanesCount), 1);
  return Math.max(24, geo.padX * 2 + (Math.min(maxLanes, 8) - 1) * geo.laneWidth + 4);
}

function laneX(lane: number, geo: GraphGeometry): number {
  return geo.padX + lane * geo.laneWidth;
}

function buildElbowPath(
  x1: number,
  x2: number,
  kind: 'top' | 'bottom',
  rowHeight: number,
): string {
  const midY = rowHeight / 2;
  if (x1 === x2) {
    return kind === 'top' ? `M ${x1} 0 L ${x2} ${midY}` : `M ${x1} ${midY} L ${x2} ${rowHeight}`;
  }

  const dx = x2 - x1;
  const dir = dx > 0 ? 1 : -1;
  const absDx = Math.abs(dx);
  const r = Math.min(absDx * 0.72, midY * 0.76, 8);

  if (kind === 'top') {
    const cornerY = midY - r;
    const endTurnX = x1 + dir * r;
    return `M ${x1} 0 L ${x1} ${cornerY} Q ${x1} ${midY} ${endTurnX} ${midY} L ${x2} ${midY}`;
  }

  const startTurnX = x2 - dir * r;
  const endTurnY = midY + r;
  return `M ${x1} ${midY} L ${startTurnX} ${midY} Q ${x2} ${midY} ${x2} ${endTurnY} L ${x2} ${rowHeight}`;
}

export const CommitGraphSvg: React.FC<{
  row: GraphRowLayout;
  width: number;
  geo: GraphGeometry;
}> = ({ row, width, geo }) => {
  const midY = geo.rowHeight / 2;
  const cx = laneX(row.lane, geo);
  const strokeW = geo.rowHeight <= 28 ? 1.65 : 1.8;

  const sortedTop = row.topEdges
    .slice()
    .sort((a, b) => Number(a.fromLane === a.toLane) - Number(b.fromLane === b.toLane));
  const sortedBottom = row.bottomEdges
    .slice()
    .sort((a, b) => Number(a.fromLane === a.toLane) - Number(b.fromLane === b.toLane));

  return (
    <svg
      className="graph-svg"
      width={width}
      height={geo.rowHeight}
      viewBox={`0 0 ${width} ${geo.rowHeight}`}
      aria-hidden="true"
    >
      {sortedTop.map((edge, idx) => (
        <path
          key={`t-${idx}`}
          d={buildElbowPath(
            laneX(edge.fromLane, geo),
            laneX(edge.toLane, geo),
            'top',
            geo.rowHeight,
          )}
          fill="none"
          stroke={edge.color}
          strokeWidth={strokeW}
          strokeDasharray={edge.dashed ? '2.5 2' : undefined}
          strokeLinecap="butt"
          strokeOpacity={0.92}
        />
      ))}

      {sortedBottom.map((edge, idx) => (
        <path
          key={`b-${idx}`}
          d={buildElbowPath(
            laneX(edge.fromLane, geo),
            laneX(edge.toLane, geo),
            'bottom',
            geo.rowHeight,
          )}
          fill="none"
          stroke={edge.color}
          strokeWidth={strokeW}
          strokeDasharray={edge.dashed ? '2.5 2' : undefined}
          strokeLinecap="butt"
          strokeOpacity={0.92}
        />
      ))}

      {row.isWorkingTree ? (
        <>
          <circle cx={cx} cy={midY} r={5.4} fill="var(--row-bg, var(--bg-canvas))" />
          <circle
            cx={cx}
            cy={midY}
            r={4.2}
            fill="var(--row-bg, var(--bg-canvas))"
            stroke={row.color}
            strokeWidth={1.5}
            strokeDasharray="2.2 1.6"
          />
          <circle cx={cx} cy={midY} r={1.6} fill={row.color} />
        </>
      ) : row.isMerge ? (
        <>
          <circle cx={cx} cy={midY} r={6.3} fill="var(--row-bg, var(--bg-canvas))" />
          <circle
            cx={cx}
            cy={midY}
            r={5.1}
            fill="var(--row-bg, var(--bg-canvas))"
            stroke={row.color}
            strokeWidth={1.65}
          />
          <path
            d={`M ${cx - 2.3} ${midY - 0.9} L ${cx} ${midY + 1.5} L ${cx + 2.3} ${midY - 0.9}`}
            fill="none"
            stroke={row.color}
            strokeWidth={1.45}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      ) : row.isHead ? (
        <>
          <circle cx={cx} cy={midY} r={5.6} fill="var(--row-bg, var(--bg-canvas))" />
          <circle
            cx={cx}
            cy={midY}
            r={4.6}
            fill="var(--row-bg, var(--bg-canvas))"
            stroke={row.color}
            strokeWidth={1.5}
          />
          <circle cx={cx} cy={midY} r={2.3} fill={row.color} />
        </>
      ) : (
        <>
          <circle cx={cx} cy={midY} r={3.8} fill="var(--row-bg, var(--bg-canvas))" />
          <circle cx={cx} cy={midY} r={2.75} fill={row.color} />
        </>
      )}
    </svg>
  );
};

export const RefPillList: React.FC<{
  refs: CommitRefBadge[];
  maxVisible?: number;
  compact?: boolean;
}> = ({ refs, maxVisible = 2, compact = false }) => {
  if (!refs.length) return null;
  const visible = refs.slice(0, maxVisible);
  const extra = refs.length - visible.length;

  return (
    <>
      {visible.map((ref, idx) => (
        <span
          key={`${ref.type}-${ref.label}-${idx}`}
          className={`ref-pill ref-${ref.type} ${ref.isCurrent ? 'is-current' : ''} ${
            compact ? 'is-compact' : ''
          } mono`}
          title={ref.label}
        >
          {ref.isCurrent && ref.type === 'branch' && (
            <IconCheck size={10} className="ref-pill-icon" />
          )}
          {ref.type === 'remote' && <IconRemote size={10} className="ref-pill-icon" />}
          <span className="ref-pill-text">{ref.label}</span>
        </span>
      ))}
      {extra > 0 && (
        <span
          className={`ref-pill ref-more ${compact ? 'is-compact' : ''} mono`}
          title={refs
            .slice(maxVisible)
            .map((r) => r.label)
            .join(', ')}
        >
          +{extra}
        </span>
      )}
    </>
  );
};

export const StepLinkPill: React.FC<{
  link: ResolvedCommitLink;
  compact?: boolean;
  onJump: (stepId: number, segmentId?: string, taskId?: string) => void;
}> = ({ link, compact = false, onJump }) => {
  return (
    <button
      type="button"
      className={`step-link-pill kind-${link.kind} ${compact ? 'is-compact' : ''} mono`}
      title={link.tooltip}
      onClick={(e) => {
        e.stopPropagation();
        onJump(link.stepId, link.segmentId || undefined, link.taskIds[0]);
      }}
    >
      {link.kind === 'merge' || link.kind === 'step_merge' ? (
        <IconMerge size={10} />
      ) : (
        <IconStepLink size={10} />
      )}
      <span>{link.badgeText}</span>
    </button>
  );
};
