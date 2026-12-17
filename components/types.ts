import type {
  GraphAnalyticsResult,
  LayoutPosition,
} from '@/lib/analytics/graph';
import type {
  DiscourseEdgeRecord,
  EdgeStatus,
  EdgeType,
  EvidenceSpan,
  ExtractorMeta,
  GraphNodeRecord,
  NodeType,
} from '@/lib/schema';
import type {
  AdjudicationRow,
  AliasRow,
  CompiledPageRow,
  JobRow,
  RetrievalRunRow,
  SourceRow,
  WritebackProposalRow,
} from '@/lib/store/db';

export interface ResolvedEvidenceSpan extends EvidenceSpan {
  source_path: string;
  source_title: string;
  quote_text: string;
  context_before: string;
  context_after: string;
  live_verified: boolean;
}

export interface EnrichedEdgeRecord {
  id: string;
  type: EdgeType;
  from: string;
  to: string;
  status: EdgeStatus;
  evidence: EvidenceSpan[];
  evidence_resolved: ResolvedEvidenceSpan[];
  warrant: string | null;
  scope_note: string | null;
  contest_note: string | null;
  confidence: number;
  extractor: ExtractorMeta;
  schema: string;
  created_at: string;
  supersedes: string | null;
  retired?: boolean;
  source_id?: string | null;
}

export interface WorkspaceState {
  isSampleMode: boolean;
  geminiConfigured: boolean;
  config: {
    schemaVersion: string;
    directiveVersion?: string;
    offsetUnit?: string;
    writebackMode?: string;
    synthesisGate?: string;
    rankWeights?: {
      vector: number;
      lexical: number;
      graph: number;
      recency: number;
      epistemic: number;
    };
    maxFileMb: number;
    chunkChars: number;
    windowSize: number;
    nodeBudget: number;
    resolution: number;
    extractorModel: string;
  };
  sources: SourceRow[];
  nodes: GraphNodeRecord[];
  edges: EnrichedEdgeRecord[];
  discourseEdges: DiscourseEdgeRecord[];
  positions: Record<string, LayoutPosition>;
  analytics: GraphAnalyticsResult;
  jobs: JobRow[];
  compiledPages: CompiledPageRow[];
  aliases: AliasRow[];
  adjudications: AdjudicationRow[];
  withheldQuotes: Array<{
    id: string;
    source_id: string;
    segment_index: number;
    start_offset: number;
    end_offset: number;
    reason: string;
    created_at: string;
  }>;
  schemaRequests: Array<{
    id: string;
    requested_type: string;
    kind: string;
    context_source_id: string | null;
    created_at: string;
  }>;
  auditEvents: Array<{
    id: string;
    event_type: string;
    target_id: string;
    details: Record<string, unknown>;
    created_at: string;
  }>;
  writebackProposals: WritebackProposalRow[];
  retrievalRuns: RetrievalRunRow[];
}

export type SurfaceId = 'ingest' | 'compile' | 'graph' | 'search' | 'audit' | 'docs';

export interface SourceReaderTarget {
  sourceId: string;
  start?: number;
  end?: number;
}

export const COMMUNITY_COLORS_LIGHT = [
  '#2F6865', // Archival Teal
  '#8C672A', // Burnished Bronze
  '#3B5B7C', // Slate Ink Blue
  '#9B4D36', // Venetian Terracotta
  '#4E6B47', // Herbarium Moss
  '#6E5849', // Raw Umber
];

export const COMMUNITY_COLORS_DARK = [
  '#6FA3A0', // Patina Teal
  '#C6A467', // Brushed Brass
  '#7FA1C3', // Cool Steel
  '#C97D63', // Ochre Clay
  '#87A87C', // Muted Sage
  '#B59E88', // Warm Limestone
];

export type NodeTypeLabelMap = Record<NodeType, string>;
