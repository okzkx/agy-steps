import type { CommitSummary } from './gitTypes';

export const WORKING_TREE_HASH = '__WORKTREE__';

export const LANE_COLORS = [
  'var(--lane-0)',
  'var(--lane-1)',
  'var(--lane-2)',
  'var(--lane-3)',
  'var(--lane-4)',
  'var(--lane-5)',
  'var(--lane-6)',
  'var(--lane-7)',
];

export interface GraphEdge {
  fromLane: number;
  toLane: number;
  color: string;
  kind: 'top' | 'bottom';
  dashed?: boolean;
}

export interface GraphRowLayout {
  commit: CommitSummary;
  lane: number;
  color: string;
  isMerge: boolean;
  isHead: boolean;
  isHeadAncestor: boolean;
  isWorkingTree: boolean;
  isRoot: boolean;
  lanesCount: number;
  topEdges: GraphEdge[];
  bottomEdges: GraphEdge[];
}

export interface BuildGraphOptions {
  headHash?: string;
  workingTreeCount?: number;
  workingTreeSummary?: string;
}

interface LaneSlot {
  expectedHash: string;
  colorIndex: number;
  dashed?: boolean;
}

const MAX_SOFT_LANES = 7;

function resolveHeadCommit(commits: CommitSummary[], headHash?: string): CommitSummary | undefined {
  if (headHash) {
    const exact = commits.find((c) => c.hash === headHash);
    if (exact) return exact;
    if (headHash.length >= 4) {
      const pref = commits.find(
        (c) => c.hash.startsWith(headHash) || c.shortHash === headHash,
      );
      if (pref) return pref;
    }
  }
  return commits.find((c) => c.refs.some((r) => r.isCurrent || r.type === 'head'));
}

function computeHeadAncestors(commits: CommitSummary[], headCommit?: CommitSummary): Set<string> | null {
  if (!headCommit) return null;
  const byHash = new Map<string, CommitSummary>();
  for (const c of commits) {
    byHash.set(c.hash, c);
  }
  const visited = new Set<string>();
  const stack = [headCommit.hash];
  while (stack.length > 0) {
    const h = stack.pop()!;
    if (visited.has(h)) continue;
    visited.add(h);
    const node = byHash.get(h);
    if (!node) continue;
    for (const p of node.parents) {
      if (!visited.has(p)) {
        stack.push(p);
      }
    }
  }
  return visited;
}

