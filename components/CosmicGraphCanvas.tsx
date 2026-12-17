'use client';

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import * as d3 from 'd3';
import type { GraphLensFilter, HighlightStyle } from '@/lib/companion/types';
import {
  CANONICAL_LAYOUT_SEED,
  resolveEdgeKindSpec,
  resolveNodeVisualSpec,
  type CanonicalCorpusModel,
  type CanonicalEdge,
  type DeterministicLayoutState,
  type NodeVisualSpec,
} from '@/lib/graph/model';
import {
  CameraSpringController,
  CosmicPhysicsEngine,
  computeTrimmedBezierGeometry,
  evaluateQuadraticBezier,
  solveScreenSpaceLabels,
  type LabelCandidateInput,
  type LabelDisplayMode,
  type PhysicsNodeState,
  type PhysicsTelemetry,
} from '@/lib/graph/physics-engine';
import { sanitizeMetric } from '@/lib/graph/sanitize';
import {
  getNodeHeatScore,
  interpolateHeatColor,
  type DialecticalPathResult,
  type EgoNeighborhoodResult,
  type GraphLayoutPreset,
  type HeatMapMetric,
  type WorkbenchNodeMetrics,
} from '@/lib/graph/analytics-workbench';

export interface CosmicGraphHandle {
  focusNode: (nodeId: string, scale?: number) => void;
  fitMap: () => void;
  reCenter: () => void;
  fitSelection: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
  resetView: () => void;
  getZoom: () => number;
  togglePhysics: () => boolean;
  reheatPhysics: () => void;
  togglePinNode: (nodeId: string) => boolean;
  unpinAll: () => void;
  getLayoutSnapshot: () => DeterministicLayoutState;
  getNodeScreenPoint: (nodeId: string) => { x: number; y: number } | null;
  exportPng: (background: 'cosmic' | 'transparent') => string | null;
}

interface CosmicGraphCanvasProps {
  model: CanonicalCorpusModel;
  initialHints?: Record<string, { x: number; y: number }>;
  resolution: number;
  labelMode: LabelDisplayMode;
  visibleNodeIds: ReadonlySet<string>;
  tempRevealedNodeIds: ReadonlySet<string>;
  collapsedDescendantCounts: ReadonlyMap<string, number>;
  visibleEdgeKinds: ReadonlySet<string>;
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  focusedNodeId: string | null;
  focusNodeIds: ReadonlySet<string> | null;
  focusEdgeIds: ReadonlySet<string> | null;
  searchMatchIds: ReadonlySet<string>;
  activeSearchMatchId: string | null;
  highlightedNodeIds: ReadonlySet<string>;
  highlightedEdgeIds: ReadonlySet<string>;
  highlightStyle: HighlightStyle;
  activeLens: GraphLensFilter | null;
  reducedMotion: boolean;
  layoutPreset?: GraphLayoutPreset;
  heatMapMetric?: HeatMapMetric;
  workbenchMetrics?: ReadonlyMap<string, WorkbenchNodeMetrics>;
  selectedNodeIds?: ReadonlySet<string>;
  pathfindingMode?: boolean;
  pathSourceId?: string | null;
  pathTargetId?: string | null;
  dialecticalPath?: DialecticalPathResult | null;
  egoNeighborhood?: EgoNeighborhoodResult | null;
  onSelectNode: (nodeId: string, opts?: { shiftKey?: boolean }) => void;
  onSelectEdge: (edge: CanonicalEdge) => void;
  onDoubleClickNode: (nodeId: string) => void;
  onZoomChange?: (zoom: number) => void;
  onTelemetryChange?: (telemetry: PhysicsTelemetry) => void;
}

interface StarPoint {
  x: number;
  y: number;
  r: number;
  alpha: number;
  layer: number;
  tint: string;
}

interface HoverCardState {
  title: string;
  subtitle: string;
  badge: string;
  detail: string;
  isLatent: boolean;
  accentHex: string;
  x: number;
  y: number;
}

interface CachedSprite {
  canvas: HTMLCanvasElement;
  cssSize: number;
}

