import type { CanonicalEdge, CanonicalNode } from './model';

export type GraphLayoutPreset = 'force' | 'radial' | 'dialectical' | 'temporal';

export type HeatMapMetric = 'none' | 'pagerank' | 'betweenness' | 'degree';

export type EgoHopDepth = null | 1 | 2 | 3;

export interface WorkbenchNodeMetrics {
  inDegree: number;
  outDegree: number;
  degree: number;
  degreeCentrality: number;
  betweennessCentrality: number;
  pageRank: number;
  rawBetweenness: number;
  rawPageRank: number;
}

export interface DialecticalPathResult {
  sourceId: string;
  targetId: string;
  reachable: boolean;
  shortestPath: string[];
  shortestLength: number;
  shortestNodeIds: Set<string>;
  shortestEdgeIds: Set<string>;
  allPaths: string[][];
  allChainNodeIds: Set<string>;
  allChainEdgeIds: Set<string>;
  parallelPathCount: number;
}

export interface EgoNeighborhoodResult {
  nodeIds: Set<string>;
  edgeIds: Set<string>;
}

function safeFinite(v: number, fallback = 0): number {
  return Number.isFinite(v) ? v : fallback;
}

/**
 * Computes normalized Degree Centrality, exact Brandes Betweenness Centrality,
 * and weighted iterative PageRank (28 iterations, damping 0.85, sink redistribution).
 * Safe on empty graphs and disconnected `degree === 0` orphans (never emits NaN/Infinity).
 */
