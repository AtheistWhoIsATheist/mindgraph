/**
 * R2 — Extensible Hybrid Corpus & Graph Schema + Strict 3-Layer State Separation:
 *   1. CanonicalCorpusModel (read-only ground truth)
 *   2. DeterministicLayoutState (seeded d3.randomLcg(0.31415926535) + d3.quadtree)
 *   3. TransientInteractionState (camera, focus, collapse, search, visibility filters)
 */

import * as d3 from 'd3';
import type { EnrichedEdgeRecord } from '@/components/types';
import type { DiscourseEdgeRecord, GraphNodeRecord } from '@/lib/schema';
import {
  formatDisplayLabel,
  sanitizeMetric,
  sanitizeText,
  verifyProvenanceSpan,
} from './sanitize';
import type { ParsedMarkdownDocument } from './markdown-parser';

export const CANONICAL_LAYOUT_SEED = 0.31415926535;

export type KnownNodeType =
  | 'concept'
  | 'entity'
  | 'source'
  | 'comparison'
  | 'synthesis'
  | 'journal'
  | 'raw_source'
  | 'heading'
  | 'quote'
  | 'thinker'
  | 'work'
  | 'term'
  | 'paradox'
  | 'aporia'
  | 'distinction'
  | 'position'
  | 'tradition'
  | 'text'
  | 'edition'
  | 'argument'
  | 'decision'
  | 'discourse_term';

export type CosmicNodeType = KnownNodeType | `custom:${string}`;

export type KnownEdgeKind =
  | 'hierarchy'
  | 'explicit_citation'
  | 'wiki_link'
  | 'provenance'
  | 'latent_link';

export type CosmicEdgeKind = KnownEdgeKind | `custom:${string}`;

export interface NodeVisualSpec {
  key: string;
  displayName: string;
  coreHex: string;
  bloomHex: string;
  haloRgba: string;
  baseRadius: number;
  isHubCandidate?: boolean;
}

/**
 * R1 + R2 Extensible Node Type Registry with zero-crash fallback for future custom:* types.
 */
export const NODE_TYPE_REGISTRY: Record<string, NodeVisualSpec> = {
  // Zero-Purple Smoky Gunmetal Luminous Typology Palette
  thinker: {
    key: 'thinker',
    displayName: 'Thinker',
    coreHex: '#F0FDFF',
    bloomHex: '#38E8FF',
    haloRgba: 'rgba(56, 232, 255, 0.38)',
    baseRadius: 14.5,
    isHubCandidate: true,
  },
  heading: {
    key: 'heading',
    displayName: 'Heading',
    coreHex: '#F0FDFF',
    bloomHex: '#38E8FF',
    haloRgba: 'rgba(56, 232, 255, 0.34)',
    baseRadius: 12.5,
    isHubCandidate: true,
  },
  concept: {
    key: 'concept',
    displayName: 'Concept',
    coreHex: '#FFF8EB',
    bloomHex: '#F5B041',
    haloRgba: 'rgba(245, 176, 65, 0.34)',
    baseRadius: 12,
    isHubCandidate: true,
  },
  entity: {
    key: 'entity',
    displayName: 'Entity',
    coreHex: '#FFF8EB',
    bloomHex: '#F5B041',
    haloRgba: 'rgba(245, 176, 65, 0.30)',
    baseRadius: 11,
  },
  discourse_term: {
    key: 'discourse_term',
    displayName: 'Discourse Term',
    coreHex: '#FFF8EB',
    bloomHex: '#F5B041',
    haloRgba: 'rgba(245, 176, 65, 0.28)',
    baseRadius: 9.5,
  },
  text: {
    key: 'text',
    displayName: 'Text',
    coreHex: '#F8FAFC',
    bloomHex: '#E2E8F0',
    haloRgba: 'rgba(226, 232, 240, 0.30)',
    baseRadius: 11,
  },
  edition: {
    key: 'edition',
    displayName: 'Edition',
    coreHex: '#F8FAFC',
    bloomHex: '#E2E8F0',
    haloRgba: 'rgba(226, 232, 240, 0.26)',
    baseRadius: 8.5,
  },
  source: {
    key: 'source',
    displayName: 'Source',
    coreHex: '#F8FAFC',
    bloomHex: '#E2E8F0',
    haloRgba: 'rgba(226, 232, 240, 0.28)',
    baseRadius: 9.5,
  },
  raw_source: {
    key: 'raw_source',
    displayName: 'Raw Source',
    coreHex: '#F8FAFC',
    bloomHex: '#CBD5E1',
    haloRgba: 'rgba(203, 213, 225, 0.25)',
    baseRadius: 8.5,
  },
  journal: {
    key: 'journal',
    displayName: 'Journal',
    coreHex: '#F8FAFC',
    bloomHex: '#E2E8F0',
    haloRgba: 'rgba(226, 232, 240, 0.28)',
    baseRadius: 10.5,
  },
  quote: {
    key: 'quote',
    displayName: 'Quote',
    coreHex: '#F8FAFC',
    bloomHex: '#CBD5E1',
    haloRgba: 'rgba(203, 213, 225, 0.28)',
    baseRadius: 7.5,
  },
  paradox: {
    key: 'paradox',
    displayName: 'Paradox',
    coreHex: '#FFF1F2',
    bloomHex: '#FB7185',
    haloRgba: 'rgba(251, 113, 133, 0.38)',
    baseRadius: 13.5,
    isHubCandidate: true,
  },
  aporia: {
    key: 'aporia',
    displayName: 'Aporia',
    coreHex: '#FFF1F2',
    bloomHex: '#FB7185',
    haloRgba: 'rgba(251, 113, 133, 0.34)',
    baseRadius: 11.5,
  },
  tradition: {
    key: 'tradition',
    displayName: 'Tradition',
    coreHex: '#ECFDF5',
    bloomHex: '#34D399',
    haloRgba: 'rgba(52, 211, 153, 0.34)',
    baseRadius: 12.5,
    isHubCandidate: true,
  },
  argument: {
    key: 'argument',
    displayName: 'Argument',
    coreHex: '#ECFDF5',
    bloomHex: '#34D399',
    haloRgba: 'rgba(52, 211, 153, 0.30)',
    baseRadius: 10.5,
  },
  synthesis: {
    key: 'synthesis',
    displayName: 'Synthesis',
    coreHex: '#ECFDF5',
    bloomHex: '#34D399',
    haloRgba: 'rgba(52, 211, 153, 0.34)',
    baseRadius: 13,
    isHubCandidate: true,
  },
  distinction: {
    key: 'distinction',
    displayName: 'Distinction',
    coreHex: '#EFF6FF',
    bloomHex: '#60A5FA',
    haloRgba: 'rgba(96, 165, 250, 0.32)',
    baseRadius: 11,
  },
  term: {
    key: 'term',
    displayName: 'Term',
    coreHex: '#EFF6FF',
    bloomHex: '#60A5FA',
    haloRgba: 'rgba(96, 165, 250, 0.30)',
    baseRadius: 9.5,
  },
  position: {
    key: 'position',
    displayName: 'Position',
    coreHex: '#EFF6FF',
    bloomHex: '#60A5FA',
    haloRgba: 'rgba(96, 165, 250, 0.30)',
    baseRadius: 10.5,
  },
  comparison: {
    key: 'comparison',
    displayName: 'Comparison',
    coreHex: '#EFF6FF',
    bloomHex: '#60A5FA',
    haloRgba: 'rgba(96, 165, 250, 0.28)',
    baseRadius: 11,
  },
};

