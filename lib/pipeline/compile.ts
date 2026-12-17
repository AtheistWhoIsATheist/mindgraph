import { Type } from '@google/genai';
import { APP_CONFIG } from '../config';
import { EXTRACTOR_MODEL, getGeminiClient, hasGeminiKey } from '../gemini';
import {
  EDGE_STATUSES,
  EDGE_TYPES,
  EDGE_TYPE_SPECS,
  NODE_TYPES,
  SCHEMA_VERSION,
  defaultDataForNode,
  isValidEdgeStatus,
  isValidEdgeType,
  isValidNodeType,
  type EdgeStatus,
  type EdgeType,
  type ExtractorMeta,
  type GraphEdgeRecord,
  type GraphNodeRecord,
  type NodeType,
} from '../schema';
import { getDb, getSourceById, listAliases } from '../store/db';
import { readVaultText } from '../store/vault';
import { commitCompiledSource, type CommitCompilationResult } from '../store/write';
import { formatPipelineError, runSegmentWithRetry } from './error-format';
import { harvestQuotes } from './harvest';
import { segmentText } from './segment';
import {
  codepointLength,
  computeEdgeId,
  computeNodeId,
  computeQuoteId,
  normalizeNFC,
  sha256Hex,
  sliceByCodepoints,
  verifySpan,
} from './verify';

const EXTRACTION_SYSTEM_PROMPT = `You are extracting typed relations with source spans from one segment of a philosophical text (Schema ${SCHEMA_VERSION}).
Allowed node types: ${NODE_TYPES.filter((t) => t !== 'source' && t !== 'quote' && t !== 'decision').join(', ')}.
Allowed edge types: ${EDGE_TYPES.join(', ')}.
Forbidden edge types: related_to, associated_with, connected_to, linked_to, similar_to, mentions.
Allowed status values: ${EDGE_STATUSES.join(', ')}.

Rules:
1. For every relation return {from_type, from_label, type, to_type, to_label, status, start, end, confidence, warrant, scope_note}.
2. start and end MUST be exact 0-based Unicode NFC codepoint offsets INTO THE SEGMENT TEXT bounding a contiguous passage that directly states or supports the relation. Do NOT return quoted text — the system slices the source at your offsets.
3. Default status is "textual". Use "inferential" only when derived from stated relations and explain the rule in warrant.
4. RESONATES_WITH, INCOMMENSURABLE_WITH, RECASTS, and ANTICIPATES are ALWAYS status "editorial" with a warrant.
5. RESONATES_WITH MUST include a non-empty scope_note answering: what would have to be shown for this to be more than a resemblance?
6. Never resolve a paradox node by asserting identity between poles; bind poles via HAS_POLE and preserve tension.
7. Omit any relation you cannot bound with exact offsets. Returning {"relations": []} is valid and preferred over guessing.`;

const PROMPT_SHA = sha256Hex(EXTRACTION_SYSTEM_PROMPT).slice(0, 12);

interface ProposedRelation {
  from_type: string;
  from_label: string;
  type: string;
  to_type: string;
  to_label: string;
  status: string;
  start: number;
  end: number;
  confidence: number;
  warrant?: string;
  scope_note?: string;
}

const EXTRACTION_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    relations: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          from_type: { type: Type.STRING },
          from_label: { type: Type.STRING },
          type: { type: Type.STRING },
          to_type: { type: Type.STRING },
          to_label: { type: Type.STRING },
          status: { type: Type.STRING },
          start: { type: Type.INTEGER },
          end: { type: Type.INTEGER },
          confidence: { type: Type.NUMBER },
          warrant: { type: Type.STRING },
          scope_note: { type: Type.STRING },
        },
        required: [
          'from_type',
          'from_label',
          'type',
          'to_type',
          'to_label',
          'status',
          'start',
          'end',
          'confidence',
        ],
      },
    },
  },
  required: ['relations'],
};

