export const SCHEMA_VERSION = '2.0.0' as const;

export const NODE_TYPES = [
  'thinker',
  'text',
  'edition',
  'source',
  'quote',
  'concept',
  'term',
  'position',
  'argument',
  'aporia',
  'paradox',
  'tradition',
  'distinction',
  'decision',
] as const;

export type NodeType = (typeof NODE_TYPES)[number];

export const NODE_TYPE_PREFIX: Record<NodeType, string> = {
  thinker: 'thn',
  text: 'txt',
  edition: 'edn',
  source: 'src',
  quote: 'qte',
  concept: 'cpt',
  term: 'trm',
  position: 'pos',
  argument: 'arg',
  aporia: 'apo',
  paradox: 'prx',
  tradition: 'trd',
  distinction: 'dst',
  decision: 'dec',
};

export const NODE_REQUIRED_FIELDS: Record<NodeType, readonly string[]> = {
  thinker: ['canonical_name', 'aliases', 'dates', 'tradition_ids'],
  text: ['title', 'author_id', 'year', 'original_language', 'genre'],
  edition: ['text_id', 'translator', 'publisher', 'year', 'language', 'is_original'],
  source: ['path', 'sha256', 'bytes', 'media_type', 'language', 'ingested_at', 'state', 'edition_id'],
  quote: ['source_id', 'start', 'end', 'text', 'heading_path', 'verified', 'translated', 'translator'],
  concept: ['label', 'tradition_ids', 'gloss', 'apophatic_guard'],
  term: ['original', 'transliteration', 'script', 'language', 'gloss', 'concept_ids'],
  position: ['label', 'holder_ids', 'thesis'],
  argument: ['conclusion', 'premise_ids', 'form', 'target_id'],
  aporia: ['question', 'why_unresolvable', 'functional_value', 'tradition_ids', 'status'],
  paradox: ['label', 'tension_axis', 'collapse_mode', 'apophatic_guard', 'resolution_blocked'],
  tradition: ['label', 'period', 'region', 'parent_id'],
  distinction: ['pole_a_id', 'pole_b_id', 'author_id', 'statement', 'constraint_active'],
  decision: ['decision_type', 'actor', 'rationale', 'subject_ids', 'outcome'],
};

export const EDGE_TYPES = [
  // Family 1 — Attribution & Provenance (5)
  'SLICED_FROM',
  'APPEARS_IN',
  'ATTRIBUTED_TO',
  'EXPRESSES',
  'DEFINES',
  // Family 2 — Historical & Bibliographic (4)
  'EDITION_OF',
  'TRANSLATED_BY',
  'INFLUENCED_BY',
  'ANTICIPATES',
  // Family 3 — Argumentative & Dialectical (6)
  'DEVELOPS',
  'CRITIQUES',
  'INVERTS',
  'SUPPORTS',
  'CONTRADICTS',
  'UNDERMINES',
  // Family 4 — Comparative (Interpretive by Construction) (3)
  'RESONATES_WITH',
  'INCOMMENSURABLE_WITH',
  'RECASTS',
  // Family 5 — Structural Tension & Boundary (2)
  'HAS_POLE',
  'CONTRASTS',
] as const;

export type EdgeType = (typeof EDGE_TYPES)[number];

export type EdgeFamily =
  | 'attribution'
  | 'historical'
  | 'argumentative'
  | 'comparative'
  | 'structural_tension';

export const EDGE_STATUSES = ['textual', 'inferential', 'editorial', 'disputed'] as const;
export type EdgeStatus = (typeof EDGE_STATUSES)[number];

export const BANNED_EDGE_TYPES = new Set([
  'related_to',
  'associated_with',
  'connected_to',
  'linked_to',
  'similar_to',
  'mentions',
]);

export const FORBIDDEN_METADATA_RELATION_KEYS = new Set([
  'related_to',
  'connected_to',
  'associated_with',
  'untyped_relations',
  'custom_edges',
  'links_to',
  'relations',
  'edges',
  'extra_relations',
]);

export interface EdgeTypeSpec {
  type: EdgeType;
  family: EdgeFamily;
  statusFloor: EdgeStatus;
  editorialOnly: boolean;
  requiresScopeNote: boolean;
  acyclic: boolean;
  requiresBothSideSpans: boolean;
  meaning: string;
}

