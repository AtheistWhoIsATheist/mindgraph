import { Type } from '@google/genai';
import { computeGraphAnalytics } from './analytics/graph';
import { APP_CONFIG } from './config';
import { EXTRACTOR_MODEL, getGeminiClient, hasGeminiKey } from './gemini';
import {
  codepointLength,
  extractSurroundingContext,
  normalizeNFC,
  sha256Hex,
  utf16ToCodepointIndex,
  verifySpan,
} from './pipeline/verify';
import type { EdgeStatus, EdgeType, GraphEdgeRecord, GraphNodeRecord } from './schema';
import { getDb, listEdges, listNodes, listSources, recordRetrievalRun } from './store/db';
import { readVaultText } from './store/vault';

export interface LocateHit {
  source_id: string;
  source_title: string;
  source_path: string;
  start: number;
  end: number;
  offset_unit: 'unicode_codepoint_nfc';
  heading_path: string;
  quote_text: string;
  context_before: string;
  context_after: string;
  thinker: string;
  tradition: string;
  verified: boolean;
}

export interface QueryRouteDecision {
  path: 'fast' | 'deep';
  gate: 'auto' | 'fast' | 'deep';
  reasons: string[];
}

export interface HybridSignalBreakdown {
  candidate_id: string;
  label: string;
  kind: 'edge' | 'span';
  s_vec: number;
  s_lex: number;
  s_graph: number;
  s_rec: number;
  s_ep: number;
  total: number;
  status: string;
}

export interface ParadoxPreservedBlock {
  paradox_id: string;
  label: string;
  tension_axis: string;
  collapse_mode: string;
  why_unresolvable: string;
  resolution_blocked: true;
  poles: Array<{
    pole_id: string;
    pole_label: string;
    pole_type: string;
    source_path: string;
    range: string;
    quote_text: string;
  }>;
}

export interface PhenomenologyOntologySplit {
  detected: boolean;
  experiential_pole: string;
  ontological_pole: string;
  guard_note: string;
}

const EPISTEMIC_STABILITY: Record<string, number> = {
  textual: 1.0,
  inferential: 0.7,
  editorial: 0.5,
  disputed: 0.4,
  unverified: 0.0,
};

/**
 * Adaptive Query Routing Gate (apex-v2):
 * Routes simple exact-phrase or single-entity lookups to the FAST path (zero LLM synthesis)
 * and comparative, paradox, apophatic, or multi-tradition queries to the DEEP path.
 */
export function routeQuery(
  question: string,
  gate: 'auto' | 'fast' | 'deep' = APP_CONFIG.SYNTHESIS_GATE,
): QueryRouteDecision {
  if (gate === 'fast') {
    return { path: 'fast', gate, reasons: ['Explicitly pinned to FAST retrieval-only path by curator.'] };
  }
  if (gate === 'deep') {
    return { path: 'deep', gate, reasons: ['Explicitly pinned to DEEP synthesis + guardrail path by curator.'] };
  }

  const lower = question.toLowerCase();
  const reasons: string[] = [];

  if (/\b(paradox|resolve|reconcile|contradict|tension|aporia|antinomy)\b/.test(lower)) {
    reasons.push('Paradox / aporia / contradiction reasoning requested.');
  }
  if (/\b(compare|contrast|resonate|incommensurable|differ|between|versus|vs\.?|bridge|tradition)\b/.test(lower)) {
    reasons.push('Cross-tradition comparative or incommensurability analysis requested.');
  }
  if (/\b(emptiness|nothingness|śūnyatā|sunyata|gottheit|apophatic|unsayable|via negativa|nichts)\b/.test(lower)) {
    reasons.push('Apophatic / non-substantialist concept detected (apophatic guard active).');
  }
  if (/\b(experience|anxiety|angst|felt|phenomenolog|mood)\b/.test(lower) && /\b(being|ontology|ontological|ground|nothing|metaphys)\b/.test(lower)) {
    reasons.push('Phenomenology-to-ontology leap guard triggered (EC-32).');
  }
  if (question.trim().split(/\s+/).length >= 9) {
    reasons.push('Multi-clause analytical question (>= 9 tokens).');
  }

  if (reasons.length > 0) {
    return { path: 'deep', gate: 'auto', reasons };
  }
  return {
    path: 'fast',
    gate: 'auto',
    reasons: ['Direct lookup query — routed to FAST deterministic evidence path (zero unnecessary synthesis spend).'],
  };
}