async function callGeminiExtraction(
  segmentTextContent: string,
  opts: {
    segmentIndex: number;
    totalSegments: number;
    retryFeedback?: string;
    signal?: AbortSignal;
    onRetry?: (info: {
      segmentIndex: number;
      totalSegments: number;
      nextAttempt: number;
      maxAttempts: number;
      delayMs: number;
      code?: number;
      status?: string;
    }) => void;
  },
): Promise<{ relations: ProposedRelation[]; attemptsUsed: number }> {
  const ai = getGeminiClient();
  const cpLen = codepointLength(segmentTextContent);
  const userContent = opts.retryFeedback
    ? `Retry span extraction. Previous offsets failed verification: ${opts.retryFeedback}\nReturn exact Unicode NFC codepoint offsets [start, end) into <segment> only; the quotation is sliced by the system.\n\n<segment codepoint_length="${cpLen}">\n${segmentTextContent}\n</segment>`
    : `Extract typed philosophical relations with exact Unicode NFC codepoint offsets [start, end) into <segment>.\n\n<segment codepoint_length="${cpLen}">\n${segmentTextContent}\n</segment>`;

  const { value, attemptsUsed } = await runSegmentWithRetry(
    opts.segmentIndex,
    opts.totalSegments,
    async () => {
      const response = await ai.models.generateContent({
        model: EXTRACTOR_MODEL,
        contents: userContent,
        config: {
          systemInstruction: EXTRACTION_SYSTEM_PROMPT,
          responseMimeType: 'application/json',
          responseSchema: EXTRACTION_RESPONSE_SCHEMA,
        },
      });
      const raw = (response.text ?? '{"relations":[]}').trim();
      const parsed = JSON.parse(raw) as { relations?: ProposedRelation[] };
      return Array.isArray(parsed.relations) ? parsed.relations : [];
    },
    {
      maxAttempts: 4,
      baseDelayMs: 1500,
      maxDelayMs: 15_000,
      signal: opts.signal,
      onRetry: opts.onRetry,
    },
  );

  return { relations: value, attemptsUsed };
}

function resolveAliasCanonicalId(label: string, aliasLookup: Map<string, string>): string | null {
  return aliasLookup.get(label.trim().toLowerCase()) ?? null;
}

export interface CompileProgressUpdate {
  stage: string;
  percent: number;
  quotesVerified?: number;
  quotesWithheld?: number;
}

export interface CompileSourceOptions {
  sourceId: string;
  mode?: 'gemini' | 'deterministic';
  signal?: AbortSignal;
  onProgress?: (update: CompileProgressUpdate) => void;
}

export interface CompileSourceOutcome {
  ok: boolean;
  cancelled?: boolean;
  sourceId: string;
  modeUsed: 'gemini' | 'deterministic';
  commit: CommitCompilationResult | null;
  error?: string;
  guidance?: string;
  technicalDetail?: string;
  retryable?: boolean;
  sampled: boolean;
  sampledChars: number;
  totalChars: number;
  quotesVerified: number;
  quotesWithheld: number;
  schemaRequestsLogged: number;
  elapsedMs: number;
}

