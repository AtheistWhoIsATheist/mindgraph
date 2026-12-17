import { APP_CONFIG } from '../config';
import type { GraphEdgeRecord, GraphNodeRecord } from '../schema';

export interface CommunitySummary {
  id: number;
  name: string;
  anchorNodeId: string;
  distinctiveTerm: string;
  memberIds: string[];
  internalEdges: number;
  internalDensity: number;
  colorIndex: number;
}

export interface BrokerInsight {
  nodeId: string;
  label: string;
  type: string;
  degree: number;
  betweenness: number;
  brokerScore: number;
  bridgedCommunities: [string, string] | null;
  shortestEvidencePath: {
    nodeIds: string[];
    edgeIds: string[];
  } | null;
  caption: string;
}

export interface StructuralHole {
  id: string;
  communityA: { id: number; name: string; size: number; density: number };
  communityB: { id: number; name: string; size: number; density: number };
  candidateA: { id: string; label: string };
  candidateB: { id: string; label: string };
  actualCrossEdges: number;
  expectedCrossEdges: number;
  deficit: number;
  densityDeficit: number;
  question: string;
  testQuery: string;
  sharedPassageSourceId: string | null;
  sharedPassageOffset: { start: number; end: number } | null;
}

export interface CoverageBiasReport {
  traditions: Array<{ label: string; count: number; sharePct: number }>;
  thinkers: Array<{ label: string; count: number; sharePct: number }>;
  nodeTypes: Array<{ type: string; count: number }>;
  topThreeNodes: Array<{ id: string; label: string; degree: number; sharePct: number }>;
  topThreeCombinedPct: number;
  hhi: number;
  caption: string;
}

export interface MaxDisparityComparison {
  edgeId: string;
  edgeType: string;
  status: string;
  fromId: string;
  fromLabel: string;
  toId: string;
  toLabel: string;
  traditionPair: [string, string];
  structuralOverlap: number;
  lexicalOverlap: number;
  verdict: 'structural_resonance' | 'false_cognate_risk' | 'incommensurable_preserved';
  rationale: string;
  hasScopeNote: boolean;
}

export interface GraphAnalyticsResult {
  modularity: number;
  lowModularityWarning: string | null;
  resolution: number;
  communities: CommunitySummary[];
  nodeToCommunity: Record<string, number>;
  degrees: Record<string, number>;
  betweenness: Record<string, number>;
  pageRank: Record<string, number>;
  brokers: BrokerInsight[];
  structuralHoles: StructuralHole[];
  structuralHoleDisclaimer: string;
  coverageBias: CoverageBiasReport;
  maxDisparityChecks: MaxDisparityComparison[];
  isolatedNodeIds: string[];
  provisionalExcludedCount: number;
}