function tokenizeForTfIdf(text: string): string[] {
  return normalizeNFC(text)
    .toLowerCase()
    .replace(/[^a-z0-9\u00c0-\u024f\u1e00-\u1eff\u0370-\u03ff\u1f00-\u1fff\u3040-\u9fff\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

function computeCosineSimilarity(queryTokens: string[], docTokens: string[]): number {
  if (queryTokens.length === 0 || docTokens.length === 0) return 0;
  const qMap = new Map<string, number>();
  for (const t of queryTokens) qMap.set(t, (qMap.get(t) ?? 0) + 1);
  const dMap = new Map<string, number>();
  for (const t of docTokens) dMap.set(t, (dMap.get(t) ?? 0) + 1);

  let dot = 0;
  let qNorm = 0;
  let dNorm = 0;
  for (const [k, v] of qMap.entries()) {
    qNorm += v * v;
    const dv = dMap.get(k);
    if (dv) dot += v * dv;
  }
  for (const v of dMap.values()) dNorm += v * v;
  if (qNorm === 0 || dNorm === 0) return 0;
  return dot / (Math.sqrt(qNorm) * Math.sqrt(dNorm));
}

/**
 * Auditable 5-Signal Hybrid Retrieval Scoring Formula (apex-v2):
 * Score = w_vec * S_vec + w_lex * S_lex + w_graph * S_graph + w_rec * S_rec + w_ep * S_ep
 * In historical_neutral mode, w_rec is set to 0 and remaining weights re-normalize to 1.0.
 */
export function scoreHybridCandidate(input: {
  candidateId: string;
  label: string;
  kind: 'edge' | 'span';
  queryText: string;
  substantiveTokens: string[];
  candidateText: string;
  graphCentrality: number; // [0, 1]
  createdAtIso: string;
  status: string;
  historicalNeutral?: boolean;
  nowMs?: number;
}): HybridSignalBreakdown {
  const qTokens = tokenizeForTfIdf(input.queryText);
  const dTokens = tokenizeForTfIdf(input.candidateText);
  const sVec = Math.min(1, Math.max(0, computeCosineSimilarity(qTokens, dTokens)));

  const lowerCand = normalizeNFC(input.candidateText).toLowerCase();
  const matchedLex = input.substantiveTokens.filter((t) => lowerCand.includes(t)).length;
  const sLex =
    input.substantiveTokens.length > 0
      ? Math.min(1, matchedLex / input.substantiveTokens.length)
      : 0;

  const sGraph = Math.min(1, Math.max(0, input.graphCentrality));

  const nowMs = input.nowMs ?? Date.now();
  const createdMs = Date.parse(input.createdAtIso);
  const deltaDays = Number.isFinite(createdMs) ? Math.max(0, (nowMs - createdMs) / 86400000) : 0;
  const sRec = input.historicalNeutral ? 0 : Math.exp(-0.02 * deltaDays);

  const sEp = EPISTEMIC_STABILITY[input.status] ?? 0.0;

  const baseW = APP_CONFIG.RANK_WEIGHTS;
  const wRec = input.historicalNeutral ? 0 : baseW.rec;
  const denom = baseW.vec + baseW.lex + baseW.graph + wRec + baseW.ep;
  const total =
    (baseW.vec * sVec +
      baseW.lex * sLex +
      baseW.graph * sGraph +
      wRec * sRec +
      baseW.ep * sEp) /
    (denom || 1);

  return {
    candidate_id: input.candidateId,
    label: input.label,
    kind: input.kind,
    s_vec: Math.round(sVec * 1000) / 1000,
    s_lex: Math.round(sLex * 1000) / 1000,
    s_graph: Math.round(sGraph * 1000) / 1000,
    s_rec: Math.round(sRec * 1000) / 1000,
    s_ep: Math.round(sEp * 1000) / 1000,
    total: Math.round(total * 1000) / 1000,
    status: input.status,
  };
}

/**
 * Mode 1 — Locate (§II.3):
 * Exact-phrase and token retrieval returning verified spans at canonical Unicode NFC codepoint offsets
 * with 200 codepoints of context before and after. Never synthesises.
 */
export function locateSpans(query: string, limit = 20): {
  query: string;
  hits: LocateHit[];
  searchedSources: number;
  unsearchableSources: number;
} {
  const cleaned = normalizeNFC(query.trim());
  const sources = listSources();
  const searchableSources = sources.filter(
    (s) => s.status === 'compiled' || s.status === 'excerpted' || s.status === 'registered',
  );
  const unsearchableSources = sources.length - searchableSources.length;

  if (!cleaned) {
    return {
      query: cleaned,
      hits: [],
      searchedSources: searchableSources.length,
      unsearchableSources,
    };
  }

  const db = getDb();
  const sourceMap = new Map(searchableSources.map((s) => [s.id, s]));
  const textCache = new Map<string, string>();
  const getText = (sourceId: string): string => {
    if (!textCache.has(sourceId)) {
      const src = sourceMap.get(sourceId);
      if (!src) return '';
      try {
        textCache.set(sourceId, normalizeNFC(readVaultText(src.path)));
      } catch {
        textCache.set(sourceId, '');
      }
    }
    return textCache.get(sourceId)!;
  };

  const hits: LocateHit[] = [];
  const seenSpanKeys = new Set<string>();
  const lowerQuery = cleaned.toLowerCase();
  const queryTerms = lowerQuery
    .replace(/[^a-z0-9\u00c0-\u024f\u1e00-\u1eff\u0370-\u03ff\u1f00-\u1fff\u3040-\u9fff\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !QUERY_STOPWORDS.has(t) && t !== 'the' && t !== 'and' && t !== 'for');

  // 1. Exact substring scan across searchable NFC vault texts, emitting canonical codepoint offsets
  for (const src of searchableSources) {
    const fullText = getText(src.id);
    if (!fullText) continue;
    const lowerText = fullText.toLowerCase();
    const totalCp = codepointLength(fullText);

    let searchStart = 0;
    let foundExact = false;
    while (hits.length < limit) {
      const idx = lowerText.indexOf(lowerQuery, searchStart);
      if (idx === -1) break;
      foundExact = true;

      const sentStartUtf16 = Math.max(0, fullText.lastIndexOf('\n', idx) + 1);
      const nextNewline = fullText.indexOf('\n', idx + cleaned.length);
      const sentEndUtf16 = nextNewline === -1 ? fullText.length : nextNewline;
      const spanStartUtf16 =
        fullText.slice(sentStartUtf16, sentStartUtf16 + 2) === '> '
          ? sentStartUtf16 + 2
          : sentStartUtf16;

      const cpStart = utf16ToCodepointIndex(fullText, spanStartUtf16);
      const cpLineEnd = utf16ToCodepointIndex(fullText, sentEndUtf16);
      const cpEnd = Math.min(totalCp, Math.min(cpLineEnd, cpStart + 420));

      const spanKey = `${src.id}|${cpStart}|${cpEnd}`;
      if (!seenSpanKeys.has(spanKey)) {
        const check = verifySpan(fullText, cpStart, cpEnd);
        if (check.ok) {
          seenSpanKeys.add(spanKey);
          const ctx = extractSurroundingContext(fullText, cpStart, cpEnd, 200);
          const segRow = db
            .prepare(
              `SELECT heading_path FROM segments WHERE source_id = ? AND start_offset <= ? AND end_offset >= ? LIMIT 1`,
            )
            .get(src.id, cpStart, cpStart);

          hits.push({
            source_id: src.id,
            source_title: src.title,
            source_path: src.path,
            start: cpStart,
            end: cpEnd,
            offset_unit: APP_CONFIG.OFFSET_UNIT,
            heading_path: segRow ? String(segRow.heading_path) : 'Document Root',
            quote_text: check.slice,
            context_before: ctx.before,
            context_after: ctx.after,
            thinker: src.thinker_hint || 'Unspecified',
            tradition: src.tradition_hint || 'Unspecified',
            verified: true,
          });
        }
      }
      searchStart = idx + cleaned.length;
    }

    // 2. Multi-term segment match if exact phrase wasn't found
    if (!foundExact && queryTerms.length > 0 && hits.length < limit) {
      const segs = db
        .prepare(`SELECT start_offset, end_offset, heading_path, text FROM segments WHERE source_id = ?`)
        .all(src.id);
      for (const seg of segs) {
        if (hits.length >= limit) break;
        const segText = normalizeNFC(String(seg.text));
        const lowerSeg = segText.toLowerCase();
        const matchCount = queryTerms.filter((t) => lowerSeg.includes(t)).length;
        if (matchCount >= Math.min(2, queryTerms.length)) {
          const start = Number(seg.start_offset);
          const end = Number(seg.end_offset);
          const spanKey = `${src.id}|${start}|${end}`;
          if (seenSpanKeys.has(spanKey)) continue;
          const check = verifySpan(fullText, start, end);
          if (!check.ok) continue;
          seenSpanKeys.add(spanKey);
          const ctx = extractSurroundingContext(fullText, start, end, 200);
          hits.push({
            source_id: src.id,
            source_title: src.title,
            source_path: src.path,
            start,
            end,
            offset_unit: APP_CONFIG.OFFSET_UNIT,
            heading_path: String(seg.heading_path),
            quote_text: check.slice,
            context_before: ctx.before,
            context_after: ctx.after,
            thinker: src.thinker_hint || 'Unspecified',
            tradition: src.tradition_hint || 'Unspecified',
            verified: true,
          });
        }
      }
    }
  }

  return {
    query: cleaned,
    hits: hits.slice(0, limit),
    searchedSources: searchableSources.length,
    unsearchableSources,
  };
}

export interface TraverseEdgeGroup {
  type: EdgeType;
  status: EdgeStatus;
  edges: Array<{
    edge: GraphEdgeRecord;
    fromNode: GraphNodeRecord;
    toNode: GraphNodeRecord;
    hop: number;
    betweennessContribution: number;
    spans: Array<{
      source_id: string;
      source_path: string;
      start: number;
      end: number;
      quote_text: string;
      verified: boolean;
    }>;
  }>;
}

/**
 * Mode 2 — Traverse (§II.3):
 * Evidence-bearing 1, 2, or bounded 3-hop neighborhood grouped by type & status,
 * sorted by betweenness contribution rather than alphabetically.
 */
export function traverseNode(nodeId: string, depth: 1 | 2 | 3 = 2): {
  rootNode: GraphNodeRecord | null;
  depth: 1 | 2 | 3;
  bounded: boolean;
  boundedNote: string | null;
  groups: TraverseEdgeGroup[];
  totalEdgesReached: number;
} {
  const nodes = listNodes(false);
  const edges = listEdges(false);
  const sources = listSources();
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const sourceMap = new Map(sources.map((s) => [s.id, s]));
  const rootNode = nodeMap.get(nodeId) ?? null;

  if (!rootNode) {
    return {
      rootNode: null,
      depth,
      bounded: depth === 3,
      boundedNote: null,
      groups: [],
      totalEdgesReached: 0,
    };
  }

  const analytics = computeGraphAnalytics(nodes, edges);
  const maxEdgesCap = depth === 3 ? 40 : 120;

  const visitedNodes = new Map<string, number>([[nodeId, 0]]);
  const collectedEdges = new Map<string, { edge: GraphEdgeRecord; hop: number }>();
  const queue: Array<{ id: string; hop: number }> = [{ id: nodeId, hop: 0 }];

  while (queue.length > 0 && collectedEdges.size < maxEdgesCap) {
    const curr = queue.shift()!;
    if (curr.hop >= depth) continue;

    for (const edge of edges) {
      if (edge.from !== curr.id && edge.to !== curr.id) continue;
      if (!collectedEdges.has(edge.id)) {
        collectedEdges.set(edge.id, { edge, hop: curr.hop + 1 });
      }
      const nextId = edge.from === curr.id ? edge.to : edge.from;
      if (!visitedNodes.has(nextId)) {
        visitedNodes.set(nextId, curr.hop + 1);
        queue.push({ id: nextId, hop: curr.hop + 1 });
      }
      if (collectedEdges.size >= maxEdgesCap) break;
    }
  }

  const groupMap = new Map<string, TraverseEdgeGroup>();
  const textCache = new Map<string, string>();

  for (const { edge, hop } of collectedEdges.values()) {
    const fromNode = nodeMap.get(edge.from);
    const toNode = nodeMap.get(edge.to);
    if (!fromNode || !toNode) continue;

    const bwScore =
      Math.round(
        (((analytics.betweenness[edge.from] ?? 0) + (analytics.betweenness[edge.to] ?? 0)) / 2) *
          10000,
      ) / 10000;

    const spans = edge.evidence.map((ev) => {
      const src = sourceMap.get(ev.source_id);
      let quoteText = '';
      if (src) {
        if (!textCache.has(src.id)) {
          try {
            textCache.set(src.id, normalizeNFC(readVaultText(src.path)));
          } catch {
            textCache.set(src.id, '');
          }
        }
        const txt = textCache.get(src.id)!;
        const check = verifySpan(txt, ev.start, ev.end);
        quoteText = check.ok ? check.slice : '[span unverified]';
      }
      return {
        source_id: ev.source_id,
        source_path: src?.path ?? ev.source_id,
        start: ev.start,
        end: ev.end,
        quote_text: quoteText,
        verified: ev.verified,
      };
    });

    const groupKey = `${edge.type}|${edge.status}`;
    if (!groupMap.has(groupKey)) {
      groupMap.set(groupKey, { type: edge.type, status: edge.status, edges: [] });
    }
    groupMap.get(groupKey)!.edges.push({
      edge,
      fromNode,
      toNode,
      hop,
      betweennessContribution: bwScore,
      spans,
    });
  }

  const groups = Array.from(groupMap.values())
    .map((g) => ({
      ...g,
      edges: g.edges.sort(
        (a, b) =>
          b.betweennessContribution - a.betweennessContribution || a.hop - b.hop,
      ),
    }))
    .sort((a, b) => {
      const maxA = a.edges[0]?.betweennessContribution ?? 0;
      const maxB = b.edges[0]?.betweennessContribution ?? 0;
      return maxB - maxA;
    });

  return {
    rootNode,
    depth,
    bounded: depth === 3,
    boundedNote:
      depth === 3
        ? `Bounded 3-hop traversal (capped at ${maxEdgesCap} edges to prevent whole-corpus walk collapse).`
        : null,
    groups,
    totalEdgesReached: collectedEdges.size,
  };
}

export interface AnswerContractResult {
  question: string;
  claim: string;
  evidence: Array<{
    source_id: string;
    source_path: string;
    source_title: string;
    start: number;
    end: number;
    offset_unit: 'unicode_codepoint_nfc';
    quote_text: string;
    verified: boolean;
  }>;
  warrant: string;
  status: 'textual' | 'inferential' | 'editorial' | 'contested' | 'unaddressed' | 'paradox_preserved';
  coverage: {
    searched_sources: number;
    unsearchable_sources: number;
    total_sources: number;
    reason_unsearchable: string | null;
  };
  not_found: string;
  route: QueryRouteDecision;
  historical_neutral: boolean;
  ranking_breakdown: HybridSignalBreakdown[];
  paradox_preserved?: ParadoxPreservedBlock;
  phenomenology_ontology_split?: PhenomenologyOntologySplit;
  apophatic_guard_active: boolean;
  apophatic_guard_note: string | null;
  contested_sides?: Array<{ side: string; source_path: string; range: string; quote: string }>;
  ungrounded_candidates?: Array<{ label: string; type: string; note: string }>;
  synthesis_attribution: 'retrieval-only' | 'model (unendorsed)';
}

const QUERY_STOPWORDS = new Set([
  'what', 'when', 'where', 'which', 'while', 'whose', 'whom', 'does', 'done', 'have', 'been',
  'being', 'were', 'will', 'would', 'could', 'should', 'might', 'must', 'shall', 'about', 'above',
  'after', 'again', 'against', 'among', 'around', 'because', 'before', 'below', 'between', 'beyond',
  'during', 'into', 'over', 'under', 'through', 'with', 'without', 'from', 'that', 'this', 'these',
  'those', 'they', 'their', 'them', 'there', 'here', 'then', 'than', 'both', 'each', 'other',
  'some', 'such', 'only', 'very', 'also', 'just', 'more', 'most', 'much', 'many', 'address',
  'addresses', 'addressed', 'addressing', 'mention', 'mentions', 'mentioned', 'discuss', 'discusses',
  'discussed', 'discussing', 'explain', 'explains', 'explained', 'compare', 'compares', 'compared',
  'contrast', 'contrasts', 'relate', 'relates', 'related', 'relation', 'relationship', 'connection',
  'corpus', 'source', 'sources', 'text', 'texts', 'passage', 'passages', 'author', 'authors',
  'philosopher', 'philosophers', 'thinker', 'thinkers', 'says', 'said', 'mean', 'means', 'meant',
  'meaning', 'think', 'thinks', 'thought', 'view', 'views', 'claim', 'claims', 'argue', 'argues',
  'argued', 'question', 'answer', 'topic', 'issue', 'problem', 'concept', 'term', 'idea', 'notion',
  'nature', 'role', 'form', 'kind', 'type', 'sense', 'work', 'works', 'articulate', 'articulates',
  'resolve', 'reconcile', 'solve',
]);

export function extractSubstantiveQueryTokens(question: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const raw = normalizeNFC(question)
    .toLowerCase()
    .replace(/[^a-z0-9\u00c0-\u024f\u1e00-\u1eff\u0370-\u03ff\u1f00-\u1fff\u3040-\u9fff\s]/g, ' ')
    .split(/\s+/);
  for (const tok of raw) {
    if (tok.length >= 4 && !QUERY_STOPWORDS.has(tok) && !seen.has(tok)) {
      seen.add(tok);
      out.push(tok);
    }
  }
  return out;
}

export interface AnswerQuestionOptions {
  gate?: 'auto' | 'fast' | 'deep';
  historicalNeutral?: boolean;
}

/**
 * Mode 3 — Answer (apex-v2 7-field Grounded Contract):
 * CLAIM, EVIDENCE, WARRANT, STATUS, COVERAGE, NOT FOUND + Guardrails (Paradox Preservation,
 * Apophatic Guard, Phenomenology→Ontology Split, Contested Dual-Side, Unaddressed Refusal).
 * Logs every execution to `retrieval_runs` with exact 5-signal ranking weights.
 */
export async function answerQuestion(
  question: string,
  options: AnswerQuestionOptions = {},
): Promise<AnswerContractResult> {
  const startMs = Date.now();
  const cleaned = normalizeNFC(question.trim());
  const gate = options.gate ?? APP_CONFIG.SYNTHESIS_GATE;
  const historicalNeutral = Boolean(options.historicalNeutral);
  const route = routeQuery(cleaned, gate);

  const sources = listSources();
  const searchableSources = sources.filter(
    (s) => s.status === 'compiled' || s.status === 'excerpted' || s.status === 'registered',
  );
  const unsearchable = sources.filter(
    (s) => s.status !== 'compiled' && s.status !== 'excerpted' && s.status !== 'registered',
  );
  const coverage = {
    searched_sources: searchableSources.length,
    unsearchable_sources: unsearchable.length,
    total_sources: sources.length,
    reason_unsearchable:
      unsearchable.length > 0
        ? unsearchable.map((s) => `${s.original_filename} (${s.status})`).join(', ')
        : null,
  };

  const tokens = extractSubstantiveQueryTokens(cleaned);
  const minTokenOverlap = tokens.length >= 2 ? 2 : 1;

  const nodes = listNodes(false);
  const edges = listEdges(false);
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const sourceMap = new Map(searchableSources.map((s) => [s.id, s]));
  const analytics = computeGraphAnalytics(nodes, edges);

  const textCache = new Map<string, string>();
  const readCached = (srcId: string): string => {
    if (!textCache.has(srcId)) {
      const s = sourceMap.get(srcId);
      if (!s) return '';
      try {
        textCache.set(srcId, normalizeNFC(readVaultText(s.path)));
      } catch {
        textCache.set(srcId, '');
      }
    }
    return textCache.get(srcId)!;
  };

  const logRun = (status: string, candidatesCount: number) => {
    try {
      recordRetrievalRun({
        id: `ret:${sha256Hex(`${cleaned}|${route.path}|${Date.now()}`).slice(0, 12)}`,
        query: cleaned,
        mode: 'answer',
        route_path: route.path,
        route_reasons: route.reasons,
        weights: historicalNeutral
          ? { ...APP_CONFIG.RANK_WEIGHTS, recency: 0 }
          : { ...APP_CONFIG.RANK_WEIGHTS },
        historical_neutral: historicalNeutral,
        candidates_count: candidatesCount,
        status,
        latency_ms: Date.now() - startMs,
      });
    } catch {
      // Never block retrieval on telemetry write failure
    }
  };

  // --- Check Paradox Preservation Guardrail (EC-33) ---
  const lowerQ = cleaned.toLowerCase();
  const paradoxNodes = nodes.filter(
    (n) => n.type === 'paradox' && n.data?.resolution_blocked === true,
  );
  let matchedParadox: GraphNodeRecord | null = null;
  for (const pn of paradoxNodes) {
    const pText = `${pn.label} ${String(pn.data?.tension_axis ?? '')} ${String(pn.data?.why_unresolvable ?? '')}`.toLowerCase();
    const poleEdges = edges.filter((e) => e.type === 'HAS_POLE' && e.from === pn.id);
    const poleLabels = poleEdges.map((e) => (nodeMap.get(e.to)?.label ?? '').toLowerCase()).join(' ');
    const fullHaystack = `${pText} ${poleLabels}`;
    const overlap = tokens.filter((t) => fullHaystack.includes(t)).length;
    const explicitParadoxCue = /\b(paradox|resolve|reconcile|contradict|tension)\b/.test(lowerQ);
    if ((explicitParadoxCue && overlap >= 1) || overlap >= Math.max(2, Math.min(3, tokens.length))) {
      matchedParadox = pn;
      break;
    }
  }

  // Score Layer A edges with the 5-signal hybrid formula
  const scoredEdges: Array<{ edge: GraphEdgeRecord; hitsCount: number; breakdown: HybridSignalBreakdown }> = [];
  for (const e of edges) {
    if (e.type === 'SLICED_FROM' || e.type === 'APPEARS_IN' || e.type === 'ATTRIBUTED_TO') continue;
    const fromNode = nodeMap.get(e.from);
    const toNode = nodeMap.get(e.to);
    const fromLabel = (fromNode?.label ?? '').toLowerCase();
    const toLabel = (toNode?.label ?? '').toLowerCase();
    const combined = `${fromLabel} ${toLabel} ${e.type.toLowerCase()} ${(e.warrant ?? '').toLowerCase()} ${(e.contest_note ?? '').toLowerCase()} ${(e.scope_note ?? '').toLowerCase()}`;
    const hitsCount = tokens.filter((tok) => combined.includes(tok)).length;
    if (hitsCount < minTokenOverlap && !(matchedParadox && e.from === matchedParadox.id)) continue;

    const centrality = Math.min(
      1,
      ((analytics.betweenness[e.from] ?? 0) + (analytics.betweenness[e.to] ?? 0)) * 2.5 +
        ((analytics.degrees[e.from] ?? 0) + (analytics.degrees[e.to] ?? 0)) / 30,
    );
    const breakdown = scoreHybridCandidate({
      candidateId: e.id,
      label: `${fromNode?.label ?? e.from} ${e.type} ${toNode?.label ?? e.to}`,
      kind: 'edge',
      queryText: cleaned,
      substantiveTokens: tokens,
      candidateText: combined,
      graphCentrality: centrality,
      createdAtIso: e.created_at,
      status: e.status,
      historicalNeutral,
    });
    scoredEdges.push({ edge: e, hitsCount, breakdown });
  }
  scoredEdges.sort(
    (a, b) =>
      b.breakdown.total - a.breakdown.total ||
      b.hitsCount - a.hitsCount ||
      (b.edge.status === 'disputed' ? 1 : 0) - (a.edge.status === 'disputed' ? 1 : 0),
  );
  const matchingEdges = scoredEdges.map((s) => s.edge);

  // Also gather Locate hits that satisfy the substantive multi-token overlap threshold
  const locateHits: LocateHit[] = [];
  const locateBreakdowns: HybridSignalBreakdown[] = [];
  const seenLocate = new Set<string>();
  if (tokens.length > 0) {
    const candidateHits: Array<{ hit: LocateHit; score: number; breakdown: HybridSignalBreakdown }> = [];
    const evalHit = (h: LocateHit) => {
      const k = `${h.source_id}|${h.start}|${h.end}`;
      if (seenLocate.has(k)) return;
      const haystack = `${h.source_title} ${h.thinker} ${h.tradition} ${h.context_before} ${h.quote_text} ${h.context_after}`.toLowerCase();
      const score = tokens.filter((t) => haystack.includes(t)).length;
      if (score >= minTokenOverlap) {
        seenLocate.add(k);
        const src = sourceMap.get(h.source_id);
        const breakdown = scoreHybridCandidate({
          candidateId: k,
          label: `${h.source_title} [${h.start}–${h.end}]`,
          kind: 'span',
          queryText: cleaned,
          substantiveTokens: tokens,
          candidateText: haystack,
          graphCentrality: 0.25,
          createdAtIso: src?.ingested_at ?? new Date().toISOString(),
          status: 'textual',
          historicalNeutral,
        });
        candidateHits.push({ hit: h, score, breakdown });
      }
    };

    const directLocate = locateSpans(cleaned, 4);
    for (const h of directLocate.hits) evalHit(h);
    for (const tok of tokens.slice(0, 5)) {
      const res = locateSpans(tok, 4);
      for (const h of res.hits) evalHit(h);
    }
    candidateHits.sort((a, b) => b.breakdown.total - a.breakdown.total || b.score - a.score);
    for (const item of candidateHits.slice(0, 6)) {
      locateHits.push(item.hit);
      locateBreakdowns.push(item.breakdown);
    }
  }

  const rankingBreakdown = [
    ...scoredEdges.slice(0, 5).map((s) => s.breakdown),
    ...locateBreakdowns.slice(0, 3),
  ].sort((a, b) => b.total - a.total);

  // Build verified evidence list
  const evidence: AnswerContractResult['evidence'] = [];
  const seenEv = new Set<string>();
  for (const e of matchingEdges.slice(0, 6)) {
    for (const ev of e.evidence) {
      const key = `${ev.source_id}|${ev.start}|${ev.end}`;
      if (seenEv.has(key)) continue;
      const src = sourceMap.get(ev.source_id);
      if (!src) continue;
      const txt = readCached(src.id);
      const check = verifySpan(txt, ev.start, ev.end);
      if (!check.ok) continue;
      seenEv.add(key);
      evidence.push({
        source_id: src.id,
        source_path: src.path,
        source_title: src.title,
        start: check.start,
        end: check.end,
        offset_unit: APP_CONFIG.OFFSET_UNIT,
        quote_text: check.slice,
        verified: true,
      });
    }
  }
  for (const h of locateHits) {
    if (evidence.length >= 6) break;
    const key = `${h.source_id}|${h.start}|${h.end}`;
    if (seenEv.has(key)) continue;
    seenEv.add(key);
    evidence.push({
      source_id: h.source_id,
      source_path: h.source_path,
      source_title: h.source_title,
      start: h.start,
      end: h.end,
      offset_unit: APP_CONFIG.OFFSET_UNIT,
      quote_text: h.quote_text,
      verified: h.verified,
    });
  }

  // --- Guardrails: Apophatic Guard & Phenomenology→Ontology Split (EC-32) ---
  const touchedNodeIds = new Set<string>();
  for (const e of matchingEdges) {
    touchedNodeIds.add(e.from);
    touchedNodeIds.add(e.to);
  }
  const apophaticNodes = Array.from(touchedNodeIds)
    .map((id) => nodeMap.get(id))
    .filter((n): n is GraphNodeRecord => Boolean(n && n.data?.apophatic_guard === true));
  const apophaticGuardActive = apophaticNodes.length > 0 || matchedParadox !== null;
  const apophaticGuardNote = apophaticGuardActive
    ? `Apophatic guard active (${apophaticNodes.map((n) => n.label).join(', ') || matchedParadox?.label}): negative/non-substantial terms resist positive reification into an entity or substance.`
    : null;

  const hasPhenomenologicalCue = /\b(anxiety|angst|mood|experienc|phenomenolog|attunement|boredom)\b/.test(lowerQ);
  const hasOntologicalCue = /\b(being|nothing|ontology|ontological|ground|metaphys|substance|nihil)\b/.test(lowerQ);
  const phenomenologyOntologySplit: PhenomenologyOntologySplit | undefined =
    hasPhenomenologicalCue && hasOntologicalCue
      ? {
          detected: true,
          experiential_pole: 'Experiential / phenomenological disclosure (e.g., Angst, existential attunement).',
          ontological_pole: 'Ontological / metaphysical claim (e.g., das Nichts, ground of beings).',
          guard_note:
            'EC-32 Split Guard: Phenomenological disclosure does not automatically entail an ontological substance claim without an explicit textual bridge.',
        }
      : undefined;

  // --- PARADOX PRESERVATION PATH (EC-33): Never resolve a resolution_blocked paradox ---
  if (matchedParadox) {
    const poleEdges = edges.filter((e) => e.type === 'HAS_POLE' && e.from === matchedParadox!.id);
    const poles: ParadoxPreservedBlock['poles'] = [];
    for (const pe of poleEdges) {
      const target = nodeMap.get(pe.to);
      const firstEv = pe.evidence[0];
      const src = firstEv ? sourceMap.get(firstEv.source_id) : undefined;
      const txt = src ? readCached(src.id) : '';
      const check = firstEv && txt ? verifySpan(txt, firstEv.start, firstEv.end) : null;
      if (check?.ok && src && firstEv) {
        const key = `${src.id}|${check.start}|${check.end}`;
        if (!seenEv.has(key)) {
          seenEv.add(key);
          evidence.unshift({
            source_id: src.id,
            source_path: src.path,
            source_title: src.title,
            start: check.start,
            end: check.end,
            offset_unit: APP_CONFIG.OFFSET_UNIT,
            quote_text: check.slice,
            verified: true,
          });
        }
      }
      poles.push({
        pole_id: pe.to,
        pole_label: target?.label ?? pe.to,
        pole_type: target?.type ?? 'concept',
        source_path: src?.path ?? 'unresolved',
        range: firstEv ? `${firstEv.start}–${firstEv.end}` : 'n/a',
        quote_text: check?.ok ? check.slice : '[span unverified]',
      });
    }

    const paradoxBlock: ParadoxPreservedBlock = {
      paradox_id: matchedParadox.id,
      label: matchedParadox.label,
      tension_axis: String(matchedParadox.data?.tension_axis ?? 'Non-dual tension'),
      collapse_mode: String(matchedParadox.data?.collapse_mode ?? 'Collapsing either pole destroys the philosophical position.'),
      why_unresolvable: String(matchedParadox.data?.why_unresolvable ?? 'Resolution is explicitly blocked in the schema.'),
      resolution_blocked: true,
      poles,
    };

    logRun('paradox_preserved', rankingBreakdown.length);
    return {
      question: cleaned,
      claim: `Paradox preserved (resolution blocked): "${matchedParadox.label}" holds ${poles.map((p) => p.pole_label).join(' and ')} in non-reducible tension; the system refuses to collapse or resolve this paradox by assertion.`,
      evidence: evidence.slice(0, 6),
      warrant: `${paradoxBlock.why_unresolvable} Collapse risk: ${paradoxBlock.collapse_mode}`,
      status: 'paradox_preserved',
      coverage,
      not_found:
        'A deductive synthesis resolving the two poles is structurally disallowed by schema invariant 8 (resolution_blocked: true); consult commentary traditions directly.',
      route,
      historical_neutral: historicalNeutral,
      ranking_breakdown: rankingBreakdown,
      paradox_preserved: paradoxBlock,
      phenomenology_ontology_split: phenomenologyOntologySplit,
      apophatic_guard_active: true,
      apophatic_guard_note: apophaticGuardNote,
      synthesis_attribution: 'retrieval-only',
    };
  }

  // --- UNADDRESSED REFUSAL PATH (EC-15): zero evidence-bearing spans or matching assertions ---
  if (evidence.length === 0) {
    const nearest = nodes
      .filter((n) => n.type === 'concept' || n.type === 'term' || n.type === 'aporia' || n.type === 'paradox')
      .slice(0, 3)
      .map((n) => ({
        label: n.label,
        type: n.type,
        note: 'UNGROUNDED CANDIDATE — present in corpus, does NOT address the query.',
      }));

    logRun('unaddressed', 0);
    return {
      question: cleaned,
      claim: 'The corpus does not address this.',
      evidence: [],
      warrant: `No verified source spans or Layer A assertions matched query terms (${tokens.join(', ') || cleaned}).`,
      status: 'unaddressed',
      coverage,
      not_found: `Primary textual passages addressing "${cleaned}" are absent from the ${coverage.searched_sources} searchable sources.`,
      route,
      historical_neutral: historicalNeutral,
      ranking_breakdown: [],
      apophatic_guard_active: false,
      apophatic_guard_note: null,
      ungrounded_candidates: nearest,
      synthesis_attribution: 'retrieval-only',
    };
  }

  // --- CONTEST PATH (EC-14): detect disputed edges among matches ---
  const disputedEdges = matchingEdges.filter((e) => e.status === 'disputed');
  const isContested = disputedEdges.length > 0;
  const contestedSides: AnswerContractResult['contested_sides'] = isContested
    ? disputedEdges.map((e) => {
        const firstEv = e.evidence[0];
        const src = firstEv ? sourceMap.get(firstEv.source_id) : undefined;
        const txt = src ? readCached(src.id) : '';
        const slice =
          firstEv && txt ? verifySpan(txt, firstEv.start, firstEv.end).slice : '';
        return {
          side: `${nodeMap.get(e.from)?.label ?? e.from} ${e.type} ${nodeMap.get(e.to)?.label ?? e.to} — ${e.contest_note ?? e.warrant ?? 'Disputed reading'}`,
          source_path: src?.path ?? 'unresolved',
          range: firstEv ? `${firstEv.start}–${firstEv.end}` : 'n/a',
          quote: slice,
        };
      })
    : undefined;

  const hasEditorial = matchingEdges.some((e) => e.status === 'editorial');
  const hasInferential = matchingEdges.some((e) => e.status === 'inferential');
  const resolvedStatus: AnswerContractResult['status'] = isContested
    ? 'contested'
    : hasEditorial
      ? 'editorial'
      : hasInferential
        ? 'inferential'
        : 'textual';

  // Only invoke Gemini synthesis when routed to DEEP path AND GEMINI_API_KEY is available
  if (route.path === 'deep' && hasGeminiKey()) {
    try {
      const ai = getGeminiClient();
      const contextLines = evidence
        .map(
          (ev, i) =>
            `[${i + 1}] ${ev.source_title} (${ev.source_path}:${ev.start}-${ev.end} NFC codepoints): "${ev.quote_text}"`,
        )
        .join('\n');
      const contestLines = isContested
        ? `\nCONTESTED EDGES:\n${contestedSides!.map((c) => `- ${c.side}`).join('\n')}`
        : '';
      const guardLines = [
        apophaticGuardNote ? `APOPHATIC GUARD: ${apophaticGuardNote}` : '',
        phenomenologyOntologySplit ? `PHENOMENOLOGY-ONTOLOGY GUARD: ${phenomenologyOntologySplit.guard_note}` : '',
      ]
        .filter(Boolean)
        .join('\n');

      const resp = await ai.models.generateContent({
        model: EXTRACTOR_MODEL,
        contents: `Question: ${cleaned}\n\nVERIFIED SPANS:\n${contextLines}${contestLines}${guardLines ? `\n${guardLines}` : ''}\n\nReturn JSON with keys: claim (one precise declarative sentence answering the question — if contested, explicitly state the disagreement without averaging it; respect any apophatic or phenomenology-ontology guard), warrant (one sentence explaining why the verified spans support the claim), not_found (one sentence naming what would deepen or settle the question that is absent from these spans).`,
        config: {
          systemInstruction:
            'You are a scholarly evidence summarizer. Never invent quotes, never claim convergence across traditions, never reify apophatic negations into substances, and preserve disagreement when contested spans are present.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              claim: { type: Type.STRING },
              warrant: { type: Type.STRING },
              not_found: { type: Type.STRING },
            },
            required: ['claim', 'warrant', 'not_found'],
          },
        },
      });
      const parsed = JSON.parse((resp.text ?? '{}').trim()) as {
        claim?: string;
        warrant?: string;
        not_found?: string;
      };
      if (parsed.claim && parsed.warrant) {
        logRun(resolvedStatus, rankingBreakdown.length);
        return {
          question: cleaned,
          claim: parsed.claim,
          evidence,
          warrant: parsed.warrant,
          status: resolvedStatus,
          coverage,
          not_found:
            parsed.not_found ||
            'Original-language manuscripts and secondary commentaries outside the registered vault were not consulted.',
          route,
          historical_neutral: historicalNeutral,
          ranking_breakdown: rankingBreakdown,
          phenomenology_ontology_split: phenomenologyOntologySplit,
          apophatic_guard_active: apophaticGuardActive,
          apophatic_guard_note: apophaticGuardNote,
          contested_sides: contestedSides,
          synthesis_attribution: 'model (unendorsed)',
        };
      }
    } catch {
      // Fall through to deterministic retrieval-only summary
    }
  }

  // Deterministic retrieval-only summary (used on FAST path or when model is unavailable)
  const topEdge = matchingEdges[0];
  const claim = isContested
    ? `The corpus contains a contested reading regarding ${nodeMap.get(disputedEdges[0].from)?.label ?? 'these concepts'} and ${nodeMap.get(disputedEdges[0].to)?.label ?? 'their relation'}; both sides are preserved below without averaging.`
    : topEdge
      ? `${nodeMap.get(topEdge.from)?.label ?? topEdge.from} ${topEdge.type.toLowerCase().replace(/_/g, ' ')} ${nodeMap.get(topEdge.to)?.label ?? topEdge.to}, supported by ${evidence.length} verified span(s).`
      : `Found ${evidence.length} verified passage(s) addressing "${cleaned}" across ${new Set(evidence.map((e) => e.source_id)).size} registered source(s).`;

  const warrant = isContested
    ? disputedEdges[0].contest_note ||
      'Disputed status recorded in Layer A with conflicting scholarly readings.'
    : topEdge?.warrant ||
      `Grounded directly in ${evidence.length} verbatim span slice(s) verified against immutable vault files.`;

  logRun(resolvedStatus, rankingBreakdown.length);
  return {
    question: cleaned,
    claim,
    evidence,
    warrant,
    status: resolvedStatus,
    coverage,
    not_found:
      'Original-language critical editions and uncited secondary commentaries beyond the registered vault are absent from this corpus.',
    route,
    historical_neutral: historicalNeutral,
    ranking_breakdown: rankingBreakdown,
    phenomenology_ontology_split: phenomenologyOntologySplit,
    apophatic_guard_active: apophaticGuardActive,
    apophatic_guard_note: apophaticGuardNote,
    contested_sides: contestedSides,
    synthesis_attribution: 'retrieval-only',
  };
}
