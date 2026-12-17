'use client';

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import * as d3 from 'd3';
import type { LayoutPosition } from '@/lib/analytics/graph';
import type { GraphLensFilter, HighlightStyle } from '@/lib/companion/types';
import type { DiscourseEdgeRecord, GraphNodeRecord } from '@/lib/schema';
import { THEME_PALETTE } from '@/lib/theme';
import {
  COMMUNITY_COLORS_DARK,
  COMMUNITY_COLORS_LIGHT,
  type EnrichedEdgeRecord,
} from './types';

export interface ForceGraphHandle {
  focusNode: (nodeId: string, scale?: number) => void;
  zoomIn: () => void;
  zoomOut: () => void;
  resetView: () => void;
  getZoom: () => number;
}

interface ForceGraphCanvasProps {
  layer: 'A' | 'B';
  nodes: GraphNodeRecord[];
  edges: EnrichedEdgeRecord[];
  discourseEdges: DiscourseEdgeRecord[];
  initialPositions: Record<string, LayoutPosition>;
  nodeToCommunity: Record<string, number>;
  degrees: Record<string, number>;
  betweenness: Record<string, number>;
  sizeMeasure: 'degree' | 'betweenness';
  isDark: boolean;
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  highlightedNodeIds: ReadonlySet<string>;
  highlightedEdgeIds: ReadonlySet<string>;
  highlightStyle: HighlightStyle;
  activeLens: GraphLensFilter | null;
  onSelectNode: (nodeId: string) => void;
  onSelectEdge: (edge: EnrichedEdgeRecord) => void;
  onZoomChange?: (zoom: number) => void;
}

interface SimNode extends d3.SimulationNodeDatum {
  id: string;
  label: string;
  type: string;
  provisional: boolean;
  isParadox: boolean;
  radius: number;
  communityId: number;
  degree: number;
  gloss: string;
}

interface SimLink extends d3.SimulationLinkDatum<SimNode> {
  id: string;
  sourceId: string;
  targetId: string;
  type: string;
  status: string;
  weight: number;
  edgeRef?: EnrichedEdgeRecord;
}

function getHighlightColor(style: HighlightStyle, isDark: boolean): string {
  switch (style) {
    case 'lineage':
      return isDark ? '#7FA1C3' : '#3B5B7C';
    case 'dialectical_tension':
      return isDark ? '#C97D63' : '#9B4D36';
    case 'apophatic_bridge':
      return isDark ? '#C6A467' : '#8C672A';
    case 'synthesis':
    default:
      return isDark ? '#6FA3A0' : '#2F6865';
  }
}

function resolveNodeFill(node: SimNode, isDark: boolean, layer: 'A' | 'B'): string {
  const tokens = isDark ? THEME_PALETTE.dark : THEME_PALETTE.light;
  if (layer === 'B') return tokens.graphEdge;
  if (node.provisional) return tokens.graphProvisional;
  const palette = isDark ? COMMUNITY_COLORS_DARK : COMMUNITY_COLORS_LIGHT;
  return palette[node.communityId % palette.length];
}

