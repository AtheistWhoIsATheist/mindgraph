/**
 * True 3D Multi-Force Physics Engine (Velocity-Verlet + 3D Barnes-Hut Octree),
 * 3D Trimmed Quadratic Bezier Conduit Geometry, and Depth-Sorted Screen-Space
 * AABB Label Collision Solver.
 *
 * Pure TypeScript (zero DOM / WebGL dependency) so it runs deterministically
 * inside Three.js animation loops, Node.js unit tests, and scale benchmarks
 * without ever mutating CanonicalCorpusModel.
 */

import * as d3 from 'd3';
import {
  CANONICAL_LAYOUT_SEED,
  resolveNodeVisualSpec,
  type CanonicalCorpusModel,
  type CanonicalNode,
  type DeterministicLayoutState,
  type LayoutNodePosition,
} from './model';
import {
  computeParallelEdgeOffsets,
  type LabelDisplayMode,
  type ParallelEdgeMeta,
  type PhysicsStatus,
  type PhysicsTelemetry,
} from './physics-engine';
import { sanitizeMetric } from './sanitize';
import {
  extractNodeYear,
  getDialecticalTierIndex,
  getRadialShellIndex,
  type GraphLayoutPreset,
} from './analytics-workbench';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface SimNode3D {
  id: string;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  fx: number | null;
  fy: number | null;
  fz: number | null;
  radius: number;
  mass: number;
  isHub: boolean;
  isOrphan: boolean;
  degree: number;
  betweenness: number;
  communityId: number;
  depth: number;
  pinned: boolean;
  nodeType: string;
  radialShell: 0 | 1 | 2 | 3;
  dialecticalTier: 0 | 1 | 2 | 3 | 4;
  eraYear: number | null;
  temporalX: number;
  bandOffset: number;
}

export interface SimLink3D {
  id: string;
  sourceId: string;
  targetId: string;
  sourceIndex: number;
  targetIndex: number;
  kind: string;
  origin: 'explicit' | 'inferred';
  confidence: number;
  parallelIndex: number;
  parallelCount: number;
  parallelOffset: number;
  phaseOffset: number;
  restLength: number;
  stiffness: number;
}

export interface PhysicsEngine3DOptions {
  seed?: number;
  resolution?: number;
  reducedMotion?: boolean;
  layoutPreset?: GraphLayoutPreset;
}

export interface BoundingSphere3D {
  cx: number;
  cy: number;
  cz: number;
  radius: number;
}

export interface TrimmedBezier3D {
  x0: number;
  y0: number;
  z0: number;
  cx: number;
  cy: number;
  cz: number;
  x1: number;
  y1: number;
  z1: number;
  midX: number;
  midY: number;
  midZ: number;
  endTanX: number;
  endTanY: number;
  endTanZ: number;
  dist: number;
}

export interface ProjectedLabelCandidate3D {
  id: string;
  text: string;
  sx: number;
  sy: number;
  ndcZ: number;
  width: number;
  height: number;
  priority: number;
  isActive: boolean;
  isCollapsedPill: boolean;
  isHub: boolean;
  forceShow: boolean;
  accentHex: string;
  nodeTypeLabel?: string;
}

export interface PlacedLabel3D {
  id: string;
  text: string;
  sx: number;
  sy: number;
  ndcZ: number;
  box: { x0: number; y0: number; x1: number; y1: number };
  priority: number;
  isActive: boolean;
  isCollapsedPill: boolean;
  isHub: boolean;
  accentHex: string;
  nodeTypeLabel?: string;
}

/* -------------------------------------------------------------------------- */
/*  3D Barnes-Hut Octree for O(N log N) N-body electrostatic repulsion        */
/* -------------------------------------------------------------------------- */

class OctreeNode3D {
  public cx: number;
  public cy: number;
  public cz: number;
  public halfSize: number;
  public mass = 0;
  public comX = 0;
  public comY = 0;
  public comZ = 0;
  public body: SimNode3D | null = null;
  public children: Array<OctreeNode3D | null> | null = null;

  constructor(cx: number, cy: number, cz: number, halfSize: number) {
    this.cx = cx;
    this.cy = cy;
    this.cz = cz;
    this.halfSize = halfSize;
  }

  public insert(node: SimNode3D, depth = 0): void {
    const m = node.mass;
    if (this.mass === 0) {
      this.body = node;
      this.mass = m;
      this.comX = node.x;
      this.comY = node.y;
      this.comZ = node.z;
      return;
    }

    // Update center of mass incrementally
    const totalMass = this.mass + m;
    this.comX = (this.comX * this.mass + node.x * m) / totalMass;
    this.comY = (this.comY * this.mass + node.y * m) / totalMass;
    this.comZ = (this.comZ * this.mass + node.z * m) / totalMass;
    this.mass = totalMass;

    // Prevent infinite subdivision on coincident points
    if (depth >= 14 || this.halfSize < 0.5) {
      return;
    }

    if (this.children === null) {
      this.children = [null, null, null, null, null, null, null, null];
      const existing = this.body;
      this.body = null;
      if (existing) {
        this.insertIntoChild(existing, depth + 1);
      }
    }
    this.insertIntoChild(node, depth + 1);
  }

  private insertIntoChild(node: SimNode3D, depth: number): void {
    if (!this.children) return;
    const oct =
      (node.x >= this.cx ? 1 : 0) |
      (node.y >= this.cy ? 2 : 0) |
      (node.z >= this.cz ? 4 : 0);
    let child = this.children[oct];
    if (!child) {
      const hs = this.halfSize * 0.5;
      child = new OctreeNode3D(
        this.cx + (oct & 1 ? hs : -hs),
        this.cy + (oct & 2 ? hs : -hs),
        this.cz + (oct & 4 ? hs : -hs),
        hs,
      );
      this.children[oct] = child;
    }
    child.insert(node, depth);
  }