export const EDGE_TYPE_SPECS: Record<EdgeType, EdgeTypeSpec> = {
  SLICED_FROM: {
    type: 'SLICED_FROM',
    family: 'attribution',
    statusFloor: 'textual',
    editorialOnly: false,
    requiresScopeNote: false,
    acyclic: false,
    requiresBothSideSpans: false,
    meaning: 'Links verbatim quote slice directly to its immutable byte-hashed source file',
  },
  APPEARS_IN: {
    type: 'APPEARS_IN',
    family: 'attribution',
    statusFloor: 'textual',
    editorialOnly: false,
    requiresScopeNote: false,
    acyclic: false,
    requiresBothSideSpans: false,
    meaning: 'Locates the span within its specific edition or abstract work',
  },
  ATTRIBUTED_TO: {
    type: 'ATTRIBUTED_TO',
    family: 'attribution',
    statusFloor: 'textual',
    editorialOnly: false,
    requiresScopeNote: false,
    acyclic: false,
    requiresBothSideSpans: false,
    meaning: 'Authorship or attributed voice per verified metadata',
  },
  EXPRESSES: {
    type: 'EXPRESSES',
    family: 'attribution',
    statusFloor: 'textual',
    editorialOnly: false,
    requiresScopeNote: false,
    acyclic: false,
    requiresBothSideSpans: false,
    meaning: 'Passage articulates or enacts the concept',
  },
  DEFINES: {
    type: 'DEFINES',
    family: 'attribution',
    statusFloor: 'textual',
    editorialOnly: false,
    requiresScopeNote: false,
    acyclic: false,
    requiresBothSideSpans: false,
    meaning: 'Passage introduces, delimits, or fixes a technical term sense',
  },
  EDITION_OF: {
    type: 'EDITION_OF',
    family: 'historical',
    statusFloor: 'textual',
    editorialOnly: false,
    requiresScopeNote: false,
    acyclic: false,
    requiresBothSideSpans: false,
    meaning: 'Links a concrete edition or translation to its abstract work',
  },
  TRANSLATED_BY: {
    type: 'TRANSLATED_BY',
    family: 'historical',
    statusFloor: 'textual',
    editorialOnly: false,
    requiresScopeNote: false,
    acyclic: false,
    requiresBothSideSpans: false,
    meaning: 'Identifies the translator or edition through whom the corpus holds the text',
  },
  INFLUENCED_BY: {
    type: 'INFLUENCED_BY',
    family: 'historical',
    statusFloor: 'inferential',
    editorialOnly: false,
    requiresScopeNote: false,
    acyclic: true,
    requiresBothSideSpans: false,
    meaning: 'Evidenced historical influence; must remain acyclic (DAG enforced)',
  },
  ANTICIPATES: {
    type: 'ANTICIPATES',
    family: 'historical',
    statusFloor: 'editorial',
    editorialOnly: true,
    requiresScopeNote: false,
    acyclic: false,
    requiresBothSideSpans: false,
    meaning: 'Retroactive interpretive reading; never textual',
  },
  DEVELOPS: {
    type: 'DEVELOPS',
    family: 'argumentative',
    statusFloor: 'textual',
    editorialOnly: false,
    requiresScopeNote: false,
    acyclic: false,
    requiresBothSideSpans: false,
    meaning: 'Extends or refines a line of thought',
  },
  CRITIQUES: {
    type: 'CRITIQUES',
    family: 'argumentative',
    statusFloor: 'textual',
    editorialOnly: false,
    requiresScopeNote: false,
    acyclic: false,
    requiresBothSideSpans: false,
    meaning: 'Explicitly challenges a named target',
  },
  INVERTS: {
    type: 'INVERTS',
    family: 'argumentative',
    statusFloor: 'textual',
    editorialOnly: false,
    requiresScopeNote: false,
    acyclic: false,
    requiresBothSideSpans: false,
    meaning: 'Reverses a thesis while preserving its operative terms',
  },
  SUPPORTS: {
    type: 'SUPPORTS',
    family: 'argumentative',
    statusFloor: 'textual',
    editorialOnly: false,
    requiresScopeNote: false,
    acyclic: false,
    requiresBothSideSpans: false,
    meaning: 'Supplies a premise or textual grounding',
  },
  CONTRADICTS: {
    type: 'CONTRADICTS',
    family: 'argumentative',
    statusFloor: 'textual',
    editorialOnly: false,
    requiresScopeNote: false,
    acyclic: false,
    requiresBothSideSpans: true,
    meaning: 'Mutual incompatibility; requires verified spans on both sides',
  },
  UNDERMINES: {
    type: 'UNDERMINES',
    family: 'argumentative',
    statusFloor: 'inferential',
    editorialOnly: false,
    requiresScopeNote: false,
    acyclic: false,
    requiresBothSideSpans: false,
    meaning: 'Removes warrant for a premise without direct negation',
  },
  RESONATES_WITH: {
    type: 'RESONATES_WITH',
    family: 'comparative',
    statusFloor: 'editorial',
    editorialOnly: true,
    requiresScopeNote: true,
    acyclic: false,
    requiresBothSideSpans: false,
    meaning: 'Structural or phenomenological resemblance — explicitly NOT identity or shared essence',
  },
  INCOMMENSURABLE_WITH: {
    type: 'INCOMMENSURABLE_WITH',
    family: 'comparative',
    statusFloor: 'editorial',
    editorialOnly: true,
    requiresScopeNote: false,
    acyclic: false,
    requiresBothSideSpans: false,
    meaning: 'Shared vocabulary or problem space, incompatible standards of what counts as an answer',
  },
  RECASTS: {
    type: 'RECASTS',
    family: 'comparative',
    statusFloor: 'editorial',
    editorialOnly: true,
    requiresScopeNote: false,
    acyclic: false,
    requiresBothSideSpans: false,
    meaning: 'Restates an inherited problem in a distinct register or idiom',
  },
  HAS_POLE: {
    type: 'HAS_POLE',
    family: 'structural_tension',
    statusFloor: 'textual',
    editorialOnly: false,
    requiresScopeNote: false,
    acyclic: false,
    requiresBothSideSpans: false,
    meaning: 'Binds each contradictory pole (minimum 2) to a paradox node',
  },
  CONTRASTS: {
    type: 'CONTRASTS',
    family: 'structural_tension',
    statusFloor: 'textual',
    editorialOnly: false,
    requiresScopeNote: false,
    acyclic: false,
    requiresBothSideSpans: false,
    meaning: 'Binds the two poles of an active distinction node (exact cardinality 2)',
  },
};