export function computeWorkbenchMetrics(
  nodes: ReadonlyArray<Pick<CanonicalNode, 'id'>>,
  edges: ReadonlyArray<Pick<CanonicalEdge, 'source' | 'target' | 'confidence'>>,
): Map<string, WorkbenchNodeMetrics> {
  const result = new Map<string, WorkbenchNodeMetrics>();
  const n = nodes.length;
  if (n === 0) return result;

  const nodeIds = nodes.map((nd) => nd.id);
  const nodeSet = new Set(nodeIds);
  const undirectedAdj = new Map<string, Set<string>>();
  const outWeighted = new Map<string, Array<{ to: string; weight: number }>>();
  const inDegree = new Map<string, number>();
  const outDegree = new Map<string, number>();

  for (const id of nodeIds) {
    undirectedAdj.set(id, new Set());
    outWeighted.set(id, []);
    inDegree.set(id, 0);
    outDegree.set(id, 0);
  }

  for (const e of edges) {
    if (e.source === e.target) continue;
    if (!nodeSet.has(e.source) || !nodeSet.has(e.target)) continue;
    undirectedAdj.get(e.source)!.add(e.target);
    undirectedAdj.get(e.target)!.add(e.source);
    const w = Math.max(0.1, safeFinite(e.confidence, 0.8));
    outWeighted.get(e.source)!.push({ to: e.target, weight: w });
    outDegree.set(e.source, (outDegree.get(e.source) ?? 0) + 1);
    inDegree.set(e.target, (inDegree.get(e.target) ?? 0) + 1);
  }

  // 1. Exact Brandes Betweenness Centrality on undirected projection
  const rawBetweenness = new Map<string, number>();
  for (const id of nodeIds) rawBetweenness.set(id, 0);

  for (const s of nodeIds) {
    const stack: string[] = [];
    const pred = new Map<string, string[]>();
    const sigma = new Map<string, number>();
    const dist = new Map<string, number>();
    for (const v of nodeIds) {
      pred.set(v, []);
      sigma.set(v, 0);
      dist.set(v, -1);
    }
    sigma.set(s, 1);
    dist.set(s, 0);
    const queue: string[] = [s];
    let qHead = 0;

    while (qHead < queue.length) {
      const v = queue[qHead++];
      stack.push(v);
      const dv = dist.get(v)!;
      const sv = sigma.get(v)!;
      for (const w of undirectedAdj.get(v) ?? []) {
        const dw = dist.get(w)!;
        if (dw < 0) {
          queue.push(w);
          dist.set(w, dv + 1);
        }
        if (dist.get(w) === dv + 1) {
          sigma.set(w, (sigma.get(w) ?? 0) + sv);
          pred.get(w)!.push(v);
        }
      }
    }

    const delta = new Map<string, number>();
    for (const v of nodeIds) delta.set(v, 0);

    while (stack.length > 0) {
      const w = stack.pop()!;
      const sw = sigma.get(w) ?? 0;
      if (sw > 0) {
        const dw = delta.get(w) ?? 0;
        for (const v of pred.get(w) ?? []) {
          const sv = sigma.get(v) ?? 0;
          const contrib = (sv / sw) * (1 + dw);
          delta.set(v, (delta.get(v) ?? 0) + contrib);
        }
      }
      if (w !== s) {
        rawBetweenness.set(w, (rawBetweenness.get(w) ?? 0) + (delta.get(w) ?? 0));
      }
    }
  }

  // Divide undirected Brandes scores by 2 and normalize by max
  let maxBetweenness = 0;
  for (const id of nodeIds) {
    const half = safeFinite((rawBetweenness.get(id) ?? 0) * 0.5, 0);
    rawBetweenness.set(id, half);
    if (half > maxBetweenness) maxBetweenness = half;
  }

  // 2. Weighted Iterative PageRank (28 iterations, damping 0.85, sink redistribution)
  const damping = 0.85;
  const iterations = 28;
  let pr = new Map<string, number>();
  const initRank = 1 / n;
  for (const id of nodeIds) pr.set(id, initRank);

  // Precompute total outgoing weights per node (blend 85% directed + 15% undirected connectivity for scholarly citation balance)
  const effectiveOut = new Map<string, Array<{ to: string; weight: number }>>();
  const totalOutWeight = new Map<string, number>();
  for (const id of nodeIds) {
    const dirList = outWeighted.get(id) ?? [];
    const weightByTarget = new Map<string, number>();
    for (const item of dirList) {
      weightByTarget.set(item.to, (weightByTarget.get(item.to) ?? 0) + item.weight);
    }
    // Add subtle undirected epistemic echo so pure target hubs (e.g. foundational concepts) still accumulate influence
    for (const nb of undirectedAdj.get(id) ?? []) {
      weightByTarget.set(nb, (weightByTarget.get(nb) ?? 0) + 0.25);
    }
    const list: Array<{ to: string; weight: number }> = [];
    let sumW = 0;
    for (const [to, weight] of weightByTarget.entries()) {
      list.push({ to, weight });
      sumW += weight;
    }
    effectiveOut.set(id, list);
    totalOutWeight.set(id, sumW);
  }

  for (let iter = 0; iter < iterations; iter++) {
    const next = new Map<string, number>();
    let sinkSum = 0;
    for (const id of nodeIds) {
      next.set(id, (1 - damping) / n);
      if ((totalOutWeight.get(id) ?? 0) <= 0) {
        sinkSum += pr.get(id) ?? 0;
      }
    }
    const sinkShare = (damping * sinkSum) / n;
    for (const id of nodeIds) {
      next.set(id, (next.get(id) ?? 0) + sinkShare);
    }
    for (const id of nodeIds) {
      const sumW = totalOutWeight.get(id) ?? 0;
      if (sumW <= 0) continue;
      const share = damping * (pr.get(id) ?? 0);
      for (const edge of effectiveOut.get(id) ?? []) {
        next.set(edge.to, (next.get(edge.to) ?? 0) + (share * edge.weight) / sumW);
      }
    }
    pr = next;
  }

  let maxPr = 0;
  let minPr = Infinity;
  let maxDeg = 0;
  for (const id of nodeIds) {
    const r = safeFinite(pr.get(id) ?? 0, 0);
    if (r > maxPr) maxPr = r;
    if (r < minPr) minPr = r;
    const deg = undirectedAdj.get(id)?.size ?? 0;
    if (deg > maxDeg) maxDeg = deg;
  }
  const prSpan = maxPr - minPr;

  for (const id of nodeIds) {
    const inDeg = inDegree.get(id) ?? 0;
    const outDeg = outDegree.get(id) ?? 0;
    const deg = undirectedAdj.get(id)?.size ?? 0;
    const rawBw = rawBetweenness.get(id) ?? 0;
    const rawPr = safeFinite(pr.get(id) ?? initRank, initRank);

    result.set(id, {
      inDegree: inDeg,
      outDegree: outDeg,
      degree: deg,
      degreeCentrality: maxDeg > 0 ? safeFinite(deg / maxDeg, 0) : 0,
      betweennessCentrality: maxBetweenness > 0 ? safeFinite(rawBw / maxBetweenness, 0) : 0,
      pageRank: prSpan > 1e-9 ? safeFinite((rawPr - minPr) / prSpan, 0) : deg > 0 ? 0.5 : 0,
      rawBetweenness: rawBw,
      rawPageRank: rawPr,
    });
  }

  return result;
}