export interface LayoutPosition {
  x: number;
  y: number;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashSeed(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Deterministic fixed-seed force-directed layout so the graph is spatially stable
 * across reloads and visits (§II.5.1).
 */
export function computeFixedSeedLayout(
  nodeIds: string[],
  edges: Array<{ from: string; to: string }>,
  width = 1000,
  height = 640,
): Record<string, LayoutPosition> {
  const sortedIds = [...nodeIds].sort();
  const n = sortedIds.length;
  const positions: Record<string, LayoutPosition> = {};
  if (n === 0) return positions;
  if (n === 1) {
    positions[sortedIds[0]] = { x: width / 2, y: height / 2 };
    return positions;
  }

  const rand = mulberry32(hashSeed(sortedIds.join('|') || 'nihiltheos'));
  const idxMap = new Map<string, number>();
  sortedIds.forEach((id, i) => idxMap.set(id, i));

  const edgePairs: Array<[number, number]> = [];
  const deg = new Float64Array(n);
  for (const e of edges) {
    const u = idxMap.get(e.from);
    const v = idxMap.get(e.to);
    if (u !== undefined && v !== undefined && u !== v) {
      edgePairs.push([u, v]);
      deg[u] += 1;
      deg[v] += 1;
    }
  }

  // Aspect-matched golden-angle spiral initialization (high-degree hubs nearer center)
  const order = Array.from({ length: n }, (_, i) => i).sort(
    (a, b) => deg[b] - deg[a] || a - b,
  );
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  const rxInit = width * 0.36;
  const ryInit = height * 0.34;

  for (let rank = 0; rank < n; rank++) {
    const idx = order[rank];
    const frac = Math.sqrt((rank + 0.5) / n);
    const theta = rank * goldenAngle + (rand() - 0.5) * 0.18;
    xs[idx] = Math.cos(theta) * rxInit * frac;
    ys[idx] = Math.sin(theta) * ryInit * frac;
  }

  // Unclamped spring-embedder with balanced repulsion, Hookean springs, and aspect gravity
  const idealLen = 118;
  const iterations = 180;
  const dispX = new Float64Array(n);
  const dispY = new Float64Array(n);

  for (let iter = 0; iter < iterations; iter++) {
    dispX.fill(0);
    dispY.fill(0);

    // Pairwise damped repulsion
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        let dx = xs[i] - xs[j];
        let dy = ys[i] - ys[j];
        let dist = Math.hypot(dx, dy);
        if (dist < 0.5) {
          dx = (rand() - 0.5) * 4;
          dy = (rand() - 0.5) * 4;
          dist = Math.hypot(dx, dy) || 1;
        }
        const effDist = Math.max(dist, 26);
        const rep = (idealLen * idealLen * 0.48) / effDist;
        const fx = (dx / dist) * rep;
        const fy = (dy / dist) * rep;
        dispX[i] += fx;
        dispY[i] += fy;
        dispX[j] -= fx;
        dispY[j] -= fy;
      }
    }

    // Hookean edge attraction toward idealLen
    for (const [u, v] of edgePairs) {
      const dx = xs[u] - xs[v];
      const dy = ys[u] - ys[v];
      const dist = Math.hypot(dx, dy) || 0.5;
      const pull = (dist - idealLen) * 0.085;
      const fx = (dx / dist) * pull;
      const fy = (dy / dist) * pull;
      dispX[u] -= fx;
      dispY[u] -= fy;
      dispX[v] += fx;
      dispY[v] += fy;
    }

    // Aspect-preserving harmonic centering gravity toward (0, 0)
    const gx = 0.045;
    const gy = 0.045 * (width / Math.max(height, 1));
    for (let i = 0; i < n; i++) {
      dispX[i] -= xs[i] * gx;
      dispY[i] -= ys[i] * gy;
    }

    const maxStep = 26 * (1 - iter / iterations) + 1.2;
    for (let i = 0; i < n; i++) {
      const mag = Math.hypot(dispX[i], dispY[i]);
      if (mag > 0) {
        const step = Math.min(mag, maxStep);
        xs[i] += (dispX[i] / mag) * step;
        ys[i] += (dispY[i] / mag) * step;
      }
    }
  }

  // Fit smoothly into interior canvas bounds before label separation
  const padX = Math.min(105, width * 0.11);
  const padY = Math.min(62, height * 0.1);
  const fitToViewport = () => {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      if (xs[i] < minX) minX = xs[i];
      if (xs[i] > maxX) maxX = xs[i];
      if (ys[i] < minY) minY = ys[i];
      if (ys[i] > maxY) maxY = ys[i];
    }
    const spanX = Math.max(maxX - minX, 1);
    const spanY = Math.max(maxY - minY, 1);
    const availW = Math.max(100, width - padX * 2);
    const availH = Math.max(100, height - padY * 2);
    const scaleX = Math.min(1.35, availW / spanX);
    const scaleY = Math.min(1.35, availH / spanY);
    const midX = (minX + maxX) / 2;
    const midY = (minY + maxY) / 2;
    for (let i = 0; i < n; i++) {
      xs[i] = width / 2 + (xs[i] - midX) * scaleX;
      ys[i] = height / 2 + (ys[i] - midY) * scaleY;
    }
  };

  fitToViewport();

  // Deterministic elliptical node + label anti-overlap pass
  const minDx = n > 36 ? 96 : 122;
  const minDy = n > 36 ? 40 : 50;
  for (let pass = 0; pass < 36; pass++) {
    let moved = false;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        let dx = xs[i] - xs[j];
        let dy = ys[i] - ys[j];
        if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) {
          dx = 1;
          dy = 0.5;
        }
        const nx = dx / minDx;
        const ny = dy / minDy;
        const ellipDist = Math.hypot(nx, ny);
        if (ellipDist < 1) {
          const overlap = (1 - ellipDist) * 0.45;
          const pushX = (nx / Math.max(ellipDist, 0.01)) * overlap * minDx;
          const pushY = (ny / Math.max(ellipDist, 0.01)) * overlap * minDy;
          xs[i] += pushX;
          ys[i] += pushY;
          xs[j] -= pushX;
          ys[j] -= pushY;
          moved = true;
        }
      }
    }
    if (!moved) break;
  }

  // Final viewport normalization so every label sits comfortably inside SVG bounds
  fitToViewport();

  for (let i = 0; i < n; i++) {
    positions[sortedIds[i]] = {
      x: Math.round(xs[i] * 10) / 10,
      y: Math.round(ys[i] * 10) / 10,
    };
  }
  return positions;
}