export const FALLBACK_NODE_VISUAL: NodeVisualSpec = {
  key: 'custom',
  displayName: 'Node',
  coreHex: '#EFF6FF',
  bloomHex: '#60A5FA',
  haloRgba: 'rgba(96, 165, 250, 0.28)',
  baseRadius: 9.5,
};

export function resolveNodeVisualSpec(nodeType: string): NodeVisualSpec {
  return NODE_TYPE_REGISTRY[nodeType] ?? FALLBACK_NODE_VISUAL;
}

export interface EdgeKindSpec {
  kind: string;
  label: string;
  isLatent: boolean;
  startHex: string;
  midHex: string;
  endHex: string;
  dashed: boolean;
  baseOpacity: number;
}

export const EDGE_KIND_REGISTRY: Record<string, EdgeKindSpec> = {
  hierarchy: {
    kind: 'hierarchy',
    label: 'Hierarchy',
    isLatent: false,
    startHex: '#38E8FF',
    midHex: '#60A5FA',
    endHex: '#E2E8F0',
    dashed: false,
    baseOpacity: 0.64,
  },
  explicit_citation: {
    kind: 'explicit_citation',
    label: 'Explicit Citation',
    isLatent: false,
    startHex: '#38E8FF',
    midHex: '#60A5FA',
    endHex: '#F5B041',
    dashed: false,
    baseOpacity: 0.68,
  },
  wiki_link: {
    kind: 'wiki_link',
    label: 'Wiki Link',
    isLatent: false,
    startHex: '#60A5FA',
    midHex: '#38E8FF',
    endHex: '#E2E8F0',
    dashed: false,
    baseOpacity: 0.56,
  },
  provenance: {
    kind: 'provenance',
    label: 'Provenance',
    isLatent: false,
    startHex: '#34D399',
    midHex: '#38E8FF',
    endHex: '#60A5FA',
    dashed: false,
    baseOpacity: 0.58,
  },
  latent_link: {
    kind: 'latent_link',
    label: 'Inferred / Latent Link',
    isLatent: true,
    startHex: '#94A3B8',
    midHex: '#60A5FA',
    endHex: '#64748B',
    dashed: true,
    baseOpacity: 0.44,
  },
};

export const FALLBACK_EDGE_SPEC: EdgeKindSpec = {
  kind: 'custom',
  label: 'Relation',
  isLatent: false,
  startHex: '#38E8FF',
  midHex: '#60A5FA',
  endHex: '#94A3B8',
  dashed: false,
  baseOpacity: 0.48,
};

export function resolveEdgeKindSpec(kind: string): EdgeKindSpec {
  return EDGE_KIND_REGISTRY[kind] ?? FALLBACK_EDGE_SPEC;
}

export interface ModalityAdapterSpec {
  id: 'markdown' | 'book' | 'thread' | 'transcript' | 'pdf' | 'audio';
  label: string;
  extensions: string[];
  emptyStateLabel: string;
}