/**
 * Finds the shortest undirected epistemic path (BFS) AND bounded simple parallel
 * dialectical chains up to `maxDepth` hops (capped at `maxPaths` paths).
 */
export function findDialecticalPaths(
  sourceId: string,
  targetId: string,
  nodes: ReadonlyArray<Pick<CanonicalNode, 'id'>>,
  edges: ReadonlyArray<Pick<CanonicalEdge, 'id' | 'source' | 'target'>>,
  maxDepth = 5,
  maxPaths = 12,
): DialecticalPathResult {
  const empty: DialecticalPathResult = {
    sourceId,
    targetId,
    reachable: false,
    shortestPath: [],
    shortestLength: 0,
    shortestNodeIds: new Set(),
    shortestEdgeIds: new Set(),
    allPaths: [],
    allChainNodeIds: new Set(),
    allChainEdgeIds: new Set(),
    parallelPathCount: 0,
  };

  const nodeSet = new Set(nodes.map((n) => n.id));
  if (!nodeSet.has(sourceId) || !nodeSet.has(targetId)) return empty;

  if (sourceId === targetId) {
    return {
      ...empty,
      reachable: true,
      shortestPath: [sourceId],
      shortestLength: 0,
      shortestNodeIds: new Set([sourceId]),
      allPaths: [[sourceId]],
      allChainNodeIds: new Set([sourceId]),
    };
  }

  const adj = new Map<string, Set<string>>();
  const pairEdges = new Map<string, string[]>();
  const pairKey = (a: string, b: string) => (a < b ? `${a}\0${b}` : `${b}\0${a}`);

  for (const id of nodeSet) adj.set(id, new Set());
  for (const e of edges) {
    if (e.source === e.target) continue;
    if (!nodeSet.has(e.source) || !nodeSet.has(e.target)) continue;
    adj.get(e.source)!.add(e.target);
    adj.get(e.target)!.add(e.source);
    const pk = pairKey(e.source, e.target);
    const list = pairEdges.get(pk) ?? [];
    list.push(e.id);
    pairEdges.set(pk, list);
  }

  // Deterministic neighbor ordering
  const sortedAdj = new Map<string, string[]>();
  for (const [id, set] of adj.entries()) {
    sortedAdj.set(id, Array.from(set).sort());
  }

  // 1. BFS for guaranteed shortest path (even if length > maxDepth)
  const parent = new Map<string, string | null>([[sourceId, null]]);
  const queue: string[] = [sourceId];
  let head = 0;
  let foundTarget = false;

  while (head < queue.length) {
    const cur = queue[head++];
    if (cur === targetId) {
      foundTarget = true;
      break;
    }
    for (const nb of sortedAdj.get(cur) ?? []) {
      if (!parent.has(nb)) {
        parent.set(nb, cur);
        queue.push(nb);
      }
    }
  }

  if (!foundTarget) return empty;

  const shortestPath: string[] = [];
  let cursor: string | null = targetId;
  while (cursor !== null) {
    shortestPath.push(cursor);
    cursor = parent.get(cursor) ?? null;
  }
  shortestPath.reverse();

  // 2. Bounded DFS for parallel simple chains up to `maxDepth` (or shortest length if > maxDepth)
  const effectiveMaxDepth = Math.max(maxDepth, shortestPath.length - 1);
  const collected: string[][] = [];
  const visited = new Set<string>([sourceId]);
  const stack: string[] = [sourceId];
  let dfsSteps = 0;
  const MAX_DFS_STEPS = 4000;

  const dfs = (current: string, depth: number) => {
    if (collected.length >= maxPaths || dfsSteps >= MAX_DFS_STEPS) return;
    dfsSteps++;
    if (current === targetId) {
      collected.push([...stack]);
      return;
    }
    if (depth >= effectiveMaxDepth) return;

    for (const nb of sortedAdj.get(current) ?? []) {
      if (visited.has(nb)) continue;
      visited.add(nb);
      stack.push(nb);
      dfs(nb, depth + 1);
      stack.pop();
      visited.delete(nb);
      if (collected.length >= maxPaths || dfsSteps >= MAX_DFS_STEPS) return;
    }
  };

  dfs(sourceId, 0);

  // Ensure shortestPath is always present and listed first
  const shortestSig = shortestPath.join('\0');
  const uniquePaths = new Map<string, string[]>();
  uniquePaths.set(shortestSig, shortestPath);
  for (const p of collected) {
    uniquePaths.set(p.join('\0'), p);
  }
  const allPaths = Array.from(uniquePaths.values())
    .sort((a, b) => a.length - b.length || a.join('|').localeCompare(b.join('|')))
    .slice(0, maxPaths);

  const shortestNodeIds = new Set<string>(shortestPath);
  const shortestEdgeIds = new Set<string>();
  for (let i = 0; i < shortestPath.length - 1; i++) {
    for (const eid of pairEdges.get(pairKey(shortestPath[i], shortestPath[i + 1])) ?? []) {
      shortestEdgeIds.add(eid);
    }
  }

  const allChainNodeIds = new Set<string>();
  const allChainEdgeIds = new Set<string>();
  for (const path of allPaths) {
    for (let i = 0; i < path.length; i++) {
      allChainNodeIds.add(path[i]);
      if (i < path.length - 1) {
        for (const eid of pairEdges.get(pairKey(path[i], path[i + 1])) ?? []) {
          allChainEdgeIds.add(eid);
        }
      }
    }
  }

  return {
    sourceId,
    targetId,
    reachable: true,
    shortestPath,
    shortestLength: shortestPath.length - 1,
    shortestNodeIds,
    shortestEdgeIds,
    allPaths,
    allChainNodeIds,
    allChainEdgeIds,
    parallelPathCount: Math.max(0, allPaths.length - 1),
  };
}