  public accumulateForce(
    target: SimNode3D,
    theta: number,
    chargeStrength: number,
    maxDistSq: number,
    alpha: number,
  ): void {
    if (this.mass === 0) return;
    if (this.body === target && this.children === null) return;

    let dx = target.x - this.comX;
    let dy = target.y - this.comY;
    let dz = target.z - this.comZ;
    let distSq = dx * dx + dy * dy + dz * dz;

    if (distSq > maxDistSq && this.children === null) return;

    if (distSq < 1e-4) {
      // Deterministic tiny jitter prevents division by zero on coincident nodes
      dx = 0.35;
      dy = -0.25;
      dz = 0.18;
      distSq = dx * dx + dy * dy + dz * dz;
    }

    const size = this.halfSize * 2;
    if (this.children === null || (size * size) / distSq < theta * theta) {
      if (distSq > maxDistSq) return;
      const dist = Math.sqrt(distSq);
      // Softened inverse-square Coulomb repulsion
      const softened = distSq + 220;
      const force = (chargeStrength * this.mass * alpha) / (softened * dist);
      target.vx += dx * force;
      target.vy += dy * force;
      target.vz += dz * force;
      return;
    }

    for (let i = 0; i < 8; i++) {
      const child = this.children[i];
      if (child) {
        child.accumulateForce(target, theta, chargeStrength, maxDistSq, alpha);
      }
    }
  }
}

/* -------------------------------------------------------------------------- */
/*  3D Curved Quadratic Bezier Conduit Geometry                               */
/* -------------------------------------------------------------------------- */

/**
 * Computes a 3D quadratic Bezier curve connecting two spheres with perpendicular
 * 3D binormal separation for parallel / bidirectional links and endpoints cleanly
 * trimmed to each sphere's exterior perimeter.
 */
export function computeTrimmedBezier3D(
  sx: number,
  sy: number,
  sz: number,
  sourceRadius: number,
  tx: number,
  ty: number,
  tz: number,
  targetRadius: number,
  parallelOffset = 18,
  startMargin = 3.2,
  endMargin = 5.4,
): TrimmedBezier3D {
  const dx = tx - sx;
  const dy = ty - sy;
  const dz = tz - sz;
  const dist = Math.hypot(dx, dy, dz) || 1;
  const ux = dx / dist;
  const uy = dy / dist;
  const uz = dz / dist;

  // Choose stable reference up-axis (fallback to X-axis if edge is nearly vertical)
  const useAltUp = Math.abs(uy) > 0.92;
  const rx = useAltUp ? 1 : 0;
  const ry = useAltUp ? 0 : 1;
  const rz = 0;

  // Cross product (dir x refUp) -> perpendicular binormal for 3D arc offset
  let bx = uy * rz - uz * ry;
  let by = uz * rx - ux * rz;
  let bz = ux * ry - uy * rx;
  const bLen = Math.hypot(bx, by, bz) || 1;
  bx /= bLen;
  by /= bLen;
  bz /= bLen;

  // Slight secondary elevation along (binormal x dir) adds subtle organic 3D volume
  const ex = by * uz - bz * uy;
  const ey = bz * ux - bx * uz;
  const ez = bx * uy - by * ux;

  const maxSafeArc = Math.max(10, Math.min(48, dist * 0.25));
  const clamped = Math.max(-maxSafeArc, Math.min(maxSafeArc, parallelOffset));
  const elev = clamped * 0.22;

  const cx = (sx + tx) * 0.5 + bx * clamped + ex * elev;
  const cy = (sy + ty) * 0.5 + by * clamped + ey * elev;
  const cz = (sz + tz) * 0.5 + bz * clamped + ez * elev;

  // Direction from source toward control point & from control point toward target
  const sdx = cx - sx;
  const sdy = cy - sy;
  const sdz = cz - sz;
  const sLen = Math.hypot(sdx, sdy, sdz) || 1;

  const tdx = tx - cx;
  const tdy = ty - cy;
  const tdz = tz - cz;
  const tLen = Math.hypot(tdx, tdy, tdz) || 1;

  const trimStart = Math.min(dist * 0.3, sourceRadius + startMargin);
  const trimEnd = Math.min(dist * 0.34, targetRadius + endMargin);

  const x0 = sx + (sdx / sLen) * trimStart;
  const y0 = sy + (sdy / sLen) * trimStart;
  const z0 = sz + (sdz / sLen) * trimStart;

  const x1 = tx - (tdx / tLen) * trimEnd;
  const y1 = ty - (tdy / tLen) * trimEnd;
  const z1 = tz - (tdz / tLen) * trimEnd;

  const midX = 0.25 * x0 + 0.5 * cx + 0.25 * x1;
  const midY = 0.25 * y0 + 0.5 * cy + 0.25 * y1;
  const midZ = 0.25 * z0 + 0.5 * cz + 0.25 * z1;

  return {
    x0,
    y0,
    z0,
    cx,
    cy,
    cz,
    x1,
    y1,
    z1,
    midX,
    midY,
    midZ,
    endTanX: tdx / tLen,
    endTanY: tdy / tLen,
    endTanZ: tdz / tLen,
    dist,
  };
}

/**
 * Evaluates a point on 3D quadratic Bezier B(t) = (1-t)^2 P0 + 2(1-t)t C + t^2 P1.
 */
export function evaluateBezier3D(
  geom: Pick<TrimmedBezier3D, 'x0' | 'y0' | 'z0' | 'cx' | 'cy' | 'cz' | 'x1' | 'y1' | 'z1'>,
  t: number,
  out: Vec3 = { x: 0, y: 0, z: 0 },
): Vec3 {
  const clamped = t < 0 ? 0 : t > 1 ? 1 : t;
  const inv = 1 - clamped;
  const a = inv * inv;
  const b = 2 * inv * clamped;
  const c = clamped * clamped;
  out.x = a * geom.x0 + b * geom.cx + c * geom.x1;
  out.y = a * geom.y0 + b * geom.cy + c * geom.y1;
  out.z = a * geom.z0 + b * geom.cz + c * geom.z1;
  return out;
}

/* -------------------------------------------------------------------------- */
/*  Depth- & Priority-Sorted Screen-Space AABB Label Collision Solver         */
/* -------------------------------------------------------------------------- */

