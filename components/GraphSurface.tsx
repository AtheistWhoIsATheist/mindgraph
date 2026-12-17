'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import {
  ArrowLeftRight,
  BookOpen,
  Box,
  ChevronLeft,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Command,
  Compass,
  Crosshair,
  Download,
  FileCode2,
  FileText,
  Flame,
  Focus,
  GitBranch,
  Info,
  Layers,
  Link2,
  Loader2,
  Maximize2,
  Minus,
  Network,
  Orbit,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Pin,
  PinOff,
  Play,
  Plus,
  RotateCcw,
  Route,
  Save,
  Search,
  SlidersHorizontal,
  Sparkles,
  Table2,
  Tag,
  X,
} from 'lucide-react';
import type { GraphLensFilter, HighlightStyle } from '@/lib/companion/types';
import { EDGE_STATUSES, EDGE_TYPES, NODE_TYPES, type EdgeStatus, type EdgeType } from '@/lib/schema';
import {
  buildCanonicalFromMarkdown,
  buildCanonicalFromWorkspace,
  CANONICAL_LAYOUT_SEED,
  type CanonicalEdge,
} from '@/lib/graph/model';
import {
  computeEgoNeighborhood,
  computeWorkbenchMetrics,
  findDialecticalPaths,
  type EgoHopDepth,
  type GraphLayoutPreset,
  type HeatMapMetric,
} from '@/lib/graph/analytics-workbench';
import { computeWikiLinkGraphDiff } from '@/lib/graph/wikilink-sync';
import { parseMarkdownHierarchy } from '@/lib/graph/markdown-parser';
import {
  buildVisibilityState,
  collapseAllBranches,
  collapseToDepth,
  computeBreadcrumbs,
  computeFocusSet,
  computeSearchMatches,
  expandAllBranches,
  getKeyboardNeighbor,
  toggleNodeCollapsed,
  type ArrowDirection,
} from '@/lib/graph/navigation';
import {
  exportGraphToJson,
  exportGraphToMarkdown,
  exportGraphToSvg,
} from '@/lib/graph/export';
import {
  type LabelDisplayMode,
  type PhysicsTelemetry,
} from '@/lib/graph/physics-engine';
import { sanitizeMetric } from '@/lib/graph/sanitize';
import { useActionFeedback } from '@/lib/ui/action-feedback';
import CosmicGraphCanvas, { type CosmicGraphHandle } from './CosmicGraphCanvas';
import { CommandPalette } from './CommandPalette';
import { ScholarlyMarkdownView } from './ScholarlyMarkdownView';
import {
  COMMUNITY_COLORS_DARK,
  COMMUNITY_COLORS_LIGHT,
  type EnrichedEdgeRecord,
  type SourceReaderTarget,
  type WorkspaceState,
} from './types';

const CosmicGraph3DCanvas = dynamic(() => import('./CosmicGraph3DCanvas'), {
  ssr: false,
  loading: () => (
    <div
      data-testid="cosmic-3d-loading"
      className="h-full w-full flex items-center justify-center bg-[#090C12] text-xs font-mono-num text-slate-400"
    >
      Initializing 3D orbital constellation…
    </div>
  ),
});

interface GraphSurfaceProps {
  state: WorkspaceState;
  isDark: boolean;
  onRefresh: (resolution?: number) => Promise<void>;
  onOpenSource: (target: SourceReaderTarget) => void;
  onJumpToSearch: (mode: 'locate' | 'traverse' | 'answer', payload: string) => void;
  activeNodeId?: string | null;
  onActiveNodeChange?: (nodeId: string | null) => void;
  onActiveEdgeChange?: (edgeId: string | null) => void;
  companionHighlightedNodeIds?: ReadonlySet<string>;
  companionHighlightedEdgeIds?: ReadonlySet<string>;
  companionHighlightStyle?: HighlightStyle;
  activeLens?: GraphLensFilter | null;
  onClearLens?: () => void;
  onClearCompanionHighlights?: () => void;
  focusCommand?: { nodeId: string; seq: number } | null;
  onZoomChange?: (zoom: number) => void;
}

type GraphWorkMode = 'A' | 'B' | 'markdown';
type ViewMode = 'graph' | 'table';
type SizeMeasure = 'degree' | 'betweenness';
type RightPanelMode = 'inspector' | 'brokers' | 'holes' | 'bias';
type TableEntityKind = 'edges' | 'nodes' | 'quotes' | 'sources';

const LABEL_MODE_CYCLE: LabelDisplayMode[] = ['auto', 'all', 'minimal'];

function formatLabelModeTitle(mode: LabelDisplayMode): string {
  if (mode === 'all') return 'All';
  if (mode === 'minimal') return 'Min';
  return 'Auto';
}