/**
 * Computes the N-hop undirected ego neighborhood around one or more focal node IDs.
 * Returns `null` when `hopDepth === null` or `focalIds` is empty (meaning "All").
 */
export function computeEgoNeighborhood(
  focalIds: ReadonlyArray<string>,
  hopDepth: EgoHopDepth,
  edges: ReadonlyArray<Pick<CanonicalEdge, 'id' | 'source' | 'target'>>,
): EgoNeighborhoodResult | null {
  if (hopDepth === null || focalIds.length === 0) return null;

  const adj = new Map<string, Array<{ nb: string; edgeId: string }>>();
  for (const e of edges) {
    if (!adj.has(e.source)) adj.set(e.source, []);
    if (!adj.has(e.target)) adj.set(e.target, []);
    adj.get(e.source)!.push({ nb: e.target, edgeId: e.id });
    adj.get(e.target)!.push({ nb: e.source, edgeId: e.id });
  }

  const dist = new Map<string, number>();
  const queue: string[] = [];
  for (const id of focalIds) {
    if (!dist.has(id)) {
      dist.set(id, 0);
      queue.push(id);
    }
  }

  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    const d = dist.get(cur) ?? 0;
    if (d >= hopDepth) continue;
    for (const { nb } of adj.get(cur) ?? []) {
      if (!dist.has(nb)) {
        dist.set(nb, d + 1);
        queue.push(nb);
      }
    }
  }

  const nodeIds = new Set<string>(dist.keys());
  const edgeIds = new Set<string>();
  for (const e of edges) {
    if (nodeIds.has(e.source) && nodeIds.has(e.target)) {
      edgeIds.add(e.id);
    }
  }

  return { nodeIds, edgeIds };
}

/**
 * Smoothly interpolates a normalized heat score [0..1] along the smoky-gunmetal
 * luminous ramp: Steel Azure (#60A5FA) -> Emerald Teal (#2DD4BF) -> Amber Gold (#F5B041).
 * Zero purple accents.
 */