function getCompanionHighlightHex(style: HighlightStyle): string {
  switch (style) {
    case 'lineage':
      return '#00F3FF';
    case 'dialectical_tension':
      return '#FFA020';
    case 'apophatic_bridge':
      return '#FF2060';
    case 'synthesis':
    default:
      return '#00FF88';
  }
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return `rgba(0, 243, 255, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Supersampled Offscreen Orb Sprite Atlas:
 * Renders multi-layered physical luminous orbs at `spriteScale >= 2.5` resolution
 * (atmospheric nebula halo + saturated mid-corona plasma rim + incandescent specular core +
 * Fresnel rim + 4-point hub diffraction flare + dashed orbital ring).
 */
function buildSupersampledOrbSprite(
  spec: NodeVisualSpec,
  radius: number,
  isHub: boolean,
  reducedMotion: boolean,
  spriteScale: number,
): CachedSprite {
  const haloScale = isHub ? 3.5 : 2.65;
  const halfCss = Math.ceil(radius * haloScale) + 8;
  const cssSize = halfCss * 2;
  const pxSize = Math.max(4, Math.round(cssSize * spriteScale));

  const off = document.createElement('canvas');
  off.width = pxSize;
  off.height = pxSize;
  const ctx = off.getContext('2d');
  if (!ctx) return { canvas: off, cssSize };

  ctx.setTransform(spriteScale, 0, 0, spriteScale, 0, 0);
  const cx = halfCss;
  const cy = halfCss;

  // 1. Wide atmospheric nebula halo (multi-stop physical radial light falloff)
  if (!reducedMotion) {
    const outerR = radius * haloScale;
    const outerGrad = ctx.createRadialGradient(cx, cy, radius * 0.2, cx, cy, outerR);
    outerGrad.addColorStop(0, hexToRgba(spec.bloomHex, isHub ? 0.54 : 0.42));
    outerGrad.addColorStop(0.32, hexToRgba(spec.bloomHex, isHub ? 0.24 : 0.16));
    outerGrad.addColorStop(0.66, hexToRgba(spec.bloomHex, 0.055));
    outerGrad.addColorStop(1, 'rgba(3, 3, 5, 0)');
    ctx.fillStyle = outerGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
    ctx.fill();
  }

  // 2. High-centrality Hub 4-point optical diffraction flare + fine orbital halo
  if (isHub && !reducedMotion) {
    const flareLen = radius * 2.9;
    const drawRay = (dx: number, dy: number, width: number, alpha: number) => {
      const g = ctx.createLinearGradient(cx - dx, cy - dy, cx + dx, cy + dy);
      g.addColorStop(0, 'rgba(244, 254, 255, 0)');
      g.addColorStop(0.45, hexToRgba(spec.bloomHex, alpha * 0.65));
      g.addColorStop(0.5, `rgba(244, 254, 255, ${alpha})`);
      g.addColorStop(0.55, hexToRgba(spec.bloomHex, alpha * 0.65));
      g.addColorStop(1, 'rgba(244, 254, 255, 0)');
      ctx.strokeStyle = g;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(cx - dx, cy - dy);
      ctx.lineTo(cx + dx, cy + dy);
      ctx.stroke();
    };
    drawRay(flareLen, 0, 1.35, 0.68);
    drawRay(0, flareLen, 1.35, 0.68);
    drawRay(flareLen * 0.45, flareLen * 0.45, 0.7, 0.28);
    drawRay(flareLen * 0.45, -flareLen * 0.45, 0.7, 0.28);

    // Subtle dashed orbital ring around major hubs
    ctx.save();
    ctx.strokeStyle = hexToRgba(spec.bloomHex, 0.36);
    ctx.lineWidth = 0.85;
    ctx.setLineDash([2.5, 4]);
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 1.48, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // 3. Saturated mid-corona plasma body + incandescent specular gradient
  const bodyGrad = ctx.createRadialGradient(
    cx - radius * 0.24,
    cy - radius * 0.24,
    radius * 0.08,
    cx,
    cy,
    radius,
  );
  bodyGrad.addColorStop(0, '#FFFFFF');
  bodyGrad.addColorStop(0.26, '#F4FEFF');
  bodyGrad.addColorStop(0.52, spec.coreHex);
  bodyGrad.addColorStop(0.84, spec.bloomHex);
  bodyGrad.addColorStop(1, hexToRgba(spec.bloomHex, 0.94));

  ctx.fillStyle = bodyGrad;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fill();

  // 4. Inner Fresnel rim highlight
  ctx.strokeStyle = 'rgba(244, 254, 255, 0.82)';
  ctx.lineWidth = isHub ? 1.25 : 0.85;
  ctx.beginPath();
  ctx.arc(cx, cy, radius - 0.35, 0, Math.PI * 2);
  ctx.stroke();

  // 5. Incandescent core pinpoint
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.arc(cx - radius * 0.18, cy - radius * 0.18, Math.max(1.4, radius * 0.26), 0, Math.PI * 2);
  ctx.fill();

  return { canvas: off, cssSize };
}

function distToQuadraticBezier(
  px: number,
  py: number,
  x0: number,
  y0: number,
  cx: number,
  cy: number,
  x1: number,
  y1: number,
): number {
  let minD = Infinity;
  const steps = 12;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const inv = 1 - t;
    const bx = inv * inv * x0 + 2 * inv * t * cx + t * t * x1;
    const by = inv * inv * y0 + 2 * inv * t * cy + t * t * y1;
    const d = Math.hypot(px - bx, py - by);
    if (d < minD) minD = d;
  }
  return minD;
}

const CosmicGraphCanvas = forwardRef<CosmicGraphHandle, CosmicGraphCanvasProps>(
  function CosmicGraphCanvas(
    {
      model,
      initialHints,
      resolution,
      labelMode,
      visibleNodeIds,
      tempRevealedNodeIds,
      collapsedDescendantCounts,
      visibleEdgeKinds,
      selectedNodeId,
      selectedEdgeId,
      focusedNodeId,
      focusNodeIds,
      focusEdgeIds,
      searchMatchIds,
      activeSearchMatchId,
      highlightedNodeIds,
      highlightedEdgeIds,
      highlightStyle,
      activeLens,
      reducedMotion,
      layoutPreset = 'force',
      heatMapMetric = 'none',
      workbenchMetrics,
      selectedNodeIds,
      pathfindingMode = false,
      pathSourceId = null,
      pathTargetId = null,
      dialecticalPath = null,
      egoNeighborhood = null,
      onSelectNode,
      onSelectEdge,
      onDoubleClickNode,
      onZoomChange,
      onTelemetryChange,
    },
    ref,
  ) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

    const dimsRef = useRef<{ width: number; height: number; dpr: number }>({
      width: 960,
      height: 680,
      dpr: 2,
    });
    const cameraRef = useRef<CameraSpringController>(new CameraSpringController({ x: 480, y: 340, k: 1 }, 10.5));
    const engineRef = useRef<CosmicPhysicsEngine | null>(null);
    const spriteCacheRef = useRef<Map<string, CachedSprite>>(new Map());
    const hasFittedModelKeyRef = useRef<string>('');
    const placedLabelsCountRef = useRef<number>(0);

    // Interactive pointer refs (zero re-render overhead during pan/drag/hover)
    const draggingNodeIdRef = useRef<string | null>(null);
    const dragStartScreenRef = useRef<{ x: number; y: number } | null>(null);
    const didDragMoveRef = useRef<boolean>(false);
    const panningRef = useRef<{ startX: number; startY: number; camX: number; camY: number } | null>(null);
    const hoveredNodeIdRef = useRef<string | null>(null);
    const hoveredEdgeIdRef = useRef<string | null>(null);
    const lastClickRef = useRef<{ id: string; time: number } | null>(null);

    const [hoverCard, setHoverCard] = useState<HoverCardState | null>(null);
    const [statusAttr, setStatusAttr] = useState<string>('SIMULATING');
    const [placedCountAttr, setPlacedCountAttr] = useState<number>(0);

    // Keep latest props in refs so the single rAF loop never tears down on UI state changes
    const propsRef = useRef({
      model,
      labelMode,
      visibleNodeIds,
      tempRevealedNodeIds,
      collapsedDescendantCounts,
      visibleEdgeKinds,
      selectedNodeId,
      selectedEdgeId,
      focusedNodeId,
      focusNodeIds,
      focusEdgeIds,
      searchMatchIds,
      activeSearchMatchId,
      highlightedNodeIds,
      highlightedEdgeIds,
      highlightStyle,
      activeLens,
      reducedMotion,
      layoutPreset,
      heatMapMetric,
      workbenchMetrics,
      selectedNodeIds,
      pathfindingMode,
      pathSourceId,
      pathTargetId,
      dialecticalPath,
      egoNeighborhood,
      onSelectNode,
      onSelectEdge,
      onDoubleClickNode,
      onZoomChange,
      onTelemetryChange,
    });
    const needsRedrawRef = useRef(true);
    useEffect(() => {
      propsRef.current = {
        model,
        labelMode,
        visibleNodeIds,
        tempRevealedNodeIds,
        collapsedDescendantCounts,
        visibleEdgeKinds,
        selectedNodeId,
        selectedEdgeId,
        focusedNodeId,
        focusNodeIds,
        focusEdgeIds,
        searchMatchIds,
        activeSearchMatchId,
        highlightedNodeIds,
        highlightedEdgeIds,
        highlightStyle,
        activeLens,
        reducedMotion,
        layoutPreset,
        heatMapMetric,
        workbenchMetrics,
        selectedNodeIds,
        pathfindingMode,
        pathSourceId,
        pathTargetId,
        dialecticalPath,
        egoNeighborhood,
        onSelectNode,
        onSelectEdge,
        onDoubleClickNode,
        onZoomChange,
        onTelemetryChange,
      };
      needsRedrawRef.current = true;
    });

    // Deterministic 3-layer parallax cosmic starfield
    const stars = useMemo<StarPoint[]>(() => {
      const rng = d3.randomLcg(CANONICAL_LAYOUT_SEED + 0.271828);
      const tints = ['#B4E8FF', '#D8CCFF', '#E2F1FF', '#9AE6FF'];
      const list: StarPoint[] = [];
      for (let i = 0; i < 210; i++) {
        const layer = i % 3;
        list.push({
          x: rng(),
          y: rng(),
          r: layer === 0 ? 0.55 : layer === 1 ? 0.9 : 1.3,
          alpha: 0.1 + rng() * 0.34,
          layer,
          tint: tints[i % tints.length],
        });
      }
      return list;
    }, []);

    // Active Dialectical Companion Graph Lens matching sets
    const lensMatchingIds = useMemo(() => {
      if (!activeLens || model.mode !== 'knowledge_graph') return null;
      const matchedNodes = new Set<string>();
      const matchedEdges = new Set<string>();
      const kw = activeLens.keyword?.toLowerCase().trim() ?? '';
      const pillars = new Set((activeLens.pillarIds ?? []).map((p) => p.toLowerCase()));
      const rels = new Set((activeLens.relationTypes ?? []).map((r) => r.toUpperCase()));

      for (const e of model.edges) {
        if (rels.size > 0 && rels.has(e.relationLabel.toUpperCase())) {
          matchedEdges.add(e.id);
          matchedNodes.add(e.source);
          matchedNodes.add(e.target);
        }
      }

      for (const n of model.nodes) {
        const pid = `p_${n.communityId}`.toLowerCase();
        const hay = `${n.id} ${n.label} ${n.nodeType} ${n.gloss}`.toLowerCase();
        const pillarOk = pillars.size === 0 || pillars.has(pid) || pillars.has(n.id.toLowerCase());
        const kwOk = !kw || hay.includes(kw);
        if (rels.size === 0 && pillarOk && kwOk) {
          matchedNodes.add(n.id);
        } else if (rels.size > 0 && matchedNodes.has(n.id) && pillarOk && kwOk) {
          matchedNodes.add(n.id);
        }
      }

      if (rels.size === 0) {
        for (const e of model.edges) {
          if (matchedNodes.has(e.source) && matchedNodes.has(e.target)) {
            matchedEdges.add(e.id);
          }
        }
      }

      return { matchedNodes, matchedEdges };
    }, [activeLens, model]);

    const lensMatchingRef = useRef(lensMatchingIds);
    useEffect(() => {
      lensMatchingRef.current = lensMatchingIds;
    }, [lensMatchingIds]);

    // Initialize or rebuild CosmicPhysicsEngine when canonical model structure changes
    const modelStructureKey = `${model.mode}|${model.rootId ?? 'none'}|${model.stats.totalNodes}|${model.stats.totalEdges}`;
    const prevStructureKeyRef = useRef<string>('');

    const ensureEngine = useCallback((): CosmicPhysicsEngine => {
      if (!engineRef.current || prevStructureKeyRef.current !== modelStructureKey) {
        prevStructureKeyRef.current = modelStructureKey;
        engineRef.current = new CosmicPhysicsEngine(model, {
          seed: CANONICAL_LAYOUT_SEED,
          resolution,
          reducedMotion,
          layoutPreset: propsRef.current.layoutPreset,
          initialHints: model.mode === 'knowledge_graph' ? initialHints : undefined,
        });
      }
      return engineRef.current;
    }, [initialHints, model, modelStructureKey, reducedMotion, resolution]);

    // Rebuild engine when model structure changes
    useEffect(() => {
      const engine = ensureEngine();
      engine.setResolution(resolution);
      const t = engine.getTelemetry();
      onTelemetryChange?.(t);
    }, [ensureEngine, onTelemetryChange, resolution]);

    // Sync reducedMotion -> synchronously settle simulation when Reduced FX toggled on
    useEffect(() => {
      spriteCacheRef.current.clear();
      const engine = engineRef.current;
      if (!engine) return;
      if (reducedMotion) {
        const t = engine.settleSynchronously(180);
        onTelemetryChange?.(t);
      } else {
        engine.reheat(0.45);
      }
    }, [onTelemetryChange, reducedMotion]);

    // Sync resolution & layoutPreset live to 2D physics simulation
    useEffect(() => {
      engineRef.current?.setResolution(resolution);
    }, [resolution]);

    useEffect(() => {
      engineRef.current?.setLayoutPreset(layoutPreset);
      needsRedrawRef.current = true;
    }, [layoutPreset]);

    // Helper: fit a set of node IDs into viewport with HUD-safe margins
    const fitNodesToViewport = useCallback(
      (nodeIds: Iterable<string>, animate: boolean, maxScale = 1.25) => {
        const engine = engineRef.current;
        if (!engine) return;
        const { width, height } = dimsRef.current;
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        let count = 0;

        for (const id of nodeIds) {
          const p = engine.nodeById.get(id);
          if (!p) continue;
          count++;
          const padX = p.radius + 72;
          const padY = p.radius + 46;
          if (p.x - padX < minX) minX = p.x - padX;
          if (p.x + padX > maxX) maxX = p.x + padX;
          if (p.y - padY < minY) minY = p.y - padY;
          if (p.y + padY > maxY) maxY = p.y + padY;
        }

        if (count === 0 || !Number.isFinite(minX)) return;
        const boxW = Math.max(180, maxX - minX);
        const boxH = Math.max(150, maxY - minY);
        const hudTopPad = 68;
        const hudBottomPad = 58;
        const usableW = Math.max(220, width - 48);
        const usableH = Math.max(220, height - hudTopPad - hudBottomPad);
        const scale = Math.min(maxScale, Math.max(0.16, Math.min(usableW / boxW, usableH / boxH)));
        const cx = (minX + maxX) * 0.5;
        const cy = (minY + maxY) * 0.5;
        const centerY = hudTopPad + usableH * 0.5;
        const tx = width * 0.5 - cx * scale;
        const ty = centerY - cy * scale;

        cameraRef.current.setTarget({ x: tx, y: ty, k: scale }, !animate || propsRef.current.reducedMotion);
        propsRef.current.onZoomChange?.(scale);
      },
      [],
    );

    // Initial fit per distinct model identity (preserves camera on live Markdown edits!)
    useEffect(() => {
      const modelKey = `${model.mode}:${model.rootId ?? 'none'}`;
      if (hasFittedModelKeyRef.current !== modelKey && model.nodes.length > 0) {
        hasFittedModelKeyRef.current = modelKey;
        ensureEngine();
        fitNodesToViewport(
          model.nodes.map((n) => n.id),
          false,
          1.12,
        );
      }
    }, [ensureEngine, fitNodesToViewport, model]);

    const getOrbSprite = useCallback(
      (spec: NodeVisualSpec, radius: number, isHub: boolean, dpr: number): CachedSprite => {
        const spriteScale = Math.max(dpr, 2.5);
        const bucket = Math.max(4, Math.round(radius * 2) / 2);
        const key = `${spec.key}|${isHub ? 1 : 0}|${bucket}|${propsRef.current.reducedMotion ? 'r' : 'f'}|${spriteScale.toFixed(1)}`;
        let sprite = spriteCacheRef.current.get(key);
        if (!sprite) {
          sprite = buildSupersampledOrbSprite(
            spec,
            bucket,
            isHub,
            propsRef.current.reducedMotion,
            spriteScale,
          );
          spriteCacheRef.current.set(key, sprite);
        }
        return sprite;
      },
      [],
    );

    // Core Ultra-HD HiDPI Frame Renderer (world-space physics + screen-space DPR-snapped typography)
    const drawFrame = useCallback(
      (
        ctx: CanvasRenderingContext2D,
        width: number,
        height: number,
        dpr: number,
        cam: { x: number; y: number; k: number },
        nowMs: number,
        backgroundMode: 'cosmic' | 'transparent',
        forExport = false,
      ) => {
        const engine = engineRef.current;
        if (!engine) return;

        const {
          model: m,
          labelMode: lMode,
          visibleNodeIds: visNodes,
          tempRevealedNodeIds: tempRevealed,
          collapsedDescendantCounts: collapsedCounts,
          visibleEdgeKinds: visEdgeKinds,
          selectedNodeId: selNodeId,
          selectedEdgeId: selEdgeId,
          focusedNodeId: focNodeId,
          focusNodeIds: focNodes,
          focusEdgeIds: focEdges,
          searchMatchIds: searchMatches,
          activeSearchMatchId: activeMatchId,
          highlightedNodeIds: hlNodes,
          highlightedEdgeIds: hlEdges,
          highlightStyle: hlStyle,
          reducedMotion: redMotion,
          heatMapMetric: hMetric,
          workbenchMetrics: wbMetrics,
          selectedNodeIds: multiSel,
          pathSourceId: pSrcId,
          pathTargetId: pTgtId,
          dialecticalPath: dPath,
          egoNeighborhood: ego,
        } = propsRef.current;
        const lensIds = lensMatchingRef.current;
        const hasDialecticalPath = !forExport && Boolean(dPath && dPath.reachable);

        const snap = (v: number) => Math.round(v * dpr) / dpr;

        ctx.save();
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, width, height);

        // 1. Smoky Midnight-Gunmetal Radial Void Backdrop (#141B29 -> #0D121C -> #090C12)
        if (backgroundMode === 'cosmic') {
          const bgGrad = ctx.createRadialGradient(
            width * 0.5,
            height * 0.48,
            Math.min(width, height) * 0.04,
            width * 0.5,
            height * 0.5,
            Math.max(width, height) * 0.82,
          );
          bgGrad.addColorStop(0, '#141B29');
          bgGrad.addColorStop(0.52, '#0D121C');
          bgGrad.addColorStop(1, '#090C12');
          ctx.fillStyle = bgGrad;
          ctx.fillRect(0, 0, width, height);

          // 2. 3-Layer Subtle Parallax Cosmic Starfield
          if (!redMotion || forExport) {
            for (const st of stars) {
              const parallax = st.layer === 0 ? 0.035 : st.layer === 1 ? 0.08 : 0.14;
              const sx = ((st.x * width + cam.x * parallax) % width + width) % width;
              const sy = ((st.y * height + cam.y * parallax) % height + height) % height;
              ctx.globalAlpha = st.alpha;
              ctx.fillStyle = st.tint;
              ctx.beginPath();
              ctx.arc(sx, sy, st.r, 0, Math.PI * 2);
              ctx.fill();
            }
            ctx.globalAlpha = 1;
          }

          // 3. Faint Radial Astrolabe Compass Rings (zero purple)
          const ringCx = width * 0.5 + (cam.x - width * 0.5) * 0.05;
          const ringCy = height * 0.5 + (cam.y - height * 0.5) * 0.05;
          const ringStep = Math.min(width, height) * 0.155;
          ctx.strokeStyle = 'rgba(56, 232, 255, 0.052)';
          ctx.lineWidth = 1;
          for (let r = 1; r <= 4; r++) {
            ctx.beginPath();
            ctx.arc(ringCx, ringCy, ringStep * r, 0, Math.PI * 2);
            ctx.stroke();
          }
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.05)';
          ctx.beginPath();
          ctx.moveTo(ringCx - ringStep * 4.2, ringCy);
          ctx.lineTo(ringCx + ringStep * 4.2, ringCy);
          ctx.moveTo(ringCx, ringCy - ringStep * 4.2);
          ctx.lineTo(ringCx, ringCy + ringStep * 4.2);
          ctx.stroke();
        }

        // Compute active hover/selection 1-hop neighborhood for crisp dimming & priority boost
        const activeAnchorId = !forExport ? hoveredNodeIdRef.current ?? selNodeId : null;
        const hoverDimActive = !forExport && hoveredNodeIdRef.current !== null && draggingNodeIdRef.current === null;
        const anchorNeighbors = new Set<string>();
        if (activeAnchorId) {
          anchorNeighbors.add(activeAnchorId);
          for (const nb of m.adjacency.get(activeAnchorId) ?? []) {
            anchorNeighbors.add(nb);
          }
        }

        const invK = 1 / Math.max(0.08, cam.k);
        const frustumPad = 140 * invK;
        const viewMinX = -cam.x * invK - frustumPad;
        const viewMaxX = (width - cam.x) * invK + frustumPad;
        const viewMinY = -cam.y * invK - frustumPad;
        const viewMaxY = (height - cam.y) * invK + frustumPad;

        const hasPathHighlight = !forExport && (hlNodes.size > 0 || hlEdges.size > 0);
        const hlColor = getCompanionHighlightHex(hlStyle);

        // World-space transform for geometry (orbs, Bezier filaments, arrowheads, particles)
        ctx.save();
        ctx.translate(cam.x, cam.y);
        ctx.scale(cam.k, cam.k);

        // 4. HD Optical Connecting Lines (Trimmed Quadratic Bezier Conduits + Arrowheads + Flow Particles)
        const activeEdgeLabels: Array<{
          worldX: number;
          worldY: number;
          text: string;
          isLatent: boolean;
          accentHex: string;
        }> = [];
        let pulseBudget = 0;

        for (const edge of m.edges) {
          if (!visEdgeKinds.has(edge.kind)) continue;
          if (!visNodes.has(edge.source) || !visNodes.has(edge.target)) continue;

          const a = engine.nodeById.get(edge.source);
          const b = engine.nodeById.get(edge.target);
          if (!a || !b) continue;

          // Viewport frustum culling
          if (
            Math.max(a.x, b.x) < viewMinX ||
            Math.min(a.x, b.x) > viewMaxX ||
            Math.max(a.y, b.y) < viewMinY ||
            Math.min(a.y, b.y) > viewMaxY
          ) {
            continue;
          }

          const edgeSpec = resolveEdgeKindSpec(edge.kind);
          const srcNode = m.byId.get(edge.source);
          const tgtNode = m.byId.get(edge.target);
          const isDisputed = edge.status === 'disputed';
          const srcHex = isDisputed
            ? '#FFA020'
            : resolveNodeVisualSpec(srcNode?.nodeType ?? 'concept').bloomHex;
          const tgtHex = isDisputed
            ? '#FF2060'
            : resolveNodeVisualSpec(tgtNode?.nodeType ?? 'concept').bloomHex;

          const isSelected = !forExport && selEdgeId === edge.id;
          const isHovered = !forExport && hoveredEdgeIdRef.current === edge.id;
          const isHl = !forExport && hlEdges.has(edge.id);
          const isShortestEdge = Boolean(hasDialecticalPath && dPath!.shortestEdgeIds.has(edge.id));
          const isParallelEdge = Boolean(
            hasDialecticalPath && !isShortestEdge && dPath!.allChainEdgeIds.has(edge.id),
          );
          const isAnchorEdge =
            !hasDialecticalPath &&
            !ego &&
            activeAnchorId !== null &&
            (edge.source === activeAnchorId || edge.target === activeAnchorId);

          const isFocusDimmed = !forExport && focEdges !== null && !focEdges.has(edge.id);
          const isEgoDimmed = !forExport && Boolean(ego && !ego.edgeIds.has(edge.id));
          const isLensDimmed = !forExport && lensIds !== null && !lensIds.matchedEdges.has(edge.id);
          const isHoverDimmed = hoverDimActive && !isAnchorEdge && !isSelected && !isHovered;
          const isPathDimmed =
            (hasDialecticalPath && !isShortestEdge && !isParallelEdge) ||
            (hasPathHighlight && !isHl && !isSelected);

          let alpha = edgeSpec.baseOpacity;
          if (isShortestEdge) alpha = 1.0;
          else if (isParallelEdge) alpha = 0.9;
          else if (isSelected || isHovered || isHl || isAnchorEdge) alpha = 0.96;
          else if (isPathDimmed || isEgoDimmed || isFocusDimmed || isLensDimmed || isHoverDimmed)
            alpha = 0.14;

          const meta = engine.linkMetaById.get(edge.id);
          const geom = computeTrimmedBezierGeometry(
            a.x,
            a.y,
            a.radius,
            b.x,
            b.y,
            b.radius,
            meta?.parallelOffset ?? (edgeSpec.isLatent ? -20 : 18),
            4,
            edgeSpec.isLatent ? 5 : 7,
          );

          const grad = ctx.createLinearGradient(geom.x0, geom.y0, geom.x1, geom.y1);
          if (isShortestEdge) {
            grad.addColorStop(0, '#F5B041');
            grad.addColorStop(1, '#FDE68A');
          } else if (isParallelEdge) {
            grad.addColorStop(0, '#34D399');
            grad.addColorStop(1, '#A7F3D0');
          } else if (isHl) {
            grad.addColorStop(0, hlColor);
            grad.addColorStop(1, '#F4FEFF');
          } else if (isSelected || isHovered) {
            grad.addColorStop(0, '#38E8FF');
            grad.addColorStop(0.5, '#F4FEFF');
            grad.addColorStop(1, tgtHex);
          } else {
            grad.addColorStop(0, srcHex);
            grad.addColorStop(1, tgtHex);
          }

          const coreWidth = Math.max(
            0.9 * invK,
            (isShortestEdge
              ? 2.8
              : isParallelEdge
                ? 2.1
                : isSelected || isHl || isHovered
                  ? 2.2
                  : edgeSpec.isLatent
                    ? 1.05
                    : 0.95 + edge.confidence * 1.15) * invK,
          );

          ctx.save();
          ctx.lineCap = 'round';

          // Pass 4a: Soft outer optical glow conduit for explicit/active filaments
          if ((!edgeSpec.isLatent || isShortestEdge || isParallelEdge) && !redMotion && alpha > 0.25) {
            ctx.globalAlpha = Math.min(0.32, alpha * 0.3);
            ctx.strokeStyle = grad;
            ctx.lineWidth = coreWidth * 3.1;
            ctx.beginPath();
            ctx.moveTo(geom.x0, geom.y0);
            ctx.quadraticCurveTo(geom.cx, geom.cy, geom.x1, geom.y1);
            ctx.stroke();
          }

          // Pass 4b: Crisp core filament stroke (zero purple)
          ctx.globalAlpha = alpha;
          ctx.strokeStyle =
            edgeSpec.isLatent && !isShortestEdge && !isParallelEdge && !isSelected && !isHovered && !isHl
              ? '#60A5FA'
              : grad;
          ctx.lineWidth = coreWidth;
          if (edgeSpec.dashed && !isShortestEdge && !isParallelEdge) {
            ctx.setLineDash([4.5 * invK, 5.2 * invK]);
          }
          ctx.beginPath();
          ctx.moveTo(geom.x0, geom.y0);
          ctx.quadraticCurveTo(geom.cx, geom.cy, geom.x1, geom.y1);
          ctx.stroke();
          ctx.setLineDash([]);

          // Pass 4c: Precision vector arrowhead at target orb perimeter
          if (
            (!edgeSpec.isLatent || isShortestEdge || isParallelEdge || isSelected || isHovered || isAnchorEdge) &&
            alpha > 0.18 &&
            geom.dist > 28
          ) {
            const headLen = Math.max(5.5, (isShortestEdge ? 9 : 7.5) * invK);
            const spread = 0.42;
            const ax = geom.x1 - Math.cos(geom.endAngle - spread) * headLen;
            const ay = geom.y1 - Math.sin(geom.endAngle - spread) * headLen;
            const bx = geom.x1 - Math.cos(geom.endAngle + spread) * headLen;
            const by = geom.y1 - Math.sin(geom.endAngle + spread) * headLen;
            ctx.fillStyle = isShortestEdge
              ? '#F5B041'
              : isParallelEdge
                ? '#34D399'
                : isHl
                  ? hlColor
                  : isSelected || isHovered
                    ? '#38E8FF'
                    : tgtHex;
            ctx.beginPath();
            ctx.moveTo(geom.x1, geom.y1);
            ctx.lineTo(ax, ay);
            ctx.lineTo(bx, by);
            ctx.closePath();
            ctx.fill();
          }

          // Pass 4d: Directional Traveling Energy Pulse along B(t)
          const showPulse =
            !forExport &&
            !redMotion &&
            alpha > 0.25 &&
            (isShortestEdge ||
              isParallelEdge ||
              isSelected ||
              isHovered ||
              isHl ||
              isAnchorEdge ||
              (!edgeSpec.isLatent && edge.confidence >= 0.78 && pulseBudget < 36));
          if (showPulse) {
            pulseBudget++;
            const speed = isShortestEdge
              ? 0.00088
              : isParallelEdge
                ? 0.00056
                : isSelected || isHovered || isAnchorEdge
                  ? 0.00058
                  : 0.00036;
            const phase = meta?.phaseOffset ?? 0;
            const t = (((nowMs * speed + phase) % 1) + 1) % 1;
            const pt = evaluateQuadraticBezier(geom, t);
            const pr = (isShortestEdge ? 3.5 : isSelected || isHovered || isAnchorEdge ? 3.0 : 2.1) * invK;

            ctx.fillStyle = isShortestEdge
              ? '#F5B041'
              : isParallelEdge
                ? '#34D399'
                : isDisputed
                  ? '#F5B041'
                  : '#38E8FF';
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, pr * 1.9, 0, Math.PI * 2);
            ctx.globalAlpha = 0.28;
            ctx.fill();

            ctx.globalAlpha = 0.96;
            ctx.fillStyle = '#F8FAFC';
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, pr, 0, Math.PI * 2);
            ctx.fill();
          }

          if (!forExport && (isSelected || isHovered || isHl || isShortestEdge)) {
            activeEdgeLabels.push({
              worldX: geom.midX,
              worldY: geom.midY,
              text: edgeSpec.isLatent ? `${edge.relationLabel} (latent)` : edge.relationLabel,
              isLatent: edgeSpec.isLatent,
              accentHex: isShortestEdge
                ? '#F5B041'
                : isDisputed
                  ? '#FB7185'
                  : edgeSpec.isLatent
                    ? '#60A5FA'
                    : '#38E8FF',
            });
          }

          ctx.restore();
        }

        // 5. Supersampled Multi-Layer Luminous Orbs & Vector Overlays
        const labelCandidateMeta = new Map<
          string,
          { accentHex: string; isPinned: boolean; isCollapsed: boolean }
        >();
        const labelCandidates: LabelCandidateInput[] = [];

        for (const node of m.nodes) {
          if (!visNodes.has(node.id)) continue;
          const pos = engine.nodeById.get(node.id);
          if (!pos) continue;

          if (pos.x < viewMinX || pos.x > viewMaxX || pos.y < viewMinY || pos.y > viewMaxY) {
            continue;
          }

          const baseSpec = resolveNodeVisualSpec(node.nodeType);
          const heatScore = hMetric !== 'none' ? getNodeHeatScore(wbMetrics, node.id, hMetric) : 0;
          const isShortestNode = Boolean(hasDialecticalPath && dPath!.shortestNodeIds.has(node.id));
          const isParallelNode = Boolean(
            hasDialecticalPath && !isShortestNode && dPath!.allChainNodeIds.has(node.id),
          );
          const isPathEndpoint = !forExport && (node.id === pSrcId || node.id === pTgtId);
          const effectiveHex = isShortestNode || isPathEndpoint
            ? '#F5B041'
            : isParallelNode
              ? '#34D399'
              : hMetric !== 'none'
                ? interpolateHeatColor(heatScore)
                : baseSpec.bloomHex;
          const spec: NodeVisualSpec =
            effectiveHex === baseSpec.bloomHex
              ? baseSpec
              : {
                  ...baseSpec,
                  key: `dyn:${effectiveHex}`,
                  bloomHex: effectiveHex,
                  coreHex: '#F8FAFC',
                };

          const isSelected = !forExport && (selNodeId === node.id || Boolean(multiSel?.has(node.id)));
          const isFocused = !forExport && focNodeId === node.id;
          const isHovered = !forExport && hoveredNodeIdRef.current === node.id;
          const isSearchMatch = !forExport && searchMatches.has(node.id);
          const isActiveMatch = !forExport && activeMatchId === node.id;
          const isTempRevealed = !forExport && tempRevealed.has(node.id);
          const isHl = !forExport && hlNodes.has(node.id);
          const isAnchorNeighbor = activeAnchorId !== null && anchorNeighbors.has(node.id);
          const collapsedCount = collapsedCounts.get(node.id) ?? 0;

          const isFocusDimmed = !forExport && focNodes !== null && !focNodes.has(node.id);
          const isEgoDimmed = !forExport && Boolean(ego && !ego.nodeIds.has(node.id) && !isSelected);
          const isLensDimmed = !forExport && lensIds !== null && !lensIds.matchedNodes.has(node.id);
          const isHoverDimmed = hoverDimActive && !isAnchorNeighbor && !isSelected && !isSearchMatch;
          const isPathDimmed =
            (hasDialecticalPath && !isShortestNode && !isParallelNode && !isPathEndpoint) ||
            (hasPathHighlight && !isHl && !isSelected);

          let alpha = node.provisional ? 0.65 : 1;
          if (isPathDimmed || isEgoDimmed || isFocusDimmed || isLensDimmed || isHoverDimmed) alpha = 0.14;

          const heatScale = hMetric !== 'none' ? 0.84 + heatScore * 0.64 : 1.0;
          const effectiveRadius = pos.radius * heatScale;
          const sprite = getOrbSprite(spec, effectiveRadius, pos.isHub, dpr);
          const halfDraw = sprite.cssSize * 0.5;
          const hoverBoost = isHovered && !redMotion ? 1.12 : 1;

          ctx.save();
          ctx.globalAlpha = alpha;
          ctx.drawImage(
            sprite.canvas,
            pos.x - halfDraw * hoverBoost,
            pos.y - halfDraw * hoverBoost,
            sprite.cssSize * hoverBoost,
            sprite.cssSize * hoverBoost,
          );

          // Paradox crimson-coral dashed boundary ring
          if (node.isParadox) {
            ctx.strokeStyle = '#FB7185';
            ctx.lineWidth = Math.max(1.2, 1.5 * invK);
            ctx.setLineDash([4 * invK, 3 * invK]);
            ctx.beginPath();
            ctx.arc(pos.x, pos.y, effectiveRadius + 5.5, 0, Math.PI * 2);
            ctx.stroke();
            ctx.setLineDash([]);
          }

          // Orphan indicator ring (`degree === 0`, preserved in outer halo — amber/slate, zero purple)
          if (node.isOrphan) {
            ctx.strokeStyle = 'rgba(245, 176, 65, 0.72)';
            ctx.lineWidth = Math.max(1, 1.2 * invK);
            ctx.setLineDash([2.5 * invK, 3.2 * invK]);
            ctx.beginPath();
            ctx.arc(pos.x, pos.y, effectiveRadius + 4.5, 0, Math.PI * 2);
            ctx.stroke();
            ctx.setLineDash([]);
          }

          // Precision targeting reticle on selected / multi-selected / path endpoint / focused / hovered orbs
          if (isSelected || isActiveMatch || isFocused || isHovered || isSearchMatch || isHl || isPathEndpoint) {
            const ringColor = isPathEndpoint
              ? node.id === pSrcId
                ? '#F5B041'
                : '#34D399'
              : isActiveMatch
                ? '#F5B041'
                : isSearchMatch
                  ? '#38E8FF'
                  : isHl
                    ? hlColor
                    : isFocused
                      ? '#34D399'
                      : '#38E8FF';
            const ringR = effectiveRadius + (isSelected || isActiveMatch || isPathEndpoint ? 7 : 5);
            ctx.strokeStyle = ringColor;
            ctx.lineWidth = (isSelected || isActiveMatch || isFocused || isPathEndpoint ? 1.85 : 1.35) * invK;
            ctx.beginPath();
            ctx.arc(pos.x, pos.y, ringR, 0, Math.PI * 2);
            ctx.stroke();

            // 4 cardinal precision reticle ticks for selected / active search node
            if (isSelected || isActiveMatch || isPathEndpoint) {
              const tickLen = 4.5 * invK;
              ctx.beginPath();
              ctx.moveTo(pos.x, pos.y - ringR - tickLen);
              ctx.lineTo(pos.x, pos.y - ringR + 1.5 * invK);
              ctx.moveTo(pos.x, pos.y + ringR - 1.5 * invK);
              ctx.lineTo(pos.x, pos.y + ringR + tickLen);
              ctx.moveTo(pos.x - ringR - tickLen, pos.y);
              ctx.lineTo(pos.x - ringR + 1.5 * invK, pos.y);
              ctx.moveTo(pos.x + ringR - 1.5 * invK, pos.y);
              ctx.lineTo(pos.x + ringR + tickLen, pos.y);
              ctx.stroke();
            }
          } else if (isTempRevealed) {
            ctx.strokeStyle = 'rgba(56, 232, 255, 0.65)';
            ctx.lineWidth = 1.15 * invK;
            ctx.setLineDash([3 * invK, 2.2 * invK]);
            ctx.beginPath();
            ctx.arc(pos.x, pos.y, effectiveRadius + 4.5, 0, Math.PI * 2);
            ctx.stroke();
          }

          // Pinned diamond anchor badge
          if (!forExport && pos.pinned) {
            const ax = pos.x + effectiveRadius * 0.82;
            const ay = pos.y - effectiveRadius * 0.82;
            const dr = Math.max(3.2, 3.8 * invK);
            ctx.fillStyle = '#F5B041';
            ctx.strokeStyle = '#090C12';
            ctx.lineWidth = 1 * invK;
            ctx.beginPath();
            ctx.moveTo(ax, ay - dr);
            ctx.lineTo(ax + dr, ay);
            ctx.lineTo(ax, ay + dr);
            ctx.lineTo(ax - dr, ay);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
          }

          ctx.restore();

          // Collect screen-space label candidates for AABB collision solver
          if (!isFocusDimmed && !isLensDimmed && !isHoverDimmed) {
            const baseLabel = node.label.length > 28 ? `${node.label.slice(0, 26)}…` : node.label;
            const displayText = collapsedCount > 0 ? `${baseLabel} (${collapsedCount})` : baseLabel;
            const isActive = isSelected || isHovered || isActiveMatch || isFocused;
            const priority =
              (isActiveMatch ? 1100 : 0) +
              (isSelected ? 1000 : 0) +
              (isHovered ? 950 : 0) +
              (isFocused ? 900 : 0) +
              (isSearchMatch ? 800 : 0) +
              (isAnchorNeighbor && activeAnchorId !== null ? 720 : 0) +
              (isHl ? 680 : 0) +
              (collapsedCount > 0 ? 560 : 0) +
              (pos.isHub ? 380 : 0) +
              (node.isParadox ? 260 : 0) +
              Math.min(180, node.degree * 12);

            const fontSize = isActive || pos.isHub ? 11.5 : 10.5;
            ctx.save();
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.font = `${isActive || pos.isHub ? 600 : 500} ${fontSize}px var(--font-sans), system-ui, -apple-system, sans-serif`;
            const textW = ctx.measureText(displayText).width;
            ctx.restore();

            const sx = snap(pos.x * cam.k + cam.x);
            const sy = snap(pos.y * cam.k + cam.y + pos.radius * cam.k + 14);
            labelCandidates.push({
              id: node.id,
              text: displayText,
              sx,
              sy,
              width: textW + (collapsedCount > 0 ? 18 : 13),
              height: 19,
              priority,
              isActive,
              isCollapsedPill: collapsedCount > 0,
              isHub: pos.isHub,
              forceShow: isSelected || isHovered || isActiveMatch || isFocused,
            });
            labelCandidateMeta.set(node.id, {
              accentHex: isActiveMatch ? '#FFA020' : spec.bloomHex,
              isPinned: pos.pinned,
              isCollapsed: collapsedCount > 0,
            });
          }
        }

        // Restore to screen space for DPR-snapped ultra-sharp typography
        ctx.restore();

        // 6. Ultra-Sharp Screen-Space HD Label Engine (AABB Collision-Solved)
        const placedLabels = solveScreenSpaceLabels(labelCandidates, {
          mode: forExport ? 'auto' : lMode,
          zoom: cam.k,
          maxLabels: lMode === 'all' ? 320 : m.nodes.length > 1000 ? 72 : 160,
        });
        if (!forExport) {
          placedLabelsCountRef.current = placedLabels.length;
        }

        const placedBoxes = placedLabels.map((p) => p.box);

        for (const item of placedLabels) {
          const meta = labelCandidateMeta.get(item.id);
          const accentHex = meta?.accentHex ?? '#00F3FF';
          const bx = snap(item.box.x0);
          const by = snap(item.box.y0);
          const bw = item.box.x1 - item.box.x0;
          const bh = item.box.y1 - item.box.y0;
          const fontSize = item.isActive || item.priority >= 380 ? 11.5 : 10.5;

          ctx.save();
          ctx.font = `${item.isActive || item.priority >= 380 ? 600 : 500} ${fontSize}px var(--font-sans), system-ui, -apple-system, sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';

          // Translucent dark obsidian micro-pill (100% legible over luminous filaments)
          ctx.fillStyle =
            backgroundMode === 'cosmic'
              ? item.isActive
                ? 'rgba(5, 10, 22, 0.92)'
                : item.isCollapsedPill
                  ? 'rgba(7, 14, 30, 0.88)'
                  : 'rgba(4, 7, 16, 0.78)'
              : 'rgba(253, 252, 249, 0.88)';
          ctx.strokeStyle =
            item.isActive || item.isCollapsedPill
              ? hexToRgba(accentHex, 0.78)
              : backgroundMode === 'cosmic'
                ? 'rgba(148, 163, 184, 0.24)'
                : 'rgba(24, 27, 32, 0.20)';
          ctx.lineWidth = item.isActive || item.isCollapsedPill ? 1 : 0.75;

          ctx.beginPath();
          ctx.roundRect(bx, by, bw, bh, item.isCollapsedPill ? 999 : 4);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle =
            backgroundMode === 'cosmic'
              ? item.isActive
                ? '#F8FAFC'
                : item.priority >= 750
                  ? '#FFE8A3'
                  : '#DCEAF8'
              : '#181B20';
          ctx.fillText(item.text, snap(item.sx), snap(item.sy + 0.5));
          ctx.restore();
        }

        // 6b. Collision-Free Active Edge Relation Pills in Final Screen-Space Pass
        for (const el of activeEdgeLabels) {
          const sx = snap(el.worldX * cam.k + cam.x);
          const sy = snap(el.worldY * cam.k + cam.y);
          ctx.save();
          ctx.font = '600 9.5px var(--font-mono), ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          const tw = ctx.measureText(el.text).width + 12;
          const th = 17;

          let chosenY = sy;
          for (const dy of [0, -22, 22, -38, 38]) {
            const candY = snap(sy + dy);
            const candBox = {
              x0: sx - tw / 2 - 2,
              y0: candY - th / 2 - 2,
              x1: sx + tw / 2 + 2,
              y1: candY + th / 2 + 2,
            };
            const overlaps = placedBoxes.some(
              (b) => !(candBox.x1 < b.x0 || candBox.x0 > b.x1 || candBox.y1 < b.y0 || candBox.y0 > b.y1),
            );
            if (!overlaps) {
              chosenY = candY;
              placedBoxes.push(candBox);
              break;
            }
          }

          ctx.fillStyle = 'rgba(5, 9, 20, 0.94)';
          ctx.strokeStyle = hexToRgba(el.accentHex, 0.75);
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(snap(sx - tw / 2), snap(chosenY - th / 2), tw, th, 4);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#F4FEFF';
          ctx.fillText(el.text, sx, chosenY);
          ctx.restore();
        }

        ctx.restore();
      },
      [getOrbSprite, stars],
    );

    // ResizeObserver for native Retina DPR backing-store synchronization
    useEffect(() => {
      const container = containerRef.current;
      const canvas = canvasRef.current;
      if (!container || !canvas) return;

      const syncCanvasSize = () => {
        const rect = container.getBoundingClientRect();
        const w = Math.max(280, Math.round(rect.width));
        const h = Math.max(360, Math.round(rect.height));
        const dpr = Math.min(window.devicePixelRatio || 1, 3);
        const prevW = dimsRef.current.width;
        const prevH = dimsRef.current.height;
        dimsRef.current = { width: w, height: h, dpr };

        const targetW = Math.max(1, Math.round(w * dpr));
        const targetH = Math.max(1, Math.round(h * dpr));
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }
        // Shift camera smoothly when viewport resizes so center stays anchored
        if (prevW > 0 && prevH > 0 && (prevW !== w || prevH !== h)) {
          cameraRef.current.jumpTo({
            x: cameraRef.current.current.x + (w - prevW) * 0.5,
            y: cameraRef.current.current.y + (h - prevH) * 0.5,
            k: cameraRef.current.current.k,
          });
        }
        needsRedrawRef.current = true;
      };

      syncCanvasSize();
      const ro = new ResizeObserver(syncCanvasSize);
      ro.observe(container);
      window.addEventListener('resize', syncCanvasSize);
      return () => {
        ro.disconnect();
        window.removeEventListener('resize', syncCanvasSize);
      };
    }, []);

    // Single Continuous 60fps requestAnimationFrame Loop (Physics + Spring Camera + Optical Renderer)
    useEffect(() => {
      let rafId = 0;
      let lastTs = performance.now();
      let fpsFrames = 0;
      let fpsWindowStart = lastTs;
      let measuredFps = 60;
      let lastTelemetryPush = 0;
      let lastStatus = '';
      let lastPlacedCount = -1;

      const loop = (now: number) => {
        const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
        lastTs = now;
        fpsFrames++;
        if (now - fpsWindowStart >= 500) {
          measuredFps = Math.round((fpsFrames * 1000) / (now - fpsWindowStart));
          fpsFrames = 0;
          fpsWindowStart = now;
        }

        const engine = ensureEngine();
        const telemetry = engine.tick(1, measuredFps);
        const camMoved = cameraRef.current.step(dt);
        const isStaticIdle =
          (telemetry.status === 'PAUSED' || propsRef.current.reducedMotion) &&
          !camMoved &&
          !needsRedrawRef.current;

        if (!isStaticIdle) {
          const canvas = canvasRef.current;
          if (canvas) {
            const ctx = canvas.getContext('2d');
            if (ctx) {
              const { width, height, dpr } = dimsRef.current;
              drawFrame(ctx, width, height, dpr, cameraRef.current.current, now, 'cosmic', false);
              needsRedrawRef.current = false;
            }
          }
        }

        // Throttled telemetry updates (~3Hz while active or immediately on status/label transition)
        const statusChanged = telemetry.status !== lastStatus;
        const placedChanged = placedLabelsCountRef.current !== lastPlacedCount;
        if (
          statusChanged ||
          placedChanged ||
          (!isStaticIdle && now - lastTelemetryPush >= 340)
        ) {
          lastTelemetryPush = now;
          if (statusChanged) {
            lastStatus = telemetry.status;
            setStatusAttr(telemetry.status);
          }
          if (placedChanged) {
            lastPlacedCount = placedLabelsCountRef.current;
            setPlacedCountAttr(lastPlacedCount);
          }
          propsRef.current.onTelemetryChange?.(telemetry);
        }

        rafId = window.requestAnimationFrame(loop);
      };

      rafId = window.requestAnimationFrame(loop);
      return () => {
        window.cancelAnimationFrame(rafId);
      };
    }, [drawFrame, ensureEngine]);

    // Interactive Pointer, Wheel & Drag-and-Propagate Handlers
    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;

      const screenToWorld = (clientX: number, clientY: number) => {
        const rect = canvas.getBoundingClientRect();
        const sx = clientX - rect.left;
        const sy = clientY - rect.top;
        const cam = cameraRef.current.current;
        return {
          sx,
          sy,
          wx: (sx - cam.x) / cam.k,
          wy: (sy - cam.y) / cam.k,
        };
      };

      const findVisibleNodeAt = (wx: number, wy: number): PhysicsNodeState | null => {
        const engine = engineRef.current;
        if (!engine) return null;
        const cam = cameraRef.current.current;
        const searchR = Math.max(36, 36 / Math.max(0.25, cam.k));
        const hit = engine.findNodeAt(wx, wy, searchR);
        if (hit && propsRef.current.visibleNodeIds.has(hit.id)) return hit;
        return null;
      };

      const findVisibleEdgeAt = (wx: number, wy: number): CanonicalEdge | null => {
        const engine = engineRef.current;
        if (!engine) return null;
        const { model: m, visibleNodeIds: visNodes, visibleEdgeKinds: visEdgeKinds } = propsRef.current;
        const threshold = Math.max(8, 10 / Math.max(0.3, cameraRef.current.current.k));
        let best: CanonicalEdge | null = null;
        let bestD = threshold;

        for (const e of m.edges) {
          if (!visEdgeKinds.has(e.kind)) continue;
          if (!visNodes.has(e.source) || !visNodes.has(e.target)) continue;
          const a = engine.nodeById.get(e.source);
          const b = engine.nodeById.get(e.target);
          if (!a || !b) continue;
          const meta = engine.linkMetaById.get(e.id);
          const geom = computeTrimmedBezierGeometry(
            a.x,
            a.y,
            a.radius,
            b.x,
            b.y,
            b.radius,
            meta?.parallelOffset ?? 18,
          );
          const d = distToQuadraticBezier(wx, wy, geom.x0, geom.y0, geom.cx, geom.cy, geom.x1, geom.y1);
          if (d < bestD) {
            bestD = d;
            best = e;
          }
        }
        return best;
      };

      const onPointerDown = (e: PointerEvent) => {
        if (e.button !== 0) return;
        const { sx, sy, wx, wy } = screenToWorld(e.clientX, e.clientY);
        cameraRef.current.cancel();
        dragStartScreenRef.current = { x: sx, y: sy };
        didDragMoveRef.current = false;

        const hitNode = findVisibleNodeAt(wx, wy);
        if (hitNode) {
          draggingNodeIdRef.current = hitNode.id;
          engineRef.current?.startDrag(hitNode.id, wx, wy);
          canvas.setPointerCapture(e.pointerId);
          canvas.style.cursor = 'grabbing';
          return;
        }

        panningRef.current = {
          startX: sx,
          startY: sy,
          camX: cameraRef.current.current.x,
          camY: cameraRef.current.current.y,
        };
        canvas.setPointerCapture(e.pointerId);
        canvas.style.cursor = 'grabbing';
      };

      const onPointerMove = (e: PointerEvent) => {
        const { sx, sy, wx, wy } = screenToWorld(e.clientX, e.clientY);

        if (draggingNodeIdRef.current) {
          if (
            dragStartScreenRef.current &&
            Math.hypot(sx - dragStartScreenRef.current.x, sy - dragStartScreenRef.current.y) > 3.5
          ) {
            didDragMoveRef.current = true;
          }
          engineRef.current?.moveDrag(draggingNodeIdRef.current, wx, wy);
          needsRedrawRef.current = true;
          setHoverCard(null);
          return;
        }

        if (panningRef.current) {
          const dx = sx - panningRef.current.startX;
          const dy = sy - panningRef.current.startY;
          if (Math.hypot(dx, dy) > 3.5) {
            didDragMoveRef.current = true;
          }
          cameraRef.current.jumpTo({
            x: panningRef.current.camX + dx,
            y: panningRef.current.camY + dy,
            k: cameraRef.current.current.k,
          });
          needsRedrawRef.current = true;
          setHoverCard(null);
          return;
        }

        // Hover hit-test via quadtree (nodes first, then Bezier filaments)
        const hitNode = findVisibleNodeAt(wx, wy);
        if (hitNode) {
          const canon = propsRef.current.model.byId.get(hitNode.id);
          if (hoveredNodeIdRef.current !== hitNode.id) {
            hoveredNodeIdRef.current = hitNode.id;
            hoveredEdgeIdRef.current = null;
            needsRedrawRef.current = true;
          }
          canvas.style.cursor = 'pointer';
          if (canon) {
            const spec = resolveNodeVisualSpec(canon.nodeType);
            setHoverCard({
              title: canon.label,
              subtitle: `${spec.displayName} · deg ${canon.degree}${canon.isOrphan ? ' · orphan' : ''}${hitNode.pinned ? ' · pinned' : ''}`,
              badge: canon.quotes.length > 0 ? `${canon.quotes.length} verified quote${canon.quotes.length > 1 ? 's' : ''}` : canon.nodeType,
              detail: canon.quotes[0]?.text ? `“${canon.quotes[0].text.slice(0, 118)}”` : canon.gloss.slice(0, 118),
              isLatent: false,
              accentHex: spec.bloomHex,
              x: sx,
              y: sy,
            });
          }
          return;
        }

        const hitEdge = findVisibleEdgeAt(wx, wy);
        if (hitEdge) {
          if (hoveredEdgeIdRef.current !== hitEdge.id) {
            hoveredNodeIdRef.current = null;
            hoveredEdgeIdRef.current = hitEdge.id;
            needsRedrawRef.current = true;
          }
          canvas.style.cursor = 'pointer';
          const srcLabel = propsRef.current.model.byId.get(hitEdge.source)?.label ?? hitEdge.source;
          const tgtLabel = propsRef.current.model.byId.get(hitEdge.target)?.label ?? hitEdge.target;
          setHoverCard({
            title: hitEdge.relationLabel,
            subtitle: `${srcLabel} → ${tgtLabel}`,
            badge: hitEdge.origin === 'inferred' ? 'Inferred / Latent' : `Explicit · ${hitEdge.status}`,
            detail: hitEdge.rationale ? hitEdge.rationale.slice(0, 125) : `Confidence ${sanitizeMetric(hitEdge.confidence, 0).toFixed(2)}`,
            isLatent: hitEdge.origin === 'inferred',
            accentHex: hitEdge.status === 'disputed' ? '#FB7185' : hitEdge.origin === 'inferred' ? '#60A5FA' : '#38E8FF',
            x: sx,
            y: sy,
          });
          return;
        }

        if (hoveredNodeIdRef.current !== null || hoveredEdgeIdRef.current !== null) {
          hoveredNodeIdRef.current = null;
          hoveredEdgeIdRef.current = null;
          needsRedrawRef.current = true;
          setHoverCard(null);
        }
        canvas.style.cursor = 'grab';
      };

      const onPointerUp = (e: PointerEvent) => {
        const { wx, wy } = screenToWorld(e.clientX, e.clientY);

        if (draggingNodeIdRef.current) {
          const dragId = draggingNodeIdRef.current;
          const existingPinned = engineRef.current?.nodeById.get(dragId)?.pinned ?? false;
          const keepPinned = didDragMoveRef.current ? e.shiftKey || existingPinned : existingPinned;
          engineRef.current?.endDrag(dragId, keepPinned);
          draggingNodeIdRef.current = null;
          if (canvas.hasPointerCapture(e.pointerId)) {
            canvas.releasePointerCapture(e.pointerId);
          }
          canvas.style.cursor = 'pointer';

          // Click (not drag): select node (with Shift multi-select / Pathfinder support), or double-click focus isolation
          if (!didDragMoveRef.current) {
            const now = Date.now();
            if (
              !e.shiftKey &&
              !propsRef.current.pathfindingMode &&
              lastClickRef.current &&
              lastClickRef.current.id === dragId &&
              now - lastClickRef.current.time < 340
            ) {
              lastClickRef.current = null;
              propsRef.current.onDoubleClickNode(dragId);
            } else {
              lastClickRef.current = { id: dragId, time: now };
              propsRef.current.onSelectNode(dragId, { shiftKey: e.shiftKey });
              if (!e.shiftKey && !propsRef.current.pathfindingMode) {
                const pos = engineRef.current?.nodeById.get(dragId);
                if (pos) {
                  const { width, height } = dimsRef.current;
                  const targetK = Math.max(cameraRef.current.current.k, 1.28);
                  cameraRef.current.setTarget(
                    {
                      x: width * 0.5 - pos.x * targetK,
                      y: height * 0.5 - pos.y * targetK,
                      k: targetK,
                    },
                    propsRef.current.reducedMotion,
                  );
                  propsRef.current.onZoomChange?.(targetK);
                }
              }
            }
          }
          return;
        }

        if (panningRef.current) {
          panningRef.current = null;
          if (canvas.hasPointerCapture(e.pointerId)) {
            canvas.releasePointerCapture(e.pointerId);
          }
          canvas.style.cursor = 'grab';
          if (!didDragMoveRef.current) {
            const hitEdge = findVisibleEdgeAt(wx, wy);
            if (hitEdge) {
              propsRef.current.onSelectEdge(hitEdge);
            }
          }
        }
      };

      const onPointerLeave = () => {
        if (!draggingNodeIdRef.current && !panningRef.current) {
          hoveredNodeIdRef.current = null;
          hoveredEdgeIdRef.current = null;
          needsRedrawRef.current = true;
          setHoverCard(null);
        }
      };

      const onWheel = (e: WheelEvent) => {
        e.preventDefault();
        cameraRef.current.cancel();
        const rect = canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const cur = cameraRef.current.current;
        const zoomFactor = Math.exp(-e.deltaY * 0.0014);
        const nextK = Math.max(0.14, Math.min(5.5, cur.k * zoomFactor));
        const wx = (sx - cur.x) / cur.k;
        const wy = (sy - cur.y) / cur.k;
        const nextX = sx - wx * nextK;
        const nextY = sy - wy * nextK;
        cameraRef.current.jumpTo({ x: nextX, y: nextY, k: nextK });
        needsRedrawRef.current = true;
        propsRef.current.onZoomChange?.(nextK);
      };

      canvas.addEventListener('pointerdown', onPointerDown);
      canvas.addEventListener('pointermove', onPointerMove);
      canvas.addEventListener('pointerup', onPointerUp);
      canvas.addEventListener('pointercancel', onPointerUp);
      canvas.addEventListener('pointerleave', onPointerLeave);
      canvas.addEventListener('wheel', onWheel, { passive: false });

      return () => {
        canvas.removeEventListener('pointerdown', onPointerDown);
        canvas.removeEventListener('pointermove', onPointerMove);
        canvas.removeEventListener('pointerup', onPointerUp);
        canvas.removeEventListener('pointercancel', onPointerUp);
        canvas.removeEventListener('pointerleave', onPointerLeave);
        canvas.removeEventListener('wheel', onWheel);
      };
    }, []);

    // Expose imperative camera, physics & 2x HiDPI PNG export handle
    useImperativeHandle(
      ref,
      () => ({
        focusNode(nodeId: string, scale = 1.48) {
          const pos = engineRef.current?.nodeById.get(nodeId);
          if (!pos) return;
          const { width, height } = dimsRef.current;
          const k = Math.max(0.4, Math.min(4.2, scale));
          cameraRef.current.setTarget(
            {
              x: width * 0.5 - pos.x * k,
              y: height * 0.5 - pos.y * k,
              k,
            },
            propsRef.current.reducedMotion,
          );
          propsRef.current.onZoomChange?.(k);
        },
        fitMap() {
          fitNodesToViewport(propsRef.current.visibleNodeIds, true, 1.18);
        },
        reCenter() {
          const { width, height } = dimsRef.current;
          const rootId = propsRef.current.model.rootId;
          const rootPos = rootId ? engineRef.current?.nodeById.get(rootId) : null;
          const targetX = rootPos ? rootPos.x : 0;
          const targetY = rootPos ? rootPos.y : 0;
          const k = 1.0;
          cameraRef.current.setTarget(
            { x: width * 0.5 - targetX * k, y: height * 0.5 - targetY * k, k },
            propsRef.current.reducedMotion,
          );
          propsRef.current.onZoomChange?.(k);
        },
        fitSelection() {
          const { focusNodeIds: fn, selectedNodeId: sn, visibleNodeIds: vn } = propsRef.current;
          if (fn && fn.size > 0) {
            fitNodesToViewport(fn, true, 1.45);
          } else if (sn) {
            const pos = engineRef.current?.nodeById.get(sn);
            if (pos) {
              const { width, height } = dimsRef.current;
              cameraRef.current.setTarget(
                { x: width * 0.5 - pos.x * 1.45, y: height * 0.5 - pos.y * 1.45, k: 1.45 },
                propsRef.current.reducedMotion,
              );
              propsRef.current.onZoomChange?.(1.45);
            }
          } else {
            fitNodesToViewport(vn, true, 1.18);
          }
        },
        zoomIn() {
          const { width, height } = dimsRef.current;
          const cur = cameraRef.current.current;
          const nextK = Math.min(5.5, cur.k * 1.28);
          const wx = (width * 0.5 - cur.x) / cur.k;
          const wy = (height * 0.5 - cur.y) / cur.k;
          cameraRef.current.setTarget(
            { x: width * 0.5 - wx * nextK, y: height * 0.5 - wy * nextK, k: nextK },
            propsRef.current.reducedMotion,
          );
          propsRef.current.onZoomChange?.(nextK);
        },
        zoomOut() {
          const { width, height } = dimsRef.current;
          const cur = cameraRef.current.current;
          const nextK = Math.max(0.14, cur.k / 1.28);
          const wx = (width * 0.5 - cur.x) / cur.k;
          const wy = (height * 0.5 - cur.y) / cur.k;
          cameraRef.current.setTarget(
            { x: width * 0.5 - wx * nextK, y: height * 0.5 - wy * nextK, k: nextK },
            propsRef.current.reducedMotion,
          );
          propsRef.current.onZoomChange?.(nextK);
        },
        resetView() {
          engineRef.current?.unpinAll();
          engineRef.current?.reheat(0.45);
          fitNodesToViewport(propsRef.current.visibleNodeIds, true, 1.15);
        },
        getZoom() {
          return cameraRef.current.current.k;
        },
        togglePhysics() {
          const engine = ensureEngine();
          const paused = engine.togglePlayPause();
          const t = engine.getTelemetry();
          setStatusAttr(t.status);
          propsRef.current.onTelemetryChange?.(t);
          return paused;
        },
        reheatPhysics() {
          const engine = ensureEngine();
          engine.reheat(0.68);
          const t = engine.getTelemetry();
          setStatusAttr(t.status);
          propsRef.current.onTelemetryChange?.(t);
        },
        togglePinNode(nodeId: string) {
          const pinned = ensureEngine().togglePin(nodeId);
          needsRedrawRef.current = true;
          return pinned;
        },
        unpinAll() {
          ensureEngine().unpinAll();
          needsRedrawRef.current = true;
        },
        getLayoutSnapshot() {
          return ensureEngine().toLayoutSnapshot();
        },
        getNodeScreenPoint(nodeId: string) {
          const pos = engineRef.current?.nodeById.get(nodeId);
          if (!pos) return null;
          const cam = cameraRef.current.current;
          return {
            x: pos.x * cam.k + cam.x,
            y: pos.y * cam.k + cam.y,
          };
        },
        exportPng(background: 'cosmic' | 'transparent') {
          const engine = engineRef.current;
          if (!engine) return null;
          const bounds = engine.getBounds(propsRef.current.visibleNodeIds);
          const pad = 96;
          const cssW = Math.min(2800, Math.max(960, Math.ceil(bounds.maxX - bounds.minX + pad * 2)));
          const cssH = Math.min(2000, Math.max(640, Math.ceil(bounds.maxY - bounds.minY + pad * 2)));
          const exportDpr = 2;

          const off = document.createElement('canvas');
          off.width = cssW * exportDpr;
          off.height = cssH * exportDpr;
          const ctx = off.getContext('2d');
          if (!ctx) return null;

          const scale = Math.min(
            (cssW - pad * 1.4) / Math.max(200, bounds.maxX - bounds.minX),
            (cssH - pad * 1.4) / Math.max(200, bounds.maxY - bounds.minY),
            1.6,
          );
          const cx = (bounds.minX + bounds.maxX) * 0.5;
          const cy = (bounds.minY + bounds.maxY) * 0.5;
          const exportCam = {
            x: cssW * 0.5 - cx * scale,
            y: cssH * 0.5 - cy * scale,
            k: scale,
          };

          drawFrame(ctx, cssW, cssH, exportDpr, exportCam, performance.now(), background, true);
          return off.toDataURL('image/png');
        },
      }),
      [drawFrame, ensureEngine, fitNodesToViewport],
    );

    return (
      <div
        ref={containerRef}
        data-testid="cosmic-graph-canvas"
        data-render-mode="2d"
        data-layout-preset={layoutPreset}
        data-heatmap={heatMapMetric}
        data-pathfinding={pathfindingMode ? 'active' : 'off'}
        data-label-mode={labelMode}
        data-physics-status={statusAttr}
        data-placed-labels={placedCountAttr}
        className="relative w-full h-full min-h-[480px] select-none overflow-hidden bg-[#090C12]"
      >
        <canvas
          ref={canvasRef}
          aria-label="Interactive Ultra-HD Nihiltheos Cosmic Knowledge Graph"
          role="application"
          tabIndex={0}
          className="block w-full h-full touch-none focus:outline-none"
        />

        {/* Floating Glassmorphic Hover Tooltip */}
        {hoverCard && (
          <div
            role="tooltip"
            className="pointer-events-none absolute z-30 max-w-[290px] rounded-lg px-3.5 py-2.5 text-xs nt-cosmic-glass transition-opacity duration-75"
            style={{
              left: Math.min(Math.max(12, hoverCard.x + 18), Math.max(16, dimsRef.current.width - 306)),
              top: Math.min(Math.max(62, hoverCard.y - 12), Math.max(66, dimsRef.current.height - 148)),
              borderColor: hexToRgba(hoverCard.accentHex, 0.55),
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[#F8FAFC] truncate">{hoverCard.title}</span>
              <span
                className="font-mono-num text-[10px] px-1.5 py-0.5 rounded border shrink-0"
                style={{
                  borderColor: hexToRgba(hoverCard.accentHex, 0.55),
                  backgroundColor: hexToRgba(hoverCard.accentHex, 0.14),
                  color: '#F4FEFF',
                }}
              >
                {hoverCard.badge}
              </span>
            </div>
            <div className="text-[11px] font-mono-num text-[#94A3B8] mt-0.5 truncate">
              {hoverCard.subtitle}
            </div>
            {hoverCard.detail && (
              <p className="mt-1.5 text-[11px] leading-relaxed text-[#E2F1FF]/90 line-clamp-3">
                {hoverCard.detail}
              </p>
            )}
          </div>
        )}
      </div>
    );
  },
);

export default CosmicGraphCanvas;