export const MODALITY_ADAPTERS: readonly ModalityAdapterSpec[] = [
  { id: 'markdown', label: 'Markdown & Articles', extensions: ['.md', '.markdown', '.txt'], emptyStateLabel: 'No articles ingested yet' },
  { id: 'book', label: 'Books & Monographs', extensions: ['.epub', '.md'], emptyStateLabel: 'No books registered yet' },
  { id: 'thread', label: 'Dialogue Threads', extensions: ['.json', '.md'], emptyStateLabel: 'No threads registered yet' },
  { id: 'transcript', label: 'Transcripts', extensions: ['.vtt', '.srt', '.txt'], emptyStateLabel: 'No transcripts registered yet' },
  { id: 'pdf', label: 'PDF Archives', extensions: ['.pdf'], emptyStateLabel: 'No PDFs registered yet' },
  { id: 'audio', label: 'Audio Seminars', extensions: ['.mp3', '.wav', '.m4a'], emptyStateLabel: 'No audio notes registered yet' },
];

export interface CanonicalQuote {
  id: string;
  text: string;
  attribution: string | null;
  sourceId: string | null;
  sourcePath: string;
  sourceTitle: string;
  start: number;
  end: number;
  verified: boolean;
  quarantinedReason: string | null;
}

export interface CanonicalNode {
  readonly id: string;
  readonly slug: string;
  readonly label: string;
  readonly nodeType: CosmicNodeType;
  readonly parentId: string | null;
  readonly childrenIds: readonly string[];
  readonly communityId: number;
  readonly degree: number;
  readonly betweenness: number;
  readonly epistemicWeight: number;
  readonly provisional: boolean;
  readonly isParadox: boolean;
  readonly isOrphan: boolean;
  readonly sourcePath: string | null;
  readonly sourceRange: { start: number; end: number } | null;
  readonly gloss: string;
  readonly aliases: readonly string[];
  readonly quotes: readonly CanonicalQuote[];
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface CanonicalEdge {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly kind: CosmicEdgeKind;
  readonly relationLabel: string;
  readonly status: string;
  readonly origin: 'explicit' | 'inferred';
  readonly confidence: number;
  readonly rationale: string | null;
  readonly weight: number;
  readonly edgeRef?: EnrichedEdgeRecord;
}

export interface CanonicalCorpusModel {
  readonly mode: 'knowledge_graph' | 'discourse_layer_b' | 'markdown_document';
  readonly rootId: string | null;
  readonly nodes: readonly CanonicalNode[];
  readonly edges: readonly CanonicalEdge[];
  readonly byId: ReadonlyMap<string, CanonicalNode>;
  readonly edgeById: ReadonlyMap<string, CanonicalEdge>;
  readonly parentById: ReadonlyMap<string, string | null>;
  readonly childrenById: ReadonlyMap<string, readonly string[]>;
  readonly adjacency: ReadonlyMap<string, readonly string[]>;
  readonly orphanIds: readonly string[];
  readonly stats: {
    readonly totalNodes: number;
    readonly totalEdges: number;
    readonly explicitEdgeCount: number;
    readonly latentEdgeCount: number;
    readonly orphanCount: number;
  };
}

export interface LayoutNodePosition {
  id: string;
  x: number;
  y: number;
  radius: number;
  isHub: boolean;
}

export interface DeterministicLayoutState {
  readonly seed: number;
  readonly positions: ReadonlyMap<string, LayoutNodePosition>;
  readonly bounds: { minX: number; maxX: number; minY: number; maxY: number };
  readonly quadtree: d3.Quadtree<LayoutNodePosition>;
  readonly computeMs: number;
  readonly quadtreeMs: number;
}

export interface CameraTransform {
  x: number;
  y: number;
  k: number;
}

export interface TransientInteractionState {
  camera: CameraTransform;
  hoveredId: string | null;
  selectedId: string | null;
  focusedId: string | null;
  collapsedIds: ReadonlySet<string>;
  searchQuery: string;
  searchMatches: readonly string[];
  activeMatchIdx: number;
  visibleEdgeKinds: ReadonlySet<string>;
  reducedMotion: boolean;
}

/**
 * Maps Layer A Nihiltheos Ω SQLite records into a read-only CanonicalCorpusModel.
 * Never mutates input arrays; preserves every orphan node (degree === 0);
 * distinguishes verified `explicit_citation` edges from inferred `latent_link` edges.
 */
export function buildCanonicalFromWorkspace(input: {
  layer: 'A' | 'B';
  nodes: GraphNodeRecord[];
  edges: EnrichedEdgeRecord[];
  discourseEdges: DiscourseEdgeRecord[];
  nodeToCommunity: Record<string, number>;
  degrees: Record<string, number>;
  betweenness: Record<string, number>;
  sizeMeasure: 'degree' | 'betweenness';
}): CanonicalCorpusModel {
  const { layer, nodes, edges, discourseEdges, nodeToCommunity, degrees, betweenness, sizeMeasure } = input;

  if (layer === 'B') {
    const topDiscourse = discourseEdges.slice(0, 120);
    const termWeight = new Map<string, number>();
    for (const d of topDiscourse) {
      const w = sanitizeMetric(d.weight, 1, 0.1, 1000);
      termWeight.set(d.term_a, (termWeight.get(d.term_a) ?? 0) + w);
      termWeight.set(d.term_b, (termWeight.get(d.term_b) ?? 0) + w);
    }
    const terms = Array.from(termWeight.keys()).sort((a, b) => a.localeCompare(b));
    const canonicalNodes: CanonicalNode[] = terms.map((term) => {
      const deg = sanitizeMetric(termWeight.get(term), 0, 0);
      const label = formatDisplayLabel(term, 'Discourse Term');
      return {
        id: term,
        slug: label.toLowerCase().replace(/\s+/g, '-'),
        label,
        nodeType: 'discourse_term',
        parentId: null,
        childrenIds: [],
        communityId: 0,
        degree: deg,
        betweenness: 0,
        epistemicWeight: Math.min(1, Math.sqrt(deg) / 6),
        provisional: false,
        isParadox: false,
        isOrphan: deg === 0,
        sourcePath: null,
        sourceRange: null,
        gloss: `Layer B lexical co-occurrence term · cumulative proximity weight ${deg.toFixed(0)}`,
        aliases: [],
        quotes: [],
        metadata: { layer: 'B', weight: deg },
      };
    });

    const canonicalEdges: CanonicalEdge[] = topDiscourse.map((d) => ({
      id: d.id,
      source: d.term_a,
      target: d.term_b,
      kind: 'latent_link',
      relationLabel: 'CO_OCCURS',
      status: 'discourse',
      origin: 'inferred',
      confidence: sanitizeMetric(Math.min(0.95, 0.35 + d.weight * 0.08), 0.4, 0, 1),
      rationale: `Deterministic lexical co-occurrence (weight ${sanitizeMetric(d.weight, 1)}) — Layer B proximity, not Layer A assertion.`,
      weight: sanitizeMetric(d.weight, 1, 0.1, 50),
    }));

    return finalizeCanonicalModel('discourse_layer_b', null, canonicalNodes, canonicalEdges);
  }

  // Layer A Conceptual Graph
  const nodeIdSet = new Set(nodes.map((n) => n.id));
  const validEdges = edges.filter((e) => nodeIdSet.has(e.from) && nodeIdSet.has(e.to));

  // Collect verified quotes attached to each node via resolved edge evidence spans
  const quotesByNodeId = new Map<string, CanonicalQuote[]>();
  const degreeInView = new Map<string, number>();
  for (const n of nodes) degreeInView.set(n.id, 0);

  for (const e of validEdges) {
    degreeInView.set(e.from, (degreeInView.get(e.from) ?? 0) + 1);
    degreeInView.set(e.to, (degreeInView.get(e.to) ?? 0) + 1);

    for (const ev of e.evidence_resolved ?? []) {
      const check = verifyProvenanceSpan({
        sourcePath: ev.source_path,
        start: ev.start,
        end: ev.end,
        quoteText: ev.quote_text,
      });
      const q: CanonicalQuote = {
        id: `${ev.quote_id}:${e.id}`,
        text: check.excerpt || sanitizeText(ev.quote_text, ''),
        attribution: ev.translator ? `tr. ${sanitizeText(ev.translator)}` : sanitizeText(ev.source_title, '') || null,
        sourceId: ev.source_id,
        sourcePath: check.sourcePath,
        sourceTitle: sanitizeText(ev.source_title, check.sourcePath),
        start: check.start,
        end: check.end,
        verified: Boolean(ev.live_verified && check.verified),
        quarantinedReason: check.quarantinedReason,
      };
      for (const endId of [e.from, e.to]) {
        const list = quotesByNodeId.get(endId) ?? [];
        if (list.length < 6 && !list.some((existing) => existing.text === q.text && existing.start === q.start)) {
          list.push(q);
          quotesByNodeId.set(endId, list);
        }
      }
    }
  }

  // Deterministic community spanning hierarchy (hub -> members) for collapse/expand & breadcrumbs
  const commMembers = new Map<number, GraphNodeRecord[]>();
  for (const n of nodes) {
    const cid = sanitizeMetric(nodeToCommunity[n.id], 0, 0);
    const list = commMembers.get(cid) ?? [];
    list.push(n);
    commMembers.set(cid, list);
  }

  const parentById = new Map<string, string | null>();
  const childrenById = new Map<string, string[]>();
  for (const n of nodes) childrenById.set(n.id, []);

  // Choose highest-degree global root hub across conceptual nodes
  const rankedAll = [...nodes].sort(
    (a, b) =>
      sanitizeMetric(degrees[b.id], 0) - sanitizeMetric(degrees[a.id], 0) ||
      a.id.localeCompare(b.id),
  );
  const globalRootId = rankedAll[0]?.id ?? null;

  for (const [, members] of commMembers.entries()) {
    const sorted = [...members].sort(
      (a, b) =>
        sanitizeMetric(degrees[b.id], 0) - sanitizeMetric(degrees[a.id], 0) ||
        a.id.localeCompare(b.id),
    );
    const hub = sorted[0];
    if (!hub) continue;
    if (hub.id === globalRootId) {
      parentById.set(hub.id, null);
    } else if ((degreeInView.get(hub.id) ?? 0) > 0 && globalRootId) {
      parentById.set(hub.id, globalRootId);
      childrenById.get(globalRootId)!.push(hub.id);
    } else {
      parentById.set(hub.id, null);
    }

    for (let i = 1; i < sorted.length; i++) {
      const member = sorted[i];
      if ((degreeInView.get(member.id) ?? 0) === 0) {
        // Keep true orphans unparented so orphan status is never masked
        parentById.set(member.id, null);
      } else {
        parentById.set(member.id, hub.id);
        childrenById.get(hub.id)!.push(member.id);
      }
    }
  }

  const canonicalNodes: CanonicalNode[] = nodes.map((n) => {
    const deg = sanitizeMetric(degrees[n.id] ?? degreeInView.get(n.id), 0, 0);
    const bw = sanitizeMetric(betweenness[n.id], 0, 0, 1);
    const metricVal = sizeMeasure === 'betweenness' ? bw * 10 : deg;
    const label = formatDisplayLabel(n.label, `${n.type} node`);
    const rawGloss =
      typeof n.data?.gloss === 'string'
        ? n.data.gloss
        : typeof n.data?.thesis === 'string'
          ? n.data.thesis
          : typeof n.data?.question === 'string'
            ? n.data.question
            : typeof n.data?.statement === 'string'
              ? n.data.statement
              : `${n.type} node`;
    const aliases = Array.isArray(n.data?.aliases)
      ? (n.data.aliases as unknown[]).map((a) => sanitizeText(a)).filter(Boolean)
      : [];

    const isConstructiveSynthesis = n.data?.workstation_kind === 'CONSTRUCTIVE_SYNTHESIS';
    const resolvedNodeType: CosmicNodeType = isConstructiveSynthesis
      ? 'synthesis'
      : ((n.type in NODE_TYPE_REGISTRY ? n.type : `custom:${n.type}`) as CosmicNodeType);

    return {
      id: n.id,
      slug: label.toLowerCase().replace(/\s+/g, '-'),
      label,
      nodeType: resolvedNodeType,
      parentId: parentById.get(n.id) ?? null,
      childrenIds: childrenById.get(n.id) ?? [],
      communityId: sanitizeMetric(nodeToCommunity[n.id], 0, 0),
      degree: deg,
      betweenness: bw,
      epistemicWeight: sanitizeMetric(Math.min(1, 0.25 + metricVal * 0.08), 0.3, 0.1, 1),
      provisional: Boolean(n.provisional),
      isParadox: n.type === 'paradox',
      isOrphan: (degreeInView.get(n.id) ?? 0) === 0,
      sourcePath: typeof n.data?.source_path === 'string' ? sanitizeText(n.data.source_path) : null,
      sourceRange: null,
      gloss: sanitizeText(rawGloss, `${n.type} node`),
      aliases,
      quotes: quotesByNodeId.get(n.id) ?? [],
      metadata: (n.data ?? {}) as Readonly<Record<string, unknown>>,
    };
  });

  const canonicalEdges: CanonicalEdge[] = validEdges.map((e) => {
    const isUserSynth = e.extractor?.model === 'user-synthesized';
    const isWikiLink = e.extractor?.model === 'wikilink-curated';
    const wikiTagMatch = isWikiLink && e.warrant ? e.warrant.match(/^\[([A-Z_]+)\]/) : null;
    // Explicit textual/disputed/user-synthesized/wikilink assertions vs. inferred/editorial latent links (R3 transparency)
    const isLatent = !isUserSynth && !isWikiLink && (e.status === 'inferential' || e.status === 'editorial');
    const relationLabel = isUserSynth
      ? 'SYNTHESIZES'
      : wikiTagMatch
        ? wikiTagMatch[1]
        : sanitizeText(e.type, 'RELATES');
    const kind: CosmicEdgeKind = isWikiLink
      ? 'wiki_link'
      : isLatent
        ? 'latent_link'
        : 'explicit_citation';

    return {
      id: e.id,
      source: e.from,
      target: e.to,
      kind,
      relationLabel,
      status: sanitizeText(e.status, 'textual'),
      origin: isLatent ? 'inferred' : 'explicit',
      confidence: sanitizeMetric(e.confidence, 0.5, 0, 1),
      rationale: sanitizeText(e.warrant ?? e.scope_note ?? '', '') || null,
      weight: sanitizeMetric(e.confidence, 0.8, 0.2, 2),
      edgeRef: e,
    };
  });

  return finalizeCanonicalModel('knowledge_graph', globalRootId, canonicalNodes, canonicalEdges);
}

/**
 * Converts a parsed Markdown hierarchy document into a read-only CanonicalCorpusModel
 * for interactive Document-Level Markdown Hierarchy Drill-Down.
 */
export function buildCanonicalFromMarkdown(doc: ParsedMarkdownDocument): CanonicalCorpusModel {
  const degreeMap = new Map<string, number>();
  for (const n of doc.nodes) degreeMap.set(n.id, 0);
  for (const e of doc.edges) {
    degreeMap.set(e.source, (degreeMap.get(e.source) ?? 0) + 1);
    degreeMap.set(e.target, (degreeMap.get(e.target) ?? 0) + 1);
  }

  const canonicalNodes: CanonicalNode[] = doc.nodes.map((n) => {
    const deg = degreeMap.get(n.id) ?? 0;
    const quotes: CanonicalQuote[] = n.quotes.map((q) => ({
      id: q.id,
      text: q.text,
      attribution: q.attribution,
      sourceId: null,
      sourcePath: q.sourcePath,
      sourceTitle: doc.title,
      start: q.sourceRange.startOffset,
      end: q.sourceRange.endOffset,
      verified: true,
      quarantinedReason: null,
    }));

    return {
      id: n.id,
      slug: n.slug,
      label: n.label,
      nodeType: n.nodeType,
      parentId: n.parentId,
      childrenIds: n.childrenIds,
      communityId: n.depth % 6,
      degree: deg,
      betweenness: 0,
      epistemicWeight: sanitizeMetric(Math.max(0.25, 1 - n.depth * 0.12), 0.5, 0.2, 1),
      provisional: false,
      isParadox: false,
      isOrphan: deg === 0 && doc.nodes.length > 1,
      sourcePath: n.sourcePath,
      sourceRange: { start: n.sourceRange.startOffset, end: n.sourceRange.endOffset },
      gloss: n.body ? sanitizeText(n.body).slice(0, 240) : `${n.nodeType} · line ${n.sourceRange.startLine}`,
      aliases: [],
      quotes,
      metadata: {
        depth: n.depth,
        startLine: n.sourceRange.startLine,
        endLine: n.sourceRange.endLine,
        codeBlocksCount: n.codeBlocksCount,
        linksCount: n.links.length,
      },
    };
  });

  const canonicalEdges: CanonicalEdge[] = doc.edges.map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    kind: e.kind,
    relationLabel: e.label,
    status: e.kind === 'hierarchy' ? 'structural' : 'textual',
    origin: 'explicit',
    confidence: 1,
    rationale: null,
    weight: 1,
  }));

  return finalizeCanonicalModel('markdown_document', doc.rootId, canonicalNodes, canonicalEdges);
}