/**
 * Shortest undirected path between two nodes, returning both node IDs and edge IDs.
 */
export function findShortestPath(
  startId: string,
  targetId: string,
  edges: GraphEdgeRecord[],
): { nodeIds: string[]; edgeIds: string[] } | null {
  if (startId === targetId) return { nodeIds: [startId], edgeIds: [] };

  const adj = new Map<string, Array<{ next: string; edgeId: string }>>();
  for (const e of edges) {
    if (e.retired) continue;
    const a = adj.get(e.from) ?? [];
    a.push({ next: e.to, edgeId: e.id });
    adj.set(e.from, a);

    const b = adj.get(e.to) ?? [];
    b.push({ next: e.from, edgeId: e.id });
    adj.set(e.to, b);
  }

  const visited = new Set<string>([startId]);
  const parent = new Map<string, { prev: string; edgeId: string }>();
  const queue: string[] = [startId];

  while (queue.length > 0) {
    const curr = queue.shift()!;
    for (const neighbor of adj.get(curr) ?? []) {
      if (visited.has(neighbor.next)) continue;
      visited.add(neighbor.next);
      parent.set(neighbor.next, { prev: curr, edgeId: neighbor.edgeId });
      if (neighbor.next === targetId) {
        const nodeIds: string[] = [targetId];
        const edgeIds: string[] = [];
        let cursor = targetId;
        while (cursor !== startId) {
          const step = parent.get(cursor)!;
          edgeIds.push(step.edgeId);
          nodeIds.push(step.prev);
          cursor = step.prev;
        }
        nodeIds.reverse();
        edgeIds.reverse();
        return { nodeIds, edgeIds };
      }
      queue.push(neighbor.next);
    }
  }
  return null;
}

/**
 * Computes Layer A structural analytics:
 * - Louvain-style modularity communities (excluding provisional nodes from naming & stats)
 * - Brandes betweenness centrality & broker ranking
 * - Structural holes with explicit density arithmetic & "question, not claim" framing
 * - Coverage & computational-bias concentration read-out
 */