export function solveProjectedLabels3D(
  candidates: readonly ProjectedLabelCandidate3D[],
  options: {
    mode: LabelDisplayMode;
    maxLabels?: number;
    padX?: number;
    padY?: number;
  },
): PlacedLabel3D[] {
  const { mode } = options;
  const padX = options.padX ?? 5;
  const padY = options.padY ?? 4;
  const maxLabels =
    options.maxLabels ?? (mode === 'all' ? 300 : mode === 'minimal' ? 32 : 120);

  // Drop points behind near/far clip planes before sorting
  const visible = candidates.filter(
    (c) => Number.isFinite(c.sx) && Number.isFinite(c.sy) && c.ndcZ >= -1 && c.ndcZ <= 1,
  );

  // Strict priority first, then nearer to camera (lower ndcZ), then deterministic ID
  visible.sort(
    (a, b) =>
      b.priority - a.priority ||
      a.ndcZ - b.ndcZ ||
      a.id.localeCompare(b.id),
  );

  const placed: PlacedLabel3D[] = [];

  for (const item of visible) {
    if (
      mode === 'minimal' &&
      !item.forceShow &&
      !item.isActive &&
      !item.isCollapsedPill &&
      !item.isHub
    ) {
      continue;
    }
    if (placed.length >= maxLabels && !item.forceShow && !item.isActive) {
      continue;
    }

    const halfW = item.width * 0.5;
    const halfH = item.height * 0.5;
    const nudges =
      item.forceShow || item.isActive || mode === 'all' ? [0, -20, 20, -34, 34] : [0];

    let chosen: PlacedLabel3D | null = null;
    for (const dy of nudges) {
      const cy = item.sy + dy;
      const box = {
        x0: item.sx - halfW,
        y0: cy - halfH,
        x1: item.sx + halfW,
        y1: cy + halfH,
      };
      const overlaps = placed.some(
        (p) =>
          !(
            box.x1 < p.box.x0 - padX ||
            box.x0 > p.box.x1 + padX ||
            box.y1 < p.box.y0 - padY ||
            box.y0 > p.box.y1 + padY
          ),
      );
      if (!overlaps) {
        chosen = {
          id: item.id,
          text: item.text,
          sx: item.sx,
          sy: cy,
          ndcZ: item.ndcZ,
          box,
          priority: item.priority,
          isActive: item.isActive,
          isCollapsedPill: item.isCollapsedPill,
          isHub: item.isHub,
          accentHex: item.accentHex,
          nodeTypeLabel: item.nodeTypeLabel,
        };
        break;
      }
    }

    if (!chosen && item.forceShow) {
      chosen = {
        id: item.id,
        text: item.text,
        sx: item.sx,
        sy: item.sy,
        ndcZ: item.ndcZ,
        box: {
          x0: item.sx - halfW,
          y0: item.sy - halfH,
          x1: item.sx + halfW,
          y1: item.sy + halfH,
        },
        priority: item.priority,
        isActive: item.isActive,
        isCollapsedPill: item.isCollapsedPill,
        isHub: item.isHub,
        accentHex: item.accentHex,
        nodeTypeLabel: item.nodeTypeLabel,
      };
    }

    if (chosen) {
      placed.push(chosen);
    }
  }

  return placed;
}

/* -------------------------------------------------------------------------- */
/*  CosmicPhysicsEngine3D — True 3D Multi-Force Velocity-Verlet Simulator     */
/* -------------------------------------------------------------------------- */

export class CosmicPhysicsEngine3D {
  public readonly seed: number;
  public readonly nodes: SimNode3D[];
  public readonly links: SimLink3D[];
  public readonly nodeById: Map<string, SimNode3D>;
  public readonly linkMetaById: Map<string, ParallelEdgeMeta>;

  private alpha = 1.0;
  private alphaTarget = 0;
  private readonly alphaMin = 0.0015;
  private readonly alphaDecay = 0.02;
  private readonly velocityDecay = 0.34;
  private resolution: number;
  private layoutPreset: GraphLayoutPreset;
  private paused = false;
  private tickCount = 0;
  private lastFps = 60;
  private readonly galaxyRadius: number;
  private readonly isLarge: boolean;
  private readonly isMassive: boolean;