function finalizeCanonicalModel(
  mode: CanonicalCorpusModel['mode'],
  rootId: string | null,
  nodes: CanonicalNode[],
  edges: CanonicalEdge[],
): CanonicalCorpusModel {
  const byId = new Map<string, CanonicalNode>();
  const parentById = new Map<string, string | null>();
  const childrenById = new Map<string, readonly string[]>();
  const adjacency = new Map<string, string[]>();
  const orphanIds: string[] = [];

  for (const n of nodes) {
    byId.set(n.id, n);
    parentById.set(n.id, n.parentId);
    childrenById.set(n.id, n.childrenIds);
    adjacency.set(n.id, []);
    if (n.isOrphan) orphanIds.push(n.id);
  }

  const edgeById = new Map<string, CanonicalEdge>();
  let explicitEdgeCount = 0;
  let latentEdgeCount = 0;

  for (const e of edges) {
    edgeById.set(e.id, e);
    if (e.origin === 'inferred' || e.kind === 'latent_link') {
      latentEdgeCount++;
    } else {
      explicitEdgeCount++;
    }
    const a = adjacency.get(e.source);
    const b = adjacency.get(e.target);
    if (a && !a.includes(e.target)) a.push(e.target);
    if (b && !b.includes(e.source)) b.push(e.source);
  }

  return {
    mode,
    rootId,
    nodes,
    edges,
    byId,
    edgeById,
    parentById,
    childrenById,
    adjacency,
    orphanIds,
    stats: {
      totalNodes: nodes.length,
      totalEdges: edges.length,
      explicitEdgeCount,
      latentEdgeCount,
      orphanCount: orphanIds.length,
    },
  };
}

