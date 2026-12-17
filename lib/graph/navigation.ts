/**
 * Hierarchy Collapse/Expand, Non-Mutating Collapsed Search, Focus Isolation,
 * Ancestry Breadcrumbs, and Directional Keyboard Neighbor Traversal (R4).
 */

import type { CanonicalCorpusModel, CanonicalNode, DeterministicLayoutState } from './model';

export interface VisibilityState {
  /** Nodes currently rendered on canvas (respecting collapse + temporary search reveal). */
  visibleNodeIds: ReadonlySet<string>;
  /** Nodes temporarily revealed because they or a descendant matched search inside a collapsed subtree. */
  tempRevealedNodeIds: ReadonlySet<string>;
  /** For each collapsed node, total count of descendants (e.g., `Nietzsche (14)`). */
  collapsedDescendantCounts: ReadonlyMap<string, number>;
}

export function countDescendants(model: CanonicalCorpusModel, nodeId: string): number {
  let count = 0;
  const visited = new Set<string>([nodeId]);
  const stack = [...(model.childrenById.get(nodeId) ?? [])];
  while (stack.length > 0) {
    const curr = stack.pop()!;
    if (visited.has(curr)) continue;
    visited.add(curr);
    count++;
    const kids = model.childrenById.get(curr);
    if (kids) {
      for (const k of kids) stack.push(k);
    }
  }
  return count;
}

export function computeNodeDepths(model: CanonicalCorpusModel): Map<string, number> {
  const depths = new Map<string, number>();
  const roots = model.nodes.filter((n) => n.parentId === null || !model.byId.has(n.parentId));
  const queue: Array<{ id: string; depth: number }> = roots.map((r) => ({ id: r.id, depth: 0 }));

  while (queue.length > 0) {
    const { id, depth } = queue.shift()!;
    if (depths.has(id)) continue;
    depths.set(id, depth);
    for (const childId of model.childrenById.get(id) ?? []) {
      if (!depths.has(childId)) {
        queue.push({ id: childId, depth: depth + 1 });
      }
    }
  }

  for (const n of model.nodes) {
    if (!depths.has(n.id)) depths.set(n.id, 0);
  }
  return depths;
}

/**
 * Case-insensitive partial & Unicode NFC search across labels, aliases, glosses,
 * grounded quotes, and provenance metadata.
 */
export function computeSearchMatches(model: CanonicalCorpusModel, rawQuery: string): string[] {
  const query = rawQuery.normalize('NFC').trim().toLowerCase();
  if (!query) return [];

  const matches: Array<{ id: string; score: number; label: string }> = [];

  for (const node of model.nodes) {
    const labelLower = node.label.toLowerCase();
    const aliasMatch = node.aliases.some((a) => a.toLowerCase().includes(query));
    const glossMatch = node.gloss.toLowerCase().includes(query);
    const quoteMatch = node.quotes.some(
      (q) =>
        q.text.toLowerCase().includes(query) ||
        (q.attribution?.toLowerCase().includes(query) ?? false) ||
        q.sourceTitle.toLowerCase().includes(query),
    );
    const pathMatch = node.sourcePath?.toLowerCase().includes(query) ?? false;
    const typeMatch = node.nodeType.toLowerCase().includes(query);

    let score = 0;
    if (labelLower === query) score = 100;
    else if (labelLower.startsWith(query)) score = 80;
    else if (labelLower.includes(query)) score = 60;
    else if (aliasMatch) score = 50;
    else if (quoteMatch) score = 40;
    else if (glossMatch) score = 30;
    else if (pathMatch || typeMatch) score = 20;

    if (score > 0) {
      matches.push({ id: node.id, score, label: node.label });
    }
  }

  matches.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
  return matches.map((m) => m.id);
}

/**
 * Computes visible nodes & descendant pills WITHOUT mutating `collapsedIds`.
 * Any search match inside a collapsed subtree temporarily reveals its ancestor
 * chain so the match can be inspected and centered while keeping `collapsedIds` intact.
 */
export function buildVisibilityState(
  model: CanonicalCorpusModel,
  collapsedIds: ReadonlySet<string>,
  searchMatches: readonly string[] = [],
): VisibilityState {
  const collapsedDescendantCounts = new Map<string, number>();
  for (const id of collapsedIds) {
    if (model.byId.has(id)) {
      const descCount = countDescendants(model, id);
      if (descCount > 0) {
        collapsedDescendantCounts.set(id, descCount);
      }
    }
  }

  // Gather ancestor chains of search matches that must be temporarily revealed
  const tempRevealed = new Set<string>();
  for (const matchId of searchMatches) {
    let cursor: string | null = matchId;
    const guard = new Set<string>();
    while (cursor && !guard.has(cursor)) {
      guard.add(cursor);
      tempRevealed.add(cursor);
      cursor = model.parentById.get(cursor) ?? null;
    }
  }

  // Hide descendants of collapsed nodes unless on a temporarily revealed search path
  const hidden = new Set<string>();
  for (const collapsedId of collapsedIds) {
    const stack = [...(model.childrenById.get(collapsedId) ?? [])];
    const visited = new Set<string>([collapsedId]);
    while (stack.length > 0) {
      const curr = stack.pop()!;
      if (visited.has(curr)) continue;
      visited.add(curr);
      if (!tempRevealed.has(curr)) {
        hidden.add(curr);
      }
      for (const child of model.childrenById.get(curr) ?? []) {
        stack.push(child);
      }
    }
  }

  const visibleNodeIds = new Set<string>();
  const actuallyTempRevealed = new Set<string>();

  for (const node of model.nodes) {
    if (!hidden.has(node.id)) {
      visibleNodeIds.add(node.id);
    }
  }

  // Mark nodes that are visible ONLY because of temporary search revelation
  for (const id of tempRevealed) {
    let ancestor = model.parentById.get(id) ?? null;
    const guard = new Set<string>();
    while (ancestor && !guard.has(ancestor)) {
      guard.add(ancestor);
      if (collapsedIds.has(ancestor)) {
        actuallyTempRevealed.add(id);
        break;
      }
      ancestor = model.parentById.get(ancestor) ?? null;
    }
  }

  return {
    visibleNodeIds,
    tempRevealedNodeIds: actuallyTempRevealed,
    collapsedDescendantCounts,
  };
}