  constructor(model: CanonicalCorpusModel, options: PhysicsEngine3DOptions = {}) {
    this.seed = sanitizeMetric(options.seed, CANONICAL_LAYOUT_SEED, 0.0001, 0.9999);
    this.resolution = sanitizeMetric(options.resolution, 1.0, 0.4, 2.0);
    this.layoutPreset = options.layoutPreset ?? 'force';
    const rng = d3.randomLcg(this.seed);

    const n = model.nodes.length;
    const sortedNodes = [...model.nodes].sort((a, b) => a.id.localeCompare(b.id));
    const maxDegree = Math.max(1, ...sortedNodes.map((nd) => nd.degree));
    this.isLarge = n > 400;
    this.isMassive = n > 1200;
    this.galaxyRadius = n <= 60 ? 155 : n <= 250 ? 235 : Math.cbrt(n) * 46;

    const computeRadius = (nd: CanonicalNode): { radius: number; isHub: boolean } => {
      const spec = resolveNodeVisualSpec(nd.nodeType);
      const boost = Math.sqrt(Math.max(0, nd.degree) / maxDegree) * (this.isLarge ? 3.8 : 6.4);
      const radius = sanitizeMetric(
        spec.baseRadius * (this.isMassive ? 0.58 : this.isLarge ? 0.72 : 0.88) + boost,
        8,
        4.5,
        18.5,
      );
      const isHub = Boolean(
        nd.id === model.rootId ||
          nd.degree >= Math.max(4, maxDegree * 0.45) ||
          (spec.isHubCandidate && nd.degree >= 3),
      );
      return { radius, isHub };
    };

    // Distribute community centroids evenly over a 3D Fibonacci sphere
    const communities = Array.from(new Set(sortedNodes.map((nd) => nd.communityId))).sort(
      (a, b) => a - b,
    );
    const commCount = Math.max(1, communities.length);
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));
    const commCenters = new Map<number, Vec3>();

    communities.forEach((cid, idx) => {
      if (commCount === 1) {
        commCenters.set(cid, { x: 0, y: 0, z: 0 });
      } else {
        const y = 1 - ((idx + 0.5) / commCount) * 2;
        const rHoriz = Math.sqrt(Math.max(0, 1 - y * y));
        const theta = idx * goldenAngle;
        const shellR = this.galaxyRadius * (0.48 + (idx % 2) * 0.14);
        commCenters.set(cid, {
          x: Math.cos(theta) * rHoriz * shellR,
          y: y * shellR * 0.82,
          z: Math.sin(theta) * rHoriz * shellR,
        });
      }
    });

    // Optional BFS depth for Markdown outlines
    const depthById = new Map<string, number>();
    if (model.mode === 'markdown_document' && model.rootId) {
      const queue: Array<{ id: string; depth: number }> = [{ id: model.rootId, depth: 0 }];
      depthById.set(model.rootId, 0);
      while (queue.length > 0) {
        const cur = queue.shift()!;
        const node = model.byId.get(cur.id);
        if (!node) continue;
        for (const childId of node.childrenIds) {
          if (!depthById.has(childId)) {
            depthById.set(childId, cur.depth + 1);
            queue.push({ id: childId, depth: cur.depth + 1 });
          }
        }
      }
    }

    const commCounters = new Map<number, number>();
    const totalOrphans = Math.max(1, sortedNodes.filter((nd) => nd.isOrphan).length);
    let orphanIdx = 0;

    // Precompute temporal span for continuous horizontal Temporal Lineage layout
    const yearById = new Map<string, number | null>();
    const validYears: number[] = [];
    for (const nd of sortedNodes) {
      const yr = extractNodeYear(nd);
      yearById.set(nd.id, yr);
      if (yr !== null) validYears.push(yr);
    }
    const minYear = validYears.length > 0 ? Math.min(...validYears) : 1800;
    const maxYear = validYears.length > 0 ? Math.max(...validYears) : 2026;
    const yearSpan = Math.max(1, maxYear - minYear);
    const undatedNodes = sortedNodes.filter((nd) => yearById.get(nd.id) === null);
    const undatedIndexById = new Map<string, number>();
    undatedNodes.forEach((nd, i) => undatedIndexById.set(nd.id, i));
    const undatedCount = Math.max(1, undatedNodes.length);

    this.nodes = sortedNodes.map((nd, sortedIdx) => {
      const { radius, isHub } = computeRadius(nd);
      const depth = depthById.get(nd.id) ?? (nd.id === model.rootId ? 0 : 1);
      const rankInComm = commCounters.get(nd.communityId) ?? 0;
      commCounters.set(nd.communityId, rankInComm + 1);

      let ix = 0;
      let iy = 0;
      let iz = 0;

      if (model.mode === 'markdown_document' && model.rootId) {
        if (nd.id === model.rootId) {
          ix = 0;
          iy = 0;
          iz = 0;
        } else {
          const phi = Math.acos(1 - 2 * ((rankInComm + 0.5) / Math.max(2, n)));
          const theta = rankInComm * goldenAngle + (rng() - 0.5) * 0.18;
          const shellR = depth * 64 + Math.sqrt(rankInComm + 1) * 14;
          ix = Math.sin(phi) * Math.cos(theta) * shellR;
          iy = Math.cos(phi) * shellR * 0.78;
          iz = Math.sin(phi) * Math.sin(theta) * shellR;
        }
      } else if (nd.isOrphan) {
        // Calm outer spherical shell for degree === 0 orphans — never pruned
        const oy = 1 - ((orphanIdx + 0.5) / totalOrphans) * 2;
        const orHoriz = Math.sqrt(Math.max(0, 1 - oy * oy));
        const oTheta = orphanIdx * goldenAngle + (rng() - 0.5) * 0.15;
        orphanIdx++;
        const haloR = Math.max(175, this.galaxyRadius * 1.18) + (rng() - 0.5) * 18;
        ix = Math.cos(oTheta) * orHoriz * haloR;
        iy = oy * haloR * 0.84;
        iz = Math.sin(oTheta) * orHoriz * haloR;
      } else {
        const center = commCenters.get(nd.communityId) ?? { x: 0, y: 0, z: 0 };
        const ly = 1 - 2 * (((rankInComm * 0.6180339887) % 1) * 0.9 + 0.05);
        const lHoriz = Math.sqrt(Math.max(0, 1 - ly * ly));
        const lTheta = rankInComm * goldenAngle + (rng() - 0.5) * 0.28;
        const spread = Math.cbrt(rankInComm + 1) * (this.isLarge ? 26 : 38);
        ix = center.x + Math.cos(lTheta) * lHoriz * spread;
        iy = center.y + ly * spread * 0.85;
        iz = center.z + Math.sin(lTheta) * lHoriz * spread;
      }

      const eraYear = yearById.get(nd.id) ?? null;
      const halfSpan = Math.max(220, this.galaxyRadius * 1.35);
      let temporalX = 0;
      if (eraYear !== null) {
        const frac = validYears.length > 1 ? (eraYear - minYear) / yearSpan : 0.5;
        temporalX = (frac - 0.5) * 2 * halfSpan;
      } else {
        const uIdx = undatedIndexById.get(nd.id) ?? 0;
        const frac = undatedCount > 1 ? uIdx / (undatedCount - 1) : 0.5;
        temporalX = (frac - 0.5) * 2 * (halfSpan * 0.88);
      }

      return {
        id: nd.id,
        x: sanitizeMetric(ix, 0),
        y: sanitizeMetric(iy, 0),
        z: sanitizeMetric(iz, 0),
        vx: 0,
        vy: 0,
        vz: 0,
        fx: null,
        fy: null,
        fz: null,
        radius,
        mass: 1 + Math.sqrt(Math.max(0, nd.degree)) * 0.85,
        isHub,
        isOrphan: nd.isOrphan,
        degree: nd.degree,
        betweenness: nd.betweenness,
        communityId: nd.communityId,
        depth,
        pinned: false,
        nodeType: nd.nodeType,
        radialShell: getRadialShellIndex(nd.nodeType),
        dialecticalTier: getDialecticalTierIndex(nd.nodeType),
        eraYear,
        temporalX: sanitizeMetric(temporalX, 0),
        bandOffset: ((sortedIdx % 7) - 3) * 14,
      };
    });

    this.nodeById = new Map();
    const indexById = new Map<string, number>();
    this.nodes.forEach((nd, i) => {
      this.nodeById.set(nd.id, nd);
      indexById.set(nd.id, i);
    });

    this.linkMetaById = computeParallelEdgeOffsets(model.edges);

    this.links = [];
    for (const e of model.edges) {
      const sIdx = indexById.get(e.source);
      const tIdx = indexById.get(e.target);
      if (sIdx === undefined || tIdx === undefined || sIdx === tIdx) continue;
      const meta = this.linkMetaById.get(e.id) ?? {
        parallelIndex: 0,
        parallelCount: 1,
        parallelOffset: 18,
        phaseOffset: 0.25,
      };
      const conf = sanitizeMetric(e.confidence, 0.75, 0.1, 1);
      const restLength =
        e.origin === 'explicit'
          ? (this.isLarge ? 56 : 64 + (1 - conf) * 22)
          : (this.isLarge ? 105 : 128 + (1 - conf) * 32);
      const stiffness =
        e.origin === 'explicit'
          ? Math.min(0.78, 0.45 + conf * 0.32)
          : Math.min(0.22, 0.11 + conf * 0.11);

      this.links.push({
        id: e.id,
        sourceId: e.source,
        targetId: e.target,
        sourceIndex: sIdx,
        targetIndex: tIdx,
        kind: e.kind,
        origin: e.origin,
        confidence: conf,
        ...meta,
        restLength,
        stiffness,
      });
    }

    // Warm-start: reducedMotion settles synchronously to crisp equilibrium;
    // live mode runs an initial warm burst so first frame is already spatial & legible
    if (options.reducedMotion) {
      this.settleSynchronously(n > 400 ? 48 : 160);
    } else if (n > 0) {
      const warmTicks = n <= 120 ? 44 : n <= 450 ? 22 : 8;
      for (let i = 0; i < warmTicks; i++) {
        this.stepInternal();
      }
      this.clampNonFinite();
    }
  }

  private stepInternal(): void {
    const nodes = this.nodes;
    const n = nodes.length;
    if (n === 0) return;

    const a = this.alpha;
    const chargeStrength = this.isMassive ? 950 : this.isLarge ? 1850 : 3200;
    const maxDistSq = this.isMassive ? 240 * 240 : this.isLarge ? 420 * 420 : 1200 * 1200;

    // 1. 3D Electrostatic Repulsion (Exact pairwise for <= 350 nodes, Barnes-Hut Octree above)
    if (n <= 350) {
      for (let i = 0; i < n; i++) {
        const ni = nodes[i];
        for (let j = i + 1; j < n; j++) {
          const nj = nodes[j];
          let dx = ni.x - nj.x;
          let dy = ni.y - nj.y;
          let dz = ni.z - nj.z;
          let distSq = dx * dx + dy * dy + dz * dz;
          if (distSq > maxDistSq) continue;
          if (distSq < 1e-4) {
            dx = 0.35;
            dy = -0.25;
            dz = 0.18;
            distSq = dx * dx + dy * dy + dz * dz;
          }
          const dist = Math.sqrt(distSq);
          const softened = distSq + 240;
          const base = (chargeStrength * a) / (softened * dist);
          const fi = base * nj.mass;
          const fj = base * ni.mass;
          ni.vx += dx * fi;
          ni.vy += dy * fi;
          ni.vz += dz * fi;
          nj.vx -= dx * fj;
          nj.vy -= dy * fj;
          nj.vz -= dz * fj;
        }
      }
    } else {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (let i = 0; i < n; i++) {
        const nd = nodes[i];
        if (nd.x < minX) minX = nd.x;
        if (nd.x > maxX) maxX = nd.x;
        if (nd.y < minY) minY = nd.y;
        if (nd.y > maxY) maxY = nd.y;
        if (nd.z < minZ) minZ = nd.z;
        if (nd.z > maxZ) maxZ = nd.z;
      }
      const cx = (minX + maxX) * 0.5;
      const cy = (minY + maxY) * 0.5;
      const cz = (minZ + maxZ) * 0.5;
      const halfSize = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 20) * 0.52;
      const root = new OctreeNode3D(cx, cy, cz, halfSize);
      for (let i = 0; i < n; i++) {
        root.insert(nodes[i], 0);
      }
      const theta = this.isMassive ? 1.15 : 0.85;
      for (let i = 0; i < n; i++) {
        root.accumulateForce(nodes[i], theta, chargeStrength, maxDistSq, a);
      }
    }

    // 2. 3D Epistemic Hooke Springs (explicit tighter, latent softer)
    const links = this.links;
    for (let i = 0; i < links.length; i++) {
      const l = links[i];
      const s = nodes[l.sourceIndex];
      const t = nodes[l.targetIndex];
      const dx = t.x - s.x;
      const dy = t.y - s.y;
      const dz = t.z - s.z;
      const dist = Math.hypot(dx, dy, dz) || 1;
      const stretch = (dist - l.restLength) / dist;
      const k = l.stiffness * a * 0.58;
      const fx = dx * stretch * k;
      const fy = dy * stretch * k;
      const fz = dz * stretch * k;
      const totalM = s.mass + t.mass;
      const ws = t.mass / totalM;
      const wt = s.mass / totalM;
      s.vx += fx * ws;
      s.vy += fy * ws;
      s.vz += fz * ws;
      t.vx -= fx * wt;
      t.vy -= fy * wt;
      t.vz -= fz * wt;
    }

    // 3. Topology-Specific Continuous Target Forces (never teleports nodes; preserves all orphans)
    const preset = this.layoutPreset;
    if (preset === 'force') {
      const commSums = new Map<number, { sx: number; sy: number; sz: number; count: number }>();
      for (let i = 0; i < n; i++) {
        const nd = nodes[i];
        if (nd.isOrphan) continue;
        const acc = commSums.get(nd.communityId);
        if (acc) {
          acc.sx += nd.x;
          acc.sy += nd.y;
          acc.sz += nd.z;
          acc.count += 1;
        } else {
          commSums.set(nd.communityId, { sx: nd.x, sy: nd.y, sz: nd.z, count: 1 });
        }
      }

      const wellK = (this.isLarge ? 0.025 : 0.048) * this.resolution * a;
      const centerK = 0.025 * a;
      const orphanTargetR = Math.max(175, this.galaxyRadius * 1.18);
      const orphanPull = 0.075 * a;

      for (let i = 0; i < n; i++) {
        const nd = nodes[i];
        if (nd.fx !== null || nd.fy !== null || nd.fz !== null) continue;
        if (nd.isOrphan) {
          const r = Math.hypot(nd.x, nd.y, nd.z) || 1;
          const dr = orphanTargetR - r;
          nd.vx += (nd.x / r) * dr * orphanPull;
          nd.vy += (nd.y / r) * dr * orphanPull;
          nd.vz += (nd.z / r) * dr * orphanPull;
        } else {
          const acc = commSums.get(nd.communityId);
          if (acc && acc.count > 1) {
            nd.vx += (acc.sx / acc.count - nd.x) * wellK;
            nd.vy += (acc.sy / acc.count - nd.y) * wellK;
            nd.vz += (acc.sz / acc.count - nd.z) * wellK;
          }
          nd.vx += -nd.x * centerK;
          nd.vy += -nd.y * centerK;
          nd.vz += -nd.z * centerK;
        }
      }
    } else if (preset === 'radial') {
      // Radial Synthesis Rings: Synthesis/Paradox at core, Concepts inner, Thinkers middle, Texts outer
      const shellRadii = [
        24,
        Math.max(85, this.galaxyRadius * 0.56),
        Math.max(145, this.galaxyRadius * 0.96),
        Math.max(205, this.galaxyRadius * 1.32),
      ];
      const pullK = 0.16 * a;
      const zFlatten = 0.04 * a;

      for (let i = 0; i < n; i++) {
        const nd = nodes[i];
        if (nd.fx !== null || nd.fy !== null || nd.fz !== null) continue;
        const targetR = nd.isOrphan
          ? Math.max(230, this.galaxyRadius * 1.46)
          : shellRadii[nd.radialShell];
        const r = Math.hypot(nd.x, nd.y, nd.z) || 1;
        if (targetR <= 30 && nd.radialShell === 0) {
          nd.vx += -nd.x * pullK * 1.15;
          nd.vy += -nd.y * pullK * 1.15;
          nd.vz += -nd.z * pullK * 1.15;
        } else {
          const dr = targetR - r;
          nd.vx += (nd.x / r) * dr * pullK;
          nd.vy += (nd.y / r) * dr * pullK;
          nd.vz += (nd.z / r) * dr * pullK - nd.z * zFlatten;
        }
      }
    } else if (preset === 'dialectical') {
      // Dialectical Hierarchy: Texts/Sources bottom -> Thinkers -> Concepts -> Paradoxes/Arguments -> Synthesis zenith (+Y)
      const tierStep = Math.max(68, this.galaxyRadius * 0.42);
      const yPull = 0.22 * a;
      const xzCenter = 0.032 * a;
      const orphanX = Math.max(195, this.galaxyRadius * 1.24);

      for (let i = 0; i < n; i++) {
        const nd = nodes[i];
        if (nd.fx !== null || nd.fy !== null || nd.fz !== null) continue;
        const targetY = (nd.dialecticalTier - 2) * tierStep;
        nd.vy += (targetY - nd.y) * yPull;
        if (nd.isOrphan) {
          const rXZ = Math.hypot(nd.x, nd.z) || 1;
          const dr = orphanX - rXZ;
          nd.vx += (nd.x / rXZ) * dr * 0.08 * a;
          nd.vz += (nd.z / rXZ) * dr * 0.08 * a;
        } else {
          nd.vx += -nd.x * xzCenter;
          nd.vz += -nd.z * xzCenter;
        }
      }
    } else if (preset === 'temporal') {
      // Temporal Lineage: Historical year ordered along X-axis; undated timeless concepts on parallel upper reference band
      const xPull = 0.22 * a;
      const yPull = 0.16 * a;
      const zPull = 0.12 * a;
      const bandGap = Math.max(92, this.galaxyRadius * 0.54);

      for (let i = 0; i < n; i++) {
        const nd = nodes[i];
        if (nd.fx !== null || nd.fy !== null || nd.fz !== null) continue;
        nd.vx += (nd.temporalX - nd.x) * xPull;
        const targetY = nd.eraYear !== null ? -bandGap * 0.45 + nd.bandOffset : bandGap * 0.92;
        const targetZ = nd.eraYear !== null ? nd.bandOffset * 1.4 : -bandGap * 0.35 + nd.bandOffset;
        nd.vy += (targetY - nd.y) * yPull;
        nd.vz += (targetZ - nd.z) * zPull;
      }
    }

    // 4. Velocity-Verlet / Symplectic Integration + Velocity Damping
    const damp = 1 - this.velocityDecay;
    for (let i = 0; i < n; i++) {
      const nd = nodes[i];
      if (nd.fx !== null && nd.fy !== null && nd.fz !== null) {
        nd.x = nd.fx;
        nd.y = nd.fy;
        nd.z = nd.fz;
        nd.vx = 0;
        nd.vy = 0;
        nd.vz = 0;
      } else {
        nd.vx *= damp;
        nd.vy *= damp;
        nd.vz *= damp;
        nd.x += nd.vx;
        nd.y += nd.vy;
        nd.z += nd.vz;
      }
    }

    // 5. 3D Spherical Collision Restitution (strict clearance across x, y, z)
    if (n <= 420) {
      for (let i = 0; i < n; i++) {
        const ni = nodes[i];
        const iFixed = ni.fx !== null;
        for (let j = i + 1; j < n; j++) {
          const nj = nodes[j];
          const jFixed = nj.fx !== null;
          if (iFixed && jFixed) continue;
          const minSep = (ni.radius + nj.radius) * 2.1 + 8;
          let dx = ni.x - nj.x;
          let dy = ni.y - nj.y;
          let dz = ni.z - nj.z;
          const distSq = dx * dx + dy * dy + dz * dz;
          if (distSq >= minSep * minSep) continue;
          const dist = Math.sqrt(distSq) || 0.01;
          if (dist < 0.02) {
            dx = 0.6;
            dy = -0.4;
            dz = 0.5;
          }
          const overlap = (minSep - dist) * 0.42;
          const nx = dx / dist;
          const ny = dy / dist;
          const nz = dz / dist;
          if (iFixed) {
            nj.x -= nx * overlap * 2;
            nj.y -= ny * overlap * 2;
            nj.z -= nz * overlap * 2;
          } else if (jFixed) {
            ni.x += nx * overlap * 2;
            ni.y += ny * overlap * 2;
            ni.z += nz * overlap * 2;
          } else {
            ni.x += nx * overlap;
            ni.y += ny * overlap;
            ni.z += nz * overlap;
            nj.x -= nx * overlap;
            nj.y -= ny * overlap;
            nj.z -= nz * overlap;
          }
        }
      }
    } else {
      // Spatial hash grid for O(N) 3D spherical collision restitution at massive scale
      const cellSize = 44;
      const grid = new Map<string, number[]>();
      for (let i = 0; i < n; i++) {
        const nd = nodes[i];
        const gx = Math.floor(nd.x / cellSize);
        const gy = Math.floor(nd.y / cellSize);
        const gz = Math.floor(nd.z / cellSize);
        const key = `${gx},${gy},${gz}`;
        const bucket = grid.get(key);
        if (bucket) bucket.push(i);
        else grid.set(key, [i]);
      }
      for (const bucket of grid.values()) {
        for (let aIdx = 0; aIdx < bucket.length; aIdx++) {
          const ni = nodes[bucket[aIdx]];
          for (let bIdx = aIdx + 1; bIdx < bucket.length; bIdx++) {
            const nj = nodes[bucket[bIdx]];
            const minSep = (ni.radius + nj.radius) * 1.65 + 5;
            const dx = ni.x - nj.x;
            const dy = ni.y - nj.y;
            const dz = ni.z - nj.z;
            const distSq = dx * dx + dy * dy + dz * dz;
            if (distSq >= minSep * minSep) continue;
            const dist = Math.sqrt(distSq) || 0.01;
            const overlap = (minSep - dist) * 0.4;
            const nx = dx / dist;
            const ny = dy / dist;
            const nz = dz / dist;
            if (ni.fx === null) {
              ni.x += nx * overlap;
              ni.y += ny * overlap;
              ni.z += nz * overlap;
            }
            if (nj.fx === null) {
              nj.x -= nx * overlap;
              nj.y -= ny * overlap;
              nj.z -= nz * overlap;
            }
          }
        }
      }
    }

    // 6. Monotonic Alpha Cooling toward alphaTarget
    this.alpha += (this.alphaTarget - this.alpha) * this.alphaDecay;
    if (this.alphaTarget === 0 && this.alpha < this.alphaMin) {
      this.alpha = 0;
    }
    this.tickCount++;
  }

  private clampNonFinite(): void {
    const limit = Math.max(1800, this.galaxyRadius * 5.2);
    for (let i = 0; i < this.nodes.length; i++) {
      const nd = this.nodes[i];
      if (!Number.isFinite(nd.x)) nd.x = 0;
      if (!Number.isFinite(nd.y)) nd.y = 0;
      if (!Number.isFinite(nd.z)) nd.z = 0;
      if (!Number.isFinite(nd.vx)) nd.vx = 0;
      if (!Number.isFinite(nd.vy)) nd.vy = 0;
      if (!Number.isFinite(nd.vz)) nd.vz = 0;
      if (nd.x < -limit) nd.x = -limit;
      else if (nd.x > limit) nd.x = limit;
      if (nd.y < -limit) nd.y = -limit;
      else if (nd.y > limit) nd.y = limit;
      if (nd.z < -limit) nd.z = -limit;
      else if (nd.z > limit) nd.z = limit;
    }
  }

  public setResolution(res: number): void {
    const next = sanitizeMetric(res, 1.0, 0.4, 2.0);
    if (Math.abs(next - this.resolution) > 0.01) {
      this.resolution = next;
      if (!this.paused) {
        this.alpha = Math.max(this.alpha, 0.35);
      }
    }
  }

  public getLayoutPreset(): GraphLayoutPreset {
    return this.layoutPreset;
  }

  public setLayoutPreset(preset: GraphLayoutPreset): void {
    if (this.layoutPreset === preset) return;
    this.layoutPreset = preset;
    if (!this.paused) {
      this.alpha = Math.max(this.alpha, 0.68);
    }
  }

  public isPaused(): boolean {
    return this.paused;
  }

  public pause(): void {
    this.paused = true;
  }

  public play(): void {
    this.paused = false;
    if (this.alpha <= this.alphaMin) {
      this.alpha = 0.32;
    }
  }

  public togglePlayPause(): boolean {
    if (this.paused) this.play();
    else this.pause();
    return this.paused;
  }

  public reheat(alpha = 0.65): void {
    this.paused = false;
    this.alpha = sanitizeMetric(alpha, 0.65, 0.05, 1.0);
  }

  public settleSynchronously(ticks = 160): PhysicsTelemetry {
    const count = Math.max(1, Math.min(300, Math.round(ticks)));
    this.alphaTarget = 0;
    for (let i = 0; i < count; i++) {
      if (this.alpha <= this.alphaMin) break;
      this.stepInternal();
    }
    this.clampNonFinite();
    this.alpha = 0;
    return this.getTelemetry();
  }

  public tick(steps = 1, measuredFps?: number): PhysicsTelemetry {
    if (measuredFps !== undefined && Number.isFinite(measuredFps)) {
      this.lastFps = Math.round(measuredFps);
    }
    if (!this.paused && (this.alpha > this.alphaMin || this.alphaTarget > 0)) {
      for (let i = 0; i < steps; i++) {
        this.stepInternal();
      }
      this.clampNonFinite();
    }
    return this.getTelemetry();
  }

  public startDrag(nodeId: string, wx: number, wy: number, wz: number): void {
    const nd = this.nodeById.get(nodeId);
    if (!nd) return;
    nd.fx = sanitizeMetric(wx, nd.x);
    nd.fy = sanitizeMetric(wy, nd.y);
    nd.fz = sanitizeMetric(wz, nd.z);
    nd.x = nd.fx;
    nd.y = nd.fy;
    nd.z = nd.fz;
    nd.vx = 0;
    nd.vy = 0;
    nd.vz = 0;
    if (!this.paused) {
      this.alphaTarget = 0.28;
      if (this.alpha < 0.28) this.alpha = 0.34;
    }
  }

  public moveDrag(nodeId: string, wx: number, wy: number, wz: number): void {
    const nd = this.nodeById.get(nodeId);
    if (!nd) return;
    nd.fx = sanitizeMetric(wx, nd.x);
    nd.fy = sanitizeMetric(wy, nd.y);
    nd.fz = sanitizeMetric(wz, nd.z);
    nd.x = nd.fx;
    nd.y = nd.fy;
    nd.z = nd.fz;
    nd.vx = 0;
    nd.vy = 0;
    nd.vz = 0;
  }

  public endDrag(nodeId: string, keepPinned: boolean): void {
    const nd = this.nodeById.get(nodeId);
    this.alphaTarget = 0;
    if (!nd) return;
    if (keepPinned) {
      nd.pinned = true;
      nd.fx = nd.x;
      nd.fy = nd.y;
      nd.fz = nd.z;
    } else {
      nd.pinned = false;
      nd.fx = null;
      nd.fy = null;
      nd.fz = null;
    }
  }

  public pinNode(nodeId: string, x?: number, y?: number, z?: number): void {
    const nd = this.nodeById.get(nodeId);
    if (!nd) return;
    nd.pinned = true;
    nd.fx = sanitizeMetric(x, nd.x);
    nd.fy = sanitizeMetric(y, nd.y);
    nd.fz = sanitizeMetric(z, nd.z);
    nd.x = nd.fx;
    nd.y = nd.fy;
    nd.z = nd.fz;
  }

  public releaseNode(nodeId: string): void {
    const nd = this.nodeById.get(nodeId);
    if (!nd) return;
    nd.pinned = false;
    nd.fx = null;
    nd.fy = null;
    nd.fz = null;
    if (!this.paused) {
      this.alpha = Math.max(this.alpha, 0.22);
    }
  }

  public togglePin(nodeId: string): boolean {
    const nd = this.nodeById.get(nodeId);
    if (!nd) return false;
    if (nd.pinned) {
      this.releaseNode(nodeId);
      return false;
    }
    this.pinNode(nodeId);
    return true;
  }

  public unpinAll(): void {
    for (const nd of this.nodes) {
      nd.pinned = false;
      nd.fx = null;
      nd.fy = null;
      nd.fz = null;
    }
    if (!this.paused) {
      this.alpha = Math.max(this.alpha, 0.35);
    }
  }

  public getBoundingSphere(visibleIds?: ReadonlySet<string>): BoundingSphere3D {
    let sx = 0;
    let sy = 0;
    let sz = 0;
    let count = 0;
    for (const nd of this.nodes) {
      if (visibleIds && !visibleIds.has(nd.id)) continue;
      sx += nd.x;
      sy += nd.y;
      sz += nd.z;
      count++;
    }
    if (count === 0) {
      return { cx: 0, cy: 0, cz: 0, radius: 180 };
    }
    const cx = sx / count;
    const cy = sy / count;
    const cz = sz / count;
    let maxR = 45;
    for (const nd of this.nodes) {
      if (visibleIds && !visibleIds.has(nd.id)) continue;
      const r = Math.hypot(nd.x - cx, nd.y - cy, nd.z - cz) + nd.radius;
      if (r > maxR) maxR = r;
    }
    return { cx, cy, cz, radius: maxR };
  }

  public getStatus(): PhysicsStatus {
    if (this.paused) return 'PAUSED';
    return this.alpha > this.alphaMin || this.alphaTarget > 0 ? 'SIMULATING' : 'EQUILIBRIUM';
  }

  public getAlpha(): number {
    return Number(this.alpha.toFixed(4));
  }

  public getTelemetry(): PhysicsTelemetry {
    let pinnedCount = 0;
    for (const nd of this.nodes) {
      if (nd.pinned) pinnedCount++;
    }
    return {
      status: this.getStatus(),
      alpha: this.getAlpha(),
      fps: this.lastFps,
      nodeCount: this.nodes.length,
      edgeCount: this.links.length,
      tickCount: this.tickCount,
      pinnedCount,
    };
  }

  /**
   * Projects live 3D coordinates onto the XY plane for SVG/JSON exports and
   * keyboard spatial navigation without mutating CanonicalCorpusModel.
   */
  public toLayoutSnapshot(): DeterministicLayoutState {
    const t0 = performance.now();
    const positions = new Map<string, LayoutNodePosition>();
    const list: LayoutNodePosition[] = [];
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (const nd of this.nodes) {
      const p: LayoutNodePosition = {
        id: nd.id,
        x: Number(nd.x.toFixed(2)),
        y: Number(nd.y.toFixed(2)),
        radius: nd.radius,
        isHub: nd.isHub,
      };
      positions.set(nd.id, p);
      list.push(p);
      if (p.x - nd.radius < minX) minX = p.x - nd.radius;
      if (p.x + nd.radius > maxX) maxX = p.x + nd.radius;
      if (p.y - nd.radius < minY) minY = p.y - nd.radius;
      if (p.y + nd.radius > maxY) maxY = p.y + nd.radius;
    }

    const tq0 = performance.now();
    const quadtree = d3
      .quadtree<LayoutNodePosition>()
      .x((d) => d.x)
      .y((d) => d.y)
      .addAll(list);

    return {
      seed: this.seed,
      positions,
      bounds: Number.isFinite(minX)
        ? { minX, maxX, minY, maxY }
        : { minX: -200, maxX: 200, minY: -150, maxY: 150 },
      quadtree,
      computeMs: Number((performance.now() - t0).toFixed(3)),
      quadtreeMs: Number((performance.now() - tq0).toFixed(3)),
    };
  }
}