function downloadTextBlob(content: string, filename: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function downloadDataUrl(dataUrl: string, filename: string) {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  a.click();
}

export default function GraphSurface({
  state,
  isDark,
  onRefresh,
  onOpenSource,
  onJumpToSearch,
  activeNodeId,
  onActiveNodeChange,
  onActiveEdgeChange,
  companionHighlightedNodeIds,
  companionHighlightedEdgeIds,
  companionHighlightStyle = 'synthesis',
  activeLens = null,
  onClearLens,
  onClearCompanionHighlights,
  focusCommand,
  onZoomChange,
}: GraphSurfaceProps) {
  const { notify } = useActionFeedback();
  const [graphMode, setGraphMode] = useState<GraphWorkMode>('A');
  const [renderMode, setRenderMode] = useState<'3d' | '2d'>('3d');
  const [autoOrbit, setAutoOrbit] = useState<boolean>(false);
  const [viewMode, setViewMode] = useState<ViewMode>('graph');
  const [sizeMeasure, setSizeMeasure] = useState<SizeMeasure>('degree');
  const [statusFilter, setStatusFilter] = useState<'all' | EdgeStatus>('all');
  const [nodeTypeFilter, setNodeTypeFilter] = useState<'all' | string>('all');
  const [isolatedOnly, setIsolatedOnly] = useState(false);
  const [showExplicitFilaments, setShowExplicitFilaments] = useState(true);
  const [showLatentFilaments, setShowLatentFilaments] = useState(true);
  const [labelMode, setLabelMode] = useState<LabelDisplayMode>('auto');
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  // Floating HUD drawers & popovers
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [analysisOpen, setAnalysisOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [legendOpen, setLegendOpen] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [rightTab, setRightTab] = useState<RightPanelMode>('inspector');
  const [nodeInspectorSubTab, setNodeInspectorSubTab] = useState<'overview' | 'notes'>('overview');
  const [resolutionDraft, setResolutionDraft] = useState(state.config.resolution);

  // Philosophical Workstation Analytics & Lenses (3D & 2D Parity)
  const [layoutPreset, setLayoutPreset] = useState<GraphLayoutPreset>('force');
  const [heatMapMetric, setHeatMapMetric] = useState<HeatMapMetric>('none');
  const [egoHopDepth, setEgoHopDepth] = useState<EgoHopDepth>(null);
  const [pathfindingMode, setPathfindingMode] = useState(false);
  const [pathSourceId, setPathSourceId] = useState<string | null>(null);
  const [pathTargetId, setPathTargetId] = useState<string | null>(null);

  // Live physics telemetry from CosmicPhysicsEngine
  const [physicsTelemetry, setPhysicsTelemetry] = useState<PhysicsTelemetry>({
    status: 'SIMULATING',
    alpha: 1,
    fps: 60,
    nodeCount: 0,
    edgeCount: 0,
    tickCount: 0,
    pinnedCount: 0,
  });
  const [pinnedNodeIds, setPinnedNodeIds] = useState<Set<string>>(() => new Set());

  // Document-level Markdown hierarchy drill-down & debounced Live Editor state (vault stays immutable)
  const [selectedDocSourceId, setSelectedDocSourceId] = useState<string>(state.sources[0]?.id ?? '');
  const [docVaultText, setDocVaultText] = useState<string>('');
  const [docDraftText, setDocDraftText] = useState<string>('');
  const [docMarkdownText, setDocMarkdownText] = useState<string>('');
  const [docSourcePath, setDocSourcePath] = useState<string>('');
  const [docLoading, setDocLoading] = useState<boolean>(false);
  const [docError, setDocError] = useState<string | null>(null);
  const [liveEditorOpen, setLiveEditorOpen] = useState<boolean>(false);

  // Selection, Multi-Selection (Shift+Click Synthesis), Focus, Collapse & Non-Mutating Search
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(() => {
    const provisionalIds = new Set(state.nodes.filter((n) => n.provisional).map((n) => n.id));
    const nonProvisional = state.edges.filter(
      (e) => !provisionalIds.has(e.from) && !provisionalIds.has(e.to),
    );
    return (
      nonProvisional.find((e) => e.type === 'CRITIQUES' && e.status === 'disputed')?.id ??
      nonProvisional.find((e) => e.type === 'CRITIQUES' || e.type === 'RESONATES_WITH')?.id ??
      nonProvisional[0]?.id ??
      state.edges[0]?.id ??
      null
    );
  });
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(activeNodeId ?? null);
  const [selectedNodeIds, setSelectedNodeIds] = useState<string[]>(() =>
    activeNodeId ? [activeNodeId] : [],
  );
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);

  // Constructive Synthesis Workbench form state
  const [synthTitle, setSynthTitle] = useState('');
  const [synthSummary, setSynthSummary] = useState('');
  const [synthContent, setSynthContent] = useState('');
  const [synthEraYear, setSynthEraYear] = useState('');
  const [synthBusy, setSynthBusy] = useState(false);

  // Node Scholarly Notes + [[relation::Title]] WikiLink Studio state (keyed by nodeId to avoid effect-driven resets)
  const [noteDraftByNode, setNoteDraftByNode] = useState<{
    nodeId: string | null;
    text: string;
  }>({ nodeId: null, text: '' });
  const [noteViewMode, setNoteViewMode] = useState<'split' | 'edit' | 'preview'>('split');
  const [noteBusy, setNoteBusy] = useState(false);

  const [highlightedEdgeIds, setHighlightedEdgeIds] = useState<Set<string>>(new Set());
  const [highlightedNodeIds, setHighlightedNodeIds] = useState<Set<string>>(new Set());
  const cosmicGraphRef = useRef<CosmicGraphHandle | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Edge correction forms
  const [correctionAction, setCorrectionAction] = useState<
    null | 'contest' | 'annotate' | 'supersede' | 'retire'
  >(null);
  const [correctionNote, setCorrectionNote] = useState('');
  const [supersedeType, setSupersedeType] = useState<EdgeType>('CRITIQUES');
  const [supersedeStatus, setSupersedeStatus] = useState<EdgeStatus>('editorial');
  const [supersedeScope, setSupersedeScope] = useState('');
  const [correctionBusy, setCorrectionBusy] = useState(false);
  const [correctionMsg, setCorrectionMsg] = useState<string | null>(null);

  // Synchronized table state
  const [tableKind, setTableKind] = useState<TableEntityKind>('edges');
  const [tableQuery, setTableQuery] = useState('');

  const palette = isDark ? COMMUNITY_COLORS_DARK : COMMUNITY_COLORS_LIGHT;
  const nodeMap = useMemo(() => new Map(state.nodes.map((n) => [n.id, n])), [state.nodes]);

  const activeAnalysisCount = useMemo(() => {
    let n = 0;
    if (layoutPreset !== 'force') n++;
    if (heatMapMetric !== 'none') n++;
    if (egoHopDepth !== null) n++;
    if (pathfindingMode) n++;
    return n;
  }, [egoHopDepth, heatMapMetric, layoutPreset, pathfindingMode]);

  const activeFilterCount = useMemo(() => {
    let n = 0;
    if (sizeMeasure !== 'degree') n++;
    if (statusFilter !== 'all') n++;
    if (nodeTypeFilter !== 'all') n++;
    if (isolatedOnly) n++;
    if (!showExplicitFilaments) n++;
    if (!showLatentFilaments) n++;
    if (collapsedIds.size > 0) n++;
    if (reducedMotion) n++;
    return n;
  }, [
    collapsedIds.size,
    isolatedOnly,
    nodeTypeFilter,
    reducedMotion,
    showExplicitFilaments,
    showLatentFilaments,
    sizeMeasure,
    statusFilter,
  ]);

  // Listen to OS prefers-reduced-motion changes & auto-collapse Legend on viewports < 900px
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => {
      if (window.innerWidth < 900) {
        setLegendOpen(false);
      }
    };
    window.addEventListener('resize', onResize);
    if (!window.matchMedia) {
      return () => window.removeEventListener('resize', onResize);
    }
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const handler = (ev: MediaQueryListEvent) => setReducedMotion(ev.matches);
    mq.addEventListener('change', handler);
    return () => {
      window.removeEventListener('resize', onResize);
      mq.removeEventListener('change', handler);
    };
  }, []);

  // Load vault Markdown when Document Outline drill-down mode is active
  useEffect(() => {
    if (graphMode !== 'markdown') return;
    const srcId = selectedDocSourceId || state.sources[0]?.id;
    if (!srcId) return;
    let cancelled = false;
    const loadSourceMarkdown = async () => {
      await Promise.resolve();
      if (cancelled) return;
      setDocLoading(true);
      setDocError(null);
      try {
        const res = await fetch(`/api/source/${encodeURIComponent(srcId)}`);
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || 'Failed to read immutable vault source.');
        if (!cancelled) {
          const loaded = String(json.rawText ?? json.text ?? '');
          setDocVaultText(loaded);
          setDocDraftText(loaded);
          setDocMarkdownText(loaded);
          setDocSourcePath(String(json.source?.path ?? json.source?.title ?? 'source.md'));
        }
      } catch (err) {
        if (!cancelled) {
          setDocError(err instanceof Error ? err.message : 'Unable to load source Markdown.');
        }
      } finally {
        if (!cancelled) setDocLoading(false);
      }
    };
    void loadSourceMarkdown();
    return () => {
      cancelled = true;
    };
  }, [graphMode, selectedDocSourceId, state.sources]);

  // Debounced (160ms) Live Markdown Scratchpad sync -> updates parsed tree without resetting zoom/pan/focus
  useEffect(() => {
    if (graphMode !== 'markdown') return;
    if (docDraftText === docMarkdownText) return;
    const timer = window.setTimeout(() => {
      setDocMarkdownText(docDraftText);
    }, 160);
    return () => window.clearTimeout(timer);
  }, [docDraftText, docMarkdownText, graphMode]);

  // Conceptual Layer A nodes (preserves every orphan node; filters respect user selections)
  const conceptualNodes = useMemo(() => {
    const isolatedSet = new Set(state.analytics.isolatedNodeIds);
    return state.nodes.filter((n) => {
      if (n.type === 'quote' || n.type === 'source' || n.type === 'decision') return false;
      if (nodeTypeFilter !== 'all' && n.type !== nodeTypeFilter) return false;
      if (isolatedOnly && !isolatedSet.has(n.id)) return false;
      return true;
    });
  }, [state.nodes, state.analytics.isolatedNodeIds, nodeTypeFilter, isolatedOnly]);

  const conceptualNodeIds = useMemo(
    () => new Set(conceptualNodes.map((n) => n.id)),
    [conceptualNodes],
  );

  const conceptualEdges = useMemo(() => {
    return state.edges.filter((e) => {
      if (!conceptualNodeIds.has(e.from) || !conceptualNodeIds.has(e.to)) return false;
      if (statusFilter !== 'all' && e.status !== statusFilter) return false;
      return true;
    });
  }, [state.edges, conceptualNodeIds, statusFilter]);

  // 1. CanonicalCorpusModel (Read-Only Ground Truth)
  const canonicalModel = useMemo(() => {
    if (graphMode === 'markdown') {
      const activeSrc = state.sources.find(
        (s) => s.id === (selectedDocSourceId || state.sources[0]?.id),
      );
      const parsed = parseMarkdownHierarchy(docMarkdownText, {
        sourcePath: docSourcePath || activeSrc?.path || 'document.md',
        fallbackTitle: activeSrc?.title || 'Document Outline',
      });
      return buildCanonicalFromMarkdown(parsed);
    }

    return buildCanonicalFromWorkspace({
      layer: graphMode === 'B' ? 'B' : 'A',
      nodes: conceptualNodes,
      edges: conceptualEdges,
      discourseEdges: state.discourseEdges,
      nodeToCommunity: state.analytics.nodeToCommunity,
      degrees: state.analytics.degrees,
      betweenness: state.analytics.betweenness,
      sizeMeasure,
    });
  }, [
    conceptualEdges,
    conceptualNodes,
    docMarkdownText,
    docSourcePath,
    graphMode,
    selectedDocSourceId,
    sizeMeasure,
    state.analytics.betweenness,
    state.analytics.degrees,
    state.analytics.nodeToCommunity,
    state.discourseEdges,
    state.sources,
  ]);

  // 2. Non-Mutating Search, Visibility, Focus & Breadcrumbs
  const searchMatches = useMemo(
    () => computeSearchMatches(canonicalModel, searchQuery),
    [canonicalModel, searchQuery],
  );

  const safeMatchIdx = searchMatches.length > 0 ? activeMatchIdx % searchMatches.length : 0;
  const activeSearchMatchId = searchMatches.length > 0 ? searchMatches[safeMatchIdx] : null;
  const searchMatchSet = useMemo(() => new Set(searchMatches), [searchMatches]);

  const visibility = useMemo(
    () => buildVisibilityState(canonicalModel, collapsedIds, searchMatches),
    [canonicalModel, collapsedIds, searchMatches],
  );

  const focusSet = useMemo(
    () => computeFocusSet(canonicalModel, focusedNodeId),
    [canonicalModel, focusedNodeId],
  );

  const breadcrumbs = useMemo(
    () => computeBreadcrumbs(canonicalModel, focusedNodeId ?? selectedNodeId),
    [canonicalModel, focusedNodeId, selectedNodeId],
  );

  const visibleEdgeKinds = useMemo(() => {
    const s = new Set<string>();
    if (showExplicitFilaments) {
      s.add('explicit_citation');
      s.add('hierarchy');
      s.add('wiki_link');
      s.add('provenance');
    }
    if (showLatentFilaments || graphMode === 'B') {
      s.add('latent_link');
    }
    return s;
  }, [graphMode, showExplicitFilaments, showLatentFilaments]);

  // Merge local trace highlights + Dialectical Companion highlight_path sets
  const mergedHighlightedNodeIds = useMemo(() => {
    const s = new Set<string>(highlightedNodeIds);
    if (companionHighlightedNodeIds) {
      for (const id of companionHighlightedNodeIds) s.add(id);
    }
    return s;
  }, [highlightedNodeIds, companionHighlightedNodeIds]);

  const mergedHighlightedEdgeIds = useMemo(() => {
    const s = new Set<string>(highlightedEdgeIds);
    if (companionHighlightedEdgeIds) {
      for (const id of companionHighlightedEdgeIds) s.add(id);
    }
    return s;
  }, [highlightedEdgeIds, companionHighlightedEdgeIds]);

  // 2b. Workstation Analytics: PageRank/Betweenness/Degree Heat-Maps, Dialectical Pathfinding, Ego-Network Hops
  const workbenchMetrics = useMemo(
    () => computeWorkbenchMetrics(canonicalModel.nodes, canonicalModel.edges),
    [canonicalModel.edges, canonicalModel.nodes],
  );

  const dialecticalPath = useMemo(() => {
    if (!pathfindingMode || !pathSourceId || !pathTargetId) return null;
    return findDialecticalPaths(
      pathSourceId,
      pathTargetId,
      canonicalModel.nodes,
      canonicalModel.edges,
      5,
      12,
    );
  }, [canonicalModel.edges, canonicalModel.nodes, pathSourceId, pathTargetId, pathfindingMode]);

  const selectedNodeIdSet = useMemo(() => new Set(selectedNodeIds), [selectedNodeIds]);

  const egoNeighborhood = useMemo(() => {
    const seeds =
      selectedNodeIds.length > 0
        ? selectedNodeIds
        : selectedNodeId
          ? [selectedNodeId]
          : [];
    return computeEgoNeighborhood(seeds, egoHopDepth, canonicalModel.edges);
  }, [canonicalModel.edges, egoHopDepth, selectedNodeId, selectedNodeIds]);

  // Execute imperative camera focus when Dialectical Companion triggers focus_node or a citation pill is clicked
  const lastFocusSeqRef = useRef<number>(0);
  useEffect(() => {
    if (!focusCommand || focusCommand.seq === lastFocusSeqRef.current) return;
    lastFocusSeqRef.current = focusCommand.seq;
    const nodeId = focusCommand.nodeId;
    if (!nodeMap.has(nodeId)) return;
    queueMicrotask(() => {
      setGraphMode('A');
      setViewMode('graph');
      setSelectedNodeId(nodeId);
      setSelectedNodeIds([nodeId]);
      setSelectedEdgeId(null);
      setRightTab('inspector');
      setInspectorOpen(true);
      cosmicGraphRef.current?.focusNode(nodeId, 1.48);
    });
  }, [focusCommand, nodeMap]);

  const selectedEdge: EnrichedEdgeRecord | null = useMemo(
    () => state.edges.find((e) => e.id === selectedEdgeId) ?? null,
    [state.edges, selectedEdgeId],
  );
  const selectedCanonicalEdge: CanonicalEdge | null = useMemo(
    () => (selectedEdgeId ? canonicalModel.edgeById.get(selectedEdgeId) ?? null : null),
    [canonicalModel.edgeById, selectedEdgeId],
  );
  const selectedNode = useMemo(
    () => (selectedNodeId ? nodeMap.get(selectedNodeId) ?? null : null),
    [nodeMap, selectedNodeId],
  );
  const selectedCanonicalNode = useMemo(
    () => (selectedNodeId ? canonicalModel.byId.get(selectedNodeId) ?? null : null),
    [canonicalModel.byId, selectedNodeId],
  );

  // Derive active node Markdown draft cleanly without effect-driven setState cascades
  const defaultNodeMarkdown = useMemo(() => {
    if (!selectedNodeId) return '';
    const raw = selectedNode?.data?.notes_markdown;
    if (typeof raw === 'string' && raw.length > 0) return raw;
    return selectedCanonicalNode?.gloss ?? '';
  }, [selectedCanonicalNode?.gloss, selectedNode?.data?.notes_markdown, selectedNodeId]);

  const noteDraft =
    noteDraftByNode.nodeId === selectedNodeId ? noteDraftByNode.text : defaultNodeMarkdown;

  const setNoteDraft = useCallback(
    (updater: string | ((prev: string) => string)) => {
      setNoteDraftByNode((prev) => {
        const current = prev.nodeId === selectedNodeId ? prev.text : defaultNodeMarkdown;
        const nextText = typeof updater === 'function' ? updater(current) : updater;
        return { nodeId: selectedNodeId, text: nextText };
      });
    },
    [defaultNodeMarkdown, selectedNodeId],
  );

  const activeWikiDiff = useMemo(() => {
    if (!selectedNode) return null;
    return computeWikiLinkGraphDiff(
      {
        id: selectedNode.id,
        label: selectedNode.label,
        canonicalKey: selectedNode.canonical_key,
      },
      noteDraft,
      state.nodes
        .filter((n) => n.type !== 'quote' && n.type !== 'source' && n.type !== 'decision')
        .map((n) => ({ id: n.id, label: n.label, canonicalKey: n.canonical_key })),
      state.edges.map((e) => ({ from: e.from, to: e.to, type: e.type, retired: e.retired })),
    );
  }, [noteDraft, selectedNode, state.edges, state.nodes]);

  const wikiLookupNodes = useMemo(
    () =>
      state.nodes
        .filter((n) => n.type !== 'quote' && n.type !== 'source' && n.type !== 'decision')
        .map((n) => ({ id: n.id, label: n.label, canonicalKey: n.canonical_key })),
    [state.nodes],
  );

  const handleResolutionCommit = async (val: number) => {
    setResolutionDraft(val);
    await onRefresh(val);
    notify({
      severity: 'info',
      title: `Cluster resolution ${val.toFixed(1)}`,
      detail: 'Community modularity recomputed.',
      dedupeKey: 'graph-resolution',
    });
  };

  const handleCycleLabelMode = useCallback(() => {
    const idx = LABEL_MODE_CYCLE.indexOf(labelMode);
    const next = LABEL_MODE_CYCLE[(idx + 1) % LABEL_MODE_CYCLE.length];
    setLabelMode(next);
    notify({
      severity: 'info',
      title: `Labels: ${formatLabelModeTitle(next)}`,
      detail:
        next === 'all'
          ? 'Showing every visible node label.'
          : next === 'minimal'
            ? 'Showing only focal & hub labels.'
            : 'Collision-solved automatic labels active.',
      dedupeKey: 'graph-label-mode',
    });
  }, [labelMode, notify]);

  const handleTogglePhysics = useCallback(() => {
    const willPause = physicsTelemetry.status !== 'PAUSED';
    cosmicGraphRef.current?.togglePhysics();
    notify({
      severity: 'info',
      title: willPause ? 'Physics paused' : 'Physics resumed',
      detail: willPause
        ? 'Force simulation frozen; orbs remain draggable.'
        : 'Force simulation running.',
      dedupeKey: 'graph-physics-toggle',
    });
  }, [notify, physicsTelemetry.status]);

  const handleReheatPhysics = useCallback(() => {
    cosmicGraphRef.current?.reheatPhysics();
    notify({
      severity: 'info',
      title: 'Physics reheated',
      detail: 'Injected kinetic energy to re-settle clusters.',
      dedupeKey: 'graph-physics-reheat',
    });
  }, [notify]);

  const handleTogglePinSelected = useCallback(
    (nodeId: string) => {
      const pinned = cosmicGraphRef.current?.togglePinNode(nodeId) ?? false;
      setPinnedNodeIds((prev) => {
        const next = new Set(prev);
        if (pinned) next.add(nodeId);
        else next.delete(nodeId);
        return next;
      });
      const label = canonicalModel.byId.get(nodeId)?.label ?? nodeId;
      notify({
        severity: 'info',
        title: pinned ? `Pinned "${label}"` : `Unpinned "${label}"`,
        detail: pinned ? 'Locked in spatial layout.' : 'Released back to force simulation.',
        dedupeKey: 'graph-pin-node',
      });
    },
    [canonicalModel.byId, notify],
  );

  const handleSelectEdge = useCallback(
    (edge: EnrichedEdgeRecord) => {
      setSelectedEdgeId(edge.id);
      setSelectedNodeId(null);
      onActiveEdgeChange?.(edge.id);
      setRightTab('inspector');
      setInspectorOpen(true);
      setCorrectionAction(null);
      setCorrectionMsg(null);
      setSupersedeType(edge.type);
      setSupersedeStatus(edge.status);
      setSupersedeScope(edge.scope_note ?? '');
    },
    [onActiveEdgeChange],
  );

  const handleSelectCanonicalEdge = useCallback(
    (edge: CanonicalEdge) => {
      if (edge.edgeRef) {
        handleSelectEdge(edge.edgeRef);
      } else {
        setSelectedEdgeId(edge.id);
        setSelectedNodeId(null);
        setRightTab('inspector');
        setInspectorOpen(true);
      }
    },
    [handleSelectEdge],
  );

  const handleSelectNode = useCallback(
    (nodeId: string, options?: { shiftKey?: boolean }) => {
      const label = canonicalModel.byId.get(nodeId)?.label ?? nodeId;

      if (pathfindingMode) {
        if (!pathSourceId || (pathSourceId && pathTargetId)) {
          setPathSourceId(nodeId);
          setPathTargetId(null);
          setSelectedNodeId(nodeId);
          setSelectedNodeIds([nodeId]);
          setSelectedEdgeId(null);
          notify({
            severity: 'info',
            title: `Pathfinder source: ${label}`,
            detail: 'Click a second node to trace shortest path & parallel dialectical chains.',
            dedupeKey: 'graph-pathfinder',
          });
        } else if (pathSourceId === nodeId) {
          setPathSourceId(null);
          setPathTargetId(null);
          notify({
            severity: 'info',
            title: 'Cleared Pathfinder source',
            dedupeKey: 'graph-pathfinder',
          });
        } else {
          setPathTargetId(nodeId);
          setSelectedNodeId(nodeId);
          setSelectedNodeIds([pathSourceId, nodeId]);
          setSelectedEdgeId(null);
          const srcLabel = canonicalModel.byId.get(pathSourceId)?.label ?? pathSourceId;
          notify({
            severity: 'success',
            title: `Dialectical paths: ${srcLabel} → ${label}`,
            detail: 'Shortest path highlighted in amber; parallel chains in emerald.',
            dedupeKey: 'graph-pathfinder',
          });
        }
        if (nodeMap.has(nodeId)) onActiveNodeChange?.(nodeId);
        onActiveEdgeChange?.(null);
        setRightTab('inspector');
        setInspectorOpen(true);
        return;
      }

      if (options?.shiftKey) {
        setSelectedNodeIds((prev) => {
          const exists = prev.includes(nodeId);
          const next = exists ? prev.filter((id) => id !== nodeId) : [...prev, nodeId];
          if (next.length >= 2) {
            notify({
              severity: 'info',
              title: `Synthesis Workbench (${next.length} nodes selected)`,
              detail: 'Compare parent concepts side-by-side in Inspector to forge a synthesis.',
              dedupeKey: 'graph-synthesis-select',
            });
          }
          return next;
        });
        setSelectedNodeId(nodeId);
        setSelectedEdgeId(null);
        if (nodeMap.has(nodeId)) onActiveNodeChange?.(nodeId);
        onActiveEdgeChange?.(null);
        setRightTab('inspector');
        setInspectorOpen(true);
        setCorrectionAction(null);
        setCorrectionMsg(null);
        return;
      }

      setSelectedNodeId(nodeId);
      setSelectedNodeIds([nodeId]);
      setSelectedEdgeId(null);
      if (nodeMap.has(nodeId)) {
        onActiveNodeChange?.(nodeId);
      }
      onActiveEdgeChange?.(null);
      setRightTab('inspector');
      setInspectorOpen(true);
      setCorrectionAction(null);
      setCorrectionMsg(null);
    },
    [
      canonicalModel.byId,
      nodeMap,
      notify,
      onActiveEdgeChange,
      onActiveNodeChange,
      pathSourceId,
      pathTargetId,
      pathfindingMode,
    ],
  );

  const handleToggleCompareNode = useCallback(
    (nodeId: string) => {
      setSelectedNodeIds((prev) => {
        const exists = prev.includes(nodeId);
        const next = exists ? prev.filter((id) => id !== nodeId) : [...prev, nodeId];
        if (next.length >= 2) {
          notify({
            severity: 'info',
            title: `Synthesis Workbench (${next.length} nodes)`,
            detail: 'Side-by-side comparison open in Inspector.',
            dedupeKey: 'graph-synthesis-select',
          });
        }
        return next;
      });
      setSelectedEdgeId(null);
      setRightTab('inspector');
      setInspectorOpen(true);
    },
    [notify],
  );

  const handleSelectLayoutPreset = useCallback(
    (preset: GraphLayoutPreset) => {
      setLayoutPreset(preset);
      const names: Record<GraphLayoutPreset, string> = {
        force: 'Force-Directed Orbital',
        radial: 'Radial Synthesis Rings',
        dialectical: 'Dialectical Hierarchy',
        temporal: 'Temporal Lineage',
      };
      notify({
        severity: 'info',
        title: `Layout: ${names[preset]}`,
        detail: 'Smooth continuous target-force transition active.',
        dedupeKey: 'graph-layout-preset',
      });
    },
    [notify],
  );

  const handleSelectHeatMap = useCallback(
    (metric: HeatMapMetric) => {
      setHeatMapMetric(metric);
      const names: Record<HeatMapMetric, string> = {
        none: 'Off (Categorical)',
        pagerank: 'Influence (PageRank)',
        betweenness: 'Bridge Score (Betweenness)',
        degree: 'Connections (Degree)',
      };
      notify({
        severity: 'info',
        title: `Heat-Map: ${names[metric]}`,
        detail:
          metric === 'none'
            ? 'Restored philosophical category colors.'
            : 'Node radius & luminance scaled to topological score.',
        dedupeKey: 'graph-heatmap',
      });
    },
    [notify],
  );

  const handleTogglePathfinder = useCallback(() => {
    setPathfindingMode((prev) => {
      const next = !prev;
      if (!next) {
        setPathSourceId(null);
        setPathTargetId(null);
        notify({
          severity: 'info',
          title: 'Exited Dialectical Pathfinder',
          dedupeKey: 'graph-pathfinder',
        });
      } else {
        const seedSource = selectedNodeId && canonicalModel.byId.has(selectedNodeId) ? selectedNodeId : null;
        setPathSourceId(seedSource);
        setPathTargetId(null);
        notify({
          severity: 'info',
          title: seedSource
            ? `Pathfinder active (source: ${canonicalModel.byId.get(seedSource)?.label ?? seedSource})`
            : 'Dialectical Pathfinder active',
          detail: seedSource
            ? 'Click a target node to illuminate shortest path & parallel chains.'
            : 'Click Source node, then Target node on the graph.',
          dedupeKey: 'graph-pathfinder',
        });
      }
      return next;
    });
  }, [canonicalModel.byId, notify, selectedNodeId]);

  const handleForgeSynthesis = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedNodeIds.length < 2 || synthBusy) return;
    setSynthBusy(true);
    try {
      const parsedEra = synthEraYear.trim() ? Number(synthEraYear.trim()) : null;
      const res = await fetch('/api/graph/synthesize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          parentIds: selectedNodeIds,
          title: synthTitle.trim(),
          summary: synthSummary.trim(),
          content: synthContent.trim() || synthSummary.trim(),
          eraYear: parsedEra !== null && Number.isFinite(parsedEra) ? parsedEra : null,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to forge synthesis node.');

      await onRefresh(resolutionDraft);
      const newId = String(json.node?.id ?? '');
      setSynthTitle('');
      setSynthSummary('');
      setSynthContent('');
      setSynthEraYear('');
      if (newId) {
        setSelectedNodeId(newId);
        setSelectedNodeIds([newId]);
        setSelectedEdgeId(null);
        window.setTimeout(() => cosmicGraphRef.current?.focusNode(newId, 1.48), 80);
      }
      notify({
        severity: 'success',
        title: `Forged synthesis "${json.node?.label ?? synthTitle}"`,
        detail: `Persisted to SQLite with ${(json.edgeIds ?? []).length} parent synthesis edges & decision node.`,
        dedupeKey: 'graph-forge-synthesis',
      });
    } catch (err) {
      notify({
        severity: 'error',
        title: 'Synthesis forge failed',
        detail: err instanceof Error ? err.message : 'Unable to persist synthesis node.',
      });
    } finally {
      setSynthBusy(false);
    }
  };

  const handleSaveOrSyncNotes = async (saveOnly: boolean) => {
    if (!selectedNode || noteBusy) return;
    setNoteBusy(true);
    try {
      const res = await fetch('/api/graph/wikilinks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceNodeId: selectedNode.id,
          markdown: noteDraft,
          saveOnly,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to sync WikiLinks.');
      await onRefresh(resolutionDraft);
      if (saveOnly) {
        notify({
          severity: 'success',
          title: `Saved notes for "${selectedNode.label}"`,
          detail: 'Persisted to SQLite (immutable vault untouched).',
          dedupeKey: 'graph-notes-sync',
        });
      } else {
        const addedNodes = Array.isArray(json.createdNodes) ? json.createdNodes.length : 0;
        const addedEdges = Array.isArray(json.createdEdges) ? json.createdEdges.length : 0;
        notify({
          severity: 'success',
          title:
            addedNodes === 0 && addedEdges === 0
              ? 'WikiLinks already synchronized'
              : `Synced +${addedNodes} node${addedNodes === 1 ? '' : 's'}, +${addedEdges} edge${addedEdges === 1 ? '' : 's'}`,
          detail: `${json.totalParsedLinks ?? 0} [[WikiLink]] reference${(json.totalParsedLinks ?? 0) === 1 ? '' : 's'} verified in SQLite.`,
          dedupeKey: 'graph-notes-sync',
        });
      }
    } catch (err) {
      notify({
        severity: 'error',
        title: saveOnly ? 'Could not save notes' : 'WikiLink sync failed',
        detail: err instanceof Error ? err.message : 'Operation failed.',
      });
    } finally {
      setNoteBusy(false);
    }
  };

  const handleCreateNodeFromPalette = useCallback(
    async (title: string) => {
      const res = await fetch('/api/graph/node', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, nodeType: 'concept' }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify({
          severity: 'error',
          title: 'Could not create node',
          detail: json.error || 'Failed to create concept node.',
        });
        return;
      }
      await onRefresh(resolutionDraft);
      const nodeId = String(json.node?.id ?? '');
      if (nodeId) {
        setGraphMode('A');
        setViewMode('graph');
        setSelectedNodeId(nodeId);
        setSelectedNodeIds([nodeId]);
        setSelectedEdgeId(null);
        setRightTab('inspector');
        setInspectorOpen(true);
        window.setTimeout(() => cosmicGraphRef.current?.focusNode(nodeId, 1.48), 80);
      }
      notify({
        severity: 'success',
        title: json.created ? `Created concept "${title}"` : `Focused existing "${title}"`,
        detail: 'Persisted in SQLite under Schema 2.0.0.',
        dedupeKey: 'graph-create-node',
      });
    },
    [notify, onRefresh, resolutionDraft],
  );

  const handleFocusNode = useCallback(
    (nodeId: string) => {
      const label = canonicalModel.byId.get(nodeId)?.label ?? nodeId;
      const exiting = focusedNodeId === nodeId;
      setFocusedNodeId(exiting ? null : nodeId);
      setSelectedNodeId(nodeId);
      setSelectedNodeIds([nodeId]);
      setSelectedEdgeId(null);
      setRightTab('inspector');
      setInspectorOpen(true);
      cosmicGraphRef.current?.focusNode(nodeId, 1.52);
      notify({
        severity: 'info',
        title: exiting ? 'Exited neighborhood focus' : `Focused "${label}"`,
        detail: exiting ? 'Full constellation restored.' : 'Press Esc to exit focus mode.',
        dedupeKey: 'graph-focus-node',
      });
    },
    [canonicalModel.byId, focusedNodeId, notify],
  );

  const stepSearchMatch = useCallback(
    (delta: number) => {
      if (searchMatches.length === 0) return;
      const nextIdx = (safeMatchIdx + delta + searchMatches.length) % searchMatches.length;
      setActiveMatchIdx(nextIdx);
      const targetId = searchMatches[nextIdx];
      if (targetId) {
        setSelectedNodeId(targetId);
        setSelectedNodeIds([targetId]);
        setSelectedEdgeId(null);
        cosmicGraphRef.current?.focusNode(targetId, 1.48);
      }
    },
    [safeMatchIdx, searchMatches],
  );

  // Full Keyboard Accessibility Contract (`Ctrl/Cmd+K`, `Arrows`, `Enter`, `Space`, `/`, `Ctrl/Cmd+F`, `Esc`, `+/-`, `0`/`Home`, `P`)
  useEffect(() => {
    const onGlobalCommandKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onGlobalCommandKey);
    return () => window.removeEventListener('keydown', onGlobalCommandKey);
  }, []);

  useEffect(() => {
    if (viewMode !== 'graph') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (commandPaletteOpen) return;
      const target = e.target as HTMLElement | null;
      const isInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }

      if (e.key === 'Escape') {
        setExportMenuOpen(false);
        setFiltersOpen(false);
        setAnalysisOpen(false);
        setLegendOpen(false);
        if (pathfindingMode) {
          setPathfindingMode(false);
          setPathSourceId(null);
          setPathTargetId(null);
          return;
        }
        if (searchQuery) {
          setSearchQuery('');
          setActiveMatchIdx(0);
          return;
        }
        if (focusedNodeId) {
          setFocusedNodeId(null);
          return;
        }
        return;
      }

      if (isInput) return;

      if (e.key === '/') {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }

      if (e.key === 'p' || e.key === 'P') {
        e.preventDefault();
        handleTogglePhysics();
        return;
      }

      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        cosmicGraphRef.current?.zoomIn();
        return;
      }

      if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        cosmicGraphRef.current?.zoomOut();
        return;
      }

      if (e.key === '0' || e.key === 'Home') {
        e.preventDefault();
        cosmicGraphRef.current?.resetView();
        return;
      }

      if (e.key === ' ' && selectedNodeId) {
        const hasKids = (canonicalModel.childrenById.get(selectedNodeId)?.length ?? 0) > 0;
        if (hasKids) {
          e.preventDefault();
          setCollapsedIds((prev) => toggleNodeCollapsed(prev, selectedNodeId));
        }
        return;
      }

      if (e.key === 'Enter' && selectedNodeId) {
        e.preventDefault();
        setRightTab('inspector');
        setInspectorOpen(true);
        cosmicGraphRef.current?.focusNode(selectedNodeId, 1.48);
        return;
      }

      if (
        e.key === 'ArrowUp' ||
        e.key === 'ArrowDown' ||
        e.key === 'ArrowLeft' ||
        e.key === 'ArrowRight'
      ) {
        e.preventDefault();
        const snapshot = cosmicGraphRef.current?.getLayoutSnapshot();
        if (!snapshot) return;
        const nextId = getKeyboardNeighbor(
          canonicalModel,
          snapshot,
          selectedNodeId,
          e.key as ArrowDirection,
          visibility.visibleNodeIds,
        );
        if (nextId) {
          handleSelectNode(nextId);
          cosmicGraphRef.current?.focusNode(
            nextId,
            Math.max(1.18, cosmicGraphRef.current.getZoom()),
          );
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    canonicalModel,
    commandPaletteOpen,
    focusedNodeId,
    handleSelectNode,
    handleTogglePhysics,
    pathfindingMode,
    searchQuery,
    selectedNodeId,
    viewMode,
    visibility.visibleNodeIds,
  ]);

  const handleTraceEdge = async (edgeId: string) => {
    setCorrectionBusy(true);
    setCorrectionMsg(null);
    try {
      const res = await fetch(`/api/edges/${encodeURIComponent(edgeId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'trace' }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Trace failed.');
      const trace = json.trace as { nodeIds: string[]; edgeIds: string[] };
      setHighlightedNodeIds(new Set(trace.nodeIds));
      setHighlightedEdgeIds(new Set(trace.edgeIds));
      const summary = `Traced ${trace.edgeIds.length}-hop component backbone (${trace.nodeIds.length} nodes highlighted).`;
      setCorrectionMsg(summary);
      notify({
        severity: 'success',
        title: `Traced ${trace.edgeIds.length}-hop backbone`,
        detail: `${trace.nodeIds.length} connected nodes highlighted on canvas.`,
        dedupeKey: 'graph-trace-edge',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Trace failed.';
      setCorrectionMsg(msg);
      notify({
        severity: 'error',
        title: 'Edge trace failed',
        detail: msg,
      });
    } finally {
      setCorrectionBusy(false);
    }
  };

  const handleSubmitCorrection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEdge || !correctionAction) return;
    setCorrectionBusy(true);
    setCorrectionMsg(null);
    try {
      const payload: Record<string, unknown> = {
        action: correctionAction,
        note: correctionNote,
      };
      if (correctionAction === 'supersede') {
        payload.type = supersedeType;
        payload.status = supersedeStatus;
        payload.warrant = correctionNote;
        payload.scope_note = supersedeScope;
      }
      const res = await fetch(`/api/edges/${encodeURIComponent(selectedEdge.id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Operation failed.');

      await onRefresh(resolutionDraft);
      let msg = '';
      if (correctionAction === 'supersede' && json.edge?.id) {
        setSelectedEdgeId(json.edge.id);
        msg = `Superseded into ${json.edge.id}; predecessor retained in audit history.`;
      } else if (correctionAction === 'retire') {
        setSelectedEdgeId(null);
        msg = 'Edge retired from default view and retained in the store.';
      } else if (correctionAction === 'contest') {
        msg = 'Edge marked disputed with contest note preserved.';
      } else {
        msg = 'Annotation recorded in provenance trail.';
      }
      setCorrectionMsg(msg);
      notify({
        severity: 'success',
        title: `Recorded ${correctionAction}`,
        detail: msg,
      });
      setCorrectionAction(null);
      setCorrectionNote('');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Correction failed.';
      setCorrectionMsg(msg);
      notify({
        severity: 'error',
        title: `Could not ${correctionAction} edge`,
        detail: msg,
      });
    } finally {
      setCorrectionBusy(false);
    }
  };

  // Publication-grade Graph Exporters (SVG, PNG, Markdown, JSON) using live physics coordinates
  const handleGraphExport = (
    kind:
      | 'svg-cosmic'
      | 'svg-transparent'
      | 'png-cosmic'
      | 'png-transparent'
      | 'markdown'
      | 'json',
  ) => {
    setExportMenuOpen(false);
    const stamp =
      graphMode === 'markdown' ? 'outline' : graphMode === 'B' ? 'layer-b' : 'cosmic-graph';
    if (kind === 'svg-cosmic' || kind === 'svg-transparent') {
      const snapshot = cosmicGraphRef.current?.getLayoutSnapshot();
      if (!snapshot) {
        notify({
          severity: 'warning',
          title: 'Graph layout not ready',
          detail: 'Wait for the constellation to finish initializing before exporting SVG.',
          dedupeKey: 'graph-export',
        });
        return;
      }
      const filename = `nihiltheos-${stamp}-${kind === 'svg-cosmic' ? 'cosmic' : 'transparent'}.svg`;
      const svg = exportGraphToSvg(canonicalModel, snapshot, {
        background: kind === 'svg-cosmic' ? 'cosmic' : 'transparent',
        visibleNodeIds: visibility.visibleNodeIds,
        visibleEdgeKinds,
      });
      downloadTextBlob(svg, filename, 'image/svg+xml;charset=utf-8');
      notify({
        severity: 'success',
        title: `Downloaded ${filename}`,
        detail: 'Projected vector graph saved.',
        dedupeKey: 'graph-export',
      });
    } else if (kind === 'png-cosmic' || kind === 'png-transparent') {
      const dataUrl = cosmicGraphRef.current?.exportPng(
        kind === 'png-cosmic' ? 'cosmic' : 'transparent',
      );
      if (dataUrl) {
        const filename = `nihiltheos-${stamp}-${kind === 'png-cosmic' ? 'cosmic' : 'transparent'}.png`;
        downloadDataUrl(dataUrl, filename);
        notify({
          severity: 'success',
          title: `Downloaded ${filename}`,
          detail: 'High-resolution snapshot saved.',
          dedupeKey: 'graph-export',
        });
      } else {
        notify({
          severity: 'warning',
          title: 'Snapshot unavailable',
          detail: 'Canvas buffer was not ready; try again after rendering settles.',
          dedupeKey: 'graph-export',
        });
      }
    } else if (kind === 'markdown') {
      const filename = `nihiltheos-${stamp}.md`;
      const md = exportGraphToMarkdown(canonicalModel, {
        visibleNodeIds: visibility.visibleNodeIds,
      });
      downloadTextBlob(md, filename, 'text/markdown;charset=utf-8');
      notify({
        severity: 'success',
        title: `Downloaded ${filename}`,
        detail: `${visibility.visibleNodeIds.size} visible nodes exported to Markdown.`,
        dedupeKey: 'graph-export',
      });
    } else {
      const snapshot = cosmicGraphRef.current?.getLayoutSnapshot();
      if (!snapshot) {
        notify({
          severity: 'warning',
          title: 'Graph layout not ready',
          detail: 'Wait for the layout to initialize before exporting JSON.',
          dedupeKey: 'graph-export',
        });
        return;
      }
      const filename = `nihiltheos-${stamp}.json`;
      const json = exportGraphToJson(canonicalModel, snapshot);
      downloadTextBlob(json, filename, 'application/json;charset=utf-8');
      notify({
        severity: 'success',
        title: `Downloaded ${filename}`,
        detail: 'Canonical graph model & coordinates exported.',
        dedupeKey: 'graph-export',
      });
    }
  };

  const handleExportCsv = () => {
    let headers: string[] = [];
    let rows: string[][] = [];
    if (tableKind === 'edges') {
      headers = ['id', 'type', 'from', 'to', 'status', 'confidence', 'model', 'source_id'];
      rows = state.edges.map((e) => [
        e.id,
        e.type,
        nodeMap.get(e.from)?.label ?? e.from,
        nodeMap.get(e.to)?.label ?? e.to,
        e.status,
        String(e.confidence),
        e.extractor.model,
        e.source_id ?? '',
      ]);
    } else if (tableKind === 'nodes') {
      headers = ['id', 'type', 'label', 'provisional', 'degree', 'betweenness'];
      rows = state.nodes.map((n) => [
        n.id,
        n.type,
        n.label,
        String(n.provisional),
        String(state.analytics.degrees[n.id] ?? 0),
        String(state.analytics.betweenness[n.id] ?? 0),
      ]);
    } else if (tableKind === 'quotes') {
      headers = ['id', 'source_id', 'start', 'end', 'verified', 'text'];
      rows = state.nodes
        .filter((n) => n.type === 'quote')
        .map((q) => [
          q.id,
          String(q.data?.source_id ?? ''),
          String(q.data?.start ?? 0),
          String(q.data?.end ?? 0),
          String(Boolean(q.data?.verified)),
          String(q.data?.text ?? q.label),
        ]);
    } else {
      headers = ['id', 'title', 'status', 'sha256', 'bytes', 'language'];
      rows = state.sources.map((s) => [
        s.id,
        s.title,
        s.status,
        s.sha256,
        String(s.bytes),
        s.language,
      ]);
    }

    const escape = (cell: string) => `"${cell.replace(/"/g, '""')}"`;
    const csv = [headers.join(','), ...rows.map((r) => r.map(escape).join(','))].join('\n');
    const filename = `nihiltheos-${tableKind}.csv`;
    downloadTextBlob(csv, filename, 'text/csv;charset=utf-8');
    notify({
      severity: 'success',
      title: `Downloaded ${filename}`,
      detail: `Exported ${rows.length} ${tableKind} row${rows.length === 1 ? '' : 's'}.`,
      dedupeKey: 'graph-export-csv',
    });
  };

  // Static status indicator color for live physics telemetry (no pulsating animations)
  const statusDotClass =
    physicsTelemetry.status === 'SIMULATING'
      ? 'bg-[#38E8FF]'
      : physicsTelemetry.status === 'PAUSED'
        ? 'bg-[#F5B041]'
        : 'bg-[#34D399]';

  const statusTextColor =
    physicsTelemetry.status === 'SIMULATING'
      ? 'text-[#38E8FF]'
      : physicsTelemetry.status === 'PAUSED'
        ? 'text-[#F5B041]'
        : 'text-[#34D399]';

  if (viewMode === 'table') {
    return (
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-border-subtle">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center p-1 rounded-md bg-surface-hover border border-border-subtle">
              <button
                type="button"
                onClick={() => setViewMode('graph')}
                className="px-2.5 py-1.5 text-xs font-medium rounded text-ink-secondary hover:text-ink-primary transition-colors whitespace-nowrap"
              >
                Graph
              </button>
              <button
                type="button"
                onClick={() => setViewMode('table')}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded bg-surface text-ink-primary shadow-xs transition-colors whitespace-nowrap"
              >
                <Table2 className="w-3.5 h-3.5" />
                Table
              </button>
            </div>
            <div className="inline-flex items-center gap-1 p-1 rounded-md bg-surface-hover border border-border-subtle">
              {(['edges', 'nodes', 'quotes', 'sources'] as TableEntityKind[]).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  onClick={() => setTableKind(kind)}
                  className={`px-3 py-1.5 text-xs font-medium rounded capitalize transition-colors whitespace-nowrap ${
                    tableKind === kind
                      ? 'bg-surface text-ink-primary shadow-xs'
                      : 'text-ink-secondary hover:text-ink-primary'
                  }`}
                >
                  {kind}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <input
              type="search"
              value={tableQuery}
              onChange={(e) => setTableQuery(e.target.value)}
              placeholder={`Filter ${tableKind}…`}
              className="px-3 py-1.5 text-xs rounded-md border border-border-subtle bg-surface text-ink-primary placeholder:text-ink-muted focus:outline-none focus:border-accent w-52"
            />
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-border-subtle rounded-md bg-surface text-ink-primary hover:bg-surface-hover whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>
          </div>
        </div>

        <div className="overflow-x-auto border border-border-subtle rounded-md bg-surface">
          {tableKind === 'edges' && (
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-border-subtle text-xs text-ink-secondary">
                  <th className="py-2.5 px-4 font-medium">From</th>
                  <th className="py-2.5 px-3 font-medium">Type</th>
                  <th className="py-2.5 px-3 font-medium">To</th>
                  <th className="py-2.5 px-3 font-medium">Status</th>
                  <th className="py-2.5 px-3 font-medium text-right">Conf</th>
                  <th className="py-2.5 px-4 font-medium text-right">Evidence</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {state.edges
                  .filter((e) => {
                    if (!tableQuery.trim()) return true;
                    const q = tableQuery.toLowerCase();
                    return (
                      e.type.toLowerCase().includes(q) ||
                      e.status.toLowerCase().includes(q) ||
                      (nodeMap.get(e.from)?.label ?? e.from).toLowerCase().includes(q) ||
                      (nodeMap.get(e.to)?.label ?? e.to).toLowerCase().includes(q)
                    );
                  })
                  .map((edge) => {
                    const ev = edge.evidence_resolved[0];
                    return (
                      <tr key={edge.id} className="hover:bg-surface-hover/60 transition-colors">
                        <td className="py-2.5 px-4 font-medium text-ink-primary">
                          {nodeMap.get(edge.from)?.label ?? edge.from}
                        </td>
                        <td className="py-2.5 px-3 text-xs font-mono-num text-ink-secondary">
                          {edge.type}
                        </td>
                        <td className="py-2.5 px-3 font-medium text-ink-primary">
                          {nodeMap.get(edge.to)?.label ?? edge.to}
                        </td>
                        <td className="py-2.5 px-3 text-xs font-mono-num text-ink-secondary">
                          {edge.status}
                        </td>
                        <td className="py-2.5 px-3 text-xs font-mono-num text-right text-ink-primary">
                          {sanitizeMetric(edge.confidence, 0).toFixed(2)}
                        </td>
                        <td className="py-2.5 px-4 text-right text-xs">
                          <button
                            type="button"
                            onClick={() => {
                              handleSelectEdge(edge);
                              setViewMode('graph');
                            }}
                            className="text-accent-ink hover:underline mr-3 font-medium"
                          >
                            Inspect
                          </button>
                          {ev && (
                            <button
                              type="button"
                              onClick={() =>
                                onOpenSource({
                                  sourceId: ev.source_id,
                                  start: ev.start,
                                  end: ev.end,
                                })
                              }
                              className="font-mono-num text-ink-muted hover:text-ink-primary hover:underline"
                            >
                              {ev.start}–{ev.end}
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          )}

          {tableKind === 'nodes' && (
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-border-subtle text-xs text-ink-secondary">
                  <th className="py-2.5 px-4 font-medium">Label</th>
                  <th className="py-2.5 px-3 font-medium">Type</th>
                  <th className="py-2.5 px-3 font-medium">ID</th>
                  <th className="py-2.5 px-3 font-medium text-right">Degree</th>
                  <th className="py-2.5 px-3 font-medium text-right">Betweenness</th>
                  <th className="py-2.5 px-4 font-medium text-right">State</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {state.nodes
                  .filter((n) => {
                    if (!tableQuery.trim()) return true;
                    const q = tableQuery.toLowerCase();
                    return (
                      n.label.toLowerCase().includes(q) ||
                      n.type.toLowerCase().includes(q) ||
                      n.id.toLowerCase().includes(q)
                    );
                  })
                  .map((n) => (
                    <tr key={n.id} className="hover:bg-surface-hover/60 transition-colors">
                      <td className="py-2.5 px-4 font-medium text-ink-primary">{n.label}</td>
                      <td className="py-2.5 px-3 text-xs font-mono-num text-ink-secondary">
                        {n.type}
                      </td>
                      <td className="py-2.5 px-3 text-xs font-mono-num text-ink-muted">{n.id}</td>
                      <td className="py-2.5 px-3 text-xs font-mono-num text-right text-ink-primary">
                        {n.provisional ? '—' : state.analytics.degrees[n.id] ?? 0}
                      </td>
                      <td className="py-2.5 px-3 text-xs font-mono-num text-right text-ink-primary">
                        {n.provisional
                          ? '—'
                          : sanitizeMetric(state.analytics.betweenness[n.id], 0).toFixed(4)}
                      </td>
                      <td className="py-2.5 px-4 text-xs font-mono-num text-right text-ink-muted">
                        {n.provisional ? 'provisional (excluded)' : 'verified'}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          )}

          {tableKind === 'quotes' && (
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-border-subtle text-xs text-ink-secondary">
                  <th className="py-2.5 px-4 font-medium">Verified Slice</th>
                  <th className="py-2.5 px-3 font-medium">Range</th>
                  <th className="py-2.5 px-4 font-medium text-right">Source</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {state.nodes
                  .filter((n) => n.type === 'quote')
                  .filter((q) =>
                    !tableQuery.trim()
                      ? true
                      : String(q.data?.text ?? q.label)
                          .toLowerCase()
                          .includes(tableQuery.toLowerCase()),
                  )
                  .map((q) => {
                    const srcId = String(q.data?.source_id ?? '');
                    const start = Number(q.data?.start ?? 0);
                    const end = Number(q.data?.end ?? 0);
                    return (
                      <tr key={q.id} className="hover:bg-surface-hover/60 transition-colors">
                        <td className="py-2.5 px-4 text-xs text-ink-primary max-w-xl">
                          “{String(q.data?.text ?? q.label)}”
                        </td>
                        <td className="py-2.5 px-3 text-xs font-mono-num text-ink-muted whitespace-nowrap">
                          {start}–{end}
                        </td>
                        <td className="py-2.5 px-4 text-right text-xs">
                          <button
                            type="button"
                            onClick={() => onOpenSource({ sourceId: srcId, start, end })}
                            className="text-accent-ink hover:underline font-medium whitespace-nowrap"
                          >
                            Open span
                          </button>
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          )}

          {tableKind === 'sources' && (
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-border-subtle text-xs text-ink-secondary">
                  <th className="py-2.5 px-4 font-medium">Title</th>
                  <th className="py-2.5 px-3 font-medium">Status</th>
                  <th className="py-2.5 px-3 font-medium text-right">Bytes</th>
                  <th className="py-2.5 px-4 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {state.sources.map((s) => (
                  <tr key={s.id} className="hover:bg-surface-hover/60 transition-colors">
                    <td className="py-2.5 px-4 font-medium text-ink-primary">{s.title}</td>
                    <td className="py-2.5 px-3 text-xs font-mono-num text-ink-secondary">
                      {s.status}
                    </td>
                    <td className="py-2.5 px-3 text-xs font-mono-num text-right text-ink-primary">
                      {s.bytes.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-4 text-right text-xs">
                      <button
                        type="button"
                        onClick={() => onOpenSource({ sourceId: s.id })}
                        className="text-accent-ink hover:underline font-medium"
                      >
                        Read vault file
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="w-full px-2 sm:px-3 py-1.5">
      {/* FULL-BLEED 3D ORBITAL CONSTELLATION STAGE (fits cleanly within 900px desktop viewport with header + status rail) */}
      <div className="flex flex-col lg:flex-row gap-2.5 items-stretch lg:h-[calc(100vh-136px)] lg:min-h-[580px]">
        {/* MAIN 3D / 2D COSMIC CANVAS STAGE WITH SMOKY GUNMETAL FLOATING HUD */}
        <section
          aria-label="Cosmic Knowledge Graph Stage"
          className="relative w-full h-[64vh] min-h-[480px] lg:flex-1 lg:min-w-0 lg:w-auto lg:h-full rounded-xl overflow-hidden border border-slate-500/25 bg-[#090C12] shadow-[0_8px_36px_rgba(0,0,0,0.45)]"
        >
          {/* Interactive 3D WebGL2 Orbital Constellation (default) or 2D Canvas Fallback */}
          <div className="absolute inset-0">
            {canonicalModel.nodes.length === 0 ? (
              <div className="w-full h-full flex items-center justify-center p-8 text-center text-sm text-slate-400 bg-[#090C12]">
                No nodes match the active filter. Open Filters to reset, or ingest and compile a
                source to populate the knowledge graph.
              </div>
            ) : renderMode === '3d' ? (
              <CosmicGraph3DCanvas
                ref={cosmicGraphRef}
                model={canonicalModel}
                resolution={resolutionDraft}
                labelMode={labelMode}
                autoOrbit={autoOrbit}
                layoutPreset={layoutPreset}
                heatMapMetric={heatMapMetric}
                workbenchMetrics={workbenchMetrics}
                visibleNodeIds={visibility.visibleNodeIds}
                tempRevealedNodeIds={visibility.tempRevealedNodeIds}
                collapsedDescendantCounts={visibility.collapsedDescendantCounts}
                visibleEdgeKinds={visibleEdgeKinds}
                selectedNodeId={selectedNodeId}
                selectedNodeIds={selectedNodeIdSet}
                selectedEdgeId={selectedEdgeId}
                focusedNodeId={focusedNodeId}
                focusNodeIds={focusSet?.nodeIds ?? null}
                focusEdgeIds={focusSet?.edgeIds ?? null}
                pathfindingMode={pathfindingMode}
                pathSourceId={pathSourceId}
                pathTargetId={pathTargetId}
                dialecticalPath={dialecticalPath}
                egoNeighborhood={egoNeighborhood}
                searchMatchIds={searchMatchSet}
                activeSearchMatchId={activeSearchMatchId}
                highlightedNodeIds={mergedHighlightedNodeIds}
                highlightedEdgeIds={mergedHighlightedEdgeIds}
                highlightStyle={companionHighlightStyle}
                activeLens={activeLens}
                reducedMotion={reducedMotion}
                onSelectNode={handleSelectNode}
                onSelectEdge={handleSelectCanonicalEdge}
                onDoubleClickNode={handleFocusNode}
                onZoomChange={onZoomChange}
                onTelemetryChange={setPhysicsTelemetry}
                onAutoOrbitChange={setAutoOrbit}
                onFallbackTo2D={() => setRenderMode('2d')}
              />
            ) : (
              <CosmicGraphCanvas
                ref={cosmicGraphRef}
                model={canonicalModel}
                initialHints={graphMode === 'A' ? state.positions : undefined}
                resolution={resolutionDraft}
                labelMode={labelMode}
                layoutPreset={layoutPreset}
                heatMapMetric={heatMapMetric}
                workbenchMetrics={workbenchMetrics}
                visibleNodeIds={visibility.visibleNodeIds}
                tempRevealedNodeIds={visibility.tempRevealedNodeIds}
                collapsedDescendantCounts={visibility.collapsedDescendantCounts}
                visibleEdgeKinds={visibleEdgeKinds}
                selectedNodeId={selectedNodeId}
                selectedNodeIds={selectedNodeIdSet}
                selectedEdgeId={selectedEdgeId}
                focusedNodeId={focusedNodeId}
                focusNodeIds={focusSet?.nodeIds ?? null}
                focusEdgeIds={focusSet?.edgeIds ?? null}
                pathfindingMode={pathfindingMode}
                pathSourceId={pathSourceId}
                pathTargetId={pathTargetId}
                dialecticalPath={dialecticalPath}
                egoNeighborhood={egoNeighborhood}
                searchMatchIds={searchMatchSet}
                activeSearchMatchId={activeSearchMatchId}
                highlightedNodeIds={mergedHighlightedNodeIds}
                highlightedEdgeIds={mergedHighlightedEdgeIds}
                highlightStyle={companionHighlightStyle}
                activeLens={activeLens}
                reducedMotion={reducedMotion}
                onSelectNode={handleSelectNode}
                onSelectEdge={handleSelectCanonicalEdge}
                onDoubleClickNode={handleFocusNode}
                onZoomChange={onZoomChange}
                onTelemetryChange={setPhysicsTelemetry}
              />
            )}
          </div>

          {/* SLEEK SINGLE-ROW FLOATING TOP HUD BAR (Never wraps onto multiple rows) */}
          <div className="pointer-events-none absolute top-2.5 left-2.5 right-2.5 z-20 flex flex-col gap-1.5">
            <div
              data-testid="graph-top-hud"
              className="pointer-events-auto nt-zenith-hud rounded-lg px-2 py-1 flex items-center justify-between gap-1.5 text-xs text-slate-200"
            >
              {/* Horizontally scrollable primary controls with crisp separation from right actions */}
              <div className="flex items-center gap-1 min-w-0 flex-1 overflow-x-auto nt-cosmic-scroll pr-1.5 border-r border-slate-500/25">
                {/* 3D / 2D Mode Switcher */}
                <div
                  data-testid="render-mode-toggle"
                  className="inline-flex items-center p-0.5 rounded-md bg-[#0A0E17] border border-slate-500/25 shrink-0"
                  role="group"
                  aria-label="Graph projection mode"
                >
                  <button
                    type="button"
                    data-testid="mode-3d-btn"
                    aria-pressed={renderMode === '3d'}
                    onClick={() => {
                      setRenderMode('3d');
                      notify({
                        severity: 'info',
                        title: '3D orbital constellation',
                        detail: 'WebGL2 spatial projection active.',
                        dedupeKey: 'graph-render-mode',
                      });
                    }}
                    className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold rounded transition-colors whitespace-nowrap ${
                      renderMode === '3d'
                        ? 'bg-[#38E8FF]/18 text-[#F8FAFC] border border-[#38E8FF]/45'
                        : 'text-slate-400 hover:text-slate-100 border border-transparent'
                    }`}
                  >
                    <Box className="w-3 h-3" />
                    3D
                  </button>
                  <button
                    type="button"
                    data-testid="mode-2d-btn"
                    aria-pressed={renderMode === '2d'}
                    onClick={() => {
                      setRenderMode('2d');
                      notify({
                        severity: 'info',
                        title: '2D canvas projection',
                        detail: 'Flat HiDPI force layout active.',
                        dedupeKey: 'graph-render-mode',
                      });
                    }}
                    className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold rounded transition-colors whitespace-nowrap ${
                      renderMode === '2d'
                        ? 'bg-[#60A5FA]/20 text-[#F8FAFC] border border-[#60A5FA]/45'
                        : 'text-slate-400 hover:text-slate-100 border border-transparent'
                    }`}
                  >
                    2D
                  </button>
                </div>

                {/* Corpus Mode Selector */}
                <div
                  className="inline-flex items-center p-0.5 rounded-md bg-[#0A0E17] border border-slate-500/25 shrink-0"
                  role="group"
                  aria-label="Graph corpus mode selector"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setGraphMode('A');
                      setFocusedNodeId(null);
                      setCollapsedIds(new Set());
                      notify({
                        severity: 'info',
                        title: `Layer A · Evidentiary Graph`,
                        detail: `${state.edges.length} grounded assertions active.`,
                        dedupeKey: 'graph-layer-mode',
                      });
                    }}
                    className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                      graphMode === 'A'
                        ? 'bg-[#38E8FF]/16 text-[#F8FAFC] border border-[#38E8FF]/40'
                        : 'text-slate-400 hover:text-slate-100 border border-transparent'
                    }`}
                  >
                    <GitBranch className="w-3 h-3" />
                    <span className="hidden sm:inline">Layer</span> A ({state.edges.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setGraphMode('B');
                      setFocusedNodeId(null);
                      setCollapsedIds(new Set());
                      notify({
                        severity: 'info',
                        title: `Layer B · Discourse Co-Occurrence`,
                        detail: `${state.discourseEdges.length} latent window links shown.`,
                        dedupeKey: 'graph-layer-mode',
                      });
                    }}
                    className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                      graphMode === 'B'
                        ? 'bg-[#60A5FA]/20 text-[#F8FAFC] border border-[#60A5FA]/45'
                        : 'text-slate-400 hover:text-slate-100 border border-transparent'
                    }`}
                  >
                    <Layers className="w-3 h-3" />
                    <span className="hidden sm:inline">Layer</span> B ({state.discourseEdges.length})
                  </button>
                  <button
                    type="button"
                    data-testid="doc-outline-mode-btn"
                    onClick={() => {
                      setGraphMode('markdown');
                      setFocusedNodeId(null);
                      setCollapsedIds(new Set());
                      if (!selectedDocSourceId && state.sources[0]) {
                        setSelectedDocSourceId(state.sources[0].id);
                      }
                      notify({
                        severity: 'info',
                        title: 'Document Outline mode',
                        detail: 'Hierarchical Markdown section tree loaded.',
                        dedupeKey: 'graph-layer-mode',
                      });
                    }}
                    className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                      graphMode === 'markdown'
                        ? 'bg-[#F5B041]/20 text-[#F8FAFC] border border-[#F5B041]/45'
                        : 'text-slate-400 hover:text-slate-100 border border-transparent'
                    }`}
                  >
                    <FileText className="w-3 h-3" />
                    Outline
                  </button>
                </div>

                {/* Inline Search */}
                <div className="relative flex items-center shrink-0">
                  <Search className="w-3 h-3 text-slate-400 absolute left-2 pointer-events-none" />
                  <input
                    ref={searchInputRef}
                    data-testid="graph-search-input"
                    type="search"
                    value={searchQuery}
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setActiveMatchIdx(0);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        stepSearchMatch(e.shiftKey ? -1 : 1);
                      }
                    }}
                    placeholder="Search… (/)"
                    aria-label="Search graph nodes and grounded quotes"
                    className="pl-7 pr-2 py-1 rounded-md border border-slate-500/25 bg-[#0A0E17] text-[11px] text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#38E8FF] w-24 xl:w-28"
                  />
                </div>

                {searchQuery.trim().length > 0 && (
                  <div className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-[#38E8FF]/35 bg-[#0A0E17] shrink-0">
                    <span
                      data-testid="graph-search-counter"
                      className="font-mono-num text-[10px] text-slate-100 px-1"
                    >
                      {searchMatches.length === 0
                        ? '0/0'
                        : `${safeMatchIdx + 1}/${searchMatches.length}`}
                    </span>
                    <button
                      type="button"
                      onClick={() => stepSearchMatch(-1)}
                      disabled={searchMatches.length === 0}
                      aria-label="Previous search match"
                      className="p-0.5 rounded hover:bg-[#38E8FF]/15 text-slate-300 disabled:opacity-40"
                    >
                      <ChevronLeft className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => stepSearchMatch(1)}
                      disabled={searchMatches.length === 0}
                      aria-label="Next search match"
                      className="p-0.5 rounded hover:bg-[#38E8FF]/15 text-slate-300 disabled:opacity-40"
                    >
                      <ChevronRight className="w-3 h-3" />
                    </button>
                  </div>
                )}

                {/* Working 3-State Labels Mode Toggle (`Auto` -> `All` -> `Min`) */}
                <button
                  type="button"
                  data-testid="label-mode-toggle"
                  onClick={handleCycleLabelMode}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                    labelMode === 'all'
                      ? 'border-[#38E8FF]/55 bg-[#38E8FF]/15 text-[#F8FAFC]'
                      : labelMode === 'minimal'
                        ? 'border-[#F5B041]/50 bg-[#F5B041]/15 text-[#FDE68A]'
                        : 'border-slate-500/25 bg-[#0A0E17] text-slate-300 hover:text-slate-100 hover:border-[#38E8FF]/40'
                  }`}
                  title="Cycle node label density: Auto (collision-solved) → All → Minimal"
                >
                  <Tag className="w-3 h-3" />
                  <span className="hidden 2xl:inline">Labels:</span> {formatLabelModeTitle(labelMode)}
                </button>

                {/* Auto-Orbit Toggle (3D Mode) */}
                {renderMode === '3d' && (
                  <button
                    type="button"
                    data-testid="auto-orbit-toggle"
                    aria-pressed={autoOrbit}
                    aria-label={autoOrbit ? 'Pause 3D auto-orbit' : 'Enable 3D auto-orbit'}
                    onClick={() => {
                      const next = !autoOrbit;
                      setAutoOrbit(next);
                      notify({
                        severity: 'info',
                        title: next ? 'Auto-orbit enabled' : 'Auto-orbit paused',
                        detail: next ? 'Drag canvas at any time to take manual control.' : undefined,
                        dedupeKey: 'graph-auto-orbit',
                      });
                    }}
                    className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                      autoOrbit
                        ? 'border-[#38E8FF]/55 bg-[#38E8FF]/15 text-[#F8FAFC]'
                        : 'border-slate-500/25 bg-[#0A0E17] text-slate-300 hover:text-slate-100 hover:border-[#38E8FF]/40'
                    }`}
                    title="Toggle gentle 3D orbital camera rotation (stops immediately on drag)"
                  >
                    <Orbit className="w-3 h-3" />
                    <span className="hidden 2xl:inline">Orbit</span>
                  </button>
                )}

                {/* Physics Play/Pause + Reheat Controls */}
                <div className="inline-flex items-center rounded-md border border-slate-500/25 bg-[#0A0E17] overflow-hidden shrink-0">
                  <button
                    type="button"
                    data-testid="physics-toggle-btn"
                    aria-pressed={physicsTelemetry.status === 'PAUSED'}
                    aria-label={physicsTelemetry.status === 'PAUSED' ? 'Resume physics simulation' : 'Pause physics simulation'}
                    onClick={handleTogglePhysics}
                    className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                      physicsTelemetry.status === 'PAUSED'
                        ? 'bg-[#F5B041]/20 text-[#FDE68A]'
                        : 'text-slate-300 hover:text-[#38E8FF] hover:bg-[#38E8FF]/10'
                    }`}
                    title="Pause or resume force-directed physics simulation (P)"
                  >
                    {physicsTelemetry.status === 'PAUSED' ? (
                      <Play className="w-3 h-3" />
                    ) : (
                      <Pause className="w-3 h-3" />
                    )}
                    <span className="hidden 2xl:inline">
                      {physicsTelemetry.status === 'PAUSED' ? 'Resume' : 'Physics'}
                    </span>
                  </button>
                  <button
                    type="button"
                    data-testid="physics-reheat-btn"
                    onClick={handleReheatPhysics}
                    aria-label="Reheat physics simulation"
                    title="Inject kinetic energy to re-settle clusters"
                    className="px-1.5 py-1 border-l border-slate-500/25 text-slate-400 hover:text-[#38E8FF] hover:bg-[#38E8FF]/10 transition-colors"
                  >
                    <Flame className="w-3 h-3" />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => setViewMode('table')}
                  aria-label="Switch to tabular view"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-500/25 bg-[#0A0E17] text-[11px] text-slate-300 hover:text-slate-100 hover:border-[#38E8FF]/40 transition-colors whitespace-nowrap shrink-0"
                  title="Switch to synchronized tabular view"
                >
                  <Table2 className="w-3 h-3" />
                  <span className="hidden 2xl:inline">Table</span>
                </button>
              </div>

              {/* Right Non-Clipping Popover Controls (Analysis, Command Palette, Filters, Export, Inspector Toggle) */}
              <div className="flex items-center gap-1 shrink-0">
                {/* Command Palette Trigger (`Ctrl/Cmd + K`) */}
                <button
                  type="button"
                  data-testid="command-palette-btn"
                  onClick={() => {
                    setCommandPaletteOpen(true);
                    setAnalysisOpen(false);
                    setFiltersOpen(false);
                    setExportMenuOpen(false);
                  }}
                  title="Open Command Palette (Ctrl/Cmd + K)"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-500/25 bg-[#0A0E17] text-[11px] font-mono-num text-slate-300 hover:text-[#38E8FF] hover:border-[#38E8FF]/45 transition-colors whitespace-nowrap"
                >
                  <Command className="w-3 h-3" />
                  <span>⌘K</span>
                </button>

                {/* Philosophical Analysis Popover (Layout Presets, Heat-Maps, Ego Hops, Pathfinder) */}
                <div className="relative">
                  <button
                    type="button"
                    data-testid="analysis-popover-btn"
                    aria-expanded={analysisOpen}
                    onClick={() => {
                      setAnalysisOpen((o) => !o);
                      setFiltersOpen(false);
                      setExportMenuOpen(false);
                    }}
                    className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-medium transition-colors whitespace-nowrap ${
                      analysisOpen || activeAnalysisCount > 0
                        ? 'border-[#F5B041]/55 bg-[#F5B041]/15 text-[#F8FAFC]'
                        : 'border-slate-500/25 bg-[#0A0E17] text-slate-300 hover:text-slate-100 hover:border-[#38E8FF]/40'
                    }`}
                  >
                    <Network className="w-3 h-3" />
                    <span className="hidden sm:inline">Analysis</span>
                    {activeAnalysisCount > 0 && (
                      <span className="ml-0.5 px-1 rounded-full bg-[#F5B041]/25 text-[#F5B041] font-mono-num text-[10px]">
                        {activeAnalysisCount}
                      </span>
                    )}
                  </button>

                  {analysisOpen && (
                    <div
                      data-testid="analysis-popover-panel"
                      className="absolute right-0 mt-2 w-[316px] sm:w-[348px] max-w-[calc(100vw-32px)] rounded-xl p-3.5 z-40 nt-zenith-hud shadow-2xl text-xs text-slate-200 space-y-3"
                    >
                      <div className="flex items-center justify-between border-b border-slate-500/25 pb-2">
                        <span className="font-mono-num text-[11px] uppercase tracking-wider text-[#F5B041]">
                          Topological &amp; Dialectical Lenses
                        </span>
                        <button
                          type="button"
                          onClick={() => setAnalysisOpen(false)}
                          aria-label="Close analysis popover"
                          className="p-0.5 rounded text-slate-400 hover:text-slate-100"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      {/* Multi-Topology Layout Presets */}
                      <div className="space-y-1.5">
                        <div className="text-[10px] font-mono-num uppercase text-slate-400">
                          Topology Layout ({renderMode.toUpperCase()})
                        </div>
                        <div className="grid grid-cols-2 gap-1.5">
                          {(
                            [
                              ['force', 'Force Orbital'],
                              ['radial', 'Radial Rings'],
                              ['dialectical', 'Dialectical Tiers'],
                              ['temporal', 'Temporal Lineage'],
                            ] as Array<[GraphLayoutPreset, string]>
                          ).map(([preset, label]) => (
                            <button
                              key={preset}
                              type="button"
                              data-testid={`layout-preset-${preset}`}
                              aria-pressed={layoutPreset === preset}
                              onClick={() => handleSelectLayoutPreset(preset)}
                              className={`px-2 py-1.5 rounded border text-left text-[11px] font-medium transition-colors ${
                                layoutPreset === preset
                                  ? 'border-[#38E8FF]/60 bg-[#38E8FF]/16 text-[#F8FAFC]'
                                  : 'border-slate-500/25 bg-[#0A0E17] text-slate-300 hover:text-slate-100 hover:border-slate-400/50'
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Live Topological Heat-Maps */}
                      <div className="space-y-1.5 pt-2 border-t border-slate-500/20">
                        <div className="flex items-center justify-between text-[10px] font-mono-num uppercase text-slate-400">
                          <span>Topological Heat-Map</span>
                          {heatMapMetric !== 'none' && (
                            <span className="inline-flex items-center gap-1 normal-case text-[9.5px] text-slate-300">
                              <span className="w-2 h-2 rounded-full bg-[#60A5FA]" />
                              →
                              <span className="w-2 h-2 rounded-full bg-[#2DD4BF]" />
                              →
                              <span className="w-2 h-2 rounded-full bg-[#F5B041]" />
                            </span>
                          )}
                        </div>
                        <div className="grid grid-cols-2 gap-1.5">
                          {(
                            [
                              ['none', 'Off (Category)'],
                              ['pagerank', 'Influence (PR)'],
                              ['betweenness', 'Bridge Score'],
                              ['degree', 'Connections'],
                            ] as Array<[HeatMapMetric, string]>
                          ).map(([metric, label]) => (
                            <button
                              key={metric}
                              type="button"
                              data-testid={`heatmap-${metric}`}
                              aria-pressed={heatMapMetric === metric}
                              onClick={() => handleSelectHeatMap(metric)}
                              className={`px-2 py-1.5 rounded border text-left text-[11px] font-medium transition-colors ${
                                heatMapMetric === metric
                                  ? 'border-[#F5B041]/60 bg-[#F5B041]/16 text-[#FDE68A]'
                                  : 'border-slate-500/25 bg-[#0A0E17] text-slate-300 hover:text-slate-100 hover:border-slate-400/50'
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Ego-Network N-Hop Focus Rings */}
                      <div className="space-y-1.5 pt-2 border-t border-slate-500/20">
                        <div className="flex items-center justify-between text-[10px] font-mono-num uppercase text-slate-400">
                          <span>Ego-Network Focus Rings</span>
                          <span className="text-slate-500 normal-case">
                            {selectedNodeIds.length > 0
                              ? `${selectedNodeIds.length} seed${selectedNodeIds.length === 1 ? '' : 's'}`
                              : 'Select a node'}
                          </span>
                        </div>
                        <div className="grid grid-cols-4 gap-1">
                          {(
                            [
                              [null, 'All'],
                              [1, '1-Hop'],
                              [2, '2-Hop'],
                              [3, '3-Hop'],
                            ] as Array<[EgoHopDepth, string]>
                          ).map(([hops, label]) => (
                            <button
                              key={String(hops)}
                              type="button"
                              data-testid={`ego-hop-${hops === null ? 'all' : hops}`}
                              aria-pressed={egoHopDepth === hops}
                              onClick={() => {
                                setEgoHopDepth(hops);
                                notify({
                                  severity: 'info',
                                  title:
                                    hops === null
                                      ? 'Ego-Network: Full graph'
                                      : `Ego-Network: ${hops}-Hop focus ring`,
                                  detail:
                                    hops !== null && selectedNodeIds.length === 0
                                      ? 'Click any node to isolate its N-hop neighborhood.'
                                      : undefined,
                                  dedupeKey: 'graph-ego-hops',
                                });
                              }}
                              className={`px-2 py-1 rounded border text-center text-[11px] font-medium transition-colors ${
                                egoHopDepth === hops
                                  ? 'border-[#34D399]/60 bg-[#34D399]/16 text-[#A7F3D0]'
                                  : 'border-slate-500/25 bg-[#0A0E17] text-slate-300 hover:text-slate-100'
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Dialectical Pathfinding Toggle */}
                      <div className="pt-2 border-t border-slate-500/20 flex items-center justify-between gap-2">
                        <button
                          type="button"
                          data-testid="pathfinder-toggle-btn"
                          aria-pressed={pathfindingMode}
                          onClick={() => {
                            handleTogglePathfinder();
                            setAnalysisOpen(false);
                          }}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border text-[11px] font-medium transition-colors ${
                            pathfindingMode
                              ? 'border-[#F5B041]/60 bg-[#F5B041]/18 text-[#FDE68A]'
                              : 'border-slate-500/25 bg-[#0A0E17] text-slate-200 hover:border-[#F5B041]/50 hover:text-[#F5B041]'
                          }`}
                        >
                          <Route className="w-3.5 h-3.5" />
                          {pathfindingMode ? 'Exit Pathfinder' : 'Dialectical Pathfinder'}
                        </button>

                        {activeAnalysisCount > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setLayoutPreset('force');
                              setHeatMapMetric('none');
                              setEgoHopDepth(null);
                              setPathfindingMode(false);
                              setPathSourceId(null);
                              setPathTargetId(null);
                              notify({
                                severity: 'info',
                                title: 'Reset analytical lenses',
                                dedupeKey: 'graph-analysis-reset',
                              });
                            }}
                            className="text-[11px] text-[#38E8FF] hover:underline"
                          >
                            Reset lenses
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* Collapsible Filters Popover */}
                <div className="relative">
                  <button
                    type="button"
                    data-testid="filters-popover-btn"
                    aria-expanded={filtersOpen}
                    onClick={() => {
                      setFiltersOpen((o) => !o);
                      setAnalysisOpen(false);
                      setExportMenuOpen(false);
                    }}
                    className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-medium transition-colors whitespace-nowrap ${
                      filtersOpen || activeFilterCount > 0
                        ? 'border-[#38E8FF]/55 bg-[#38E8FF]/16 text-[#F8FAFC]'
                        : 'border-slate-500/25 bg-[#0A0E17] text-slate-300 hover:text-slate-100 hover:border-[#38E8FF]/40'
                    }`}
                  >
                    <SlidersHorizontal className="w-3 h-3" />
                    <span className="hidden sm:inline">Filters</span>
                    {activeFilterCount > 0 && (
                      <span className="ml-0.5 px-1 rounded-full bg-[#38E8FF]/25 text-[#38E8FF] font-mono-num text-[10px]">
                        {activeFilterCount}
                      </span>
                    )}
                  </button>

                  {filtersOpen && (
                    <div
                      data-testid="filters-popover-panel"
                      className="absolute right-0 mt-2 w-[310px] sm:w-[340px] max-w-[calc(100vw-32px)] rounded-xl p-3.5 z-40 nt-zenith-hud shadow-2xl text-xs text-slate-200 space-y-3"
                    >
                      <div className="flex items-center justify-between border-b border-slate-500/25 pb-2">
                        <span className="font-mono-num text-[11px] uppercase tracking-wider text-[#38E8FF]">
                          Graph Filters &amp; Hierarchy
                        </span>
                        <button
                          type="button"
                          onClick={() => setFiltersOpen(false)}
                          aria-label="Close filters popover"
                          className="p-0.5 rounded text-slate-400 hover:text-slate-100"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      {graphMode === 'A' ? (
                        <div className="space-y-2.5">
                          <div className="grid grid-cols-2 gap-2">
                            <label className="space-y-1">
                              <span className="text-[10px] font-mono-num uppercase text-slate-400">
                                Node Scale
                              </span>
                              <select
                                aria-label="Node size measure"
                                value={sizeMeasure}
                                onChange={(e) => setSizeMeasure(e.target.value as SizeMeasure)}
                                className="w-full px-2 py-1 rounded border border-slate-500/30 bg-[#0A0E17] text-slate-100 focus:outline-none focus:border-[#38E8FF]"
                              >
                                <option value="degree">Degree</option>
                                <option value="betweenness">Betweenness</option>
                              </select>
                            </label>

                            <label className="space-y-1">
                              <span className="text-[10px] font-mono-num uppercase text-slate-400">
                                Edge Status
                              </span>
                              <select
                                aria-label="Filter edges by status"
                                value={statusFilter}
                                onChange={(e) =>
                                  setStatusFilter(e.target.value as 'all' | EdgeStatus)
                                }
                                className="w-full px-2 py-1 rounded border border-slate-500/30 bg-[#0A0E17] text-slate-100 focus:outline-none focus:border-[#38E8FF]"
                              >
                                <option value="all">All statuses</option>
                                {EDGE_STATUSES.map((st) => (
                                  <option key={st} value={st}>
                                    {st}
                                  </option>
                                ))}
                              </select>
                            </label>
                          </div>

                          <label className="block space-y-1">
                            <span className="text-[10px] font-mono-num uppercase text-slate-400">
                              Node Ontology Type
                            </span>
                            <select
                              aria-label="Filter nodes by type"
                              value={nodeTypeFilter}
                              onChange={(e) => setNodeTypeFilter(e.target.value)}
                              className="w-full px-2 py-1 rounded border border-slate-500/30 bg-[#0A0E17] text-slate-100 focus:outline-none focus:border-[#38E8FF]"
                            >
                              <option value="all">All node types</option>
                              {NODE_TYPES.filter(
                                (t) => t !== 'quote' && t !== 'source' && t !== 'decision',
                              ).map((t) => (
                                <option key={t} value={t}>
                                  {t}
                                </option>
                              ))}
                            </select>
                          </label>

                          {/* Explicit / Latent / Orphans Toggles */}
                          <div className="flex flex-wrap gap-1.5 pt-0.5">
                            <button
                              type="button"
                              aria-pressed={showExplicitFilaments}
                              onClick={() => setShowExplicitFilaments((v) => !v)}
                              className={`px-2 py-1 rounded border text-[11px] transition-colors ${
                                showExplicitFilaments
                                  ? 'border-[#38E8FF]/55 bg-[#38E8FF]/15 text-slate-100'
                                  : 'border-slate-500/25 text-slate-400 hover:text-slate-100'
                              }`}
                            >
                              Explicit ({canonicalModel.stats.explicitEdgeCount})
                            </button>
                            <button
                              type="button"
                              data-testid="latent-toggle-btn"
                              aria-pressed={showLatentFilaments}
                              onClick={() => setShowLatentFilaments((v) => !v)}
                              className={`px-2 py-1 rounded border text-[11px] transition-colors ${
                                showLatentFilaments
                                  ? 'border-[#60A5FA]/60 bg-[#60A5FA]/18 text-slate-100'
                                  : 'border-slate-500/25 text-slate-400 hover:text-slate-100'
                              }`}
                            >
                              Latent ({canonicalModel.stats.latentEdgeCount})
                            </button>
                            <button
                              type="button"
                              onClick={() => setIsolatedOnly((v) => !v)}
                              className={`px-2 py-1 rounded border text-[11px] transition-colors ${
                                isolatedOnly
                                  ? 'border-[#F5B041]/60 bg-[#F5B041]/18 text-[#FDE68A]'
                                  : 'border-slate-500/25 text-slate-400 hover:text-slate-100'
                              }`}
                            >
                              Orphans ({state.analytics.isolatedNodeIds.length})
                            </button>
                          </div>

                          {/* Louvain Resolution Slider */}
                          <label className="flex items-center justify-between gap-2 pt-1 text-[11px] text-slate-300">
                            <span>Cluster Gravity (Res)</span>
                            <div className="flex items-center gap-2">
                              <input
                                aria-label="Community detection resolution"
                                type="range"
                                min={0.4}
                                max={2.0}
                                step={0.2}
                                value={resolutionDraft}
                                onChange={(e) => handleResolutionCommit(Number(e.target.value))}
                                className="w-24 accent-[#38E8FF]"
                              />
                              <span className="font-mono-num text-[#38E8FF] w-6 text-right">
                                {resolutionDraft.toFixed(1)}
                              </span>
                            </div>
                          </label>
                        </div>
                      ) : (
                        <p className="text-[11px] text-slate-400 leading-relaxed">
                          {graphMode === 'B'
                            ? `Layer B — Co-occurrence within a ${state.config.windowSize}-token window (inferred/latent filaments, not ontological assertions).`
                            : 'Document Outline — Hierarchical section tree parsed directly from the immutable vault Markdown source.'}
                        </p>
                      )}

                      {/* Hierarchy Collapse / Expand */}
                      <div className="pt-2 border-t border-slate-500/20 space-y-1.5">
                        <div className="text-[10px] font-mono-num uppercase text-slate-400">
                          Branch Folding
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            data-testid="collapse-all-btn"
                            onClick={() => {
                              const next = collapseAllBranches(canonicalModel);
                              setCollapsedIds(next);
                              notify({
                                severity: 'info',
                                title: `Collapsed ${next.size} branch${next.size === 1 ? '' : 'es'}`,
                                dedupeKey: 'graph-branch-fold',
                              });
                            }}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-500/25 bg-[#0A0E17] text-[11px] text-slate-300 hover:text-slate-100 hover:border-[#38E8FF]/40"
                          >
                            <ChevronsDownUp className="w-3 h-3" />
                            Collapse
                          </button>
                          <button
                            type="button"
                            data-testid="collapse-depth2-btn"
                            onClick={() => {
                              const next = collapseToDepth(canonicalModel, 2);
                              setCollapsedIds(next);
                              notify({
                                severity: 'info',
                                title: 'Folded branches beyond depth 2',
                                detail: `${next.size} subtrees collapsed.`,
                                dedupeKey: 'graph-branch-fold',
                              });
                            }}
                            className="px-2 py-1 rounded border border-slate-500/25 bg-[#0A0E17] text-[11px] text-slate-300 hover:text-slate-100 hover:border-[#38E8FF]/40"
                          >
                            Depth 2
                          </button>
                          <button
                            type="button"
                            data-testid="expand-all-btn"
                            onClick={() => {
                              setCollapsedIds(expandAllBranches());
                              notify({
                                severity: 'info',
                                title: 'Expanded all branches',
                                dedupeKey: 'graph-branch-fold',
                              });
                            }}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-500/25 bg-[#0A0E17] text-[11px] text-slate-300 hover:text-slate-100 hover:border-[#38E8FF]/40"
                          >
                            <ChevronsUpDown className="w-3 h-3" />
                            Expand ({collapsedIds.size})
                          </button>
                        </div>
                      </div>

                      {/* Motion / Optical FX Toggle */}
                      <div className="pt-2 border-t border-slate-500/20 flex items-center justify-between gap-2">
                        <button
                          type="button"
                          data-testid="reduced-motion-toggle"
                          aria-pressed={reducedMotion}
                          onClick={() => {
                            const next = !reducedMotion;
                            setReducedMotion(next);
                            notify({
                              severity: 'info',
                              title: next ? 'Reduced FX active' : 'Full optical FX active',
                              dedupeKey: 'graph-reduced-fx',
                            });
                          }}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border text-[11px] transition-colors ${
                            reducedMotion
                              ? 'border-[#34D399]/55 bg-[#34D399]/15 text-slate-100'
                              : 'border-slate-500/25 bg-[#0A0E17] text-slate-300 hover:text-slate-100'
                          }`}
                        >
                          <Sparkles className="w-3 h-3" />
                          {reducedMotion ? 'Reduced FX Active' : 'Full Optical FX'}
                        </button>

                        {activeFilterCount > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setSizeMeasure('degree');
                              setStatusFilter('all');
                              setNodeTypeFilter('all');
                              setIsolatedOnly(false);
                              setShowExplicitFilaments(true);
                              setShowLatentFilaments(true);
                              setCollapsedIds(new Set());
                              notify({
                                severity: 'info',
                                title: 'All graph filters reset',
                                dedupeKey: 'graph-filters-reset',
                              });
                            }}
                            className="text-[11px] text-[#38E8FF] hover:underline"
                          >
                            Reset all
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* Publication Export Dropdown */}
                <div className="relative">
                  <button
                    type="button"
                    data-testid="graph-export-btn"
                    onClick={() => {
                      setExportMenuOpen((o) => !o);
                      setFiltersOpen(false);
                    }}
                    aria-expanded={exportMenuOpen}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-500/25 bg-[#0A0E17] text-[11px] text-slate-300 hover:text-slate-100 hover:border-[#38E8FF]/40 transition-colors whitespace-nowrap"
                  >
                    <Download className="w-3 h-3" />
                    <span className="hidden md:inline">Export</span>
                  </button>
                  {exportMenuOpen && (
                    <div
                      data-testid="graph-export-menu"
                      className="absolute right-0 mt-2 w-52 rounded-xl p-1.5 z-40 nt-zenith-hud shadow-2xl text-xs text-slate-200 space-y-0.5"
                    >
                      <button
                        type="button"
                        onClick={() => handleGraphExport('png-cosmic')}
                        className="w-full text-left px-2.5 py-1.5 rounded hover:bg-[#38E8FF]/15 transition-colors"
                      >
                        PNG · {renderMode === '3d' ? '3D WebGL Snapshot' : '2× HiDPI Cosmic'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleGraphExport('png-transparent')}
                        className="w-full text-left px-2.5 py-1.5 rounded hover:bg-[#38E8FF]/15 transition-colors"
                      >
                        PNG · Transparent Snapshot
                      </button>
                      <button
                        type="button"
                        onClick={() => handleGraphExport('svg-cosmic')}
                        className="w-full text-left px-2.5 py-1.5 rounded hover:bg-[#38E8FF]/15 transition-colors"
                      >
                        SVG · Projected Dark Void
                      </button>
                      <button
                        type="button"
                        onClick={() => handleGraphExport('svg-transparent')}
                        className="w-full text-left px-2.5 py-1.5 rounded hover:bg-[#38E8FF]/15 transition-colors"
                      >
                        SVG · Transparent Vector
                      </button>
                      <div className="my-1 border-t border-slate-500/20" />
                      <button
                        type="button"
                        onClick={() => handleGraphExport('markdown')}
                        className="w-full text-left px-2.5 py-1.5 rounded hover:bg-[#38E8FF]/15 transition-colors"
                      >
                        Markdown Outline (.md)
                      </button>
                      <button
                        type="button"
                        onClick={() => handleGraphExport('json')}
                        className="w-full text-left px-2.5 py-1.5 rounded hover:bg-[#38E8FF]/15 transition-colors"
                      >
                        Canonical Graph JSON (.json)
                      </button>
                    </div>
                  )}
                </div>

                {/* Toggle Docked Inspector Drawer */}
                <button
                  type="button"
                  data-testid="inspector-drawer-toggle"
                  onClick={() => setInspectorOpen((o) => !o)}
                  aria-label={inspectorOpen ? 'Hide inspector panel' : 'Show inspector panel'}
                  title={inspectorOpen ? 'Collapse Inspector for Cinema View' : 'Open Inspector Panel'}
                  className="p-1 rounded-md border border-slate-500/25 bg-[#0A0E17] text-slate-300 hover:text-[#38E8FF] hover:border-[#38E8FF]/40 transition-colors"
                >
                  {inspectorOpen ? (
                    <PanelRightClose className="w-3.5 h-3.5" />
                  ) : (
                    <PanelRightOpen className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            </div>

            {/* Outline Source Controls Strip (only when Outline mode is active) */}
            {graphMode === 'markdown' && (
              <div className="pointer-events-auto self-start nt-zenith-hud rounded-lg px-2 py-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                <select
                  aria-label="Select vault source for Markdown outline"
                  value={selectedDocSourceId || state.sources[0]?.id || ''}
                  onChange={(e) => {
                    setSelectedDocSourceId(e.target.value);
                    setCollapsedIds(new Set());
                    setFocusedNodeId(null);
                  }}
                  className="px-2 py-0.5 rounded border border-slate-500/30 bg-[#0A0E17] text-[11px] text-slate-100 focus:outline-none focus:border-[#38E8FF] max-w-[190px]"
                >
                  {state.sources.length === 0 ? (
                    <option value="">No vault sources</option>
                  ) : (
                    state.sources.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.title}
                      </option>
                    ))
                  )}
                </select>
                <button
                  type="button"
                  data-testid="live-md-editor-toggle"
                  aria-expanded={liveEditorOpen}
                  onClick={() => setLiveEditorOpen((o) => !o)}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] transition-colors whitespace-nowrap ${
                    liveEditorOpen
                      ? 'border-[#38E8FF]/60 bg-[#38E8FF]/18 text-slate-100'
                      : 'border-slate-500/25 bg-[#0A0E17] text-slate-300 hover:text-slate-100'
                  }`}
                >
                  <FileCode2 className="w-3 h-3" />
                  {liveEditorOpen ? 'Hide Editor' : 'Live Editor'}
                </button>
                {docDraftText !== docVaultText && (
                  <button
                    type="button"
                    data-testid="live-md-reset-btn"
                    onClick={() => {
                      setDocDraftText(docVaultText);
                      setDocMarkdownText(docVaultText);
                      notify({
                        severity: 'info',
                        title: 'Scratchpad reset to vault source',
                        dedupeKey: 'graph-md-reset',
                      });
                    }}
                    className="px-2 py-0.5 rounded border border-[#F5B041]/50 bg-[#F5B041]/15 text-[11px] text-[#FDE68A] hover:bg-[#F5B041]/25 whitespace-nowrap"
                  >
                    Reset
                  </button>
                )}
                {docLoading && (
                  <span className="font-mono-num text-[10px] text-[#38E8FF]">Parsing…</span>
                )}
                {docError && (
                  <span className="text-[10px] text-[#FB7185] truncate max-w-[160px]">
                    {docError}
                  </span>
                )}
              </div>
            )}

            {/* Dialectical Pathfinder Strip (embedded under top HUD when active) */}
            {pathfindingMode && (
              <div
                data-testid="pathfinder-banner"
                className="pointer-events-auto self-start max-w-full nt-zenith-hud rounded-lg px-2.5 py-1.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-200 border border-[#F5B041]/45"
              >
                <span className="inline-flex items-center gap-1 font-mono-num text-[10px] uppercase tracking-wider text-[#F5B041]">
                  <Route className="w-3.5 h-3.5" />
                  Pathfinder
                </span>
                <span className="text-slate-300">
                  <strong className="text-[#F8FAFC]">
                    {pathSourceId
                      ? canonicalModel.byId.get(pathSourceId)?.label ?? pathSourceId
                      : 'Click Source'}
                  </strong>{' '}
                  →{' '}
                  <strong className="text-[#F8FAFC]">
                    {pathTargetId
                      ? canonicalModel.byId.get(pathTargetId)?.label ?? pathTargetId
                      : 'Click Target'}
                  </strong>
                </span>
                {dialecticalPath && (
                  <span className="font-mono-num text-[10.5px]">
                    {dialecticalPath.reachable ? (
                      <>
                        <span className="text-[#F5B041]">
                          Shortest: {dialecticalPath.shortestEdgeIds.size} hop
                          {dialecticalPath.shortestEdgeIds.size === 1 ? '' : 's'}
                        </span>
                        <span className="text-slate-500 mx-1">·</span>
                        <span className="text-[#34D399]">
                          {dialecticalPath.parallelPathCount} parallel chain
                          {dialecticalPath.parallelPathCount === 1 ? '' : 's'}
                        </span>
                      </>
                    ) : (
                      <span className="text-[#FB7185]">No path found within depth 5</span>
                    )}
                  </span>
                )}
                {pathSourceId && pathTargetId && (
                  <button
                    type="button"
                    onClick={() => {
                      setPathSourceId(pathTargetId);
                      setPathTargetId(pathSourceId);
                    }}
                    title="Swap source and target"
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-500/35 bg-[#0A0E17] text-slate-300 hover:text-slate-100"
                  >
                    <ArrowLeftRight className="w-3 h-3" />
                    Swap
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setPathfindingMode(false);
                    setPathSourceId(null);
                    setPathTargetId(null);
                  }}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-500/35 bg-[#0A0E17] text-slate-300 hover:text-slate-100"
                >
                  <X className="w-3 h-3" />
                  Exit
                </button>
              </div>
            )}

            {/* Secondary Floating Breadcrumb / Focus / Active Lens Strip */}
            {(breadcrumbs.length > 0 ||
              focusedNodeId ||
              activeLens ||
              layoutPreset !== 'force' ||
              heatMapMetric !== 'none' ||
              egoHopDepth !== null) && (
              <div
                data-testid="graph-breadcrumbs"
                className="pointer-events-auto self-start max-w-full nt-zenith-hud rounded-lg px-2.5 py-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-300"
              >
                {breadcrumbs.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="font-mono-num text-[10px] uppercase tracking-wider text-slate-500 mr-0.5">
                      Path:
                    </span>
                    {breadcrumbs.map((crumb, idx) => (
                      <span key={crumb.id} className="inline-flex items-center gap-1">
                        {idx > 0 && <ChevronRight className="w-3 h-3 text-slate-500" />}
                        <button
                          type="button"
                          onClick={() => {
                            handleSelectNode(crumb.id);
                            cosmicGraphRef.current?.focusNode(crumb.id, 1.48);
                          }}
                          className={`hover:underline ${
                            idx === breadcrumbs.length - 1
                              ? 'font-semibold text-[#38E8FF]'
                              : 'text-slate-200'
                          }`}
                        >
                          {crumb.label}
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                {layoutPreset !== 'force' && (
                  <button
                    type="button"
                    onClick={() => handleSelectLayoutPreset('force')}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[#38E8FF]/45 bg-[#38E8FF]/12 font-mono-num text-[10px] text-[#38E8FF]"
                  >
                    <span>Layout: {layoutPreset}</span>
                    <X className="w-2.5 h-2.5" />
                  </button>
                )}

                {heatMapMetric !== 'none' && (
                  <button
                    type="button"
                    onClick={() => handleSelectHeatMap('none')}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[#F5B041]/45 bg-[#F5B041]/12 font-mono-num text-[10px] text-[#F5B041]"
                  >
                    <span>Heat: {heatMapMetric}</span>
                    <X className="w-2.5 h-2.5" />
                  </button>
                )}

                {egoHopDepth !== null && (
                  <button
                    type="button"
                    onClick={() => setEgoHopDepth(null)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[#34D399]/45 bg-[#34D399]/12 font-mono-num text-[10px] text-[#34D399]"
                  >
                    <span>
                      Ego: {egoHopDepth}-Hop
                      {egoNeighborhood ? ` (${egoNeighborhood.nodeIds.size})` : ''}
                    </span>
                    <X className="w-2.5 h-2.5" />
                  </button>
                )}

                {focusedNodeId && (
                  <button
                    type="button"
                    data-testid="exit-focus-btn"
                    onClick={() => {
                      setFocusedNodeId(null);
                      notify({
                        severity: 'info',
                        title: 'Exited neighborhood focus',
                        dedupeKey: 'graph-focus-node',
                      });
                    }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[#38E8FF]/50 bg-[#38E8FF]/15 text-slate-100 hover:bg-[#38E8FF]/25"
                  >
                    <Focus className="w-3 h-3" />
                    Exit Focus (Esc)
                  </button>
                )}

                {activeLens && (
                  <button
                    type="button"
                    onClick={() => onClearLens?.()}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[#34D399]/50 bg-[#34D399]/15 font-mono-num text-[#34D399]"
                  >
                    <span>Lens active</span>
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            )}

            {/* Optional Floating Live Markdown Scratchpad Overlay */}
            {graphMode === 'markdown' && liveEditorOpen && (
              <div
                data-testid="live-md-editor-panel"
                className="pointer-events-auto w-full max-w-lg nt-zenith-hud rounded-xl overflow-hidden shadow-2xl"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-b border-slate-500/20 text-[11px]">
                  <div className="flex items-center gap-1.5 text-slate-100 font-medium">
                    <FileCode2 className="w-3.5 h-3.5 text-[#38E8FF]" />
                    <span>Live Markdown Scratchpad</span>
                    <span className="font-mono-num text-[10px] text-slate-400">
                      160ms sync · Vault immutable
                    </span>
                  </div>
                  <div className="flex items-center gap-2 font-mono-num text-[10px] text-slate-400">
                    <span>{docDraftText.length.toLocaleString()} chars</span>
                    {docDraftText !== docVaultText && (
                      <span className="px-1.5 py-0.5 rounded bg-[#38E8FF]/15 text-[#38E8FF]">
                        Modified
                      </span>
                    )}
                  </div>
                </div>
                <textarea
                  data-testid="live-md-textarea"
                  aria-label="Live Markdown outline scratchpad"
                  rows={6}
                  value={docDraftText}
                  onChange={(e) => setDocDraftText(e.target.value)}
                  spellCheck={false}
                  placeholder="# Edit Markdown headings, lists, or > blockquotes to watch the outline update live…"
                  className="w-full p-3 text-xs font-mono-num leading-relaxed bg-[#090C12]/90 text-slate-100 placeholder:text-slate-500 focus:outline-none resize-y"
                />
              </div>
            )}
          </div>

          {/* FLOATING BOTTOM SMOKY GUNMETAL HUD (Telemetry Pill + Collapsible Legend + Camera Controls) */}
          <div className="pointer-events-none absolute bottom-2.5 left-2.5 right-2.5 z-20 flex flex-wrap items-end justify-between gap-2">
            {/* Live Physics & Graph Telemetry Pill */}
            <div
              data-testid="physics-telemetry"
              className="pointer-events-auto nt-zenith-hud rounded-lg px-2.5 py-1.5 flex items-center gap-2 text-[11px] font-mono-num text-slate-300"
            >
              <span className="inline-flex items-center gap-1.5">
                <span className={`w-2 h-2 rounded-full ${statusDotClass}`} />
                <span className={`font-semibold tracking-wide ${statusTextColor}`}>
                  {physicsTelemetry.status}
                </span>
              </span>
              <span className="text-slate-600">|</span>
              <span className="text-slate-400 uppercase">{renderMode}</span>
              <span className="text-slate-600">|</span>
              <span>
                <span className="text-slate-100">{visibility.visibleNodeIds.size}</span>
                <span className="text-slate-500">/{canonicalModel.stats.totalNodes}</span> NODES
              </span>
              <span>
                <span className="text-[#38E8FF]">{canonicalModel.stats.explicitEdgeCount}</span>
                <span className="text-slate-500">/</span>
                <span className="text-[#60A5FA]">{canonicalModel.stats.latentEdgeCount}</span> LINKS
              </span>
              {graphMode === 'A' && (
                <span className="hidden sm:inline">
                  Q <span className="text-slate-100">{sanitizeMetric(state.analytics.modularity, 0).toFixed(3)}</span>
                </span>
              )}
              <span className="hidden md:inline text-slate-400">
                {Math.round(sanitizeMetric(physicsTelemetry.fps, 60))} FPS
              </span>
            </div>

            {/* Right Bottom Cluster: Collapsible Legend + Camera Controls */}
            <div className="pointer-events-auto flex items-center gap-1.5 relative">
              {/* Collapsible Legend Popover */}
              {legendOpen && (
                <div
                  data-testid="cosmic-legend-popover"
                  className="absolute bottom-11 right-0 w-[320px] sm:w-[390px] max-w-[calc(100vw-28px)] nt-zenith-hud rounded-xl p-3.5 shadow-2xl text-xs text-slate-300 space-y-2.5"
                >
                  <div className="flex items-center justify-between border-b border-slate-500/25 pb-1.5">
                    <span className="font-mono-num text-[11px] uppercase tracking-wider text-slate-100">
                      Constellation Legend · Seed{' '}
                      <span className="text-[#38E8FF]">{CANONICAL_LAYOUT_SEED}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setLegendOpen(false)}
                      aria-label="Close legend"
                      className="p-0.5 text-slate-400 hover:text-slate-100"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-[10px] font-mono-num uppercase text-slate-400">
                      Node Typology
                    </div>
                    <div className="grid grid-cols-2 gap-1.5 text-[11px] text-slate-200">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2.5 h-2.5 rounded-full bg-[#38E8FF]" />
                        Thinker / Hub
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2.5 h-2.5 rounded-full bg-[#F5B041]" />
                        Concept
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2.5 h-2.5 rounded-full bg-[#E2E8F0]" />
                        Text / Source
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2.5 h-2.5 rounded-full bg-[#FB7185]" />
                        Paradox / Aporia
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2.5 h-2.5 rounded-full bg-[#34D399]" />
                        Tradition / Arg
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2.5 h-2.5 rounded-full bg-[#60A5FA]" />
                        Distinction / Term
                      </span>
                    </div>
                  </div>

                  <div className="space-y-1.5 pt-1.5 border-t border-slate-500/20">
                    <div className="text-[10px] font-mono-num uppercase text-slate-400">
                      3D Curved Conduits
                    </div>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-200">
                      <span className="inline-flex items-center gap-2">
                        <span className="w-6 h-0.5 rounded-full bg-gradient-to-r from-[#38E8FF] to-[#F5B041]" />
                        Explicit Citation
                      </span>
                      <span className="inline-flex items-center gap-2">
                        <span className="w-6 border-t-2 border-dashed border-[#60A5FA]" />
                        Inferred / Latent
                      </span>
                    </div>
                  </div>

                  {graphMode === 'A' && state.analytics.communities.length > 0 && (
                    <div className="pt-1.5 border-t border-slate-500/20 grid grid-cols-2 gap-x-3 gap-y-1 text-[10px]">
                      {state.analytics.communities.slice(0, 6).map((c) => (
                        <span
                          key={c.id}
                          className="inline-flex items-center gap-1.5 text-slate-300 min-w-0"
                        >
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: palette[c.colorIndex % palette.length] }}
                          />
                          <span className="truncate">{c.name}</span>
                          <span className="font-mono-num text-slate-400 shrink-0">
                            ({c.memberIds.length})
                          </span>
                        </span>
                      ))}
                    </div>
                  )}

                  {state.analytics.lowModularityWarning && (
                    <p className="text-[11px] text-[#F5B041]">
                      {state.analytics.lowModularityWarning}
                    </p>
                  )}
                </div>
              )}

              <button
                type="button"
                data-testid="legend-toggle-btn"
                aria-expanded={legendOpen}
                onClick={() => setLegendOpen((o) => !o)}
                className={`nt-zenith-hud rounded-lg inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                  legendOpen ? 'text-[#38E8FF] border-[#38E8FF]/55' : 'text-slate-300 hover:text-slate-100'
                }`}
                title="Toggle constellation legend"
              >
                <Info className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Legend</span>
              </button>

              {/* Camera Controls Pill */}
              <div className="nt-zenith-hud rounded-lg p-1 flex items-center gap-0.5 text-[11px]">
                <button
                  type="button"
                  data-testid="fit-map-btn"
                  onClick={() => {
                    cosmicGraphRef.current?.fitMap();
                    notify({
                      severity: 'info',
                      title: 'Fitted constellation to viewport',
                      dedupeKey: 'graph-camera',
                    });
                  }}
                  aria-label="Fit view"
                  title="Fit entire constellation to viewport"
                  className="px-2 py-1 rounded text-slate-300 hover:bg-[#38E8FF]/15 hover:text-slate-100 transition-colors whitespace-nowrap"
                >
                  Fit View
                </button>
                <button
                  type="button"
                  data-testid="recenter-btn"
                  onClick={() => {
                    cosmicGraphRef.current?.reCenter();
                    notify({
                      severity: 'info',
                      title: 'Graph re-centered',
                      dedupeKey: 'graph-camera',
                    });
                  }}
                  aria-label="Re-center camera"
                  title="Smoothly re-center orbital camera"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded text-slate-300 hover:bg-[#38E8FF]/15 hover:text-slate-100 transition-colors whitespace-nowrap"
                >
                  <Compass className="w-3 h-3" />
                  <span className="hidden sm:inline">Re-Center</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    cosmicGraphRef.current?.fitSelection();
                    notify({
                      severity: 'info',
                      title: selectedCanonicalNode
                        ? `Focused "${selectedCanonicalNode.label}"`
                        : 'Centered on active selection',
                      dedupeKey: 'graph-camera',
                    });
                  }}
                  aria-label="Fit selection"
                  title="Focus active node"
                  className="p-1 rounded text-slate-300 hover:bg-[#38E8FF]/15 hover:text-slate-100 transition-colors"
                >
                  <Crosshair className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    cosmicGraphRef.current?.zoomIn();
                    notify({
                      severity: 'info',
                      title: 'Zoomed in',
                      dedupeKey: 'graph-zoom',
                    });
                  }}
                  aria-label="Zoom in"
                  title="Zoom in (+)"
                  className="p-1 rounded text-slate-300 hover:bg-[#38E8FF]/15 hover:text-slate-100 transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    cosmicGraphRef.current?.zoomOut();
                    notify({
                      severity: 'info',
                      title: 'Zoomed out',
                      dedupeKey: 'graph-zoom',
                    });
                  }}
                  aria-label="Zoom out"
                  title="Zoom out (-)"
                  className="p-1 rounded text-slate-300 hover:bg-[#38E8FF]/15 hover:text-slate-100 transition-colors"
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    cosmicGraphRef.current?.resetView();
                    setPinnedNodeIds(new Set());
                    setHighlightedEdgeIds(new Set());
                    setHighlightedNodeIds(new Set());
                    setFocusedNodeId(null);
                    onClearCompanionHighlights?.();
                    onClearLens?.();
                    notify({
                      severity: 'info',
                      title: 'Camera reset & unpinned all nodes',
                      dedupeKey: 'graph-camera',
                    });
                  }}
                  aria-label="Reset graph view"
                  title="Reset camera & unpin all nodes (0 / Home)"
                  className="p-1 rounded text-slate-300 hover:bg-[#38E8FF]/15 hover:text-slate-100 transition-colors"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* DOCKED GLASSMORPHIC INSPECTOR / BROKERS / GAPS / BIAS DRAWER */}
        {inspectorOpen && (
          <aside
            data-testid="graph-inspector-panel"
            className={`w-full lg:w-[360px] xl:w-[384px] shrink-0 lg:h-full rounded-xl flex flex-col overflow-hidden ${
              isDark ? 'nt-cosmic-glass' : 'border border-border-strong bg-surface'
            }`}
          >
            <div className="grid grid-cols-4 border-b border-border-subtle text-xs font-medium shrink-0">
              {(
                [
                  ['inspector', 'Inspector'],
                  ['brokers', 'Brokers'],
                  ['holes', 'Gaps'],
                  ['bias', 'Bias'],
                ] as Array<[RightPanelMode, string]>
              ).map(([tab, label]) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setRightTab(tab)}
                  className={`py-2.5 text-center border-b-2 transition-colors whitespace-nowrap ${
                    rightTab === tab
                      ? isDark
                        ? 'border-[#38E8FF] text-[#F4FEFF]'
                        : 'border-accent text-accent-ink'
                      : 'border-transparent text-ink-secondary hover:text-ink-primary'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="p-4 sm:p-5 space-y-5 flex-1 overflow-y-auto nt-cosmic-scroll max-h-[540px] lg:max-h-none">
              {/* TAB 1: INSPECTOR */}
              {rightTab === 'inspector' && (
                <>
                  {correctionMsg && (
                    <div className="p-3 rounded border border-teal/40 bg-teal/10 text-xs text-teal">
                      {correctionMsg}
                    </div>
                  )}

                  {/* CONSTRUCTIVE SYNTHESIS WORKBENCH (Active whenever >= 2 nodes are Shift+Clicked or added to comparison) */}
                  {selectedNodeIds.length >= 2 && (
                    <div
                      data-testid="synthesis-workbench"
                      className="rounded-xl border border-[#F5B041]/45 bg-[#F5B041]/8 p-3.5 space-y-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <div className="font-mono-num text-[10px] uppercase tracking-wider font-semibold text-[#9A5B06] dark:text-[#F5B041]">
                            Constructive Synthesis Workbench
                          </div>
                          <div className="text-xs font-semibold text-ink-primary">
                            Comparing {selectedNodeIds.length} Parent Nodes
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedNodeIds(selectedNodeId ? [selectedNodeId] : [])
                          }
                          className="text-[11px] text-ink-muted hover:text-ink-primary"
                        >
                          Clear
                        </button>
                      </div>

                      {/* Side-by-Side Parent Comparison Grid */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {selectedNodeIds.map((pid) => {
                          const pNode = canonicalModel.byId.get(pid);
                          if (!pNode) return null;
                          return (
                            <div
                              key={pid}
                              className="rounded-lg border border-border-subtle bg-surface/80 p-2 text-[11px] space-y-1"
                            >
                              <div className="flex items-start justify-between gap-1">
                                <span className="font-semibold text-ink-primary leading-tight">
                                  {pNode.label}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleToggleCompareNode(pid)}
                                  aria-label={`Remove ${pNode.label} from synthesis`}
                                  className="text-ink-muted hover:text-ink-primary shrink-0"
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              </div>
                              <div className="font-mono-num text-[9.5px] uppercase text-ink-muted">
                                {pNode.nodeType} · deg {pNode.degree}
                              </div>
                              <p className="text-[10.5px] text-ink-secondary line-clamp-3 leading-snug">
                                {pNode.gloss}
                              </p>
                            </div>
                          );
                        })}
                      </div>

                      {/* Forge Unified Synthesis Node Form */}
                      <form onSubmit={handleForgeSynthesis} className="space-y-2 pt-1 border-t border-border-subtle">
                        <input
                          type="text"
                          required
                          data-testid="synthesis-title-input"
                          value={synthTitle}
                          onChange={(e) => setSynthTitle(e.target.value)}
                          placeholder="Unified Synthesis title (e.g. Apophatic Groundlessness)…"
                          className="w-full px-2.5 py-1.5 rounded border border-border-subtle bg-surface text-xs text-ink-primary placeholder:text-ink-muted focus:outline-none focus:border-[#38E8FF]"
                        />
                        <textarea
                          rows={2}
                          required
                          data-testid="synthesis-summary-input"
                          value={synthSummary}
                          onChange={(e) => setSynthSummary(e.target.value)}
                          placeholder="Dialectical synthesis thesis bridging these parent concepts…"
                          className="w-full px-2.5 py-1.5 rounded border border-border-subtle bg-surface text-xs text-ink-primary placeholder:text-ink-muted focus:outline-none focus:border-[#38E8FF]"
                        />
                        <textarea
                          rows={2}
                          data-testid="synthesis-content-input"
                          value={synthContent}
                          onChange={(e) => setSynthContent(e.target.value)}
                          placeholder="Optional scholarly notes (Markdown, $LaTeX$, [[relation::Target]])…"
                          className="w-full px-2.5 py-1.5 rounded border border-border-subtle bg-surface text-xs font-mono-num text-ink-primary placeholder:text-ink-muted focus:outline-none focus:border-[#38E8FF]"
                        />
                        <div className="flex items-center justify-between gap-2">
                          <input
                            type="number"
                            value={synthEraYear}
                            onChange={(e) => setSynthEraYear(e.target.value)}
                            placeholder="Era year (opt.)"
                            className="w-28 px-2 py-1 rounded border border-border-subtle bg-surface text-[11px] font-mono-num text-ink-primary placeholder:text-ink-muted focus:outline-none focus:border-[#38E8FF]"
                          />
                          <button
                            type="submit"
                            data-testid="forge-synthesis-btn"
                            disabled={synthBusy || !synthTitle.trim() || !synthSummary.trim()}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#F5B041] text-[#090C12] text-xs font-semibold hover:opacity-95 disabled:opacity-50 transition-opacity"
                          >
                            {synthBusy ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Sparkles className="w-3.5 h-3.5" />
                            )}
                            {synthBusy ? 'Forging…' : 'Forge Synthesis Node'}
                          </button>
                        </div>
                      </form>
                    </div>
                  )}

                  {selectedEdge ? (
                    <div className="space-y-4">
                      <div>
                        <div className="flex items-center justify-between gap-2 text-xs font-mono-num text-ink-muted">
                          <span className="truncate">
                            {selectedEdge.id} · schema {selectedEdge.schema}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] border shrink-0 font-medium ${
                              selectedEdge.status === 'inferential' ||
                              selectedEdge.status === 'editorial'
                                ? isDark
                                  ? 'border-[#60A5FA]/60 bg-[#60A5FA]/15 text-[#BAE6FD]'
                                  : 'border-blue-700/35 bg-blue-50 text-blue-800'
                                : isDark
                                  ? 'border-[#38E8FF]/50 bg-[#38E8FF]/12 text-[#38E8FF]'
                                  : 'border-cyan-700/35 bg-cyan-50 text-cyan-800'
                            }`}
                          >
                            {selectedEdge.status === 'inferential' ||
                            selectedEdge.status === 'editorial'
                              ? 'Inferred / Latent'
                              : 'Explicit'}
                          </span>
                        </div>
                        <h3 className="text-base font-semibold text-ink-primary mt-1">
                          {selectedEdge.type}
                        </h3>
                        <p className="text-xs text-ink-secondary mt-1">
                          <button
                            type="button"
                            onClick={() => {
                              handleSelectNode(selectedEdge.from);
                              cosmicGraphRef.current?.focusNode(selectedEdge.from, 1.48);
                            }}
                            className="font-medium text-ink-primary hover:underline"
                          >
                            {nodeMap.get(selectedEdge.from)?.label ?? selectedEdge.from}
                          </button>{' '}
                          →{' '}
                          <button
                            type="button"
                            onClick={() => {
                              handleSelectNode(selectedEdge.to);
                              cosmicGraphRef.current?.focusNode(selectedEdge.to, 1.48);
                            }}
                            className="font-medium text-ink-primary hover:underline"
                          >
                            {nodeMap.get(selectedEdge.to)?.label ?? selectedEdge.to}
                          </button>
                        </p>
                      </div>

                      <div className="text-xs space-y-1 pt-3 border-t border-border-subtle">
                        <div className="flex justify-between">
                          <span className="text-ink-secondary">Status</span>
                          <span className="font-mono-num font-medium text-ink-primary">
                            {selectedEdge.status}
                            {selectedEdge.status === 'editorial'
                              ? ' (interpretation, not assertion)'
                              : ''}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-ink-secondary">Confidence</span>
                          <span className="font-mono-num text-ink-primary">
                            {sanitizeMetric(selectedEdge.confidence, 0).toFixed(2)}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-ink-secondary">Extractor</span>
                          <span className="font-mono-num truncate max-w-[200px] text-ink-primary">
                            {selectedEdge.extractor.model} · {selectedEdge.extractor.prompt_sha}
                          </span>
                        </div>
                        {selectedEdge.supersedes && (
                          <div className="flex justify-between">
                            <span className="text-ink-secondary">Supersedes</span>
                            <span className="font-mono-num text-ink-primary">
                              {selectedEdge.supersedes}
                            </span>
                          </div>
                        )}
                      </div>

                      {selectedEdge.warrant && (
                        <div className="pt-3 border-t border-border-subtle space-y-1">
                          <div className="text-xs font-medium text-ink-secondary">Warrant</div>
                          <p className="text-xs text-ink-primary leading-relaxed">
                            {selectedEdge.warrant}
                          </p>
                        </div>
                      )}

                      {selectedEdge.scope_note && (
                        <div className="pt-3 border-t border-border-subtle space-y-1">
                          <div className="text-xs font-medium text-ink-secondary">
                            Reification Guard · Scope Note
                          </div>
                          <p className="text-xs text-ink-primary leading-relaxed">
                            {selectedEdge.scope_note}
                          </p>
                        </div>
                      )}

                      {selectedEdge.contest_note && (
                        <div className="pt-3 border-t border-border-subtle space-y-1">
                          <div className="text-xs font-medium text-danger">
                            Contest Note (Disputed)
                          </div>
                          <p className="text-xs text-ink-primary leading-relaxed whitespace-pre-line">
                            {selectedEdge.contest_note}
                          </p>
                        </div>
                      )}

                      {/* Grounded Verbatim Evidence Spans */}
                      <div className="pt-3 border-t border-border-subtle space-y-3">
                        <div className="text-xs font-medium text-ink-secondary">
                          Verified Evidence Spans ({selectedEdge.evidence_resolved.length})
                        </div>
                        {selectedEdge.evidence_resolved.map((ev, idx) => (
                          <blockquote
                            key={`${ev.quote_id}-${idx}`}
                            className="pl-3 border-l-2 border-[#38E8FF]/55 space-y-1.5 text-xs"
                          >
                            <p className="text-ink-secondary leading-relaxed">
                              <span>…{ev.context_before.slice(-90)}</span>
                              <span className="text-ink-primary font-medium">{ev.quote_text}</span>
                              <span>{ev.context_after.slice(0, 90)}…</span>
                            </p>
                            <div className="flex items-center justify-between gap-2 font-mono-num text-ink-muted">
                              <span className="truncate">
                                {ev.source_path} · {ev.start}–{ev.end}
                                {ev.translator ? ` · tr. ${ev.translator}` : ''}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  onOpenSource({
                                    sourceId: ev.source_id,
                                    start: ev.start,
                                    end: ev.end,
                                  })
                                }
                                className="text-accent-ink hover:underline font-sans font-medium shrink-0"
                              >
                                Open raw
                              </button>
                            </div>
                          </blockquote>
                        ))}
                      </div>

                      {/* Correction & Trace Actions */}
                      <div className="pt-3 border-t border-border-subtle space-y-3">
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => handleTraceEdge(selectedEdge.id)}
                            disabled={correctionBusy}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium border border-border-subtle rounded text-ink-primary hover:bg-surface-hover transition-colors disabled:opacity-60"
                          >
                            {correctionBusy ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Maximize2 className="w-3 h-3" />
                            )}
                            {correctionBusy ? 'Tracing…' : 'Trace'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setCorrectionAction('contest')}
                            className="px-2.5 py-1.5 text-xs font-medium border border-border-subtle rounded text-ink-primary hover:bg-surface-hover transition-colors"
                          >
                            Contest
                          </button>
                          <button
                            type="button"
                            onClick={() => setCorrectionAction('annotate')}
                            className="px-2.5 py-1.5 text-xs font-medium border border-border-subtle rounded text-ink-primary hover:bg-surface-hover transition-colors"
                          >
                            Annotate
                          </button>
                          <button
                            type="button"
                            onClick={() => setCorrectionAction('supersede')}
                            className="px-2.5 py-1.5 text-xs font-medium border border-border-subtle rounded text-ink-primary hover:bg-surface-hover transition-colors"
                          >
                            Supersede
                          </button>
                          <button
                            type="button"
                            onClick={() => setCorrectionAction('retire')}
                            className="px-2.5 py-1.5 text-xs font-medium border border-border-subtle rounded text-danger hover:bg-danger/10 transition-colors"
                          >
                            Retire
                          </button>
                        </div>

                        {correctionAction && (
                          <form
                            onSubmit={handleSubmitCorrection}
                            className="p-3 rounded border border-border-subtle bg-canvas space-y-2.5 text-xs"
                          >
                            <div className="font-medium capitalize text-ink-primary">
                              {correctionAction} edge
                            </div>

                            {correctionAction === 'supersede' && (
                              <div className="grid grid-cols-2 gap-2">
                                <select
                                  value={supersedeType}
                                  onChange={(e) => setSupersedeType(e.target.value as EdgeType)}
                                  className="px-2 py-1 rounded border border-border-subtle bg-surface text-ink-primary focus:outline-none focus:border-accent"
                                >
                                  {EDGE_TYPES.map((t) => (
                                    <option key={t} value={t}>
                                      {t}
                                    </option>
                                  ))}
                                </select>
                                <select
                                  value={supersedeStatus}
                                  onChange={(e) => setSupersedeStatus(e.target.value as EdgeStatus)}
                                  className="px-2 py-1 rounded border border-border-subtle bg-surface text-ink-primary focus:outline-none focus:border-accent"
                                >
                                  {EDGE_STATUSES.map((s) => (
                                    <option key={s} value={s}>
                                      {s}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            )}

                            {correctionAction === 'supersede' &&
                              supersedeType === 'RESONATES_WITH' && (
                                <input
                                  type="text"
                                  value={supersedeScope}
                                  onChange={(e) => setSupersedeScope(e.target.value)}
                                  placeholder="Mandatory scope_note (what would prove more than resemblance?)"
                                  className="w-full px-2.5 py-1.5 rounded border border-border-subtle bg-surface text-ink-primary placeholder:text-ink-muted focus:outline-none focus:border-accent"
                                />
                              )}

                            <textarea
                              rows={2}
                              value={correctionNote}
                              onChange={(e) => setCorrectionNote(e.target.value)}
                              placeholder={
                                correctionAction === 'contest'
                                  ? 'Record the scholarly counter-reading or dispute note…'
                                  : correctionAction === 'annotate'
                                    ? 'Add provenance note without altering status…'
                                    : correctionAction === 'supersede'
                                      ? 'Warrant for the superseding edge…'
                                      : 'Reason for retiring from default views…'
                              }
                              className="w-full px-2.5 py-1.5 rounded border border-border-subtle bg-surface text-ink-primary placeholder:text-ink-muted focus:outline-none focus:border-accent"
                            />
                            <div className="flex justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => setCorrectionAction(null)}
                                className="px-2.5 py-1 text-ink-secondary hover:text-ink-primary"
                              >
                                Cancel
                              </button>
                              <button
                                type="submit"
                                disabled={correctionBusy}
                                className="inline-flex items-center gap-1.5 px-3 py-1 rounded bg-accent text-accent-on font-medium hover:opacity-90 disabled:opacity-60"
                              >
                                {correctionBusy && <Loader2 className="w-3 h-3 animate-spin" />}
                                {correctionBusy ? 'Saving…' : `Record ${correctionAction}`}
                              </button>
                            </div>
                          </form>
                        )}
                      </div>
                    </div>
                  ) : selectedCanonicalEdge ? (
                    <div className="space-y-3 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-mono-num text-ink-muted">
                          {selectedCanonicalEdge.id}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded border text-[10px] font-medium ${
                            selectedCanonicalEdge.origin === 'inferred'
                              ? isDark
                                ? 'border-[#60A5FA]/60 bg-[#60A5FA]/15 text-[#BAE6FD]'
                                : 'border-blue-700/35 bg-blue-50 text-blue-800'
                              : isDark
                                ? 'border-[#38E8FF]/50 bg-[#38E8FF]/12 text-[#38E8FF]'
                                : 'border-cyan-700/35 bg-cyan-50 text-cyan-800'
                          }`}
                        >
                          {selectedCanonicalEdge.origin === 'inferred'
                            ? 'Inferred / Latent'
                            : 'Explicit'}
                        </span>
                      </div>
                      <h3 className="text-base font-semibold text-ink-primary">
                        {selectedCanonicalEdge.relationLabel}
                      </h3>
                      <p className="text-ink-secondary">
                        {canonicalModel.byId.get(selectedCanonicalEdge.source)?.label ??
                          selectedCanonicalEdge.source}{' '}
                        →{' '}
                        {canonicalModel.byId.get(selectedCanonicalEdge.target)?.label ??
                          selectedCanonicalEdge.target}
                      </p>
                      {selectedCanonicalEdge.rationale && (
                        <p className="text-ink-primary leading-relaxed pt-2 border-t border-border-subtle">
                          {selectedCanonicalEdge.rationale}
                        </p>
                      )}
                    </div>
                  ) : selectedCanonicalNode ? (
                    <div className="space-y-4">
                      <div>
                        <div className="flex flex-wrap items-center justify-between gap-1.5 text-xs font-mono-num text-ink-muted">
                          <span>
                            {selectedCanonicalNode.nodeType} · deg {selectedCanonicalNode.degree}
                            {selectedCanonicalNode.isOrphan ? ' · orphan' : ''}
                          </span>
                          <div className="inline-flex flex-wrap items-center gap-1">
                            <button
                              type="button"
                              data-testid="compare-node-btn"
                              onClick={() => handleToggleCompareNode(selectedCanonicalNode.id)}
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border transition-colors ${
                                selectedNodeIds.includes(selectedCanonicalNode.id) &&
                                selectedNodeIds.length >= 2
                                  ? 'border-[#F5B041]/60 bg-[#F5B041]/15 text-[#9A5B06] dark:text-[#F5B041]'
                                  : 'border-border-subtle text-ink-secondary hover:text-ink-primary hover:bg-surface-hover'
                              }`}
                              title="Add to Constructive Synthesis comparison (or Shift+Click nodes on canvas)"
                            >
                              <Sparkles className="w-3 h-3" />
                              Compare
                            </button>
                            <button
                              type="button"
                              data-testid="path-from-node-btn"
                              onClick={() => {
                                setPathfindingMode(true);
                                setPathSourceId(selectedCanonicalNode.id);
                                setPathTargetId(null);
                                notify({
                                  severity: 'info',
                                  title: `Pathfinder source: ${selectedCanonicalNode.label}`,
                                  detail: 'Click a target node on the canvas to trace paths.',
                                  dedupeKey: 'graph-pathfinder',
                                });
                              }}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-border-subtle text-ink-secondary hover:text-[#F5B041] hover:border-[#F5B041]/50 transition-colors"
                              title="Start Dialectical Pathfinder from this node"
                            >
                              <Route className="w-3 h-3" />
                              Path
                            </button>
                            <button
                              type="button"
                              data-testid="pin-node-btn"
                              onClick={() => handleTogglePinSelected(selectedCanonicalNode.id)}
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border transition-colors ${
                                pinnedNodeIds.has(selectedCanonicalNode.id)
                                  ? 'border-[#F5B041]/60 bg-[#F5B041]/15 text-[#F5B041]'
                                  : 'border-border-subtle text-ink-secondary hover:text-ink-primary hover:bg-surface-hover'
                              }`}
                              title="Pin or release orb in physics simulation"
                            >
                              {pinnedNodeIds.has(selectedCanonicalNode.id) ? (
                                <>
                                  <PinOff className="w-3 h-3" />
                                  Unpin
                                </>
                              ) : (
                                <>
                                  <Pin className="w-3 h-3" />
                                  Pin
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleFocusNode(selectedCanonicalNode.id)}
                              className="px-2 py-0.5 rounded border border-[#0E7490]/45 text-[#0E7490] hover:bg-[#0E7490]/10 dark:border-[#38E8FF]/50 dark:text-[#38E8FF] dark:hover:bg-[#38E8FF]/15"
                            >
                              {focusedNodeId === selectedCanonicalNode.id ? 'Unfocus' : 'Focus'}
                            </button>
                            {selectedCanonicalNode.childrenIds.length > 0 && (
                              <button
                                type="button"
                                onClick={() =>
                                  setCollapsedIds((prev) =>
                                    toggleNodeCollapsed(prev, selectedCanonicalNode.id),
                                  )
                                }
                                className="px-2 py-0.5 rounded border border-border-subtle text-ink-primary hover:bg-surface-hover"
                              >
                                {collapsedIds.has(selectedCanonicalNode.id) ? 'Expand' : 'Collapse'}
                              </button>
                            )}
                          </div>
                        </div>
                        <h3 className="text-base font-semibold text-ink-primary mt-1">
                          {selectedCanonicalNode.label}
                        </h3>
                        <p className="text-xs text-ink-secondary mt-1 leading-relaxed">
                          {selectedCanonicalNode.gloss}
                        </p>

                        {/* Compact Topological Metrics Strip */}
                        {workbenchMetrics.has(selectedCanonicalNode.id) && (
                          <div className="mt-2.5 grid grid-cols-3 gap-1.5 text-center font-mono-num text-[10px]">
                            <div className="rounded border border-border-subtle bg-surface-hover/40 px-1.5 py-1">
                              <div className="text-ink-muted">INFLUENCE</div>
                              <div className="font-semibold text-ink-primary">
                                {(
                                  (workbenchMetrics.get(selectedCanonicalNode.id)?.pageRank ?? 0) *
                                  100
                                ).toFixed(0)}
                                %
                              </div>
                            </div>
                            <div className="rounded border border-border-subtle bg-surface-hover/40 px-1.5 py-1">
                              <div className="text-ink-muted">BRIDGE</div>
                              <div className="font-semibold text-ink-primary">
                                {(
                                  (workbenchMetrics.get(selectedCanonicalNode.id)
                                    ?.betweennessCentrality ?? 0) * 100
                                ).toFixed(0)}
                                %
                              </div>
                            </div>
                            <div className="rounded border border-border-subtle bg-surface-hover/40 px-1.5 py-1">
                              <div className="text-ink-muted">DEGREE</div>
                              <div className="font-semibold text-ink-primary">
                                {workbenchMetrics.get(selectedCanonicalNode.id)?.degree ?? 0}
                              </div>
                            </div>
                          </div>
                        )}
                      </div>

                      {/* Node Sub-Tabs: Overview vs. Scholarly Notes + [[WikiLinks]] + KaTeX */}
                      {selectedNode && (
                        <div className="grid grid-cols-2 gap-1 p-0.5 rounded-lg border border-border-subtle bg-surface-hover/50 text-[11px] font-medium">
                          <button
                            type="button"
                            data-testid="node-tab-overview"
                            onClick={() => setNodeInspectorSubTab('overview')}
                            className={`inline-flex items-center justify-center gap-1.5 py-1 rounded-md transition-colors ${
                              nodeInspectorSubTab === 'overview'
                                ? 'bg-surface text-ink-primary shadow-xs'
                                : 'text-ink-secondary hover:text-ink-primary'
                            }`}
                          >
                            <BookOpen className="w-3 h-3" />
                            Overview
                          </button>
                          <button
                            type="button"
                            data-testid="node-tab-notes"
                            onClick={() => setNodeInspectorSubTab('notes')}
                            className={`inline-flex items-center justify-center gap-1.5 py-1 rounded-md transition-colors ${
                              nodeInspectorSubTab === 'notes'
                                ? 'bg-surface text-ink-primary shadow-xs'
                                : 'text-ink-secondary hover:text-ink-primary'
                            }`}
                          >
                            <Link2 className="w-3 h-3" />
                            Notes &amp; [[WikiLinks]]
                          </button>
                        </div>
                      )}

                      {selectedNode && nodeInspectorSubTab === 'notes' ? (
                        <div data-testid="notes-studio" className="space-y-3">
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <span className="font-mono-num text-[10px] uppercase tracking-wider text-ink-muted truncate">
                              Markdown · $LaTeX$ · [[Links]]
                            </span>
                            <div className="inline-flex shrink-0 rounded border border-border-subtle overflow-hidden text-[10px]">
                              {(['split', 'edit', 'preview'] as const).map((m) => (
                                <button
                                  key={m}
                                  type="button"
                                  onClick={() => setNoteViewMode(m)}
                                  className={`px-2 py-0.5 capitalize whitespace-nowrap ${
                                    noteViewMode === m
                                      ? 'bg-[#38E8FF]/18 text-ink-primary font-semibold'
                                      : 'text-ink-muted hover:text-ink-primary'
                                  }`}
                                >
                                  {m}
                                </button>
                              ))}
                            </div>
                          </div>

                          {(noteViewMode === 'edit' || noteViewMode === 'split') && (
                            <div className="space-y-1.5">
                              <div className="flex flex-wrap gap-1">
                                {(
                                  [
                                    ['[[grounds::Target]]', 'grounds'],
                                    ['[[parallels::Target]]', 'parallels'],
                                    ['[[critiques::Target]]', 'critiques'],
                                    ['$$\\Omega = \\neg \\exists x$$', '$$LaTeX$$'],
                                  ] as const
                                ).map(([snippet, label]) => (
                                  <button
                                    key={label}
                                    type="button"
                                    onClick={() =>
                                      setNoteDraft((prev) =>
                                        prev.trim().length > 0 ? `${prev}\n${snippet}` : snippet,
                                      )
                                    }
                                    className="px-1.5 py-0.5 rounded border border-border-subtle bg-surface-hover/50 font-mono-num text-[10px] text-ink-secondary hover:text-ink-primary hover:border-[#38E8FF]/45"
                                  >
                                    + {label}
                                  </button>
                                ))}
                              </div>
                              <textarea
                                data-testid="node-notes-textarea"
                                rows={noteViewMode === 'split' ? 5 : 9}
                                value={noteDraft}
                                onChange={(e) => setNoteDraft(e.target.value)}
                                spellCheck={false}
                                placeholder="Write scholarly notes with $inline$ or $$display$$ LaTeX and [[grounds::Concept]] WikiLinks…"
                                className="w-full p-2.5 rounded-lg border border-border-subtle bg-surface text-xs font-mono-num leading-relaxed text-ink-primary placeholder:text-ink-muted focus:outline-none focus:border-[#38E8FF]"
                              />
                            </div>
                          )}

                          {(noteViewMode === 'preview' || noteViewMode === 'split') && (
                            <div
                              data-testid="node-notes-preview"
                              className="rounded-lg border border-border-subtle bg-surface/70 p-3 max-h-56 overflow-y-auto nt-cosmic-scroll"
                            >
                              <ScholarlyMarkdownView
                                markdown={noteDraft}
                                existingNodes={wikiLookupNodes}
                                onJumpToNode={(targetId) => {
                                  handleSelectNode(targetId);
                                  cosmicGraphRef.current?.focusNode(targetId, 1.48);
                                }}
                              />
                            </div>
                          )}

                          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                            <button
                              type="button"
                              data-testid="save-notes-btn"
                              disabled={noteBusy}
                              onClick={() => void handleSaveOrSyncNotes(true)}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-border-subtle bg-surface text-xs font-medium text-ink-primary hover:bg-surface-hover disabled:opacity-50"
                            >
                              <Save className="w-3.5 h-3.5" />
                              Save Notes
                            </button>
                            <button
                              type="button"
                              data-testid="sync-wikilinks-btn"
                              disabled={noteBusy}
                              onClick={() => void handleSaveOrSyncNotes(false)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#38E8FF] text-[#090C12] text-xs font-semibold hover:opacity-95 disabled:opacity-50"
                            >
                              {noteBusy ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Link2 className="w-3.5 h-3.5" />
                              )}
                              Sync [[WikiLinks]]
                              {activeWikiDiff && activeWikiDiff.newLinks.length > 0 && (
                                <span className="px-1 py-0 rounded bg-[#090C12]/20 font-mono-num text-[10px]">
                                  +{activeWikiDiff.newLinks.length}
                                </span>
                              )}
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          {selectedNode?.type === 'paradox' && (
                            <div className="p-3 rounded border border-warning/40 bg-warning/10 text-xs space-y-1">
                              <div className="font-mono-num font-semibold text-warning">
                                PARADOX PRESERVED · resolution_blocked = true
                              </div>
                              <p className="text-ink-primary">
                                {String(
                                  selectedNode.data?.why_unresolvable ??
                                    'This non-dual tension cannot be resolved by assertion.',
                                )}
                              </p>
                              <p className="text-ink-secondary">
                                Collapse risk:{' '}
                                {String(
                                  selectedNode.data?.collapse_mode ??
                                    'Flattening either pole erases the concept.',
                                )}
                              </p>
                            </div>
                          )}

                          {selectedNode?.data?.apophatic_guard === true && (
                            <div className="p-3 rounded border border-teal/35 bg-teal/10 text-xs text-teal">
                              Apophatic guard active: resist positive reification of this
                              negative/non-substantial term into an object or substance.
                            </div>
                          )}

                          {typeof selectedNode?.data?.notes_markdown === 'string' &&
                            selectedNode.data.notes_markdown.trim().length > 0 && (
                              <div className="pt-3 border-t border-border-subtle space-y-2">
                                <div className="flex items-center justify-between text-xs">
                                  <span className="font-medium text-ink-secondary">
                                    Scholarly Notes
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => setNodeInspectorSubTab('notes')}
                                    className="text-accent-ink hover:underline font-medium"
                                  >
                                    Edit / Sync
                                  </button>
                                </div>
                                <ScholarlyMarkdownView
                                  markdown={selectedNode.data.notes_markdown}
                                  existingNodes={wikiLookupNodes}
                                  onJumpToNode={(targetId) => {
                                    handleSelectNode(targetId);
                                    cosmicGraphRef.current?.focusNode(targetId, 1.48);
                                  }}
                                />
                              </div>
                            )}

                          {/* Grounded Verbatim Quotes with Thinker Attribution */}
                          {selectedCanonicalNode.quotes.length > 0 && (
                            <div className="pt-3 border-t border-border-subtle space-y-2.5">
                              <div className="text-xs font-medium text-ink-secondary">
                                Grounded Verbatim Quotes ({selectedCanonicalNode.quotes.length})
                              </div>
                              {selectedCanonicalNode.quotes.map((q) => (
                                <blockquote
                                  key={q.id}
                                  className="pl-3 border-l-2 border-[#38E8FF]/55 text-xs space-y-1"
                                >
                                  <p className="text-ink-primary italic leading-relaxed">
                                    “{q.text}”
                                  </p>
                                  <div className="flex items-center justify-between gap-2 text-[11px] font-mono-num text-ink-muted">
                                    <span className="truncate">
                                      {q.attribution ? `— ${q.attribution}` : q.sourceTitle} ·{' '}
                                      {q.start}–{q.end}
                                    </span>
                                    {q.sourceId && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          onOpenSource({
                                            sourceId: q.sourceId!,
                                            start: q.start,
                                            end: q.end,
                                          })
                                        }
                                        className="text-accent-ink hover:underline font-sans font-medium shrink-0"
                                      >
                                        Open raw
                                      </button>
                                    )}
                                  </div>
                                </blockquote>
                              ))}
                            </div>
                          )}

                          {selectedNode && (
                            <div className="text-xs space-y-1.5 pt-3 border-t border-border-subtle">
                              {Object.entries(selectedNode.data)
                                .filter(([k]) => k !== 'notes_markdown')
                                .map(([k, v]) => (
                                  <div key={k} className="flex justify-between gap-3">
                                    <span className="text-ink-muted font-mono-num">{k}</span>
                                    <span className="text-right text-ink-primary">
                                      {Array.isArray(v) ? v.join(', ') || '—' : String(v ?? '—')}
                                    </span>
                                  </div>
                                ))}
                            </div>
                          )}
                        </>
                      )}

                      {/* Connected Explicit & Latent Filaments */}
                      <div className="pt-3 border-t border-border-subtle space-y-2">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium text-ink-secondary">
                            Connected Filaments
                          </span>
                          {selectedNode && (
                            <button
                              type="button"
                              onClick={() => onJumpToSearch('traverse', selectedNode.id)}
                              className="text-accent-ink hover:underline font-medium"
                            >
                              Traverse neighborhood
                            </button>
                          )}
                        </div>
                        <ul className="divide-y divide-border-subtle text-xs">
                          {canonicalModel.edges
                            .filter(
                              (e) =>
                                e.source === selectedCanonicalNode.id ||
                                e.target === selectedCanonicalNode.id,
                            )
                            .slice(0, 12)
                            .map((edge) => (
                              <li key={edge.id} className="py-2">
                                <button
                                  type="button"
                                  onClick={() => handleSelectCanonicalEdge(edge)}
                                  className="text-left w-full text-ink-primary hover:text-accent-ink transition-colors flex items-start justify-between gap-2"
                                >
                                  <span>
                                    <span className="font-mono-num text-ink-muted">
                                      {edge.relationLabel}
                                    </span>{' '}
                                    · {canonicalModel.byId.get(edge.source)?.label ?? edge.source} →{' '}
                                    {canonicalModel.byId.get(edge.target)?.label ?? edge.target}
                                  </span>
                                  <span
                                    className={`text-[10px] font-mono-num px-1.5 py-0.5 rounded shrink-0 ${
                                      edge.origin === 'inferred'
                                        ? isDark
                                          ? 'bg-[#60A5FA]/18 text-[#BAE6FD]'
                                          : 'bg-blue-50 text-blue-800 border border-blue-700/25'
                                        : isDark
                                          ? 'bg-[#38E8FF]/14 text-[#38E8FF]'
                                          : 'bg-cyan-50 text-cyan-800 border border-cyan-700/25'
                                    }`}
                                  >
                                    {edge.origin === 'inferred' ? 'latent' : 'explicit'}
                                  </span>
                                </button>
                              </li>
                            ))}
                        </ul>
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-ink-secondary leading-relaxed">
                      Click or drag any luminous orb or curved filament on the cosmic canvas to
                      inspect grounded verbatim quotes, provenance spans, explicit vs. latent links,
                      and correction actions. Press <kbd className="font-mono-num px-1 rounded border border-border-subtle">P</kbd> to
                      pause/resume physics.
                    </p>
                  )}
                </>
              )}

              {/* TAB 2: BROKERS */}
              {rightTab === 'brokers' && (
                <div className="space-y-4">
                  <p className="text-xs text-ink-secondary">
                    Nodes ranked by Brandes betweenness normalized against degree — identifying the
                    conceptual bridges holding otherwise distinct communities together.
                  </p>
                  {state.analytics.brokers.length === 0 ? (
                    <p className="text-xs text-ink-secondary">
                      No multi-community broker nodes detected in the current graph.
                    </p>
                  ) : (
                    <ul className="divide-y divide-border-subtle space-y-3">
                      {state.analytics.brokers.map((broker) => (
                        <li key={broker.nodeId} className="pt-3 first:pt-0 space-y-1.5">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-semibold text-ink-primary">{broker.label}</span>
                            <span className="font-mono-num text-ink-muted">
                              bw {sanitizeMetric(broker.betweenness, 0).toFixed(3)} · deg{' '}
                              {broker.degree}
                            </span>
                          </div>
                          <p className="text-xs text-ink-secondary leading-relaxed">
                            {broker.caption}
                          </p>
                          <div className="flex items-center gap-3 text-xs">
                            <button
                              type="button"
                              onClick={() => {
                                handleSelectNode(broker.nodeId);
                                cosmicGraphRef.current?.focusNode(broker.nodeId, 1.48);
                                if (broker.shortestEvidencePath) {
                                  setHighlightedNodeIds(
                                    new Set(broker.shortestEvidencePath.nodeIds),
                                  );
                                  setHighlightedEdgeIds(
                                    new Set(broker.shortestEvidencePath.edgeIds),
                                  );
                                } else {
                                  setHighlightedNodeIds(new Set([broker.nodeId]));
                                }
                              }}
                              className="text-accent-ink hover:underline font-medium"
                            >
                              Highlight bridge path
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {/* TAB 3: STRUCTURAL HOLES / GAPS */}
              {rightTab === 'holes' && (
                <div className="space-y-4">
                  <div className="p-3 rounded border border-border-subtle bg-surface-hover/50 text-xs text-ink-primary">
                    {state.analytics.structuralHoleDisclaimer}
                  </div>
                  {state.analytics.structuralHoles.length === 0 ? (
                    <p className="text-xs text-ink-secondary">
                      No candidate structural holes found between detected communities.
                    </p>
                  ) : (
                    <ul className="divide-y divide-border-subtle space-y-3">
                      {state.analytics.structuralHoles.map((hole) => (
                        <li key={hole.id} className="pt-3 first:pt-0 space-y-1.5 text-xs">
                          <div className="text-ink-muted font-mono-num">
                            Question, not claim · actual {hole.actualCrossEdges} vs expected{' '}
                            {sanitizeMetric(hole.expectedCrossEdges, 0).toFixed(2)} (deficit{' '}
                            {sanitizeMetric(hole.deficit, 0).toFixed(2)})
                          </div>
                          <p className="font-medium text-ink-primary leading-relaxed">
                            {hole.question}
                          </p>
                          <div className="text-ink-secondary">
                            {hole.communityA.name} (d=
                            {sanitizeMetric(hole.communityA.density, 0).toFixed(2)}) ↔{' '}
                            {hole.communityB.name} (d=
                            {sanitizeMetric(hole.communityB.density, 0).toFixed(2)})
                          </div>
                          <div className="flex items-center gap-3 pt-1">
                            <button
                              type="button"
                              onClick={() => onJumpToSearch('answer', hole.question)}
                              className="text-accent-ink hover:underline font-medium"
                            >
                              Test in Search
                            </button>
                            {hole.sharedPassageSourceId && hole.sharedPassageOffset && (
                              <button
                                type="button"
                                onClick={() =>
                                  onOpenSource({
                                    sourceId: hole.sharedPassageSourceId!,
                                    start: hole.sharedPassageOffset!.start,
                                    end: hole.sharedPassageOffset!.end,
                                  })
                                }
                                className="text-ink-secondary hover:text-ink-primary hover:underline"
                              >
                                Open co-mentioning passage
                              </button>
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {/* TAB 4: COVERAGE & COMPUTATIONAL BIAS */}
              {rightTab === 'bias' && (
                <div className="space-y-4 text-xs">
                  <div className="p-3 rounded border border-border-subtle bg-surface-hover/50 text-ink-primary">
                    {state.analytics.coverageBias.caption}
                  </div>

                  <div className="space-y-2">
                    <div className="font-medium text-ink-secondary">
                      Top Concentration Nodes (Layer A)
                    </div>
                    <ul className="divide-y divide-border-subtle">
                      {state.analytics.coverageBias.topThreeNodes.map((n) => (
                        <li key={n.id} className="py-1.5 flex justify-between">
                          <span className="text-ink-primary">{n.label}</span>
                          <span className="font-mono-num text-ink-muted">
                            deg {n.degree} · {n.sharePct}%
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="space-y-2 pt-2 border-t border-border-subtle">
                    <div className="font-medium text-ink-secondary">Thinkers in Active Graph</div>
                    <ul className="divide-y divide-border-subtle">
                      {state.analytics.coverageBias.thinkers.map((t) => (
                        <li key={t.label} className="py-1.5 flex justify-between">
                          <span className="text-ink-primary">{t.label}</span>
                          <span className="font-mono-num text-ink-muted">{t.sharePct}%</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="space-y-2 pt-3 border-t border-border-subtle">
                    <div className="font-medium text-ink-secondary">
                      Max-Disparity Invariance ({state.analytics.maxDisparityChecks.length})
                    </div>
                    {state.analytics.maxDisparityChecks.length === 0 ? (
                      <p className="text-ink-secondary">
                        No cross-tradition comparative edges evaluated yet.
                      </p>
                    ) : (
                      <ul className="divide-y divide-border-subtle space-y-2">
                        {state.analytics.maxDisparityChecks.map((mc) => (
                          <li key={mc.edgeId} className="pt-2 first:pt-0 space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-medium text-ink-primary truncate">
                                {mc.fromLabel} ↔ {mc.toLabel}
                              </span>
                              <span className="font-mono-num text-ink-muted shrink-0">
                                {mc.verdict}
                              </span>
                            </div>
                            <div className="font-mono-num text-[11px] text-ink-muted">
                              {mc.edgeType} · struct {(mc.structuralOverlap * 100).toFixed(0)}% ·
                              lex {(mc.lexicalOverlap * 100).toFixed(0)}%
                            </div>
                            <p className="text-ink-secondary leading-relaxed">{mc.rationale}</p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      {/* Omnipresent Fuzzy Command Palette (`Ctrl/Cmd + K`) */}
      <CommandPalette
        open={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        nodes={canonicalModel.nodes}
        layoutPreset={layoutPreset}
        heatMapMetric={heatMapMetric}
        pathfindingMode={pathfindingMode}
        viewMode={renderMode}
        onJumpToNode={(nodeId) => {
          setGraphMode('A');
          setViewMode('graph');
          handleSelectNode(nodeId);
          window.setTimeout(() => cosmicGraphRef.current?.focusNode(nodeId, 1.48), 40);
        }}
        onSelectLayout={handleSelectLayoutPreset}
        onSelectHeatMap={handleSelectHeatMap}
        onTogglePathfinder={handleTogglePathfinder}
        onToggleViewMode={() => setRenderMode((m) => (m === '3d' ? '2d' : '3d'))}
        onCreateNode={handleCreateNodeFromPalette}
      />
    </div>
  );
}