const ForceGraphCanvas = forwardRef<ForceGraphHandle, ForceGraphCanvasProps>(function ForceGraphCanvas(
  {
    layer,
    nodes,
    edges,
    discourseEdges,
    initialPositions,
    nodeToCommunity,
    degrees,
    betweenness,
    sizeMeasure,
    isDark,
    selectedNodeId,
    selectedEdgeId,
    highlightedNodeIds,
    highlightedEdgeIds,
    highlightStyle,
    activeLens,
    onSelectNode,
    onSelectEdge,
    onZoomChange,
  },
  ref,
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const zoomBehaviorRef = useRef<d3.ZoomBehavior<SVGSVGElement, unknown> | null>(null);
  const currentZoomRef = useRef<number>(1);
  const simNodesMapRef = useRef<Map<string, SimNode>>(new Map());
  const dimsRef = useRef<{ width: number; height: number }>({ width: 920, height: 560 });

  // Store latest callbacks & theme in refs so simulation never tears down on theme or selection changes
  const onSelectNodeRef = useRef(onSelectNode);
  const onSelectEdgeRef = useRef(onSelectEdge);
  const onZoomChangeRef = useRef(onZoomChange);
  const isDarkRef = useRef(isDark);
  useEffect(() => {
    onSelectNodeRef.current = onSelectNode;
    onSelectEdgeRef.current = onSelectEdge;
    onZoomChangeRef.current = onZoomChange;
    isDarkRef.current = isDark;
  });

  const [dims, setDims] = useState({ width: 920, height: 560 });
  const [hoveredInfo, setHoveredInfo] = useState<{
    title: string;
    subtitle: string;
    detail: string;
    x: number;
    y: number;
  } | null>(null);

  const fitGraphToViewport = (animate: boolean) => {
    const svgEl = svgRef.current;
    const zoomBehavior = zoomBehaviorRef.current;
    const allNodes = Array.from(simNodesMapRef.current.values()).filter(
      (n) => n.x != null && n.y != null,
    );
    if (!svgEl || !zoomBehavior || allNodes.length === 0) return;

    const { width, height } = dimsRef.current;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const n of allNodes) {
      const x = n.x ?? 0;
      const y = n.y ?? 0;
      const padX = n.radius + 54;
      const padTop = n.radius + 20;
      const padBottom = n.radius + 32;
      if (x - padX < minX) minX = x - padX;
      if (x + padX > maxX) maxX = x + padX;
      if (y - padTop < minY) minY = y - padTop;
      if (y + padBottom > maxY) maxY = y + padBottom;
    }

    const boxW = Math.max(120, maxX - minX);
    const boxH = Math.max(120, maxY - minY);
    const usableW = Math.max(200, width - 24);
    const usableH = Math.max(240, height - 38);
    const scale = Math.min(1.08, Math.max(0.42, Math.min(usableW / boxW, usableH / boxH)));
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const tx = width / 2 - cx * scale;
    const ty = (height - 14) / 2 - cy * scale;
    const transform = d3.zoomIdentity.translate(tx, ty).scale(scale);

    const sel = d3.select(svgEl);
    if (animate) {
      sel.transition().duration(360).ease(d3.easeCubicOut).call(zoomBehavior.transform, transform);
    } else {
      sel.call(zoomBehavior.transform, transform);
    }
  };

  // Track container dimensions via ResizeObserver for viewport-reflow when Companion drawer opens/closes
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let prevW = dimsRef.current.width;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      const w = Math.max(320, Math.round(rect.width));
      const h = Math.max(460, Math.round(rect.height));
      const widthChangedSignificantly = Math.abs(prevW - w) > 20;
      prevW = w;
      dimsRef.current = { width: w, height: h };
      setDims((prev) =>
        Math.abs(prev.width - w) > 4 || Math.abs(prev.height - h) > 4 ? { width: w, height: h } : prev,
      );
      if (widthChangedSignificantly) {
        requestAnimationFrame(() => fitGraphToViewport(true));
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Compute graph structure key so D3 simulation only rebuilds when topology or layer changes (never on theme toggle!)
  const graphData = useMemo(() => {
    if (layer === 'B') {
      const topDiscourse = discourseEdges.slice(0, 56);
      const termWeight = new Map<string, number>();
      for (const d of topDiscourse) {
        termWeight.set(d.term_a, (termWeight.get(d.term_a) ?? 0) + d.weight);
        termWeight.set(d.term_b, (termWeight.get(d.term_b) ?? 0) + d.weight);
      }
      const terms = Array.from(termWeight.keys()).sort();
      const simNodes: SimNode[] = terms.map((term, idx) => {
        const deg = termWeight.get(term) ?? 1;
        const angle = (idx / Math.max(1, terms.length)) * Math.PI * 2;
        return {
          id: term,
          label: term,
          type: 'discourse_term',
          provisional: false,
          isParadox: false,
          radius: Math.max(6, Math.min(18, 5 + Math.sqrt(deg) * 2.2)),
          communityId: 0,
          degree: deg,
          gloss: `Layer B discourse term · cumulative co-occurrence weight ${deg}`,
          x: 460 + Math.cos(angle) * 200,
          y: 280 + Math.sin(angle) * 160,
        };
      });
      const simLinks: SimLink[] = topDiscourse.map((d) => ({
        id: d.id,
        source: d.term_a,
        target: d.term_b,
        sourceId: d.term_a,
        targetId: d.term_b,
        type: 'CO_OCCURS',
        status: 'discourse',
        weight: d.weight,
      }));
      return { simNodes, simLinks };
    }

    const simNodes: SimNode[] = nodes.map((n) => {
      const comm = nodeToCommunity[n.id] ?? 0;
      const deg = degrees[n.id] ?? 0;
      const bw = betweenness[n.id] ?? 0;
      const radius =
        sizeMeasure === 'betweenness'
          ? Math.max(8, Math.min(22, 8 + bw * 34))
          : Math.max(8, Math.min(22, 7 + deg * 1.9));
      const seed = initialPositions[n.id];
      const gloss =
        typeof n.data?.gloss === 'string'
          ? n.data.gloss
          : typeof n.data?.thesis === 'string'
            ? n.data.thesis
            : typeof n.data?.question === 'string'
              ? n.data.question
              : typeof n.data?.statement === 'string'
                ? n.data.statement
                : `${n.type} node`;
      return {
        id: n.id,
        label: n.label,
        type: n.type,
        provisional: n.provisional,
        isParadox: n.type === 'paradox',
        radius,
        communityId: comm,
        degree: deg,
        gloss,
        x: seed ? seed.x * 0.9 : 460,
        y: seed ? seed.y * 0.85 : 280,
      };
    });

    const nodeIdSet = new Set(simNodes.map((n) => n.id));
    const simLinks: SimLink[] = edges
      .filter((e) => nodeIdSet.has(e.from) && nodeIdSet.has(e.to))
      .map((e) => ({
        id: e.id,
        source: e.from,
        target: e.to,
        sourceId: e.from,
        targetId: e.to,
        type: e.type,
        status: e.status,
        weight: 1,
        edgeRef: e,
      }));

    return { simNodes, simLinks };
  }, [
    layer,
    nodes,
    edges,
    discourseEdges,
    initialPositions,
    nodeToCommunity,
    degrees,
    betweenness,
    sizeMeasure,
  ]);

  // Compute matching set when an active Graph Lens is applied
  const lensMatchingIds = useMemo(() => {
    if (!activeLens || layer !== 'A') return null;
    const matchedNodes = new Set<string>();
    const matchedEdges = new Set<string>();
    const kw = activeLens.keyword?.toLowerCase().trim() ?? '';
    const pillars = new Set((activeLens.pillarIds ?? []).map((p) => p.toLowerCase()));
    const rels = new Set((activeLens.relationTypes ?? []).map((r) => r.toUpperCase()));

    for (const e of edges) {
      if (rels.size > 0 && rels.has(e.type.toUpperCase())) {
        matchedEdges.add(e.id);
        matchedNodes.add(e.from);
        matchedNodes.add(e.to);
      }
    }

    for (const n of nodes) {
      const pid = `p_${nodeToCommunity[n.id] ?? 0}`.toLowerCase();
      const hay = `${n.id} ${n.label} ${n.type} ${JSON.stringify(n.data ?? {})}`.toLowerCase();
      const pillarOk = pillars.size === 0 || pillars.has(pid) || pillars.has(n.id.toLowerCase());
      const kwOk = !kw || hay.includes(kw);
      if (rels.size === 0 && pillarOk && kwOk) {
        matchedNodes.add(n.id);
      } else if (rels.size > 0 && matchedNodes.has(n.id) && pillarOk && kwOk) {
        matchedNodes.add(n.id);
      }
    }

    if (rels.size === 0) {
      for (const e of edges) {
        if (matchedNodes.has(e.from) && matchedNodes.has(e.to)) {
          matchedEdges.add(e.id);
        }
      }
    }

    return { matchedNodes, matchedEdges };
  }, [activeLens, layer, nodes, edges, nodeToCommunity]);

  // Imperative camera API exposed to GraphSurface toolbar & Gemini 4.x tool calls
  useImperativeHandle(
    ref,
    () => ({
      focusNode(nodeId: string, scale = 1.45) {
        const svgEl = svgRef.current;
        const zoomBehavior = zoomBehaviorRef.current;
        const target = simNodesMapRef.current.get(nodeId);
        if (!svgEl || !zoomBehavior || !target || target.x == null || target.y == null) return;

        const { width, height } = dimsRef.current;
        const tx = width / 2 - target.x * scale;
        const ty = height / 2 - target.y * scale;
        const transform = d3.zoomIdentity.translate(tx, ty).scale(scale);
        d3.select(svgEl)
          .transition()
          .duration(480)
          .ease(d3.easeCubicOut)
          .call(zoomBehavior.transform, transform);
      },
      zoomIn() {
        const svgEl = svgRef.current;
        const zoomBehavior = zoomBehaviorRef.current;
        if (!svgEl || !zoomBehavior) return;
        d3.select(svgEl).transition().duration(220).call(zoomBehavior.scaleBy, 1.28);
      },
      zoomOut() {
        const svgEl = svgRef.current;
        const zoomBehavior = zoomBehaviorRef.current;
        if (!svgEl || !zoomBehavior) return;
        d3.select(svgEl).transition().duration(220).call(zoomBehavior.scaleBy, 0.78);
      },
      resetView() {
        // Release any user-pinned nodes cleanly and refit entire graph into viewport
        for (const n of simNodesMapRef.current.values()) {
          n.fx = null;
          n.fy = null;
        }
        fitGraphToViewport(true);
      },
      getZoom() {
        return currentZoomRef.current;
      },
    }),
    [],
  );

  // Mount & run D3 forceSimulation ONLY when graph topology or layer changes (never on theme toggle!)
  useEffect(() => {
    const svgEl = svgRef.current;
    if (!svgEl) return;

    const initialDark = isDarkRef.current;
    const initialTokens = initialDark ? THEME_PALETTE.dark : THEME_PALETTE.light;
    const width = dimsRef.current.width;
    const height = dimsRef.current.height;
    const svg = d3.select(svgEl);
    svg.selectAll('*').remove();

    const simNodes: SimNode[] = graphData.simNodes.map((n) => ({ ...n }));
    const simLinks: SimLink[] = graphData.simLinks.map((l) => ({ ...l }));
    simNodesMapRef.current = new Map(simNodes.map((n) => [n.id, n]));

    // Defs for subtle directional arrowhead
    const defs = svg.append('defs');
    defs
      .append('marker')
      .attr('id', 'nt-arrow')
      .attr('viewBox', '0 -4 8 8')
      .attr('refX', 16)
      .attr('refY', 0)
      .attr('markerWidth', 5)
      .attr('markerHeight', 5)
      .attr('orient', 'auto')
      .append('path')
      .attr('class', 'nt-arrow-path')
      .attr('d', 'M0,-3.5L7.5,0L0,3.5')
      .attr('fill', initialTokens.graphEdgeArrow)
      .attr('opacity', 0.72);

    const rootG = svg.append('g').attr('class', 'nt-zoom-root');
    const linkLayer = rootG.append('g').attr('class', 'nt-links');
    const nodeLayer = rootG.append('g').attr('class', 'nt-nodes');

    const zoomBehavior = d3
      .zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.35, 3.2])
      .on('zoom', (event) => {
        rootG.attr('transform', event.transform.toString());
        currentZoomRef.current = event.transform.k;
        onZoomChangeRef.current?.(event.transform.k);
      });

    zoomBehaviorRef.current = zoomBehavior;
    svg.call(zoomBehavior).on('dblclick.zoom', null);

    // Draw links
    const linkGroups = linkLayer
      .selectAll<SVGGElement, SimLink>('g.nt-link')
      .data(simLinks, (d) => d.id)
      .join('g')
      .attr('class', 'nt-link')
      .attr('data-edge-id', (d) => d.id)
      .style('cursor', layer === 'A' ? 'pointer' : 'default')
      .on('click', (event, d) => {
        if (layer === 'A' && d.edgeRef) {
          event.stopPropagation();
          onSelectEdgeRef.current(d.edgeRef);
        }
      })
      .on('mouseenter', (event, d) => {
        if (layer !== 'A' || !d.edgeRef) return;
        const rect = containerRef.current?.getBoundingClientRect();
        const src = simNodesMapRef.current.get(d.sourceId)?.label ?? d.sourceId;
        const tgt = simNodesMapRef.current.get(d.targetId)?.label ?? d.targetId;
        setHoveredInfo({
          title: `${src} → ${tgt}`,
          subtitle: `${d.type} · ${d.status}`,
          detail: d.edgeRef.warrant ?? d.edgeRef.scope_note ?? 'Click to inspect span evidence & provenance.',
          x: rect ? event.clientX - rect.left : 20,
          y: rect ? event.clientY - rect.top : 20,
        });
      })
      .on('mouseleave', () => setHoveredInfo(null));

    // Wide invisible hit line for effortless clicking
    linkGroups
      .append('line')
      .attr('class', 'nt-link-hit')
      .attr('stroke', 'transparent')
      .attr('stroke-width', 14);

    // Primary stroke (and secondary rail for disputed edges)
    linkGroups.each(function (d) {
      const g = d3.select(this);
      const baseColor = initialTokens.graphEdge;
      if (d.status === 'disputed') {
        g.append('line')
          .attr('class', 'nt-link-main-a')
          .attr('stroke', baseColor)
          .attr('stroke-width', 1.45);
        g.append('line')
          .attr('class', 'nt-link-main-b')
          .attr('stroke', baseColor)
          .attr('stroke-width', 1.45);
      } else {
        const dash =
          d.status === 'inferential'
            ? '6 4'
            : d.status === 'editorial'
              ? '2 4'
              : null;
        g.append('line')
          .attr('class', 'nt-link-main')
          .attr('stroke', baseColor)
          .attr(
            'stroke-width',
            layer === 'B' ? Math.max(1, Math.min(4.2, 0.7 + d.weight * 0.45)) : 1.35,
          )
          .attr('stroke-dasharray', dash)
          .attr('marker-end', layer === 'A' ? 'url(#nt-arrow)' : null);
      }
    });

    // Edge type pill label (shown for highlighted/selected edges)
    linkGroups
      .append('text')
      .attr('class', 'nt-link-label')
      .attr('text-anchor', 'middle')
      .attr('font-size', 9)
      .attr('font-family', 'ui-monospace, SFMono-Regular, Menlo, monospace')
      .attr('fill', initialTokens.accentPrimary)
      .attr('opacity', 0)
      .text((d) => d.type);

    // Draw nodes
    const nodeGroups = nodeLayer
      .selectAll<SVGGElement, SimNode>('g.nt-node')
      .data(simNodes, (d) => d.id)
      .join('g')
      .attr('class', 'nt-node')
      .attr('data-node-id', (d) => d.id)
      .attr('role', 'button')
      .attr('tabindex', 0)
      .attr('aria-label', (d) => `${d.label} (${d.type})`)
      .style('cursor', 'grab')
      .on('click', (event, d) => {
        if (layer === 'A') {
          event.stopPropagation();
          onSelectNodeRef.current(d.id);
        }
      })
      .on('keydown', (event, d) => {
        if (layer === 'A' && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          onSelectNodeRef.current(d.id);
        }
      })
      .on('dblclick', (event, d) => {
        event.stopPropagation();
        d.fx = null;
        d.fy = null;
        simulation.alphaTarget(0.08).restart();
        setTimeout(() => simulation.alphaTarget(0), 250);
      })
      .on('mouseenter', (event, d) => {
        const rect = containerRef.current?.getBoundingClientRect();
        setHoveredInfo({
          title: d.label,
          subtitle: `${d.type}${d.isParadox ? ' · resolution_blocked' : ''} · deg ${d.degree}`,
          detail: d.gloss,
          x: rect ? event.clientX - rect.left : 20,
          y: rect ? event.clientY - rect.top : 20,
        });
      })
      .on('mouseleave', () => setHoveredInfo(null));

    // Selection / companion pulse ring
    nodeGroups
      .append('circle')
      .attr('class', 'nt-node-halo')
      .attr('r', (d) => d.radius + 6)
      .attr('fill', 'none')
      .attr('stroke', initialTokens.graphHalo)
      .attr('stroke-width', 2)
      .attr('opacity', 0);

    // Paradox dashed outer ring (Schema 2.0.0)
    nodeGroups
      .filter((d) => d.isParadox)
      .append('circle')
      .attr('class', 'nt-paradox-ring')
      .attr('r', (d) => d.radius + 4.5)
      .attr('fill', 'none')
      .attr('stroke', initialTokens.graphParadoxRing)
      .attr('stroke-width', 1.8)
      .attr('stroke-dasharray', '4 3');

    // Main node circle
    nodeGroups
      .append('circle')
      .attr('class', 'nt-node-circle')
      .attr('r', (d) => d.radius)
      .attr('fill', (d) => resolveNodeFill(d, initialDark, layer))
      .attr('fill-opacity', (d) => (d.provisional ? 0.52 : 0.94))
      .attr('stroke', (d) =>
        d.provisional ? initialTokens.graphProvisional : initialTokens.graphCanvas,
      )
      .attr('stroke-width', (d) => (d.provisional ? 1.5 : 1.8))
      .attr('stroke-dasharray', (d) => (d.provisional ? '3 2' : null));

    // Clean scholarly label underneath node
    nodeGroups
      .append('text')
      .attr('class', 'nt-node-label')
      .attr('text-anchor', 'middle')
      .attr('dy', (d) => d.radius + 13)
      .attr('font-size', 10.5)
      .attr('font-weight', (d) => (d.isParadox || d.degree >= 5 ? 600 : 400))
      .attr('fill', initialTokens.graphLabel)
      .attr('paint-order', 'stroke')
      .attr('stroke', initialTokens.graphLabelHalo)
      .attr('stroke-width', 3.2)
      .attr('stroke-linejoin', 'round')
      .text((d) => (d.label.length > 26 ? `${d.label.slice(0, 24)}…` : d.label));

    // Configure D3 force simulation
    const simulation = d3
      .forceSimulation<SimNode>(simNodes)
      .force(
        'link',
        d3
          .forceLink<SimNode, SimLink>(simLinks)
          .id((d) => d.id)
          .distance((d) => {
            if (d.type === 'HAS_POLE' || d.type === 'CONTRASTS') return 68;
            if (d.type === 'RESONATES_WITH' || d.type === 'INCOMMENSURABLE_WITH') return 128;
            return 94;
          })
          .strength((d) => (d.type === 'HAS_POLE' || d.type === 'CONTRASTS' ? 0.75 : 0.42)),
      )
      .force('charge', d3.forceManyBody<SimNode>().strength(layer === 'B' ? -190 : -330))
      .force('center', d3.forceCenter(width / 2, height / 2))
      .force('x', d3.forceX<SimNode>(width / 2).strength(0.06))
      .force('y', d3.forceY<SimNode>(height / 2).strength(0.085))
      .force(
        'collide',
        d3.forceCollide<SimNode>((d) => d.radius + 26).iterations(3),
      );

    // Pre-tick 100 iterations synchronously so the graph opens settled and legible on first paint
    simulation.stop();
    for (let i = 0; i < 100; i++) {
      simulation.tick();
    }

    const updatePositions = () => {
      linkGroups.each(function (d) {
        const s = d.source as SimNode;
        const t = d.target as SimNode;
        if (s.x == null || s.y == null || t.x == null || t.y == null) return;
        const g = d3.select(this);
        g.select('line.nt-link-hit')
          .attr('x1', s.x)
          .attr('y1', s.y)
          .attr('x2', t.x)
          .attr('y2', t.y);

        if (d.status === 'disputed') {
          const dx = t.x - s.x;
          const dy = t.y - s.y;
          const len = Math.hypot(dx, dy) || 1;
          const nx = (-dy / len) * 2.5;
          const ny = (dx / len) * 2.5;
          g.select('line.nt-link-main-a')
            .attr('x1', s.x + nx)
            .attr('y1', s.y + ny)
            .attr('x2', t.x + nx)
            .attr('y2', t.y + ny);
          g.select('line.nt-link-main-b')
            .attr('x1', s.x - nx)
            .attr('y1', s.y - ny)
            .attr('x2', t.x - nx)
            .attr('y2', t.y - ny);
        } else {
          g.select('line.nt-link-main')
            .attr('x1', s.x)
            .attr('y1', s.y)
            .attr('x2', t.x)
            .attr('y2', t.y);
        }

        g.select('text.nt-link-label')
          .attr('x', (s.x + t.x) / 2)
          .attr('y', (s.y + t.y) / 2 - 5);
      });

      nodeGroups.attr('transform', (d) => `translate(${d.x ?? 0}, ${d.y ?? 0})`);
    };

    updatePositions();
    fitGraphToViewport(false);
    simulation.on('tick', updatePositions);
    simulation.alpha(0.12).restart();

    // Drag interaction (pin node while dragging)
    const dragBehavior = d3
      .drag<SVGGElement, SimNode>()
      .on('start', (event, d) => {
        if (!event.active) simulation.alphaTarget(0.22).restart();
        d.fx = d.x;
        d.fy = d.y;
      })
      .on('drag', (event, d) => {
        d.fx = event.x;
        d.fy = event.y;
      })
      .on('end', (event, d) => {
        if (!event.active) simulation.alphaTarget(0);
        // Keep pinned gently where user placed it (double-click unpins)
        d.fx = event.x;
        d.fy = event.y;
      });

    nodeGroups.call(dragBehavior);

    return () => {
      simulation.stop();
    };
  }, [graphData, layer]);

  // Recolor theme tokens, selection, path highlights, and Graph Lens dimming IN PLACE without restarting physics or resetting zoom/pan/pins!
  useEffect(() => {
    const svgEl = svgRef.current;
    if (!svgEl) return;
    const svg = d3.select(svgEl);
    const tokens = isDark ? THEME_PALETTE.dark : THEME_PALETTE.light;
    const hlColor = getHighlightColor(highlightStyle, isDark);
    const defaultEdgeColor = tokens.graphEdge;
    const hasPathHighlight = highlightedNodeIds.size > 0 || highlightedEdgeIds.size > 0;

    svg.select('path.nt-arrow-path').attr('fill', tokens.graphEdgeArrow);

    svg.selectAll<SVGGElement, SimNode>('g.nt-node').each(function (d) {
      const g = d3.select(this);
      const isSelected = selectedNodeId === d.id;
      const isHl = highlightedNodeIds.has(d.id);
      const lensDimmed = lensMatchingIds !== null && !lensMatchingIds.matchedNodes.has(d.id);
      const pathDimmed = hasPathHighlight && !isHl && !isSelected;

      const opacity = lensDimmed ? 0.14 : pathDimmed ? 0.32 : 1;
      g.transition().duration(180).attr('opacity', opacity);

      g.select('circle.nt-node-circle')
        .attr('fill', resolveNodeFill(d, isDark, layer))
        .attr('stroke', d.provisional ? tokens.graphProvisional : tokens.graphCanvas);

      g.select('circle.nt-paradox-ring').attr('stroke', tokens.graphParadoxRing);

      g.select('circle.nt-node-halo')
        .attr('stroke', isHl ? hlColor : tokens.graphHalo)
        .attr('opacity', isSelected || isHl ? 0.95 : 0);

      g.select('text.nt-node-label')
        .attr('fill', tokens.graphLabel)
        .attr('stroke', tokens.graphLabelHalo)
        .attr('font-weight', isSelected || isHl || d.isParadox ? 700 : d.degree >= 5 ? 600 : 400);
    });

    svg.selectAll<SVGGElement, SimLink>('g.nt-link').each(function (d) {
      const g = d3.select(this);
      const isSelected = selectedEdgeId === d.id;
      const isHl = highlightedEdgeIds.has(d.id);
      const lensDimmed = lensMatchingIds !== null && !lensMatchingIds.matchedEdges.has(d.id);
      const pathDimmed = hasPathHighlight && !isHl && !isSelected;
      const stroke = isSelected || isHl ? hlColor : defaultEdgeColor;
      const width =
        isSelected || isHl
          ? 2.6
          : layer === 'B'
            ? Math.max(1, Math.min(4.2, 0.7 + d.weight * 0.45))
            : 1.35;

      g.transition()
        .duration(180)
        .attr('opacity', lensDimmed ? 0.08 : pathDimmed ? 0.2 : 1);

      g.selectAll('line.nt-link-main, line.nt-link-main-a, line.nt-link-main-b')
        .attr('stroke', stroke)
        .attr('stroke-width', width);

      g.select('text.nt-link-label')
        .attr('fill', hlColor)
        .attr('opacity', isSelected || isHl ? 1 : 0);
    });
  }, [
    selectedNodeId,
    selectedEdgeId,
    highlightedNodeIds,
    highlightedEdgeIds,
    highlightStyle,
    lensMatchingIds,
    isDark,
    layer,
  ]);

  return (
    <div
      ref={containerRef}
      data-testid="d3-force-graph"
      className="relative h-[560px] w-full select-none overflow-hidden bg-graph-canvas transition-colors duration-150"
    >
      <svg
        ref={svgRef}
        width={dims.width}
        height={dims.height}
        className="w-full h-full block"
        role="img"
        aria-label={
          layer === 'A'
            ? 'D3 force-directed philosophical knowledge graph (Layer A assertions)'
            : 'D3 force-directed discourse co-occurrence graph (Layer B)'
        }
      />

      {/* Interactive hover tooltip */}
      {hoveredInfo && (
        <div
          className="pointer-events-none absolute z-20 max-w-xs px-3 py-2 rounded-md border border-border-strong nt-drawer-glass shadow-sm text-xs"
          style={{
            left: Math.min(Math.max(12, hoveredInfo.x + 14), Math.max(12, dims.width - 270)),
            top: Math.min(Math.max(12, hoveredInfo.y + 14), Math.max(12, dims.height - 96)),
          }}
        >
          <div className="font-semibold text-ink-primary leading-snug">
            {hoveredInfo.title}
          </div>
          <div className="font-mono-num text-[10px] text-accent-ink mt-0.5">
            {hoveredInfo.subtitle}
          </div>
          <div className="text-ink-secondary mt-1 line-clamp-2 leading-relaxed">
            {hoveredInfo.detail}
          </div>
        </div>
      )}

      {/* Subtle physics affordance cue */}
      <div className="pointer-events-none absolute bottom-2.5 right-3 text-[10px] font-mono-num text-ink-muted">
        D3 force-directed · drag node to pin · double-click to release · scroll to zoom
      </div>
    </div>
  );
});

export default ForceGraphCanvas;