export function buildCommitGraph(
  commits: CommitSummary[],
  options: BuildGraphOptions = {},
): GraphRowLayout[] {
  const headCommit = resolveHeadCommit(commits, options.headHash);
  const headAncestors = computeHeadAncestors(commits, headCommit);

  const inputCommits: CommitSummary[] = [];
  if (options.workingTreeCount && options.workingTreeCount > 0 && headCommit) {
    inputCommits.push({
      hash: WORKING_TREE_HASH,
      shortHash: 'LOCAL',
      parents: [headCommit.hash],
      authorName: '',
      authorEmail: '',
      authorTimestamp: 0,
      relDate: '',
      refs: [],
      subject: options.workingTreeSummary || `未提交变更 (${options.workingTreeCount})`,
    });
  }
  for (const c of commits) {
    inputCommits.push(c);
  }

  const rows: GraphRowLayout[] = [];
  let activeLanes: Array<LaneSlot | null> = [];
  let nextSideColor = 1;

  const allocColor = (preferHeadColor: boolean) => {
    if (preferHeadColor) return 0;
    const poolSize = LANE_COLORS.length - 1;
    const idx = 1 + ((nextSideColor - 1) % poolSize);
    nextSideColor++;
    return idx;
  };

  const findEmptyLane = (lanes: Array<LaneSlot | null>) => {
    const idx = lanes.findIndex((s) => s === null);
    return idx === -1 ? lanes.length : idx;
  };

  const trimTrailingNulls = (lanes: Array<LaneSlot | null>) => {
    while (lanes.length > 0 && lanes[lanes.length - 1] === null) {
      lanes.pop();
    }
  };

  for (const commit of inputCommits) {
    const isWorkingTree = commit.hash === WORKING_TREE_HASH;
    const isHead = Boolean(
      !isWorkingTree &&
        (commit.hash === headCommit?.hash ||
          commit.refs.some((r) => r.isCurrent || r.type === 'head')),
    );
    const isHeadAncestor =
      isWorkingTree || headAncestors === null || headAncestors.has(commit.hash);

    const topEdges: GraphEdge[] = [];
    const bottomEdges: GraphEdge[] = [];

    const matchingIndices: number[] = [];
    for (let i = 0; i < activeLanes.length; i++) {
      if (activeLanes[i]?.expectedHash === commit.hash) {
        matchingIndices.push(i);
      }
    }

    let commitLane: number;
    let commitColorIdx: number;

    if (matchingIndices.length > 0) {
      const headMatch = isHead
        ? matchingIndices.find((idx) => activeLanes[idx]?.colorIndex === 0)
        : undefined;
      commitLane = headMatch !== undefined ? headMatch : matchingIndices[0];
      commitColorIdx = isHead ? 0 : activeLanes[commitLane]!.colorIndex;
    } else {
      commitLane = findEmptyLane(activeLanes);
      commitColorIdx = allocColor(isWorkingTree || isHead);
      if (commitLane === activeLanes.length) {
        activeLanes.push(null);
      }
    }

    for (let i = 0; i < activeLanes.length; i++) {
      const slot = activeLanes[i];
      if (!slot) continue;
      if (slot.expectedHash === commit.hash) {
        topEdges.push({
          fromLane: i,
          toLane: commitLane,
          color: LANE_COLORS[slot.colorIndex],
          kind: 'top',
          dashed: slot.dashed,
        });
      } else {
        topEdges.push({
          fromLane: i,
          toLane: i,
          color: LANE_COLORS[slot.colorIndex],
          kind: 'top',
          dashed: slot.dashed,
        });
      }
    }

    const nextLanes = activeLanes.slice();
    for (const idx of matchingIndices) {
      nextLanes[idx] = null;
    }

    for (let i = 0; i < nextLanes.length; i++) {
      const slot = nextLanes[i];
      if (!slot) continue;
      bottomEdges.push({
        fromLane: i,
        toLane: i,
        color: LANE_COLORS[slot.colorIndex],
        kind: 'bottom',
        dashed: slot.dashed,
      });
    }

    commit.parents.forEach((parentHash, pIdx) => {
      const existingIdx = nextLanes.findIndex((s) => s?.expectedHash === parentHash);

      if (pIdx === 0) {
        if (existingIdx !== -1 && commitLane >= MAX_SOFT_LANES) {
          bottomEdges.push({
            fromLane: commitLane,
            toLane: existingIdx,
            color: LANE_COLORS[commitColorIdx],
            kind: 'bottom',
            dashed: isWorkingTree,
          });
          return;
        }
        nextLanes[commitLane] = {
          expectedHash: parentHash,
          colorIndex: commitColorIdx,
          dashed: isWorkingTree,
        };
        bottomEdges.push({
          fromLane: commitLane,
          toLane: commitLane,
          color: LANE_COLORS[commitColorIdx],
          kind: 'bottom',
          dashed: isWorkingTree,
        });
        return;
      }

      if (existingIdx !== -1) {
        bottomEdges.push({
          fromLane: commitLane,
          toLane: existingIdx,
          color: LANE_COLORS[nextLanes[existingIdx]!.colorIndex],
          kind: 'bottom',
        });
        return;
      }

      const targetLane = findEmptyLane(nextLanes);
      const branchColor = allocColor(false);
      const slot: LaneSlot = { expectedHash: parentHash, colorIndex: branchColor };
      if (targetLane === nextLanes.length) {
        nextLanes.push(slot);
      } else {
        nextLanes[targetLane] = slot;
      }
      bottomEdges.push({
        fromLane: commitLane,
        toLane: targetLane,
        color: LANE_COLORS[branchColor],
        kind: 'bottom',
      });
    });

    const maxLaneUsed = Math.max(
      commitLane,
      activeLanes.length - 1,
      nextLanes.length - 1,
      0,
    );

    rows.push({
      commit,
      lane: commitLane,
      color: LANE_COLORS[commitColorIdx],
      isMerge: !isWorkingTree && commit.parents.length > 1,
      isHead,
      isHeadAncestor,
      isWorkingTree,
      isRoot: !isWorkingTree && commit.parents.length === 0,
      lanesCount: Math.min(maxLaneUsed + 1, 9),
      topEdges,
      bottomEdges,
    });

    trimTrailingNulls(nextLanes);
    activeLanes = nextLanes;
  }

  return rows;
}