export function toggleNodeCollapsed(
  collapsedIds: ReadonlySet<string>,
  nodeId: string,
): Set<string> {
  const next = new Set(collapsedIds);
  if (next.has(nodeId)) {
    next.delete(nodeId);
  } else {
    next.add(nodeId);
  }
  return next;
}

export function collapseToDepth(model: CanonicalCorpusModel, maxDepth: number): Set<string> {
  const depths = computeNodeDepths(model);
  const next = new Set<string>();
  for (const node of model.nodes) {
    const d = depths.get(node.id) ?? 0;
    const hasKids = (model.childrenById.get(node.id)?.length ?? 0) > 0;
    if (hasKids && d >= maxDepth) {
      next.add(node.id);
    }
  }
  return next;
}

export function collapseAllBranches(model: CanonicalCorpusModel): Set<string> {
  return collapseToDepth(model, 1);
}

export function expandAllBranches(): Set<string> {
  return new Set<string>();
}

/**
 * Interactive ancestry / path breadcrumb trail (`Root -> Hub -> Concept`).
 */
export function computeBreadcrumbs(
  model: CanonicalCorpusModel,
  nodeId: string | null,
): CanonicalNode[] {
  if (!nodeId) return [];
  const trail: CanonicalNode[] = [];
  const guard = new Set<string>();
  let cursor: string | null = nodeId;

  while (cursor && !guard.has(cursor)) {
    guard.add(cursor);
    const node = model.byId.get(cursor);
    if (!node) break;
    trail.push(node);
    cursor = node.parentId;
  }

  trail.reverse();
  return trail;
}

/**
 * Focus Mode isolation set: focused node + direct 1-hop neighbors + ancestors + descendants.
 */
export function computeFocusSet(
  model: CanonicalCorpusModel,
  focusedId: string | null,
): { nodeIds: ReadonlySet<string>; edgeIds: ReadonlySet<string> } | null {
  if (!focusedId || !model.byId.has(focusedId)) return null;

  const nodeIds = new Set<string>([focusedId]);
  // Add direct graph neighbors
  for (const nb of model.adjacency.get(focusedId) ?? []) {
    nodeIds.add(nb);
  }
  // Add ancestor trail
  let cursor = model.parentById.get(focusedId) ?? null;
  const guard = new Set<string>();
  while (cursor && !guard.has(cursor)) {
    guard.add(cursor);
    nodeIds.add(cursor);
    cursor = model.parentById.get(cursor) ?? null;
  }
  // Add direct children
  for (const childId of model.childrenById.get(focusedId) ?? []) {
    nodeIds.add(childId);
  }

  const edgeIds = new Set<string>();
  for (const e of model.edges) {
    if (nodeIds.has(e.source) && nodeIds.has(e.target)) {
      edgeIds.add(e.id);
    }
  }

  return { nodeIds, edgeIds };
}

export type ArrowDirection = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight';

/**
 * R4 Keyboard Traversal: picks the best visible neighbor or nearby node along the pressed arrow vector.
 */
export function getKeyboardNeighbor(
  model: CanonicalCorpusModel,
  layout: DeterministicLayoutState,
  currentId: string | null,
  direction: ArrowDirection,
  visibleNodeIds: ReadonlySet<string>,
): string | null {
  if (!currentId || !layout.positions.has(currentId)) {
    if (model.rootId && visibleNodeIds.has(model.rootId)) return model.rootId;
    const first = model.nodes.find((n) => visibleNodeIds.has(n.id));
    return first?.id ?? null;
  }

  const currPos = layout.positions.get(currentId)!;
  const dirVec: Record<ArrowDirection, [number, number]> = {
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
  };
  const [vx, vy] = dirVec[direction];

  // Prefer direct neighbors first, then fall back to all visible nodes in that hemisphere
  const directCandidates = new Set<string>();
  for (const nb of model.adjacency.get(currentId) ?? []) {
    if (visibleNodeIds.has(nb)) directCandidates.add(nb);
  }
  const parent = model.parentById.get(currentId);
  if (parent && visibleNodeIds.has(parent)) directCandidates.add(parent);
  for (const kid of model.childrenById.get(currentId) ?? []) {
    if (visibleNodeIds.has(kid)) directCandidates.add(kid);
  }

  const pickBest = (candidates: Iterable<string>): string | null => {
    let bestId: string | null = null;
    let bestScore = Infinity;

    for (const id of candidates) {
      if (id === currentId) continue;
      const p = layout.positions.get(id);
      if (!p) continue;
      const dx = p.x - currPos.x;
      const dy = p.y - currPos.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 0.01) continue;
      const dot = (dx / dist) * vx + (dy / dist) * vy;
      if (dot < 0.22) continue; // must lie roughly in pressed direction
      // Penalize lateral offset so movement feels natural
      const score = dist / (dot * dot);
      if (score < bestScore) {
        bestScore = score;
        bestId = id;
      }
    }
    return bestId;
  };

  return pickBest(directCandidates) ?? pickBest(visibleNodeIds) ?? currentId;
}