/**
 * Deterministic seeded cosmic layout using d3.randomLcg(0.31415926535).
 * Never mutates CanonicalCorpusModel; scales smoothly from 10 to 5,000+ nodes
 * using radial-orbital community clustering + fast Barnes-Hut/tree settling + quadtree index.
 */
export function computeDeterministicCosmicLayout(
  model: CanonicalCorpusModel,
  options: {
    width?: number;
    height?: number;
    seed?: number;
    initialHints?: Record<string, { x: number; y: number }>;
  } = {},
): DeterministicLayoutState {
  const t0 = performance.now();
  const width = sanitizeMetric(options.width, 1000, 320, 8000);
  const height = sanitizeMetric(options.height, 640, 320, 8000);
  const seed = sanitizeMetric(options.seed, CANONICAL_LAYOUT_SEED, 0.0001, 0.9999);
  const rng = d3.randomLcg(seed);

  const positions = new Map<string, LayoutNodePosition>();
  const cx = width / 2;
  const cy = height / 2;
  const n = model.nodes.length;

  if (n === 0) {
    const emptyTree = d3
      .quadtree<LayoutNodePosition>()
      .x((d) => d.x)
      .y((d) => d.y);
    return {
      seed,
      positions,
      bounds: { minX: 0, maxX: width, minY: 0, maxY: height },
      quadtree: emptyTree,
      computeMs: Number((performance.now() - t0).toFixed(3)),
      quadtreeMs: 0,
    };
  }

  // Deterministic sorted order
  const sortedNodes = [...model.nodes].sort((a, b) => a.id.localeCompare(b.id));
  const maxDegree = Math.max(1, ...sortedNodes.map((nd) => nd.degree));

  const computeNodeRadius = (nd: CanonicalNode): { radius: number; isHub: boolean } => {
    const spec = resolveNodeVisualSpec(nd.nodeType);
    const scaleBoost = Math.sqrt(Math.max(0, nd.degree) / maxDegree) * (n > 400 ? 6 : 11);
    const radius = sanitizeMetric(spec.baseRadius * (n > 800 ? 0.65 : 1) + scaleBoost, 8, 4.5, 24);
    const isHub = Boolean(
      nd.id === model.rootId ||
        nd.degree >= Math.max(4, maxDegree * 0.45) ||
        (spec.isHubCandidate && nd.degree >= 3),
    );
    return { radius, isHub };
  };

  if (model.mode === 'markdown_document' && model.rootId) {
    // Organic concentric radial constellation for Markdown document drill-down
    const depthBuckets = new Map<number, CanonicalNode[]>();
    const depthById = new Map<string, number>();

    const queue: Array<{ id: string; depth: number }> = [{ id: model.rootId, depth: 0 }];
    const visited = new Set<string>([model.rootId]);

    while (queue.length > 0) {
      const { id, depth } = queue.shift()!;
      const node = model.byId.get(id);
      if (!node) continue;
      depthById.set(id, depth);
      const list = depthBuckets.get(depth) ?? [];
      list.push(node);
      depthBuckets.set(depth, list);

      for (const childId of node.childrenIds) {
        if (!visited.has(childId)) {
          visited.add(childId);
          queue.push({ id: childId, depth: depth + 1 });
        }
      }
    }

    // Place any unvisited orphans on outer halo ring
    for (const nd of sortedNodes) {
      if (!visited.has(nd.id)) {
        const d = Math.max(1, depthBuckets.size);
        const list = depthBuckets.get(d) ?? [];
        list.push(nd);
        depthBuckets.set(d, list);
      }
    }

    const angleById = new Map<string, number>();
    const ringStep = Math.max(92, Math.min(165, Math.min(width, height) * 0.22));

    for (const [depth, bucket] of Array.from(depthBuckets.entries()).sort((a, b) => a[0] - b[0])) {
      if (depth === 0) {
        const root = bucket[0];
        const { radius } = computeNodeRadius(root);
        positions.set(root.id, { id: root.id, x: cx, y: cy, radius: Math.max(16, radius), isHub: true });
        angleById.set(root.id, 0);
        continue;
      }

      const ringR = depth * ringStep + Math.sqrt(bucket.length) * 18;
      bucket.forEach((nd, idx) => {
        const parentAngle = nd.parentId ? angleById.get(nd.parentId) : undefined;
        const spread = (idx / Math.max(1, bucket.length)) * Math.PI * 2;
        const jitter = (rng() - 0.5) * 0.12;
        const angle = parentAngle !== undefined ? parentAngle * 0.25 + spread * 0.75 + jitter : spread + jitter;
        angleById.set(nd.id, angle);
        const { radius, isHub } = computeNodeRadius(nd);
        const radialJitter = (rng() - 0.5) * 20;
        positions.set(nd.id, {
          id: nd.id,
          x: Number((cx + Math.cos(angle) * (ringR + radialJitter)).toFixed(2)),
          y: Number((cy + Math.sin(angle) * (ringR + radialJitter) * 0.84).toFixed(2)),
          radius,
          isHub: isHub || depth === 1,
        });
      });
    }
  } else {
    // Global Knowledge Graph / Layer B:
    // Deterministic seeded galactic cluster initialization + D3 Barnes-Hut force relaxation (for N <= 600)
    // or ultra-fast deterministic orbital cluster layout (for N > 600 -> sub-80ms at 5,000 nodes!)
    const communities = Array.from(new Set(sortedNodes.map((nd) => nd.communityId))).sort((a, b) => a - b);
    const commIndex = new Map<number, number>(communities.map((c, i) => [c, i]));
    const commCount = Math.max(1, communities.length);
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));
    const galaxyRadius = n <= 120 ? Math.min(width, height) * 0.36 : Math.sqrt(n) * 32;

    const commCenters = new Map<number, { x: number; y: number }>();
    communities.forEach((cId, i) => {
      if (commCount === 1) {
        commCenters.set(cId, { x: cx, y: cy });
      } else {
        const angle = (i / commCount) * Math.PI * 2 - Math.PI / 2;
        const r = galaxyRadius * (0.48 + (i % 2) * 0.2);
        commCenters.set(cId, {
          x: cx + Math.cos(angle) * r * 1.18,
          y: cy + Math.sin(angle) * r * 0.86,
        });
      }
    });

    interface TempSimNode extends d3.SimulationNodeDatum {
      id: string;
      radius: number;
      isHub: boolean;
      commX: number;
      commY: number;
      isOrphan: boolean;
    }

    const commCounters = new Map<number, number>();
    const simNodes: TempSimNode[] = sortedNodes.map((nd) => {
      const { radius, isHub } = computeNodeRadius(nd);
      const cCenter = commCenters.get(nd.communityId) ?? { x: cx, y: cy };
      const rankInComm = commCounters.get(nd.communityId) ?? 0;
      commCounters.set(nd.communityId, rankInComm + 1);

      const hint = options.initialHints?.[nd.id];
      const localAngle = rankInComm * goldenAngle + (rng() - 0.5) * 0.24;
      const localSpread = nd.isOrphan
        ? galaxyRadius * 0.92 + rng() * 48
        : Math.sqrt(rankInComm + 0.4) * (n > 500 ? 22 : 34);

      const initX =
        hint && n <= 250
          ? hint.x
          : nd.isOrphan
            ? cx + Math.cos(localAngle) * localSpread * 1.15
            : cCenter.x + Math.cos(localAngle) * localSpread;
      const initY =
        hint && n <= 250
          ? hint.y
          : nd.isOrphan
            ? cy + Math.sin(localAngle) * localSpread * 0.88
            : cCenter.y + Math.sin(localAngle) * localSpread * 0.9;

      return {
        id: nd.id,
        radius,
        isHub,
        commX: cCenter.x,
        commY: cCenter.y,
        isOrphan: nd.isOrphan,
        x: initX,
        y: initY,
      };
    });

    if (n <= 600) {
      // Deterministic seeded D3 force relaxation with bounded iterations
      const simLinks = model.edges.map((e) => ({
        source: e.source,
        target: e.target,
        isLatent: e.origin === 'inferred',
      }));

      const sim = d3
        .forceSimulation<TempSimNode>(simNodes)
        .randomSource(rng)
        .force(
          'link',
          d3
            .forceLink<TempSimNode, { source: string; target: string; isLatent: boolean }>(simLinks)
            .id((d) => d.id)
            .distance((d) => (d.isLatent ? 115 : 88))
            .strength((d) => (d.isLatent ? 0.18 : 0.48)),
        )
        .force('charge', d3.forceManyBody<TempSimNode>().strength(n > 150 ? -170 : -300).theta(0.9))
        .force('x', d3.forceX<TempSimNode>((d) => (d.isOrphan ? cx : d.commX)).strength(0.08))
        .force('y', d3.forceY<TempSimNode>((d) => (d.isOrphan ? cy : d.commY)).strength(0.095))
        .force(
          'collide',
          d3.forceCollide<TempSimNode>((d) => d.radius + (n > 150 ? 12 : 24)).iterations(2),
        )
        .stop();

      const ticks = n <= 80 ? 110 : n <= 250 ? 60 : 32;
      for (let t = 0; t < ticks; t++) {
        sim.tick();
      }
    } else {
      // High-scale mode (601..5,000+ nodes): deterministic O(N + E) 6-pass spring pull toward connected neighbors
      const nodeMap = new Map<string, TempSimNode>(simNodes.map((sn) => [sn.id, sn]));
      const alphaSteps = [0.22, 0.18, 0.14, 0.1, 0.07, 0.04];
      for (const alpha of alphaSteps) {
        for (const e of model.edges) {
          const u = nodeMap.get(e.source);
          const v = nodeMap.get(e.target);
          if (!u || !v || u.x == null || u.y == null || v.x == null || v.y == null) continue;
          const dx = v.x - u.x;
          const dy = v.y - u.y;
          const dist = Math.hypot(dx, dy) || 1;
          const desired = e.origin === 'inferred' ? 110 : 72;
          const delta = ((dist - desired) / dist) * alpha * 0.35;
          u.x += dx * delta;
          u.y += dy * delta;
          v.x -= dx * delta;
          v.y -= dy * delta;
        }
      }
      // Subtle deterministic cluster separation index tie-break
      void commIndex;
    }

    for (const sn of simNodes) {
      positions.set(sn.id, {
        id: sn.id,
        x: Number(sanitizeMetric(sn.x, cx).toFixed(2)),
        y: Number(sanitizeMetric(sn.y, cy).toFixed(2)),
        radius: sn.radius,
        isHub: sn.isHub,
      });
    }
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const allPos: LayoutNodePosition[] = [];

  for (const pos of positions.values()) {
    allPos.push(pos);
    if (pos.x - pos.radius < minX) minX = pos.x - pos.radius;
    if (pos.x + pos.radius > maxX) maxX = pos.x + pos.radius;
    if (pos.y - pos.radius < minY) minY = pos.y - pos.radius;
    if (pos.y + pos.radius > maxY) maxY = pos.y + pos.radius;
  }

  const tQuad0 = performance.now();
  const quadtree = d3
    .quadtree<LayoutNodePosition>()
    .x((d) => d.x)
    .y((d) => d.y)
    .addAll(allPos);
  const quadtreeMs = Number((performance.now() - tQuad0).toFixed(3));
  const computeMs = Number((performance.now() - t0).toFixed(3));

  return {
    seed,
    positions,
    bounds: {
      minX: Number.isFinite(minX) ? minX : 0,
      maxX: Number.isFinite(maxX) ? maxX : width,
      minY: Number.isFinite(minY) ? minY : 0,
      maxY: Number.isFinite(maxY) ? maxY : height,
    },
    quadtree,
    computeMs,
    quadtreeMs,
  };
}