export function interpolateHeatColor(score: number): string {
  const t = Math.max(0, Math.min(1, safeFinite(score, 0)));
  const low = [0x60, 0xa5, 0xfa]; // #60A5FA
  const mid = [0x2d, 0xd4, 0xbf]; // #2DD4BF
  const high = [0xf5, 0xb0, 0x41]; // #F5B041

  let r: number;
  let g: number;
  let b: number;

  if (t <= 0.5) {
    const u = t * 2;
    r = Math.round(low[0] + (mid[0] - low[0]) * u);
    g = Math.round(low[1] + (mid[1] - low[1]) * u);
    b = Math.round(low[2] + (mid[2] - low[2]) * u);
  } else {
    const u = (t - 0.5) * 2;
    r = Math.round(mid[0] + (high[0] - mid[0]) * u);
    g = Math.round(mid[1] + (high[1] - mid[1]) * u);
    b = Math.round(mid[2] + (high[2] - mid[2]) * u);
  }

  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

export function getNodeHeatScore(
  metrics: ReadonlyMap<string, WorkbenchNodeMetrics> | undefined,
  nodeId: string,
  metric: HeatMapMetric,
): number {
  if (!metrics || metric === 'none') return 0;
  const m = metrics.get(nodeId);
  if (!m) return 0;
  if (metric === 'pagerank') return m.pageRank;
  if (metric === 'betweenness') return m.betweennessCentrality;
  if (metric === 'degree') return m.degreeCentrality;
  return 0;
}

/**
 * Extracts a historical year integer (negative for BCE) from node metadata, label, or gloss.
 * Returns `null` for timeless/undated conceptual nodes so temporal layouts place them on
 * a clean parallel reference band.
 */
export function extractNodeYear(node: Pick<CanonicalNode, 'label' | 'gloss' | 'metadata'>): number | null {
  const meta = node.metadata ?? {};
  const directCandidates = [meta.era_year, meta.year, meta.publication_year, meta.born_year];
  for (const c of directCandidates) {
    if (typeof c === 'number' && Number.isFinite(c) && Math.abs(c) <= 3000) {
      return Math.round(c);
    }
    if (typeof c === 'string' && c.trim()) {
      const parsed = parseYearFromText(c);
      if (parsed !== null) return parsed;
    }
  }

  const textFields = [
    typeof meta.dates === 'string' ? meta.dates : '',
    typeof meta.era === 'string' ? meta.era : '',
    typeof meta.period === 'string' ? meta.period : '',
    node.label,
    node.gloss,
  ];
  for (const field of textFields) {
    if (!field) continue;
    const parsed = parseYearFromText(field);
    if (parsed !== null) return parsed;
  }

  return null;
}

function parseYearFromText(text: string): number | null {
  // Match BCE / BC years like "150 BCE", "c. 375 BC", "2nd century BCE"
  const bceMatch = text.match(/\b(\d{1,4})\s*(?:BCE|BC)\b/i);
  if (bceMatch) {
    const yr = parseInt(bceMatch[1], 10);
    if (Number.isFinite(yr) && yr > 0 && yr <= 4000) return -yr;
  }

  // Match CE / AD years like "150 CE" or "c. 1260 CE"
  const ceMatch = text.match(/\b(\d{1,4})\s*(?:CE|AD)\b/i);
  if (ceMatch) {
    const yr = parseInt(ceMatch[1], 10);
    if (Number.isFinite(yr) && yr > 0 && yr <= 2100) return yr;
  }

  // Match 4-digit historical years like 1260, 1882, 1929, 1982, 2026
  const fourDigit = text.match(/\b(1[0-9]{3}|20[0-2][0-9])\b/);
  if (fourDigit) {
    const yr = parseInt(fourDigit[1], 10);
    if (Number.isFinite(yr)) return yr;
  }

  return null;
}

/**
 * Radial Synthesis Ring index (0 = core, 1 = inner, 2 = middle, 3 = outer).
 */
export function getRadialShellIndex(nodeType: string): 0 | 1 | 2 | 3 {
  switch (nodeType) {
    case 'synthesis':
    case 'decision':
    case 'paradox':
    case 'aporia':
      return 0;
    case 'concept':
    case 'term':
    case 'distinction':
    case 'position':
    case 'argument':
      return 1;
    case 'thinker':
    case 'tradition':
      return 2;
    case 'text':
    case 'edition':
    case 'source':
    case 'quote':
    default:
      return 3;
  }
}

/**
 * Dialectical Hierarchy vertical tier (0 = foundation texts, 4 = synthesis zenith).
 */
export function getDialecticalTierIndex(nodeType: string): 0 | 1 | 2 | 3 | 4 {
  switch (nodeType) {
    case 'text':
    case 'edition':
    case 'source':
    case 'quote':
      return 0;
    case 'thinker':
    case 'tradition':
      return 1;
    case 'concept':
    case 'term':
    case 'position':
      return 2;
    case 'argument':
    case 'aporia':
    case 'paradox':
    case 'distinction':
      return 3;
    case 'synthesis':
    case 'decision':
      return 4;
    default:
      return 2;
  }
}