export async function compileSource(options: CompileSourceOptions): Promise<CompileSourceOutcome> {
  const startMs = Date.now();
  const report = (
    stage: string,
    percent: number,
    counters?: { quotesVerified?: number; quotesWithheld?: number },
  ) => {
    options.onProgress?.({
      stage,
      percent,
      quotesVerified: counters?.quotesVerified,
      quotesWithheld: counters?.quotesWithheld,
    });
  };

  if (options.signal?.aborted) {
    return {
      ok: false,
      cancelled: true,
      sourceId: options.sourceId,
      modeUsed: options.mode ?? 'deterministic',
      commit: null,
      error: 'Cancelled before reading source.',
      sampled: false,
      sampledChars: 0,
      totalChars: 0,
      quotesVerified: 0,
      quotesWithheld: 0,
      schemaRequestsLogged: 0,
      elapsedMs: Date.now() - startMs,
    };
  }

  report('Reading source from vault', 10);
  const source = getSourceById(options.sourceId);
  if (!source) {
    return {
      ok: false,
      sourceId: options.sourceId,
      modeUsed: options.mode ?? 'deterministic',
      commit: null,
      error: `Source ${options.sourceId} not found.`,
      sampled: false,
      sampledChars: 0,
      totalChars: 0,
      quotesVerified: 0,
      quotesWithheld: 0,
      schemaRequestsLogged: 0,
      elapsedMs: Date.now() - startMs,
    };
  }

  if (source.status === 'refused' || source.status === 'ocr_required' || source.status === 'too_short' || source.status === 'removed') {
    return {
      ok: false,
      sourceId: source.id,
      modeUsed: options.mode ?? 'deterministic',
      commit: null,
      error: `Source ${source.id} has status "${source.status}" and cannot be compiled (${source.refusal_reason ?? 'deficiency recorded'}).`,
      sampled: false,
      sampledChars: 0,
      totalChars: source.total_chars ?? 0,
      quotesVerified: 0,
      quotesWithheld: 0,
      schemaRequestsLogged: 0,
      elapsedMs: Date.now() - startMs,
    };
  }

  const fullText = normalizeNFC(readVaultText(source.path));
  const totalChars = codepointLength(fullText);
  const sampled = totalChars > APP_CONFIG.CHUNK_CHARS;
  const workingText = sampled ? sliceByCodepoints(fullText, 0, APP_CONFIG.CHUNK_CHARS) : fullText;
  const sampledChars = codepointLength(workingText);
  const sampledNote = sampled
    ? `Sampled first ${sampledChars.toLocaleString()} of ${totalChars.toLocaleString()} Unicode NFC codepoints (per-call budget ${APP_CONFIG.CHUNK_CHARS.toLocaleString()}).`
    : null;

  report('Segmenting & harvesting quotations', 28);
  const segResult = segmentText(workingText);
  const harvested = harvestQuotes(source.id, workingText);
  report('Building verified quote anchors', 45, {
    quotesVerified: harvested.length,
    quotesWithheld: 0,
  });
  const now = new Date().toISOString();
  const runId = `run:${sha256Hex(`${source.id}|${now}`).slice(0, 12)}`;

  // Alias lookup (Tier 2)
  const aliasLookup = new Map<string, string>();
  for (const a of listAliases()) {
    aliasLookup.set(a.surface_form.toLowerCase(), a.canonical_node_id);
  }

  const nodesMap = new Map<string, GraphNodeRecord>();
  const edgesMap = new Map<string, GraphEdgeRecord>();
  const withheld: Array<{ segmentIndex: number; start: number; end: number; reason: string }> = [];
  const schemaRequests: Array<{ requestedType: string; kind: 'node' | 'edge' }> = [];

  const ensureNode = (type: NodeType, rawLabel: string): string => {
    const label = rawLabel.trim();
    const aliased = resolveAliasCanonicalId(label, aliasLookup);
    if (aliased) return aliased;

    const id = computeNodeId(type, label);
    if (!nodesMap.has(id)) {
      nodesMap.set(id, {
        id,
        type,
        label,
        canonical_key: label.toLowerCase(),
        data: defaultDataForNode(type, label),
        provisional: false,
        retired: false,
        schema: SCHEMA_VERSION,
        created_at: now,
        superseded_by: null,
      });
    }
    return id;
  };

  // Always create deterministic text / thinker / tradition anchor nodes from source metadata
  const textNodeId = ensureNode('text', source.title);
  const thinkerNodeId = source.thinker_hint ? ensureNode('thinker', source.thinker_hint) : null;
  if (source.tradition_hint) {
    ensureNode('tradition', source.tradition_hint);
  }

  const deterministicExtractor: ExtractorMeta = {
    stage: 'harvest_quotes',
    model: 'deterministic-harvester-v2',
    version: APP_CONFIG.EXTRACTOR_VERSION,
    model_version: APP_CONFIG.EXTRACTOR_VERSION,
    prompt_sha: 'deterministic',
    extractor_version: APP_CONFIG.EXTRACTOR_VERSION,
    run_id: runId,
  };

  // Link every deterministically harvested quote to its source (SLICED_FROM), text, & thinker
  for (const q of harvested) {
    const shortLabel = q.text.length > 64 ? `${q.text.slice(0, 61)}…` : q.text;
    nodesMap.set(q.id, {
      id: q.id,
      type: 'quote',
      label: shortLabel,
      canonical_key: `${source.id}|${q.start}|${q.end}`,
      data: defaultDataForNode('quote', shortLabel, {
        source_id: source.id,
        start: q.start,
        end: q.end,
        offset_unit: APP_CONFIG.OFFSET_UNIT,
        text: q.text,
        verified: true,
        kind: q.kind,
      }),
      provisional: false,
      retired: false,
      schema: SCHEMA_VERSION,
      created_at: now,
      superseded_by: null,
    });

    const ev = {
      source_id: source.id,
      start: q.start,
      end: q.end,
      offset_unit: APP_CONFIG.OFFSET_UNIT,
      quote_id: q.id,
      verified: true,
    };

    const slicedId = computeEdgeId(source.sha256, q.start, q.end, 'SLICED_FROM', q.id, source.id);
    edgesMap.set(slicedId, {
      id: slicedId,
      type: 'SLICED_FROM',
      from: q.id,
      to: source.id,
      status: 'textual',
      evidence: [ev],
      warrant: null,
      scope_note: null,
      contest_note: null,
      confidence: 1.0,
      extractor: deterministicExtractor,
      schema: SCHEMA_VERSION,
      created_at: now,
      supersedes: null,
      retired: false,
      source_id: source.id,
    });

    const appearsId = computeEdgeId(source.sha256, q.start, q.end, 'APPEARS_IN', q.id, textNodeId);
    edgesMap.set(appearsId, {
      id: appearsId,
      type: 'APPEARS_IN',
      from: q.id,
      to: textNodeId,
      status: 'textual',
      evidence: [ev],
      warrant: null,
      scope_note: null,
      contest_note: null,
      confidence: 0.99,
      extractor: deterministicExtractor,
      schema: SCHEMA_VERSION,
      created_at: now,
      supersedes: null,
      retired: false,
      source_id: source.id,
    });

    if (thinkerNodeId) {
      const attrId = computeEdgeId(
        source.sha256,
        q.start,
        q.end,
        'ATTRIBUTED_TO',
        q.id,
        thinkerNodeId,
      );
      edgesMap.set(attrId, {
        id: attrId,
        type: 'ATTRIBUTED_TO',
        from: q.id,
        to: thinkerNodeId,
        status: 'textual',
        evidence: [ev],
        warrant: null,
        scope_note: null,
        contest_note: null,
        confidence: 0.99,
        extractor: deterministicExtractor,
        schema: SCHEMA_VERSION,
        created_at: now,
        supersedes: null,
        retired: false,
        source_id: source.id,
      });
    }
  }

  // Stage 4 — Constrained Gemini Extraction (only when requested)
  const requestedMode = options.mode ?? (hasGeminiKey() ? 'gemini' : 'deterministic');
  let modeUsed: 'gemini' | 'deterministic' = requestedMode;

  if (requestedMode === 'gemini') {
    if (!hasGeminiKey()) {
      const formatted = formatPipelineError('GEMINI_API_KEY is not configured on the server.', {
        contextLabel: source.title,
      });
      return {
        ok: false,
        sourceId: source.id,
        modeUsed: 'gemini',
        commit: null,
        error: formatted.headline,
        guidance: formatted.guidance,
        technicalDetail: formatted.technicalDetail,
        retryable: formatted.retryable,
        sampled,
        sampledChars,
        totalChars,
        quotesVerified: harvested.length,
        quotesWithheld: 0,
        schemaRequestsLogged: 0,
        elapsedMs: Date.now() - startMs,
      };
    }

    const db = getDb();
    // Economy (§II.2 Stage 4): prioritize dense/quoted segments up to 8 segments per source
    const denseSegments = segResult.segments
      .filter((s) => s.text.length >= 90)
      .slice(0, 8);

    const geminiExtractor: ExtractorMeta = {
      stage: 'llm_relation_extraction',
      model: EXTRACTOR_MODEL,
      version: APP_CONFIG.EXTRACTOR_VERSION,
      model_version: EXTRACTOR_MODEL,
      prompt_sha: PROMPT_SHA,
      extractor_version: APP_CONFIG.EXTRACTOR_VERSION,
      run_id: runId,
    };

    for (let segIdx = 0; segIdx < denseSegments.length; segIdx++) {
      const seg = denseSegments[segIdx];
      if (options.signal?.aborted) {
        return {
          ok: false,
          cancelled: true,
          sourceId: source.id,
          modeUsed: 'gemini',
          commit: null,
          error: 'Cancelled cleanly before committing partial results.',
          sampled,
          sampledChars,
          totalChars,
          quotesVerified: harvested.length,
          quotesWithheld: withheld.length,
          schemaRequestsLogged: schemaRequests.length,
          elapsedMs: Date.now() - startMs,
        };
      }
      const segPct = Math.min(
        80,
        48 + Math.round(((segIdx + 1) / Math.max(1, denseSegments.length)) * 32),
      );
      report(
        `Extracting claims (${segIdx + 1}/${denseSegments.length} segments)`,
        segPct,
        {
          quotesVerified: harvested.length,
          quotesWithheld: withheld.length,
        },
      );
      const cacheKey = `${seg.seg_hash}|${PROMPT_SHA}|${EXTRACTOR_MODEL}`;
      const cached = db
        .prepare(`SELECT response_json FROM extraction_cache WHERE cache_key = ?`)
        .get(cacheKey);

      let proposed: ProposedRelation[];
      if (cached) {
        proposed = JSON.parse(String(cached.response_json)) as ProposedRelation[];
      } else {
        try {
          const extracted = await callGeminiExtraction(seg.text, {
            segmentIndex: segIdx + 1,
            totalSegments: denseSegments.length,
            signal: options.signal,
            onRetry: (info) => {
              const waitSec = Math.max(1, Math.round(info.delayMs / 1000));
              const codeLabel = info.code ? ` (${info.code})` : '';
              report(
                `Model temporarily busy${codeLabel} — retrying segment ${info.segmentIndex}/${info.totalSegments} (attempt ${info.nextAttempt} of ${info.maxAttempts} in ${waitSec}s)…`,
                segPct,
                {
                  quotesVerified: harvested.length,
                  quotesWithheld: withheld.length,
                },
              );
            },
          });
          proposed = extracted.relations;
          db.prepare(
            `INSERT OR REPLACE INTO extraction_cache (cache_key, response_json, model, prompt_sha, created_at)
             VALUES (?, ?, ?, ?, ?)`,
          ).run(cacheKey, JSON.stringify(proposed), EXTRACTOR_MODEL, PROMPT_SHA, now);
        } catch (err) {
          if (options.signal?.aborted || (err as Error)?.name === 'AbortError') {
            return {
              ok: false,
              cancelled: true,
              sourceId: source.id,
              modeUsed: 'gemini',
              commit: null,
              error: 'Cancelled cleanly before committing partial results.',
              sampled,
              sampledChars,
              totalChars,
              quotesVerified: harvested.length,
              quotesWithheld: withheld.length,
              schemaRequestsLogged: schemaRequests.length,
              elapsedMs: Date.now() - startMs,
            };
          }
          const formatted = formatPipelineError(err, {
            contextLabel: source.title,
            segmentIndex: segIdx + 1,
            totalSegments: denseSegments.length,
            attemptsUsed: 4,
            cachedPriorSegments: segIdx,
          });
          return {
            ok: false,
            sourceId: source.id,
            modeUsed: 'gemini',
            commit: null,
            error: formatted.headline,
            guidance: formatted.guidance,
            technicalDetail: formatted.technicalDetail,
            retryable: formatted.retryable,
            sampled,
            sampledChars,
            totalChars,
            quotesVerified: harvested.length,
            quotesWithheld: withheld.length,
            schemaRequestsLogged: schemaRequests.length,
            elapsedMs: Date.now() - startMs,
          };
        }
      }

      // Verify every proposed relation against closed schema & exact source offsets
      const failedOffsets: string[] = [];
      const processRelation = (rel: ProposedRelation, allowRetry: boolean): void => {
        if (!isValidNodeType(rel.from_type)) {
          schemaRequests.push({ requestedType: rel.from_type, kind: 'node' });
          return;
        }
        if (!isValidNodeType(rel.to_type)) {
          schemaRequests.push({ requestedType: rel.to_type, kind: 'node' });
          return;
        }
        if (!isValidEdgeType(rel.type)) {
          schemaRequests.push({ requestedType: rel.type, kind: 'edge' });
          return;
        }

        const spec = EDGE_TYPE_SPECS[rel.type as EdgeType];
        const status: EdgeStatus = isValidEdgeStatus(rel.status)
          ? (rel.status as EdgeStatus)
          : spec.statusFloor;

        const effectiveStatus: EdgeStatus =
          spec.editorialOnly && status !== 'editorial' && status !== 'disputed'
            ? 'editorial'
            : status;

        const minConf = APP_CONFIG.RECALL_THRESHOLD[effectiveStatus];
        const conf = Number(rel.confidence ?? 0);
        if (conf < minConf) return;

        // Reification guard (EC-13)
        if (spec.requiresScopeNote && !rel.scope_note?.trim()) {
          withheld.push({
            segmentIndex: seg.index,
            start: seg.start,
            end: seg.end,
            reason: `Rejected ${rel.type}: missing mandatory scope_note`,
          });
          return;
        }

        // Convert segment-relative offsets into full source offsets and verify verbatim slice
        const absStart = seg.start + Number(rel.start);
        const absEnd = seg.start + Number(rel.end);
        const check = verifySpan(fullText, absStart, absEnd);

        if (!check.ok) {
          if (allowRetry) {
            failedOffsets.push(`${rel.start}-${rel.end} (${check.reason})`);
          } else {
            withheld.push({
              segmentIndex: seg.index,
              start: absStart,
              end: absEnd,
              reason: check.reason ?? 'Span verification failed after retry',
            });
          }
          return;
        }

        const fromId = ensureNode(rel.from_type as NodeType, rel.from_label);
        const toId = ensureNode(rel.to_type as NodeType, rel.to_label);
        if (fromId === toId) return;

        const quoteId = computeQuoteId(source.id, check.start, check.end);
        if (!nodesMap.has(quoteId)) {
          const shortLabel = check.slice.length > 64 ? `${check.slice.slice(0, 61)}…` : check.slice;
          nodesMap.set(quoteId, {
            id: quoteId,
            type: 'quote',
            label: shortLabel,
            canonical_key: `${source.id}|${check.start}|${check.end}`,
            data: defaultDataForNode('quote', shortLabel, {
              source_id: source.id,
              start: check.start,
              end: check.end,
              offset_unit: APP_CONFIG.OFFSET_UNIT,
              text: check.slice,
              verified: true,
            }),
            provisional: false,
            retired: false,
            schema: SCHEMA_VERSION,
            created_at: now,
            superseded_by: null,
          });
        }

        const edgeId = computeEdgeId(
          source.sha256,
          check.start,
          check.end,
          rel.type as EdgeType,
          fromId,
          toId,
        );

        edgesMap.set(edgeId, {
          id: edgeId,
          type: rel.type as EdgeType,
          from: fromId,
          to: toId,
          status: effectiveStatus,
          evidence: [
            {
              source_id: source.id,
              start: check.start,
              end: check.end,
              offset_unit: APP_CONFIG.OFFSET_UNIT,
              quote_id: quoteId,
              verified: true,
            },
          ],
          warrant:
            effectiveStatus === 'inferential' || effectiveStatus === 'editorial'
              ? rel.warrant?.trim() || `Extracted via ${EXTRACTOR_MODEL} from segment ${seg.index}`
              : rel.warrant?.trim() || null,
          scope_note: rel.scope_note?.trim() || null,
          contest_note: null,
          confidence: Math.round(conf * 100) / 100,
          extractor: geminiExtractor,
          schema: SCHEMA_VERSION,
          created_at: now,
          supersedes: null,
          retired: false,
          source_id: source.id,
        });
      };

      for (const rel of proposed) {
        processRelation(rel, true);
      }

      // Single retry for any failed spans quoting back failing offsets (§II.2 Stage 4 & EC-07)
      if (failedOffsets.length > 0 && !options.signal?.aborted) {
        try {
          const retried = await callGeminiExtraction(seg.text, {
            segmentIndex: segIdx + 1,
            totalSegments: denseSegments.length,
            retryFeedback: failedOffsets.join('; '),
            signal: options.signal,
          });
          for (const rel of retried.relations) {
            processRelation(rel, false);
          }
        } catch {
          withheld.push({
            segmentIndex: seg.index,
            start: seg.start,
            end: seg.end,
            reason: `Retry failed for offsets: ${failedOffsets.join('; ')}`,
          });
        }
      }
    }
  } else {
    modeUsed = 'deterministic';
    report('Linking deterministic attribution edges', 72, {
      quotesVerified: harvested.length,
      quotesWithheld: 0,
    });
  }

  if (options.signal?.aborted) {
    return {
      ok: false,
      cancelled: true,
      sourceId: source.id,
      modeUsed,
      commit: null,
      error: 'Cancelled cleanly before SQLite transaction.',
      sampled,
      sampledChars,
      totalChars,
      quotesVerified: harvested.length,
      quotesWithheld: withheld.length,
      schemaRequestsLogged: schemaRequests.length,
      elapsedMs: Date.now() - startMs,
    };
  }

  report('Verifying spans & writing SQLite', 88, {
    quotesVerified: harvested.length,
    quotesWithheld: withheld.length,
  });

  const commit = commitCompiledSource({
    sourceId: source.id,
    nodes: Array.from(nodesMap.values()),
    edges: Array.from(edgesMap.values()),
    withheld,
    schemaRequests,
    summaryNote:
      modeUsed === 'gemini'
        ? `Compiled via ${EXTRACTOR_MODEL} (${edgesMap.size} verified edges, ${harvested.length} deterministic quotes, ${withheld.length} withheld).`
        : `Compiled deterministically (${harvested.length} verified quotes, ${edgesMap.size} attribution edges, zero model calls).`,
    sampled,
    sampledNote,
    report: {
      mode: modeUsed,
      segments: segResult.segments.length,
      quotes_verified: harvested.length,
      quotes_withheld: withheld.length,
      schema_requests: schemaRequests.length,
      sampled,
      sampled_chars: sampledChars,
      total_chars: totalChars,
      elapsed_ms: Date.now() - startMs,
    },
  });

  if (commit.ok) {
    report('Complete', 100, {
      quotesVerified: harvested.length,
      quotesWithheld: withheld.length,
    });
  }

  return {
    ok: commit.ok,
    sourceId: source.id,
    modeUsed,
    commit,
    error: commit.ok
      ? undefined
      : `Invariant check failed and rolled back transaction: ${commit.violations.map((v) => v.message).join('; ')}`,
    sampled,
    sampledChars,
    totalChars,
    quotesVerified: harvested.length,
    quotesWithheld: withheld.length,
    schemaRequestsLogged: schemaRequests.length,
    elapsedMs: Date.now() - startMs,
  };
}