export function computeGraphAnalytics(
  allNodes: GraphNodeRecord[],
  allEdges: GraphEdgeRecord[],
  resolution: number = APP_CONFIG.RESOLUTION,
  sourceTextsById?: Map<string, string>,
): GraphAnalyticsResult {
  const activeNodes = allNodes.filter((n) => !n.retired);
  const provisionalExcludedCount = activeNodes.filter((n) => n.provisional).length;
  // Provisional nodes and audit-only decision nodes excluded from conceptual structural metrics
  const statNodes = activeNodes.filter((n) => !n.provisional && n.type !== 'decision');
  const statNodeMap = new Map(statNodes.map((n) => [n.id, n]));

  const activeEdges = allEdges.filter(
    (e) => !e.retired && statNodeMap.has(e.from) && statNodeMap.has(e.to),
  );

  // Build undirected adjacency for structural metrics
  const adj = new Map<string, Set<string>>();
  for (const n of statNodes) adj.set(n.id, new Set());
  for (const e of activeEdges) {
    if (e.from === e.to) continue;
    adj.get(e.from)!.add(e.to);
    adj.get(e.to)!.add(e.from);
  }

  const degrees: Record<string, number> = {};
  let totalEdgeWeight = 0; // 2m
  for (const n of statNodes) {
    const deg = adj.get(n.id)?.size ?? 0;
    degrees[n.id] = deg;
    totalEdgeWeight += deg;
  }
  const m2 = Math.max(totalEdgeWeight, 1);

  // --- 1. Louvain-style Modularity Community Detection ---
  const nodeIds = statNodes.map((n) => n.id).sort();
  const comm = new Map<string, number>();
  nodeIds.forEach((id, idx) => comm.set(id, idx));

  const commTotDeg = new Map<number, number>();
  nodeIds.forEach((id, idx) => commTotDeg.set(idx, degrees[id] ?? 0));

  for (let pass = 0; pass < 12; pass++) {
    let moved = false;
    for (const u of nodeIds) {
      const ku = degrees[u] ?? 0;
      if (ku === 0) continue;
      const currentComm = comm.get(u)!;

      // Count edges from u to each neighboring community
      const neighborComms = new Map<number, number>();
      for (const v of adj.get(u) ?? []) {
        const cv = comm.get(v)!;
        neighborComms.set(cv, (neighborComms.get(cv) ?? 0) + 1);
      }

      // Remove u from current community
      commTotDeg.set(currentComm, (commTotDeg.get(currentComm) ?? 0) - ku);

      let bestComm = currentComm;
      let bestGain = 0;

      const candidateComms = new Set<number>([currentComm, ...neighborComms.keys()]);
      for (const c of candidateComms) {
        const kiIn = neighborComms.get(c) ?? 0;
        const sigmaTot = commTotDeg.get(c) ?? 0;
        const gain = kiIn - resolution * ((sigmaTot * ku) / m2);
        if (gain > bestGain + 1e-9 || (Math.abs(gain - bestGain) <= 1e-9 && c < bestComm && gain > 0)) {
          bestGain = gain;
          bestComm = c;
        }
      }

      comm.set(u, bestComm);
      commTotDeg.set(bestComm, (commTotDeg.get(bestComm) ?? 0) + ku);
      if (bestComm !== currentComm) moved = true;
    }
    if (!moved) break;
  }

  // Re-index communities deterministically by size desc
  const grouped = new Map<number, string[]>();
  for (const id of nodeIds) {
    const c = comm.get(id)!;
    const list = grouped.get(c) ?? [];
    list.push(id);
    grouped.set(c, list);
  }

  const sortedGroups = Array.from(grouped.values()).sort(
    (a, b) => b.length - a.length || a[0].localeCompare(b[0]),
  );

  const nodeToCommunity: Record<string, number> = {};
  const communities: CommunitySummary[] = [];

  sortedGroups.forEach((members, newIdx) => {
    const memberSet = new Set(members);
    for (const id of members) nodeToCommunity[id] = newIdx;

    // Count internal undirected edges
    let internalEdges = 0;
    for (const u of members) {
      for (const v of adj.get(u) ?? []) {
        if (memberSet.has(v) && u < v) internalEdges++;
      }
    }

    const possible = (members.length * (members.length - 1)) / 2;
    const internalDensity = possible > 0 ? internalEdges / possible : 0;

    // Name community by highest-degree non-provisional anchor + most distinctive term/concept (never "Cluster N")
    const rankedMembers = [...members]
      .map((id) => statNodeMap.get(id)!)
      .sort((a, b) => (degrees[b.id] ?? 0) - (degrees[a.id] ?? 0) || a.label.localeCompare(b.label));

    const preferredAnchor =
      rankedMembers.find((n) => n.type !== 'quote' && n.type !== 'source' && n.type !== 'decision') ?? rankedMembers[0];

    const distinctiveCandidate =
      rankedMembers.find(
        (n) =>
          n.id !== preferredAnchor.id &&
          (n.type === 'term' || n.type === 'concept' || n.type === 'aporia' || n.type === 'paradox' || n.type === 'distinction'),
      ) ??
      rankedMembers.find((n) => n.id !== preferredAnchor.id) ??
      preferredAnchor;

    const communityName =
      distinctiveCandidate.id !== preferredAnchor.id
        ? `${preferredAnchor.label} · ${distinctiveCandidate.label}`
        : preferredAnchor.label;

    communities.push({
      id: newIdx,
      name: communityName,
      anchorNodeId: preferredAnchor.id,
      distinctiveTerm: distinctiveCandidate.label,
      memberIds: members,
      internalEdges,
      internalDensity: Math.round(internalDensity * 1000) / 1000,
      colorIndex: newIdx % 6,
    });
  });

  // Compute Newman-Girvan modularity Q
  let modularity = 0;
  if (totalEdgeWeight > 0) {
    for (const c of communities) {
      const degSum = c.memberIds.reduce((acc, id) => acc + (degrees[id] ?? 0), 0);
      const lc = c.internalEdges;
      modularity += lc / (m2 / 2) - resolution * Math.pow(degSum / m2, 2);
    }
  }
  modularity = Math.round(modularity * 1000) / 1000;
  const lowModularityWarning =
    totalEdgeWeight > 0 && modularity < 0.3
      ? `Low modularity (Q = ${modularity.toFixed(3)} < 0.300): community boundaries are weakly separated at resolution ${resolution}. Treat topic clusters as tentative.`
      : null;

  // --- 2. Brandes Betweenness Centrality ---
  const betweenness: Record<string, number> = {};
  for (const id of nodeIds) betweenness[id] = 0;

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
    while (queue.length > 0) {
      const v = queue.shift()!;
      stack.push(v);
      const dv = dist.get(v)!;
      for (const w of adj.get(v) ?? []) {
        if (dist.get(w)! < 0) {
          queue.push(w);
          dist.set(w, dv + 1);
        }
        if (dist.get(w)! === dv + 1) {
          sigma.set(w, sigma.get(w)! + sigma.get(v)!);
          pred.get(w)!.push(v);
        }
      }
    }

    const delta = new Map<string, number>();
    for (const v of nodeIds) delta.set(v, 0);

    while (stack.length > 0) {
      const w = stack.pop()!;
      for (const v of pred.get(w)!) {
        const coeff = (sigma.get(v)! / Math.max(1, sigma.get(w)!)) * (1 + delta.get(w)!);
        delta.set(v, delta.get(v)! + coeff);
      }
      if (w !== s) {
        betweenness[w] += delta.get(w)!;
      }
    }
  }

  // Normalize undirected Brandes scores by 2 and by (n-1)(n-2)/2
  const normFactor = nodeIds.length > 2 ? ((nodeIds.length - 1) * (nodeIds.length - 2)) / 2 : 1;
  for (const id of nodeIds) {
    betweenness[id] = Math.round(((betweenness[id] / 2) / normFactor) * 10000) / 10000;
  }

  // --- 2b. Damped PageRank (d = 0.85, eps = 1e-6, directed Layer A with sink redistribution) ---
  const pageRank: Record<string, number> = {};
  const nStat = nodeIds.length;
  if (nStat > 0) {
    const outAdj = new Map<string, string[]>();
    for (const id of nodeIds) outAdj.set(id, []);
    for (const e of activeEdges) {
      if (e.from !== e.to && outAdj.has(e.from) && outAdj.has(e.to)) {
        outAdj.get(e.from)!.push(e.to);
      }
    }
    const d = 0.85;
    let prVec = new Map<string, number>();
    for (const id of nodeIds) prVec.set(id, 1 / nStat);

    for (let iter = 0; iter < 100; iter++) {
      const next = new Map<string, number>();
      let sinkMass = 0;
      for (const id of nodeIds) {
        next.set(id, (1 - d) / nStat);
        if ((outAdj.get(id)?.length ?? 0) === 0) {
          sinkMass += prVec.get(id) ?? 0;
        }
      }
      const sinkShare = (d * sinkMass) / nStat;
      for (const id of nodeIds) {
        next.set(id, (next.get(id) ?? 0) + sinkShare);
      }
      for (const u of nodeIds) {
        const targets = outAdj.get(u) ?? [];
        if (targets.length === 0) continue;
        const share = (d * (prVec.get(u) ?? 0)) / targets.length;
        for (const v of targets) {
          next.set(v, (next.get(v) ?? 0) + share);
        }
      }
      let maxDiff = 0;
      for (const id of nodeIds) {
        maxDiff = Math.max(maxDiff, Math.abs((next.get(id) ?? 0) - (prVec.get(id) ?? 0)));
      }
      prVec = next;
      if (maxDiff < 1e-6) break;
    }

    for (const id of nodeIds) {
      pageRank[id] = Math.round((prVec.get(id) ?? 0) * 1000000) / 1000000;
    }
  }

  // --- 3. Brokers (betweenness normalized against degree) ---
  const brokers: BrokerInsight[] = statNodes
    .filter((n) => n.type !== 'quote' && n.type !== 'source' && (degrees[n.id] ?? 0) >= 2)
    .map((n) => {
      const deg = degrees[n.id] ?? 1;
      const bw = betweenness[n.id] ?? 0;
      const brokerScore = Math.round((bw / Math.sqrt(deg)) * 10000) / 10000;

      // Identify distinct neighbor communities bridged by this node
      const neighborCommIds = new Set<number>();
      const sampleByComm = new Map<number, string>();
      for (const nb of adj.get(n.id) ?? []) {
        const cId = nodeToCommunity[nb];
        if (cId !== undefined) {
          neighborCommIds.add(cId);
          if (!sampleByComm.has(cId)) sampleByComm.set(cId, nb);
        }
      }

      const distinctComms = Array.from(neighborCommIds).sort((a, b) => a - b);
      let bridgedCommunities: [string, string] | null = null;
      let shortestEvidencePath: { nodeIds: string[]; edgeIds: string[] } | null = null;

      if (distinctComms.length >= 2) {
        const cA = communities[distinctComms[0]];
        const cB = communities[distinctComms[1]];
        if (cA && cB) {
          bridgedCommunities = [cA.name, cB.name];
          const u = sampleByComm.get(cA.id)!;
          const v = sampleByComm.get(cB.id)!;
          shortestEvidencePath = findShortestPath(u, v, activeEdges);
        }
      }

      const caption = bridgedCommunities
        ? `${n.label} sits on the evidence path bridging "${bridgedCommunities[0]}" and "${bridgedCommunities[1]}".`
        : `${n.label} connects ${deg} assertions with normalized betweenness ${bw.toFixed(3)}.`;

      return {
        nodeId: n.id,
        label: n.label,
        type: n.type,
        degree: deg,
        betweenness: bw,
        brokerScore,
        bridgedCommunities,
        shortestEvidencePath,
        caption,
      };
    })
    .filter((b) => b.betweenness > 0)
    .sort((a, b) => b.brokerScore - a.brokerScore || b.betweenness - a.betweenness)
    .slice(0, 6);

  // --- 4. Structural Holes (Gaps between communities) ---
  const structuralHoles: StructuralHole[] = [];
  const substantiveCommunities = communities.filter((c) => c.memberIds.length >= 2);

  for (let i = 0; i < substantiveCommunities.length; i++) {
    for (let j = i + 1; j < substantiveCommunities.length; j++) {
      const cA = substantiveCommunities[i];
      const cB = substantiveCommunities[j];
      const setB = new Set(cB.memberIds);

      let actualCross = 0;
      for (const u of cA.memberIds) {
        for (const v of adj.get(u) ?? []) {
          if (setB.has(v)) actualCross++;
        }
      }

      const avgInternalDensity = (cA.internalDensity + cB.internalDensity) / 2;
      const crossPairCapacity = Math.max(1, cA.memberIds.length * cB.memberIds.length);
      const interDensity = actualCross / crossPairCapacity;
      const densityDeficit = Math.round((avgInternalDensity - interDensity) * 10000) / 10000;
      const expectedCross =
        Math.round(avgInternalDensity * Math.min(cA.memberIds.length, cB.memberIds.length) * 100) /
        100;
      const deficit = Math.round((expectedCross - actualCross) * 100) / 100;

      if (deficit > 0.1 || actualCross === 0) {
        const candA = statNodeMap.get(cA.anchorNodeId)!;
        const candB = statNodeMap.get(cB.anchorNodeId)!;

        // Check if any source mentions both labels
        let sharedSourceId: string | null = null;
        let sharedOffset: { start: number; end: number } | null = null;
        if (sourceTextsById) {
          const termA = candA.label.toLowerCase();
          const termB = candB.label.toLowerCase();
          for (const [srcId, text] of sourceTextsById.entries()) {
            const lower = text.toLowerCase();
            const idxA = lower.indexOf(termA);
            const idxB = lower.indexOf(termB);
            if (idxA !== -1 && idxB !== -1) {
              sharedSourceId = srcId;
              const start = Math.min(idxA, idxB);
              const end = Math.min(text.length, Math.max(idxA + termA.length, idxB + termB.length));
              sharedOffset = { start, end };
              break;
            }
          }
        }

        structuralHoles.push({
          id: `hole:${cA.id}-${cB.id}`,
          communityA: {
            id: cA.id,
            name: cA.name,
            size: cA.memberIds.length,
            density: cA.internalDensity,
          },
          communityB: {
            id: cB.id,
            name: cB.name,
            size: cB.memberIds.length,
            density: cB.internalDensity,
          },
          candidateA: { id: candA.id, label: candA.label },
          candidateB: { id: candB.id, label: candB.label },
          actualCrossEdges: actualCross,
          expectedCrossEdges: expectedCross,
          deficit,
          densityDeficit,
          question: `Does the corpus articulate a relation or incommensurability between ${candA.label} and ${candB.label}?`,
          testQuery: `${candA.label} ${candB.label}`,
          sharedPassageSourceId: sharedSourceId,
          sharedPassageOffset: sharedOffset,
        });
      }
    }
  }

  structuralHoles.sort((a, b) => b.deficit - a.deficit || a.actualCrossEdges - b.actualCrossEdges);

  // --- 5. Coverage & Computational Bias ---
  const traditionCounts = new Map<string, number>();
  const thinkerCounts = new Map<string, number>();
  const typeCounts = new Map<string, number>();

  for (const n of statNodes) {
    typeCounts.set(n.type, (typeCounts.get(n.type) ?? 0) + 1);
    if (n.type === 'tradition') {
      traditionCounts.set(n.label, (traditionCounts.get(n.label) ?? 0) + Math.max(1, degrees[n.id] ?? 0));
    }
    if (n.type === 'thinker') {
      thinkerCounts.set(n.label, (thinkerCounts.get(n.label) ?? 0) + Math.max(1, degrees[n.id] ?? 0));
    }
  }

  const totalTradWeight = Array.from(traditionCounts.values()).reduce((a, b) => a + b, 0) || 1;
  const totalThinkerWeight = Array.from(thinkerCounts.values()).reduce((a, b) => a + b, 0) || 1;

  const focusNodes = statNodes.filter(
    (n) => n.type === 'concept' || n.type === 'term' || n.type === 'position' || n.type === 'aporia' || n.type === 'thinker',
  );
  const totalFocusDegree = focusNodes.reduce((sum, n) => sum + (degrees[n.id] ?? 0), 0) || 1;

  const topThreeNodes = [...focusNodes]
    .sort((a, b) => (degrees[b.id] ?? 0) - (degrees[a.id] ?? 0) || a.label.localeCompare(b.label))
    .slice(0, 3)
    .map((n) => {
      const deg = degrees[n.id] ?? 0;
      return {
        id: n.id,
        label: n.label,
        degree: deg,
        sharePct: Math.round((deg / totalFocusDegree) * 1000) / 10,
      };
    });

  const topThreeCombinedPct =
    Math.round(topThreeNodes.reduce((sum, item) => sum + item.sharePct, 0) * 10) / 10;

  // Herfindahl-Hirschman Index (HHI = sum((deg(v) / sum deg)^2)) across active statNodes
  let hhiSum = 0;
  if (totalEdgeWeight > 0) {
    for (const id of nodeIds) {
      const share = (degrees[id] ?? 0) / totalEdgeWeight;
      hhiSum += share * share;
    }
  }
  const hhi = Math.round(hhiSum * 10000) / 10000;

  const coverageBias: CoverageBiasReport = {
    traditions: Array.from(traditionCounts.entries())
      .map(([label, count]) => ({
        label,
        count,
        sharePct: Math.round((count / totalTradWeight) * 1000) / 10,
      }))
      .sort((a, b) => b.count - a.count),
    thinkers: Array.from(thinkerCounts.entries())
      .map(([label, count]) => ({
        label,
        count,
        sharePct: Math.round((count / totalThinkerWeight) * 1000) / 10,
      }))
      .sort((a, b) => b.count - a.count),
    nodeTypes: Array.from(typeCounts.entries())
      .map(([type, count]) => ({ type, count }))
      .sort((a, b) => b.count - a.count),
    topThreeNodes,
    topThreeCombinedPct,
    hhi,
    caption:
      topThreeNodes.length > 0
        ? `This map leans on these three concepts (${topThreeNodes.map((n) => n.label).join(', ')}) for ${topThreeCombinedPct}% of its structure (HHI ${hhi.toFixed(3)}).`
        : 'No conceptual assertions recorded yet.',
  };

  // --- 6. Max-Disparity Invariance Stress Test (v2.0.0) ---
  // Tests whether cross-tradition edges carry genuine structural neighborhood invariants vs. surface false-cognate overlap.
  const traditionNameById = new Map<string, string>();
  for (const n of statNodes) {
    if (n.type === 'tradition') traditionNameById.set(n.id, n.label);
  }
  const inferTradition = (n: GraphNodeRecord): string => {
    const tids = Array.isArray(n.data?.tradition_ids) ? (n.data.tradition_ids as string[]) : [];
    if (tids.length > 0) {
      return traditionNameById.get(tids[0]) ?? tids[0].replace(/^trd:/, '');
    }
    const cIdx = nodeToCommunity[n.id];
    return cIdx !== undefined && communities[cIdx] ? communities[cIdx].name : 'Unspecified tradition';
  };
  const tokenizeLabel = (n: GraphNodeRecord): Set<string> => {
    const raw = `${n.label} ${String(n.data?.gloss ?? '')} ${String(n.data?.thesis ?? '')}`
      .toLowerCase()
      .replace(/[^a-z0-9\u00c0-\u024f\u1e00-\u1eff\u3040-\u9fff\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 4);
    return new Set(raw);
  };

  const maxDisparityChecks: MaxDisparityComparison[] = [];
  for (const e of activeEdges) {
    if (
      e.type !== 'RESONATES_WITH' &&
      e.type !== 'INCOMMENSURABLE_WITH' &&
      e.type !== 'RECASTS' &&
      e.type !== 'CRITIQUES'
    ) {
      continue;
    }
    const u = statNodeMap.get(e.from);
    const v = statNodeMap.get(e.to);
    if (!u || !v) continue;
    const tradU = inferTradition(u);
    const tradV = inferTradition(v);
    if (tradU === tradV && e.type !== 'RESONATES_WITH' && e.type !== 'INCOMMENSURABLE_WITH') continue;

    const nbU = adj.get(u.id) ?? new Set<string>();
    const nbV = adj.get(v.id) ?? new Set<string>();
    let sharedNb = 0;
    for (const x of nbU) {
      if (x !== v.id && nbV.has(x)) sharedNb++;
    }
    const unionNb = new Set([...nbU, ...nbV]);
    unionNb.delete(u.id);
    unionNb.delete(v.id);
    const structuralOverlap =
      unionNb.size > 0 ? Math.round((sharedNb / unionNb.size) * 1000) / 1000 : 0;

    const tokU = tokenizeLabel(u);
    const tokV = tokenizeLabel(v);
    let sharedTok = 0;
    for (const t of tokU) {
      if (tokV.has(t)) sharedTok++;
    }
    const unionTok = new Set([...tokU, ...tokV]);
    const lexicalOverlap =
      unionTok.size > 0 ? Math.round((sharedTok / unionTok.size) * 1000) / 1000 : 0;

    let verdict: MaxDisparityComparison['verdict'];
    let rationale: string;
    if (e.type === 'INCOMMENSURABLE_WITH') {
      verdict = 'incommensurable_preserved';
      rationale = `Cross-tradition divergence (${tradU} vs. ${tradV}) is explicitly marked incommensurable rather than collapsed.`;
    } else if (structuralOverlap >= 0.08 && Boolean(e.scope_note?.trim() || e.warrant?.trim())) {
      verdict = 'structural_resonance';
      rationale = `Shared structural neighborhood (${(structuralOverlap * 100).toFixed(1)}%) under ${e.status} discipline with explicit scope guard across ${tradU} ↔ ${tradV}.`;
    } else {
      verdict = 'false_cognate_risk';
      rationale = `High tradition disparity (${tradU} vs. ${tradV}) with sparse shared neighborhood (${(structuralOverlap * 100).toFixed(1)}% vs lexical ${(lexicalOverlap * 100).toFixed(1)}%); guard against false-cognate syncretism.`;
    }

    maxDisparityChecks.push({
      edgeId: e.id,
      edgeType: e.type,
      status: e.status,
      fromId: u.id,
      fromLabel: u.label,
      toId: v.id,
      toLabel: v.label,
      traditionPair: [tradU, tradV],
      structuralOverlap,
      lexicalOverlap,
      verdict,
      rationale,
      hasScopeNote: Boolean(e.scope_note?.trim()),
    });
  }

  // --- 7. Isolated / Peripheral Conceptual Nodes (EC-23) ---
  // Restrict to conceptual nodes rendered on the Graph canvas so the toolbar count matches 1:1.
  const conceptualSet = new Set(
    statNodes.filter((n) => n.type !== 'quote' && n.type !== 'source' && n.type !== 'decision').map((n) => n.id),
  );
  const conceptualDeg = new Map<string, number>();
  for (const id of conceptualSet) conceptualDeg.set(id, 0);
  for (const e of activeEdges) {
    if (conceptualSet.has(e.from) && conceptualSet.has(e.to) && e.from !== e.to) {
      conceptualDeg.set(e.from, (conceptualDeg.get(e.from) ?? 0) + 1);
      conceptualDeg.set(e.to, (conceptualDeg.get(e.to) ?? 0) + 1);
    }
  }
  const isolatedNodeIds = statNodes
    .filter((n) => {
      if (!conceptualSet.has(n.id)) return false;
      return (conceptualDeg.get(n.id) ?? 0) <= 1;
    })
    .map((n) => n.id);

  return {
    modularity,
    lowModularityWarning,
    resolution,
    communities,
    nodeToCommunity,
    degrees,
    betweenness,
    pageRank,
    brokers,
    structuralHoles: structuralHoles.slice(0, 6),
    structuralHoleDisclaimer:
      'Absence of an edge is not evidence of a relation. These are open questions for the corpus, not findings about the world.',
    coverageBias,
    maxDisparityChecks,
    isolatedNodeIds,
    provisionalExcludedCount,
  };
}