export interface EvidenceSpan {
  source_id: string;
  start: number;
  end: number;
  quote_id: string;
  verified: boolean;
  translated?: boolean;
  translator?: string | null;
  offset_unit?: 'unicode_codepoint_nfc';
}

export interface ExtractorMeta {
  stage?: string;
  model: string;
  version: string;
  model_version?: string;
  prompt_sha: string;
  extractor_version?: string;
  run_id?: string;
}

export interface GraphNodeRecord {
  id: string;
  type: NodeType;
  label: string;
  canonical_key: string;
  data: Record<string, unknown>;
  provisional: boolean;
  retired: boolean;
  schema: string;
  created_at: string;
  superseded_by: string | null;
}

export interface GraphEdgeRecord {
  id: string;
  type: EdgeType;
  from: string;
  to: string;
  status: EdgeStatus;
  evidence: EvidenceSpan[];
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

export interface DiscourseEdgeRecord {
  id: string;
  term_a: string;
  term_b: string;
  weight: number;
  window_size: number;
  source_id: string;
}

export type SourceStatus =
  | 'registered'
  | 'compiled'
  | 'excerpted'
  | 'refused'
  | 'ocr_required'
  | 'too_short'
  | 'failed_with_reason'
  | 'removed';

export type JobState = 'queued' | 'running' | 'done' | 'failed_with_reason' | 'refused';

export function isValidNodeType(value: string): value is NodeType {
  return (NODE_TYPES as readonly string[]).includes(value);
}

export function isValidEdgeType(value: string): value is EdgeType {
  if (BANNED_EDGE_TYPES.has(value.toLowerCase())) return false;
  return (EDGE_TYPES as readonly string[]).includes(value);
}

export function isValidEdgeStatus(value: string): value is EdgeStatus {
  return (EDGE_STATUSES as readonly string[]).includes(value);
}

export function defaultDataForNode(
  type: NodeType,
  label: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  switch (type) {
    case 'thinker':
      return {
        canonical_name: label,
        aliases: [],
        dates: null,
        tradition_ids: [],
        ...extra,
      };
    case 'text':
      return {
        title: label,
        author_id: '',
        year: null,
        original_language: 'en',
        language: 'en',
        genre: 'treatise',
        ...extra,
      };
    case 'edition':
      return {
        text_id: '',
        translator: null,
        publisher: '',
        year: null,
        language: 'en',
        is_original: false,
        ...extra,
      };
    case 'source':
      return {
        path: '',
        sha256: '',
        bytes: 0,
        media_type: 'text/plain',
        language: 'en',
        ingested_at: new Date().toISOString(),
        state: 'registered',
        edition_id: null,
        ...extra,
      };
    case 'quote':
      return {
        source_id: '',
        start: 0,
        end: 0,
        text: label,
        heading_path: 'Document Root',
        verified: false,
        translated: false,
        translator: null,
        ...extra,
      };
    case 'concept':
      return {
        label,
        tradition_ids: [],
        gloss: '',
        apophatic_guard: false,
        ...extra,
      };
    case 'term':
      return {
        original: label,
        transliteration: label,
        script: 'Latin',
        language: 'und',
        gloss: '',
        concept_ids: [],
        ...extra,
      };
    case 'position':
      return {
        label,
        holder_ids: [],
        thesis: '',
        ...extra,
      };
    case 'argument':
      return {
        conclusion: label,
        premise_ids: [],
        form: 'transcendental',
        target_id: null,
        ...extra,
      };
    case 'aporia':
      return {
        question: label,
        why_unresolvable: '',
        functional_value: '',
        tradition_ids: [],
        status: 'open',
        ...extra,
      };
    case 'paradox':
      return {
        label,
        tension_axis: 'ontological',
        collapse_mode: 'collapses into privative nihilism or reified substance',
        apophatic_guard: true,
        resolution_blocked: true,
        ...extra,
      };
    case 'tradition':
      return {
        label,
        period: '',
        region: '',
        parent_id: null,
        ...extra,
      };
    case 'distinction':
      return {
        pole_a_id: '',
        pole_b_id: '',
        a: '',
        b: '',
        author_id: '',
        statement: label,
        constraint_active: true,
        ...extra,
      };
    case 'decision':
      return {
        decision_type: 'alias_merge',
        actor: 'curator',
        rationale: label,
        subject_ids: [],
        outcome: 'recorded',
        ...extra,
      };
  }
}
