import crypto from 'node:crypto';
import { APP_CONFIG } from '../config';
import {
  EDGE_TYPE_SPECS,
  SCHEMA_VERSION,
  defaultDataForNode,
  isValidEdgeStatus,
  isValidEdgeType,
  isValidNodeType,
  type DiscourseEdgeRecord,
  type EdgeStatus,
  type EdgeType,
  type EvidenceSpan,
  type ExtractorMeta,
  type GraphEdgeRecord,
  type GraphNodeRecord,
  type NodeType,
  type SourceStatus,
} from '../schema';
import { computeDiscourseCooccurrence } from '../pipeline/cooccurrence';
import { harvestQuotes } from '../pipeline/harvest';
import { runWriteInvariants, type InvariantViolation } from '../pipeline/invariants';
import { detectBinaryOrScannedPdf, segmentText } from '../pipeline/segment';
import {
  codepointLength,
  computeEdgeId,
  computeNodeId,
  computeQuoteId,
  computeSourceId,
  findCodepointRange,
  sha256Hex,
  slugifyKey,
  verifySpan,
} from '../pipeline/verify';
import { SAMPLE_EDGES, SAMPLE_NODES, SAMPLE_SOURCES } from '../samples/corpus';
import { getDb, listEdges, listNodes, listSources, type WritebackProposalRow } from './db';
import { readVaultText, writeApprovedVaultNote, writeImmutableVaultFile } from './vault';
import {
  WIKILINK_TO_SCHEMA_EDGE,
  computeWikiLinkGraphDiff,
  normalizeWikiTitle,
} from '../graph/wikilink-sync';

/**
 * THE SINGLE WRITE MODULE (§II.1.6 & AGENTS.md).
 * Every mutation to SQLite passes through this file inside a transaction,
 * enforcing closed schema rules, idempotent keys, and Stage 5 invariants.
 */

function withTransaction<T>(fn: () => T): T {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/**
 * Writes a first-class `decision` node (Schema 2.0.0) inside an active transaction
 * so every human editorial ruling, contest, adjudication, removal, or write-back approval
 * is preserved as an auditable graph entity.
 */
function insertDecisionNodeTx(params: {
  decisionType: 'adjudication' | 'contest' | 'writeback_approval' | 'writeback_rejection' | 'source_removal' | 'schema_governance';
  actor: string;
  rationale: string;
  subjectIds: string[];
  outcome: string;
  now: string;
}): string {
  const db = getDb();
  const id = `dec:${sha256Hex(`${params.decisionType}|${params.subjectIds.join(',')}|${params.outcome}|${params.now}`).slice(0, 12)}`;
  const shortLabel = `${params.decisionType.replace(/_/g, ' ')}: ${params.outcome}`.slice(0, 80);
  db.prepare(
    `INSERT OR REPLACE INTO nodes
     (id, type, label, canonical_key, data_json, provisional, retired, schema_version, created_at, superseded_by)
     VALUES (?, 'decision', ?, ?, ?, 0, 0, ?, ?, NULL)`,
  ).run(
    id,
    shortLabel,
    `${params.decisionType}|${params.subjectIds.join(',')}|${params.now}`,
    JSON.stringify(
      defaultDataForNode('decision', shortLabel, {
        decision_type: params.decisionType,
        actor: params.actor,
        rationale: params.rationale,
        subject_ids: params.subjectIds,
        outcome: params.outcome,
        decided_at: params.now,
      }),
    ),
    SCHEMA_VERSION,
    params.now,
  );
  return id;
}

export interface RegisterSourceInput {
  filename: string;
  title?: string;
  thinkerHint?: string;
  traditionHint?: string;
  language?: string;
  mediaType?: string;
  contentBuffer: Buffer;
  isSample?: boolean;
}

export interface RegisterSourceResult {
  sourceId: string;
  sha256: string;
  path: string;
  bytes: number;
  status: SourceStatus;
  duplicate: boolean;
  refusalReason: string | null;
  deficiency: string | null;
  segmentCount: number;
  harvestedQuoteCount: number;
  discourseEdgeCount: number;
  jobId: string;
}

/**
 * Stage 1 (Register) + Stage 2 (Segment) + Stage 3 (Deterministic Quote Harvest + Layer B Co-occurrence).
 * Refuses > 200 MB, scanned PDFs, binary payloads, and < 120 chars cleanly and records them in Audit.
 * Deduplicates byte-identical uploads via source_aliases without deleting anything (EC-03).
 */
export function registerSource(input: RegisterSourceInput): RegisterSourceResult {
  const db = getDb();
  const now = new Date().toISOString();
  const bytes = input.contentBuffer.length;
  const mediaType = input.mediaType || 'text/plain';
  const ext = input.filename.includes('.')
    ? `.${input.filename.split('.').pop()!.toLowerCase()}`
    : '.txt';

  // Enforce 200 MB ceiling (EC-16)
  if (bytes > APP_CONFIG.MAX_FILE_BYTES) {
    const tempSha = sha256Hex(input.contentBuffer.subarray(0, 65536));
    const sourceId = computeSourceId(tempSha);
    const reason = `File exceeds per-file ceiling: ${bytes.toLocaleString()} bytes > ${APP_CONFIG.MAX_FILE_BYTES.toLocaleString()} bytes (${APP_CONFIG.MAX_FILE_MB} MB limit).`;
    const jobId = `job:${sha256Hex(`${sourceId}|refused|${now}`).slice(0, 12)}`;

    withTransaction(() => {
      db.prepare(
        `INSERT OR IGNORE INTO sources
         (id, sha256, path, original_filename, title, thinker_hint, tradition_hint, bytes, media_type, language, status, refusal_reason, ingested_at, is_sample)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'refused', ?, ?, ?)`,
      ).run(
        sourceId,
        tempSha,
        'refused/oversize',
        input.filename,
        input.title || input.filename,
        input.thinkerHint || '',
        input.traditionHint || '',
        bytes,
        mediaType,
        input.language || 'en',
        reason,
        now,
        input.isSample ? 1 : 0,
      );

      db.prepare(
        `INSERT INTO jobs (id, source_id, state, stage, started_at, finished_at, error_reason)
         VALUES (?, ?, 'refused', 'register', ?, ?, ?)`,
      ).run(jobId, sourceId, now, now, reason);
    });

    return {
      sourceId,
      sha256: tempSha,
      path: 'refused/oversize',
      bytes,
      status: 'refused',
      duplicate: false,
      refusalReason: reason,
      deficiency: null,
      segmentCount: 0,
      harvestedQuoteCount: 0,
      discourseEdgeCount: 0,
      jobId,
    };
  }

  // Write bytes to immutable SHA-256 vault
  const vaultFile = writeImmutableVaultFile(input.contentBuffer, ext);
  const sourceId = computeSourceId(vaultFile.sha256);

  // Check byte-identical duplicate (EC-03)
  const existing = db.prepare(`SELECT * FROM sources WHERE sha256 = ?`).get(vaultFile.sha256);
  if (existing && String(existing.status) !== 'removed') {
    const aliasId = `sal:${sha256Hex(`${sourceId}|${input.filename}|${now}`).slice(0, 12)}`;
    const jobId = `job:${sha256Hex(`${sourceId}|dup|${now}`).slice(0, 12)}`;

    withTransaction(() => {
      db.prepare(
        `INSERT INTO source_aliases (id, source_id, alias_path, original_filename, added_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(aliasId, String(existing.id), vaultFile.relativePath, input.filename, now);

      db.prepare(
        `INSERT INTO audit_events (id, event_type, target_id, details_json, created_at)
         VALUES (?, 'duplicate_aliased', ?, ?, ?)`,
      ).run(
        `evt:${crypto.randomUUID().slice(0, 12)}`,
        String(existing.id),
        JSON.stringify({ aliased_filename: input.filename, sha256: vaultFile.sha256 }),
        now,
      );
    });

    return {
      sourceId: String(existing.id),
      sha256: vaultFile.sha256,
      path: String(existing.path),
      bytes: Number(existing.bytes),
      status: String(existing.status) as SourceStatus,
      duplicate: true,
      refusalReason: null,
      deficiency: existing.deficiency ? String(existing.deficiency) : null,
      segmentCount: 0,
      harvestedQuoteCount: 0,
      discourseEdgeCount: 0,
      jobId,
    };
  }

  // Stage 2 binary / scanned PDF check (EC-01)
  const binaryCheck = detectBinaryOrScannedPdf(input.contentBuffer, mediaType);
  if (binaryCheck.refuse) {
    const status: SourceStatus = binaryCheck.status === 'ocr_required' ? 'ocr_required' : 'refused';
    const jobId = `job:${sha256Hex(`${sourceId}|${status}|${now}`).slice(0, 12)}`;

    withTransaction(() => {
      db.prepare(
        `INSERT OR REPLACE INTO sources
         (id, sha256, path, original_filename, title, thinker_hint, tradition_hint, bytes, media_type, language, status, refusal_reason, deficiency, ingested_at, is_sample)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        sourceId,
        vaultFile.sha256,
        vaultFile.relativePath,
        input.filename,
        input.title || input.filename,
        input.thinkerHint || '',
        input.traditionHint || '',
        bytes,
        mediaType,
        input.language || 'en',
        status,
        binaryCheck.reason ?? 'Refused media type',
        status === 'ocr_required' ? 'ocr_required' : null,
        now,
        input.isSample ? 1 : 0,
      );

      db.prepare(
        `INSERT INTO jobs (id, source_id, state, stage, started_at, finished_at, error_reason)
         VALUES (?, ?, 'refused', 'segment', ?, ?, ?)`,
      ).run(jobId, sourceId, now, now, binaryCheck.reason ?? 'Refused media type');
    });

    return {
      sourceId,
      sha256: vaultFile.sha256,
      path: vaultFile.relativePath,
      bytes,
      status,
      duplicate: false,
      refusalReason: binaryCheck.reason ?? null,
      deficiency: status === 'ocr_required' ? 'ocr_required' : null,
      segmentCount: 0,
      harvestedQuoteCount: 0,
      discourseEdgeCount: 0,
      jobId,
    };
  }

  // Plain UTF-8 text segmentation (Stage 2)
  const text = input.contentBuffer.toString('utf8');
  const segResult = segmentText(text);

  if (segResult.deficiency === 'too_short') {
    const jobId = `job:${sha256Hex(`${sourceId}|short|${now}`).slice(0, 12)}`;
    withTransaction(() => {
      db.prepare(
        `INSERT OR REPLACE INTO sources
         (id, sha256, path, original_filename, title, thinker_hint, tradition_hint, bytes, media_type, language, status, refusal_reason, deficiency, total_chars, ingested_at, is_sample)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'too_short', ?, 'too_short', ?, ?, ?)`,
      ).run(
        sourceId,
        vaultFile.sha256,
        vaultFile.relativePath,
        input.filename,
        input.title || input.filename,
        input.thinkerHint || '',
        input.traditionHint || '',
        bytes,
        mediaType,
        input.language || 'en',
        segResult.deficiencyReason,
        segResult.totalChars,
        now,
        input.isSample ? 1 : 0,
      );

      db.prepare(
        `INSERT INTO jobs (id, source_id, state, stage, started_at, finished_at, error_reason)
         VALUES (?, ?, 'refused', 'segment', ?, ?, ?)`,
      ).run(jobId, sourceId, now, now, segResult.deficiencyReason);
    });

    return {
      sourceId,
      sha256: vaultFile.sha256,
      path: vaultFile.relativePath,
      bytes,
      status: 'too_short',
      duplicate: false,
      refusalReason: segResult.deficiencyReason,
      deficiency: 'too_short',
      segmentCount: 0,
      harvestedQuoteCount: 0,
      discourseEdgeCount: 0,
      jobId,
    };
  }

  // Stage 3 — Deterministic quote harvest + Layer B co-occurrence
  const harvestedQuotes = harvestQuotes(sourceId, text);
  const discourseEdges = computeDiscourseCooccurrence(sourceId, text, APP_CONFIG.WINDOW_SIZE);
  const totalCodepoints = codepointLength(text);
  const sampled = totalCodepoints > APP_CONFIG.CHUNK_CHARS;
  const initialStatus: SourceStatus = harvestedQuotes.length > 0 ? 'excerpted' : 'registered';
  const jobId = `job:${sha256Hex(`${sourceId}|register|${now}`).slice(0, 12)}`;

  withTransaction(() => {
    db.prepare(
      `INSERT OR REPLACE INTO sources
       (id, sha256, path, original_filename, title, thinker_hint, tradition_hint, bytes, media_type, language, status, refusal_reason, deficiency, sampled, sampled_chars, total_chars, ingested_at, is_sample)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
    ).run(
      sourceId,
      vaultFile.sha256,
      vaultFile.relativePath,
      input.filename,
      input.title || input.filename.replace(/\.[^.]+$/, ''),
      input.thinkerHint || '',
      input.traditionHint || '',
      bytes,
      mediaType,
      input.language || 'en',
      initialStatus,
      segResult.deficiency,
      sampled ? 1 : 0,
      sampled ? APP_CONFIG.CHUNK_CHARS : totalCodepoints,
      totalCodepoints,
      now,
      input.isSample ? 1 : 0,
    );

    // Ensure source node exists in nodes table
    db.prepare(
      `INSERT OR IGNORE INTO nodes
       (id, type, label, canonical_key, data_json, provisional, retired, schema_version, created_at)
       VALUES (?, 'source', ?, ?, ?, 0, 0, ?, ?)`,
    ).run(
      sourceId,
      input.title || input.filename,
      vaultFile.sha256,
      JSON.stringify(
        defaultDataForNode('source', input.title || input.filename, {
          path: vaultFile.relativePath,
          sha256: vaultFile.sha256,
          bytes,
          ingested_at: now,
          media_type: mediaType,
        }),
      ),
      SCHEMA_VERSION,
      now,
    );

    // Insert segments + FTS5 entries
    db.prepare(`DELETE FROM segments WHERE source_id = ?`).run(sourceId);
    db.prepare(`DELETE FROM sources_fts WHERE source_id = ?`).run(sourceId);

    const insertSeg = db.prepare(
      `INSERT INTO segments (id, source_id, seg_index, start_offset, end_offset, heading_path, text, seg_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertFts = db.prepare(
      `INSERT INTO sources_fts (source_id, heading_path, content, start_offset, end_offset)
       VALUES (?, ?, ?, ?, ?)`,
    );

    for (const seg of segResult.segments) {
      insertSeg.run(
        `seg:${sourceId.slice(4)}-${seg.index}`,
        sourceId,
        seg.index,
        seg.start,
        seg.end,
        seg.heading_path,
        seg.text,
        seg.seg_hash,
      );
      insertFts.run(sourceId, seg.heading_path, seg.text, seg.start, seg.end);
    }

    // Insert deterministically harvested quotes + quotes_fts
    const insertNode = db.prepare(
      `INSERT OR IGNORE INTO nodes
       (id, type, label, canonical_key, data_json, provisional, retired, schema_version, created_at)
       VALUES (?, 'quote', ?, ?, ?, 0, 0, ?, ?)`,
    );
    const insertQuoteFts = db.prepare(
      `INSERT INTO quotes_fts (quote_id, source_id, quote_text) VALUES (?, ?, ?)`,
    );

    db.prepare(`DELETE FROM quotes_fts WHERE source_id = ?`).run(sourceId);
    for (const q of harvestedQuotes) {
      const shortLabel = q.text.length > 64 ? `${q.text.slice(0, 61)}…` : q.text;
      insertNode.run(
        q.id,
        shortLabel,
        `${sourceId}|${q.start}|${q.end}`,
        JSON.stringify(
          defaultDataForNode('quote', shortLabel, {
            source_id: sourceId,
            start: q.start,
            end: q.end,
            text: q.text,
            verified: true,
            kind: q.kind,
          }),
        ),
        SCHEMA_VERSION,
        now,
      );
      insertQuoteFts.run(q.id, sourceId, q.text);
    }

    // Insert Layer B discourse co-occurrence edges into separate table
    db.prepare(`DELETE FROM discourse_edges WHERE source_id = ?`).run(sourceId);
    const insertDisc = db.prepare(
      `INSERT OR REPLACE INTO discourse_edges (id, term_a, term_b, weight, window_size, source_id)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const de of discourseEdges) {
      insertDisc.run(de.id, de.term_a, de.term_b, de.weight, de.window_size, de.source_id);
    }

    // Queue / register job row
    db.prepare(
      `INSERT INTO jobs (id, source_id, state, stage, started_at, finished_at, report_json)
       VALUES (?, ?, 'done', 'harvest_quotes', ?, ?, ?)`,
    ).run(
      jobId,
      sourceId,
      now,
      now,
      JSON.stringify({
        segments: segResult.segments.length,
        quotes_harvested: harvestedQuotes.length,
        discourse_edges: discourseEdges.length,
        sampled,
      }),
    );
  });

  return {
    sourceId,
    sha256: vaultFile.sha256,
    path: vaultFile.relativePath,
    bytes,
    status: initialStatus,
    duplicate: false,
    refusalReason: null,
    deficiency: segResult.deficiency,
    segmentCount: segResult.segments.length,
    harvestedQuoteCount: harvestedQuotes.length,
    discourseEdgeCount: discourseEdges.length,
    jobId,
  };
}

export interface CommitCompilationPayload {
  sourceId: string;
  nodes: GraphNodeRecord[];
  edges: GraphEdgeRecord[];
  withheld: Array<{ segmentIndex: number; start: number; end: number; reason: string }>;
  schemaRequests: Array<{ requestedType: string; kind: 'node' | 'edge' }>;
  summaryNote: string;
  sampled: boolean;
  sampledNote: string | null;
  report: Record<string, unknown>;
}

export interface CommitCompilationResult {
  ok: boolean;
  jobId: string;
  nodesWritten: number;
  edgesWritten: number;
  withheldCount: number;
  violations: InvariantViolation[];
}

/**
 * Stage 5 & 6 — Atomic transactional write + invariant verification + superseding compiled page + report.
 * Rolls back the entire source transaction if ANY of the 8 invariants fail.
 */
export function commitCompiledSource(payload: CommitCompilationPayload): CommitCompilationResult {
  const db = getDb();
  const now = new Date().toISOString();
  const jobId = `job:${sha256Hex(`${payload.sourceId}|compile|${now}`).slice(0, 12)}`;

  // Merge candidate nodes/edges with existing active graph to verify global invariants (including INFLUENCED_BY acyclicity!)
  const existingNodes = listNodes(false);
  const existingEdges = listEdges(false);
  const existingSources = listSources();
  const sourceIds = new Set(existingSources.map((s) => s.id));

  const mergedNodeMap = new Map<string, GraphNodeRecord>();
  for (const n of existingNodes) mergedNodeMap.set(n.id, n);
  for (const n of payload.nodes) mergedNodeMap.set(n.id, n);

  const mergedEdgeMap = new Map<string, GraphEdgeRecord>();
  for (const e of existingEdges) mergedEdgeMap.set(e.id, e);
  for (const e of payload.edges) mergedEdgeMap.set(e.id, e);

  const audit = runWriteInvariants({
    nodes: Array.from(mergedNodeMap.values()),
    edges: Array.from(mergedEdgeMap.values()),
    sourceIds,
  });

  if (!audit.passed) {
    // Log failed job without writing partial graph state
    withTransaction(() => {
      db.prepare(`UPDATE sources SET status = 'failed_with_reason' WHERE id = ?`).run(
        payload.sourceId,
      );
      db.prepare(
        `INSERT INTO jobs (id, source_id, state, stage, started_at, finished_at, report_json, error_reason)
         VALUES (?, ?, 'failed_with_reason', 'invariants', ?, ?, ?, ?)`,
      ).run(
        jobId,
        payload.sourceId,
        now,
        now,
        JSON.stringify({ ...payload.report, violations: audit.violations }),
        audit.violations.map((v) => `${v.code}: ${v.message}`).join('; '),
      );
    });

    return {
      ok: false,
      jobId,
      nodesWritten: 0,
      edgesWritten: 0,
      withheldCount: payload.withheld.length,
      violations: audit.violations,
    };
  }

  withTransaction(() => {
    const insertNode = db.prepare(
      `INSERT OR REPLACE INTO nodes
       (id, type, label, canonical_key, data_json, provisional, retired, schema_version, created_at, superseded_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertQuoteFts = db.prepare(
      `INSERT INTO quotes_fts (quote_id, source_id, quote_text) VALUES (?, ?, ?)`,
    );

    for (const n of payload.nodes) {
      insertNode.run(
        n.id,
        n.type,
        n.label,
        n.canonical_key,
        JSON.stringify(n.data),
        n.provisional ? 1 : 0,
        n.retired ? 1 : 0,
        n.schema,
        n.created_at,
        n.superseded_by,
      );
      if (n.type === 'quote' && n.data?.text && n.data?.source_id) {
        db.prepare(`DELETE FROM quotes_fts WHERE quote_id = ?`).run(n.id);
        insertQuoteFts.run(n.id, String(n.data.source_id), String(n.data.text));
      }
    }

    const insertEdge = db.prepare(
      `INSERT OR REPLACE INTO edges
       (id, type, from_id, to_id, status, evidence_json, warrant, scope_note, contest_note, confidence, extractor_json, schema_version, created_at, supersedes, retired, source_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    for (const e of payload.edges) {
      insertEdge.run(
        e.id,
        e.type,
        e.from,
        e.to,
        e.status,
        JSON.stringify(e.evidence),
        e.warrant,
        e.scope_note,
        e.contest_note,
        e.confidence,
        JSON.stringify(e.extractor),
        e.schema,
        e.created_at,
        e.supersedes,
        e.retired ? 1 : 0,
        e.source_id ?? payload.sourceId,
      );
    }

    // Record withheld quotes for auditability
    const insertWithheld = db.prepare(
      `INSERT INTO quote_withheld (id, source_id, segment_index, start_offset, end_offset, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const w of payload.withheld) {
      insertWithheld.run(
        `wh:${sha256Hex(`${payload.sourceId}|${w.segmentIndex}|${w.start}|${w.end}|${now}`).slice(0, 12)}`,
        payload.sourceId,
        w.segmentIndex,
        w.start,
        w.end,
        w.reason,
        now,
      );
    }

    // Record schema requests (EC-08)
    const insertSchemaReq = db.prepare(
      `INSERT INTO schema_requests (id, requested_type, kind, context_source_id, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    );
    for (const sr of payload.schemaRequests) {
      insertSchemaReq.run(
        `sreq:${sha256Hex(`${sr.kind}|${sr.requestedType}|${now}`).slice(0, 12)}`,
        sr.requestedType,
        sr.kind,
        payload.sourceId,
        now,
      );
    }

    // Compiled page supersession (§II.6): never delete earlier compiled page
    const prevPage = db
      .prepare(
        `SELECT id, version FROM compiled_pages WHERE source_id = ? AND authoritative = 1 ORDER BY version DESC LIMIT 1`,
      )
      .get(payload.sourceId);

    const nextVersion = prevPage ? Number(prevPage.version) + 1 : 1;
    const newPageId = `pg:${payload.sourceId.slice(4)}-v${nextVersion}`;

    if (prevPage) {
      db.prepare(
        `UPDATE compiled_pages SET authoritative = 0, superseded_by = ? WHERE id = ?`,
      ).run(newPageId, String(prevPage.id));
    }

    db.prepare(
      `INSERT INTO compiled_pages
       (id, source_id, version, authoritative, superseded_by, supersedes, summary_note, sampled, sampled_note, created_at)
       VALUES (?, ?, ?, 1, NULL, ?, ?, ?, ?, ?)`,
    ).run(
      newPageId,
      payload.sourceId,
      nextVersion,
      prevPage ? String(prevPage.id) : null,
      payload.summaryNote,
      payload.sampled ? 1 : 0,
      payload.sampledNote,
      now,
    );

    db.prepare(`UPDATE sources SET status = 'compiled' WHERE id = ?`).run(payload.sourceId);

    db.prepare(
      `INSERT INTO jobs (id, source_id, state, stage, started_at, finished_at, report_json)
       VALUES (?, ?, 'done', 'report', ?, ?, ?)`,
    ).run(
      jobId,
      payload.sourceId,
      now,
      now,
      JSON.stringify({
        ...payload.report,
        nodes_written: payload.nodes.length,
        edges_written: payload.edges.length,
        withheld_quotes: payload.withheld.length,
        invariants_passed: true,
        compiled_page_id: newPageId,
      }),
    );
  });

  return {
    ok: true,
    jobId,
    nodesWritten: payload.nodes.length,
    edgesWritten: payload.edges.length,
    withheldCount: payload.withheld.length,
    violations: [],
  };
}

/**
 * Correction Operation 1: Contest an edge (adds counter-note, sets status to 'disputed', preserves all provenance).
 */
export function contestEdge(edgeId: string, contestNote: string, counterSpan?: EvidenceSpan): GraphEdgeRecord {
  const trimmed = contestNote.trim();
  if (!trimmed) throw new Error('Contest note is required.');

  const db = getDb();
  const row = db.prepare(`SELECT * FROM edges WHERE id = ?`).get(edgeId);
  if (!row) throw new Error(`Edge ${edgeId} not found.`);

  const evidence: EvidenceSpan[] = JSON.parse(String(row.evidence_json));
  if (counterSpan) evidence.push(counterSpan);

  const now = new Date().toISOString();
  const combinedNote = row.contest_note
    ? `${String(row.contest_note)}\n— ${trimmed}`
    : trimmed;

  withTransaction(() => {
    db.prepare(
      `UPDATE edges SET status = 'disputed', contest_note = ?, evidence_json = ? WHERE id = ?`,
    ).run(combinedNote, JSON.stringify(evidence), edgeId);

    const decisionId = insertDecisionNodeTx({
      decisionType: 'contest',
      actor: 'curator',
      rationale: trimmed,
      subjectIds: [edgeId],
      outcome: 'disputed',
      now,
    });

    db.prepare(
      `INSERT INTO audit_events (id, event_type, target_id, details_json, created_at)
       VALUES (?, 'edge_contested', ?, ?, ?)`,
    ).run(
      `evt:${crypto.randomUUID().slice(0, 12)}`,
      edgeId,
      JSON.stringify({ previous_status: String(row.status), contest_note: trimmed, decision_id: decisionId }),
      now,
    );
  });

  return listEdges(true).find((e) => e.id === edgeId)!;
}

/**
 * Correction Operation 2: Annotate an edge (adds warrant/note without changing status or deleting anything).
 */
export function annotateEdge(edgeId: string, note: string): GraphEdgeRecord {
  const trimmed = note.trim();
  if (!trimmed) throw new Error('Annotation text is required.');

  const db = getDb();
  const row = db.prepare(`SELECT * FROM edges WHERE id = ?`).get(edgeId);
  if (!row) throw new Error(`Edge ${edgeId} not found.`);

  const now = new Date().toISOString();
  const updatedWarrant = row.warrant ? `${String(row.warrant)} | Note: ${trimmed}` : trimmed;

  withTransaction(() => {
    db.prepare(`UPDATE edges SET warrant = ? WHERE id = ?`).run(updatedWarrant, edgeId);
    db.prepare(
      `INSERT INTO audit_events (id, event_type, target_id, details_json, created_at)
       VALUES (?, 'edge_annotated', ?, ?, ?)`,
    ).run(
      `evt:${crypto.randomUUID().slice(0, 12)}`,
      edgeId,
      JSON.stringify({ note: trimmed }),
      now,
    );
  });

  return listEdges(true).find((e) => e.id === edgeId)!;
}

/**
 * Correction Operation 3: Supersede an edge (writes a new version linked to predecessor, leaves old readable).
 */
export function supersedeEdge(
  oldEdgeId: string,
  updates: {
    type?: EdgeType;
    status?: EdgeStatus;
    warrant?: string | null;
    scope_note?: string | null;
  },
): GraphEdgeRecord {
  const db = getDb();
  const existing = listEdges(true).find((e) => e.id === oldEdgeId);
  if (!existing) throw new Error(`Edge ${oldEdgeId} not found.`);

  const nextType = updates.type ?? existing.type;
  const nextStatus = updates.status ?? existing.status;
  if (!isValidEdgeType(nextType)) throw new Error(`Disallowed edge type: ${nextType}`);
  if (!isValidEdgeStatus(nextStatus)) throw new Error(`Invalid status: ${nextStatus}`);

  const spec = EDGE_TYPE_SPECS[nextType];
  const nextScopeNote = updates.scope_note !== undefined ? updates.scope_note : existing.scope_note;
  if (spec.requiresScopeNote && !nextScopeNote?.trim()) {
    throw new Error(`RESONATES_WITH requires a non-empty scope_note.`);
  }
  if (spec.editorialOnly && nextStatus !== 'editorial' && nextStatus !== 'disputed') {
    throw new Error(`${nextType} must carry editorial or disputed status.`);
  }

  const now = new Date().toISOString();
  const newId = `e:${sha256Hex(`${oldEdgeId}|supersede|${nextType}|${nextStatus}|${now}`).slice(0, 16)}`;

  const newEdge: GraphEdgeRecord = {
    ...existing,
    id: newId,
    type: nextType,
    status: nextStatus,
    warrant: updates.warrant !== undefined ? updates.warrant : existing.warrant,
    scope_note: nextScopeNote,
    created_at: now,
    supersedes: oldEdgeId,
    retired: false,
  };

  withTransaction(() => {
    db.prepare(`UPDATE edges SET retired = 1 WHERE id = ?`).run(oldEdgeId);
    db.prepare(
      `INSERT INTO edges
       (id, type, from_id, to_id, status, evidence_json, warrant, scope_note, contest_note, confidence, extractor_json, schema_version, created_at, supersedes, retired, source_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    ).run(
      newEdge.id,
      newEdge.type,
      newEdge.from,
      newEdge.to,
      newEdge.status,
      JSON.stringify(newEdge.evidence),
      newEdge.warrant,
      newEdge.scope_note,
      newEdge.contest_note,
      newEdge.confidence,
      JSON.stringify(newEdge.extractor),
      newEdge.schema,
      newEdge.created_at,
      newEdge.supersedes,
      newEdge.source_id ?? null,
    );

    db.prepare(
      `INSERT INTO audit_events (id, event_type, target_id, details_json, created_at)
       VALUES (?, 'edge_superseded', ?, ?, ?)`,
    ).run(
      `evt:${crypto.randomUUID().slice(0, 12)}`,
      newEdge.id,
      JSON.stringify({ supersedes: oldEdgeId, new_type: nextType, new_status: nextStatus }),
      now,
    );
  });

  return newEdge;
}

/**
 * Correction Operation 4: Retire an edge or node (invisible in default views, retained in store).
 */
export function retireEntity(kind: 'edge' | 'node', id: string, reason: string): void {
  const db = getDb();
  const now = new Date().toISOString();

  withTransaction(() => {
    if (kind === 'edge') {
      db.prepare(`UPDATE edges SET retired = 1 WHERE id = ?`).run(id);
    } else {
      db.prepare(`UPDATE nodes SET retired = 1 WHERE id = ?`).run(id);
    }
    db.prepare(
      `INSERT INTO audit_events (id, event_type, target_id, details_json, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(
      `evt:${crypto.randomUUID().slice(0, 12)}`,
      `${kind}_retired`,
      id,
      JSON.stringify({ reason: reason.trim() || 'Curator retired from default view' }),
      now,
    );
  });
}

/**
 * Tier 3 Adjudication decision (merge with alias preservation OR explicit decline). Never auto-merges.
 */
export function adjudicatePair(
  adjudicationId: string,
  decision: 'merged' | 'declined',
  reason: string,
): { ok: boolean } {
  const trimmed = reason.trim();
  if (!trimmed) throw new Error('Adjudication decision requires a recorded reason.');

  const db = getDb();
  const row = db.prepare(`SELECT * FROM adjudications WHERE id = ?`).get(adjudicationId);
  if (!row) throw new Error(`Adjudication ${adjudicationId} not found.`);

  const candA = String(row.candidate_a_id);
  const candB = String(row.candidate_b_id);
  const now = new Date().toISOString();

  withTransaction(() => {
    db.prepare(
      `UPDATE adjudications SET status = ?, reason = ?, decided_at = ? WHERE id = ?`,
    ).run(decision, trimmed, now, adjudicationId);

    if (decision === 'merged') {
      const nodeA = db.prepare(`SELECT label FROM nodes WHERE id = ?`).get(candA);
      // Preserve candidate A as an alias pointing to canonical candidate B, mark A superseded & retired (never deleted!)
      db.prepare(`UPDATE nodes SET retired = 1, provisional = 0, superseded_by = ? WHERE id = ?`).run(
        candB,
        candA,
      );
      db.prepare(
        `INSERT OR IGNORE INTO aliases (id, surface_form, canonical_node_id, source_note, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(
        `als:${sha256Hex(`${candA}|${candB}`).slice(0, 12)}`,
        nodeA ? String(nodeA.label) : candA,
        candB,
        `Adjudication merge: ${trimmed}`,
        now,
      );
      // Re-point active edges from candA -> candB
      db.prepare(`UPDATE edges SET from_id = ? WHERE from_id = ? AND to_id != ?`).run(
        candB,
        candA,
        candB,
      );
      db.prepare(`UPDATE edges SET to_id = ? WHERE to_id = ? AND from_id != ?`).run(
        candB,
        candA,
        candB,
      );
      // Retire self-loop edge between A and B if any
      db.prepare(`UPDATE edges SET retired = 1 WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)`).run(
        candA,
        candB,
        candB,
        candA,
      );
    } else {
      // Declined: promote candidate A out of provisional status as a distinct verified concept
      db.prepare(`UPDATE nodes SET provisional = 0 WHERE id = ?`).run(candA);
    }

    const decisionId = insertDecisionNodeTx({
      decisionType: 'adjudication',
      actor: 'curator',
      rationale: trimmed,
      subjectIds: [adjudicationId, candA, candB],
      outcome: decision,
      now,
    });

    db.prepare(
      `INSERT INTO audit_events (id, event_type, target_id, details_json, created_at)
       VALUES (?, 'adjudication_decided', ?, ?, ?)`,
    ).run(
      `evt:${crypto.randomUUID().slice(0, 12)}`,
      adjudicationId,
      JSON.stringify({ decision, candidate_a: candA, candidate_b: candB, reason: trimmed, decision_id: decisionId }),
      now,
    );
  });

  return { ok: true };
}

export interface SourceRemovalPreview {
  sourceId: string;
  filename: string;
  sha256: string;
  dependentQuotes: number;
  dependentEdges: number;
  userSynthesizedRefs: number;
  discourseEdges: number;
}

/**
 * Step 1 of Two-Step Source Removal (S01 & EC-21):
 * Previews exact blast radius before the owner confirms removal.
 */
export function previewSourceRemoval(sourceId: string): SourceRemovalPreview {
  const db = getDb();
  const src = db.prepare(`SELECT * FROM sources WHERE id = ?`).get(sourceId);
  if (!src) throw new Error(`Source ${sourceId} not found.`);

  const dependentEdges = Number(
    (
      db
        .prepare(`SELECT COUNT(*) as c FROM edges WHERE source_id = ? AND retired = 0`)
        .get(sourceId) as { c: number }
    )?.c ?? 0,
  );
  const discourseEdges = Number(
    (
      db
        .prepare(`SELECT COUNT(*) as c FROM discourse_edges WHERE source_id = ?`)
        .get(sourceId) as { c: number }
    )?.c ?? 0,
  );
  const allActiveNodes = listNodes(false);
  const dependentQuotes = allActiveNodes.filter(
    (n) => n.type === 'quote' && String(n.data?.source_id ?? '') === sourceId,
  ).length;
  const userSynthesizedRefs = allActiveNodes.filter((n) => {
    if (String(n.data?.origin ?? '') !== 'user-synthesized') return false;
    const refs = Array.isArray(n.data?.source_ids) ? (n.data.source_ids as unknown[]) : [];
    return refs.map(String).includes(sourceId);
  }).length;

  return {
    sourceId,
    filename: String(src.original_filename),
    sha256: String(src.sha256),
    dependentQuotes,
    dependentEdges,
    userSynthesizedRefs,
    discourseEdges,
  };
}

/**
 * Two-step source deletion (EC-21): marks source removed, retires derived edges,
 * preserves human user-synthesized nodes with an explicit orphan marker,
 * keeps the audit record and decision node of the removal itself, and reports exact orphaned edge count.
 */
export function removeSourceTwoStep(sourceId: string, confirmationPhrase: string): {
  removedSourceId: string;
  orphanedEdgesRetired: number;
} {
  if (confirmationPhrase.trim() !== sourceId) {
    throw new Error(`Confirmation phrase must exactly match source ID "${sourceId}".`);
  }

  const db = getDb();
  const src = db.prepare(`SELECT * FROM sources WHERE id = ?`).get(sourceId);
  if (!src) throw new Error(`Source ${sourceId} not found.`);

  const now = new Date().toISOString();
  let orphanedCount = 0;

  withTransaction(() => {
    const dependentEdges = db
      .prepare(`SELECT id FROM edges WHERE source_id = ? AND retired = 0`)
      .all(sourceId);
    orphanedCount = dependentEdges.length;

    // EC-21: Preserve user-synthesized nodes while recording an explicit orphan marker
    const activeNodes = listNodes(false);
    for (const node of activeNodes) {
      if (String(node.data?.origin ?? '') !== 'user-synthesized') continue;
      const sourceRefs = Array.isArray(node.data?.source_ids)
        ? (node.data.source_ids as unknown[]).map(String)
        : [];
      if (sourceRefs.includes(sourceId)) {
        const existingOrphans = Array.isArray(node.data?.orphaned_source_ids)
          ? (node.data.orphaned_source_ids as unknown[]).map(String)
          : [];
        const updatedData = {
          ...node.data,
          orphaned_source_ids: Array.from(new Set([...existingOrphans, sourceId])),
        };
        db.prepare(`UPDATE nodes SET data_json = ? WHERE id = ?`).run(
          JSON.stringify(updatedData),
          node.id,
        );
      }
    }

    db.prepare(`UPDATE edges SET retired = 1 WHERE source_id = ?`).run(sourceId);
    db.prepare(`DELETE FROM discourse_edges WHERE source_id = ?`).run(sourceId);
    db.prepare(`DELETE FROM sources_fts WHERE source_id = ?`).run(sourceId);
    db.prepare(`DELETE FROM quotes_fts WHERE source_id = ?`).run(sourceId);
    db.prepare(`UPDATE sources SET status = 'removed', refusal_reason = 'Removed by owner confirmation' WHERE id = ?`).run(
      sourceId,
    );

    const decisionId = insertDecisionNodeTx({
      decisionType: 'source_removal',
      actor: 'owner',
      rationale: `Explicit two-step source removal confirmed with ID ${sourceId}`,
      subjectIds: [sourceId],
      outcome: `removed (${orphanedCount} edges retired)`,
      now,
    });

    db.prepare(
      `INSERT INTO audit_events (id, event_type, target_id, details_json, created_at)
       VALUES (?, 'source_removed', ?, ?, ?)`,
    ).run(
      `evt:${crypto.randomUUID().slice(0, 12)}`,
      sourceId,
      JSON.stringify({
        filename: String(src.original_filename),
        sha256: String(src.sha256),
        orphaned_edges_retired: orphanedCount,
        decision_id: decisionId,
      }),
      now,
    );
  });

  return { removedSourceId: sourceId, orphanedEdgesRetired: orphanedCount };
}

/**
 * Vault Sovereignty (Schema 2.0.0, WRITEBACK_MODE = 'proposal_only'):
 * Queues a curated Markdown write-back proposal without mutating any immutable vault source.
 */
export function createWritebackProposal(input: {
  sourceId?: string | null;
  proposalType: WritebackProposalRow['proposal_type'];
  targetFilename: string;
  proposedMarkdown: string;
  rationale: string;
}): WritebackProposalRow {
  const filename = input.targetFilename.trim();
  const markdown = input.proposedMarkdown.trim();
  const rationale = input.rationale.trim();
  if (!filename || !markdown || !rationale) {
    throw new Error('Write-back proposal requires target filename, Markdown body, and rationale.');
  }

  const db = getDb();
  const now = new Date().toISOString();
  const id = `wbp:${sha256Hex(`${filename}|${markdown}|${now}`).slice(0, 12)}`;

  withTransaction(() => {
    db.prepare(
      `INSERT INTO writeback_proposals
       (id, source_id, proposal_type, target_filename, proposed_markdown, rationale, status, decision_id, written_path, created_at, decided_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, ?, NULL)`,
    ).run(
      id,
      input.sourceId ?? null,
      input.proposalType,
      filename,
      markdown,
      rationale,
      now,
    );

    db.prepare(
      `INSERT INTO audit_events (id, event_type, target_id, details_json, created_at)
       VALUES (?, 'writeback_proposed', ?, ?, ?)`,
    ).run(
      `evt:${crypto.randomUUID().slice(0, 12)}`,
      id,
      JSON.stringify({ target_filename: filename, proposal_type: input.proposalType }),
      now,
    );
  });

  return {
    id,
    source_id: input.sourceId ?? null,
    proposal_type: input.proposalType,
    target_filename: filename,
    proposed_markdown: markdown,
    rationale,
    status: 'pending',
    decision_id: null,
    written_path: null,
    created_at: now,
    decided_at: null,
  };
}

/**
 * Curator approves or rejects a pending write-back proposal.
 * Approval writes strictly to data/vault-notes/ (never data/vault/) and records a first-class decision node.
 */
export function reviewWritebackProposal(
  proposalId: string,
  decision: 'approved' | 'rejected',
  rationale: string,
): { proposal: WritebackProposalRow; decisionId: string; writtenPath: string | null } {
  const trimmedRationale = rationale.trim();
  if (!trimmedRationale) {
    throw new Error('Write-back review requires an explicit rationale.');
  }

  const db = getDb();
  const row = db.prepare(`SELECT * FROM writeback_proposals WHERE id = ?`).get(proposalId);
  if (!row) throw new Error(`Write-back proposal ${proposalId} not found.`);
  if (String(row.status) !== 'pending') {
    throw new Error(`Write-back proposal ${proposalId} is already ${String(row.status)}.`);
  }

  const now = new Date().toISOString();
  let writtenPath: string | null = null;
  if (decision === 'approved') {
    const written = writeApprovedVaultNote(
      String(row.target_filename),
      String(row.proposed_markdown),
    );
    writtenPath = written.relativePath;
  }

  let decisionId = '';
  withTransaction(() => {
    decisionId = insertDecisionNodeTx({
      decisionType: decision === 'approved' ? 'writeback_approval' : 'writeback_rejection',
      actor: 'curator',
      rationale: trimmedRationale,
      subjectIds: [proposalId, ...(row.source_id ? [String(row.source_id)] : [])],
      outcome: decision === 'approved' ? `approved -> ${writtenPath}` : 'rejected',
      now,
    });

    db.prepare(
      `UPDATE writeback_proposals
       SET status = ?, decision_id = ?, written_path = ?, decided_at = ?
       WHERE id = ?`,
    ).run(decision, decisionId, writtenPath, now, proposalId);

    db.prepare(
      `INSERT INTO audit_events (id, event_type, target_id, details_json, created_at)
       VALUES (?, 'writeback_reviewed', ?, ?, ?)`,
    ).run(
      `evt:${crypto.randomUUID().slice(0, 12)}`,
      proposalId,
      JSON.stringify({ decision, decision_id: decisionId, written_path: writtenPath, rationale: trimmedRationale }),
      now,
    );
  });

  return {
    proposal: {
      id: proposalId,
      source_id: row.source_id ? String(row.source_id) : null,
      proposal_type: String(row.proposal_type) as WritebackProposalRow['proposal_type'],
      target_filename: String(row.target_filename),
      proposed_markdown: String(row.proposed_markdown),
      rationale: String(row.rationale),
      status: decision,
      decision_id: decisionId,
      written_path: writtenPath,
      created_at: String(row.created_at),
      decided_at: now,
    },
    decisionId,
    writtenPath,
  };
}

/**
 * Loads the labelled Sample Corpus Mode (4 verbatim archival texts + slice-verified edges).
 * Every single quotation is sliced directly from the immutable vault file and passes all 8 invariants.
 */
export function loadSampleCorpus(): {
  sourcesLoaded: number;
  nodesCount: number;
  edgesCount: number;
} {
  const db = getDb();
  const now = new Date().toISOString();
  const filenameToSource = new Map<string, { id: string; sha256: string; text: string }>();

  // Step 1: Register all 4 immutable sample sources via standard registerSource
  for (const spec of SAMPLE_SOURCES) {
    const buf = Buffer.from(spec.content, 'utf8');
    const reg = registerSource({
      filename: spec.filename,
      title: spec.title,
      thinkerHint: spec.thinker,
      traditionHint: spec.tradition,
      language: spec.language,
      mediaType: 'text/markdown',
      contentBuffer: buf,
      isSample: true,
    });
    filenameToSource.set(spec.filename, {
      id: reg.sourceId,
      sha256: reg.sha256,
      text: spec.content,
    });
  }

  // Step 2: Build deterministic sample nodes + slice-verified edges
  const nodesToWrite: GraphNodeRecord[] = SAMPLE_NODES.map((n) => ({
    id: n.id,
    type: n.type,
    label: n.label,
    canonical_key: n.canonical_key,
    data: n.data,
    provisional: Boolean(n.provisional),
    retired: false,
    schema: SCHEMA_VERSION,
    created_at: now,
    superseded_by: null,
  }));

  const edgesToWrite: GraphEdgeRecord[] = [];
  const sampleExtractor: ExtractorMeta = {
    stage: 'archival_seed',
    model: 'archival-curated-v2',
    version: SCHEMA_VERSION,
    model_version: SCHEMA_VERSION,
    prompt_sha: sha256Hex('nihiltheos-sample-corpus-v2').slice(0, 12),
    extractor_version: APP_CONFIG.EXTRACTOR_VERSION,
    run_id: 'seed-apex-v2',
  };

  for (const es of SAMPLE_EDGES) {
    const src = filenameToSource.get(es.sourceFilename);
    if (!src) throw new Error(`Sample source not found: ${es.sourceFilename}`);

    const evidence: EvidenceSpan[] = [];
    for (const spanText of es.verbatimSpans) {
      const range = findCodepointRange(src.text, spanText);
      if (!range) {
        throw new Error(`Sample corpus integrity error: span not found in ${es.sourceFilename}`);
      }
      const { start, end } = range;
      const check = verifySpan(src.text, start, end, spanText);
      if (!check.ok) {
        throw new Error(`Sample span failed verifySpan: ${check.reason}`);
      }
      const quoteId = computeQuoteId(src.id, start, end);
      evidence.push({
        source_id: src.id,
        start,
        end,
        offset_unit: APP_CONFIG.OFFSET_UNIT,
        quote_id: quoteId,
        verified: true,
        translated: es.translated ?? true,
        translator: es.translator ?? null,
      });

      // Ensure quote node exists
      if (!nodesToWrite.some((n) => n.id === quoteId)) {
        const shortLabel = check.slice.length > 64 ? `${check.slice.slice(0, 61)}…` : check.slice;
        nodesToWrite.push({
          id: quoteId,
          type: 'quote',
          label: shortLabel,
          canonical_key: `${src.id}|${start}|${end}`,
          data: defaultDataForNode('quote', shortLabel, {
            source_id: src.id,
            start,
            end,
            offset_unit: APP_CONFIG.OFFSET_UNIT,
            text: check.slice,
            verified: true,
            translated: es.translated ?? true,
            translator: es.translator ?? null,
          }),
          provisional: false,
          retired: false,
          schema: SCHEMA_VERSION,
          created_at: now,
          superseded_by: null,
        });
      }
    }

    const firstEv = evidence[0];
    const edgeId = computeEdgeId(
      src.sha256,
      firstEv.start,
      firstEv.end,
      es.type,
      es.from,
      es.to,
    );

    edgesToWrite.push({
      id: edgeId,
      type: es.type,
      from: es.from,
      to: es.to,
      status: es.status,
      evidence,
      warrant: es.warrant,
      scope_note: es.scope_note,
      contest_note: es.contest_note,
      confidence: es.confidence,
      extractor: sampleExtractor,
      schema: SCHEMA_VERSION,
      created_at: now,
      supersedes: null,
      retired: false,
      source_id: src.id,
    });
  }

  // Also link every sample quote to its text, thinker, and immutable source (SLICED_FROM)
  const sourceTextThinkerMap: Record<string, { textId: string; thinkerId: string }> = {
    'nishitani-1982-religion-and-nothingness.md': {
      textId: 'txt:religion-and-nothingness',
      thinkerId: 'thn:nishitani-keiji',
    },
    'heidegger-1929-what-is-metaphysics.md': {
      textId: 'txt:what-is-metaphysics',
      thinkerId: 'thn:heidegger-martin',
    },
    'nagarjuna-mulamadhyamakakarika-ch24.md': {
      textId: 'txt:mulamadhyamakakarika',
      thinkerId: 'thn:nagarjuna',
    },
    'eckhart-german-sermons-predigt-52.md': {
      textId: 'txt:predigt-52',
      thinkerId: 'thn:meister-eckhart',
    },
  };

  for (const [filename, meta] of Object.entries(sourceTextThinkerMap)) {
    const src = filenameToSource.get(filename)!;
    const harvested = harvestQuotes(src.id, src.text);
    for (const q of harvested) {
      const ev: EvidenceSpan = {
        source_id: src.id,
        start: q.start,
        end: q.end,
        offset_unit: APP_CONFIG.OFFSET_UNIT,
        quote_id: q.id,
        verified: true,
        translated: true,
      };
      const slicedId = computeEdgeId(src.sha256, q.start, q.end, 'SLICED_FROM', q.id, src.id);
      edgesToWrite.push({
        id: slicedId,
        type: 'SLICED_FROM',
        from: q.id,
        to: src.id,
        status: 'textual',
        evidence: [ev],
        warrant: null,
        scope_note: null,
        contest_note: null,
        confidence: 1.0,
        extractor: sampleExtractor,
        schema: SCHEMA_VERSION,
        created_at: now,
        supersedes: null,
        retired: false,
        source_id: src.id,
      });

      const appearsId = computeEdgeId(src.sha256, q.start, q.end, 'APPEARS_IN', q.id, meta.textId);
      edgesToWrite.push({
        id: appearsId,
        type: 'APPEARS_IN',
        from: q.id,
        to: meta.textId,
        status: 'textual',
        evidence: [ev],
        warrant: null,
        scope_note: null,
        contest_note: null,
        confidence: 0.99,
        extractor: sampleExtractor,
        schema: SCHEMA_VERSION,
        created_at: now,
        supersedes: null,
        retired: false,
        source_id: src.id,
      });

      const attrId = computeEdgeId(src.sha256, q.start, q.end, 'ATTRIBUTED_TO', q.id, meta.thinkerId);
      edgesToWrite.push({
        id: attrId,
        type: 'ATTRIBUTED_TO',
        from: q.id,
        to: meta.thinkerId,
        status: 'textual',
        evidence: [ev],
        warrant: null,
        scope_note: null,
        contest_note: null,
        confidence: 0.99,
        extractor: sampleExtractor,
        schema: SCHEMA_VERSION,
        created_at: now,
        supersedes: null,
        retired: false,
        source_id: src.id,
      });
    }
  }

  // Validate invariants before writing
  const allSources = listSources();
  const existingNodes = listNodes(false);
  const existingNodeMap = new Map(existingNodes.map((n) => [n.id, n]));
  for (const n of nodesToWrite) existingNodeMap.set(n.id, n);

  const audit = runWriteInvariants({
    nodes: Array.from(existingNodeMap.values()),
    edges: edgesToWrite,
    sourceIds: new Set(allSources.map((s) => s.id)),
  });
  if (!audit.passed) {
    throw new Error(
      `Sample corpus failed invariants: ${audit.violations.map((v) => v.message).join('; ')}`,
    );
  }

  withTransaction(() => {
    const insertNode = db.prepare(
      `INSERT OR REPLACE INTO nodes
       (id, type, label, canonical_key, data_json, provisional, retired, schema_version, created_at, superseded_by)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, NULL)`,
    );
    for (const n of nodesToWrite) {
      insertNode.run(
        n.id,
        n.type,
        n.label,
        n.canonical_key,
        JSON.stringify(n.data),
        n.provisional ? 1 : 0,
        n.schema,
        n.created_at,
      );
      if (n.type === 'quote' && n.data?.text && n.data?.source_id) {
        db.prepare(`DELETE FROM quotes_fts WHERE quote_id = ?`).run(n.id);
        db.prepare(`INSERT INTO quotes_fts (quote_id, source_id, quote_text) VALUES (?, ?, ?)`).run(
          n.id,
          String(n.data.source_id),
          String(n.data.text),
        );
      }
    }

    const insertEdge = db.prepare(
      `INSERT OR REPLACE INTO edges
       (id, type, from_id, to_id, status, evidence_json, warrant, scope_note, contest_note, confidence, extractor_json, schema_version, created_at, supersedes, retired, source_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?)`,
    );
    for (const e of edgesToWrite) {
      insertEdge.run(
        e.id,
        e.type,
        e.from,
        e.to,
        e.status,
        JSON.stringify(e.evidence),
        e.warrant,
        e.scope_note,
        e.contest_note,
        e.confidence,
        JSON.stringify(e.extractor),
        e.schema,
        e.created_at,
        e.source_id ?? null,
      );
    }

    // Mark sample sources compiled + create authoritative compiled_pages
    for (const spec of SAMPLE_SOURCES) {
      const src = filenameToSource.get(spec.filename)!;
      db.prepare(`UPDATE sources SET status = 'compiled' WHERE id = ?`).run(src.id);
      const pageId = `pg:${src.id.slice(4)}-v1`;
      db.prepare(
        `INSERT OR REPLACE INTO compiled_pages
         (id, source_id, version, authoritative, superseded_by, supersedes, summary_note, sampled, sampled_note, created_at)
         VALUES (?, ?, 1, 1, NULL, NULL, ?, 0, NULL, ?)`,
      ).run(
        pageId,
        src.id,
        `Compiled archival excerpt for ${spec.title} (${spec.thinker}). All quotations verified directly against immutable vault slice.`,
        now,
      );
    }

    // Populate Tier 2 Alias Table
    const sampleAliases = [
      { form: '西谷啓治', target: 'thn:nishitani-keiji', note: 'Japanese kanji canonical name' },
      { form: 'Keiji Nishitani', target: 'thn:nishitani-keiji', note: 'Western name order in Van Bragt translation' },
      { form: 'Nagarjuna', target: 'thn:nagarjuna', note: 'ASCII transliteration without diacritics' },
      { form: 'Kū (空)', target: 'trm:sunyata', note: 'Sino-Japanese rendering of Sanskrit śūnyatā' },
      { form: 'Eckhart von Hochheim', target: 'thn:meister-eckhart', note: 'Historical biographical name' },
    ];
    for (const a of sampleAliases) {
      db.prepare(
        `INSERT OR IGNORE INTO aliases (id, surface_form, canonical_node_id, source_note, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(
        `als:${sha256Hex(`${a.form}|${a.target}`).slice(0, 12)}`,
        a.form,
        a.target,
        a.note,
        now,
      );
    }

    // Populate Tier 3 Adjudication Queue (provisional candidate awaiting human ruling)
    db.prepare(
      `INSERT OR IGNORE INTO adjudications (id, candidate_a_id, candidate_b_id, similarity, status, reason, decided_at)
       VALUES ('adj:void-sunyata', 'cpt:provisional-void-candidate', 'cpt:absolute-emptiness', 0.84, 'pending', NULL, NULL)`,
    ).run();

    // Seed pending Vault Sovereignty write-back proposals (WRITEBACK_MODE = 'proposal_only')
    const nishitaniSrc = filenameToSource.get('nishitani-1982-religion-and-nothingness.md');
    const nagarjunaSrc = filenameToSource.get('nagarjuna-mulamadhyamakakarika-ch24.md');
    db.prepare(
      `INSERT OR IGNORE INTO writeback_proposals
       (id, source_id, proposal_type, target_filename, proposed_markdown, rationale, status, decision_id, written_path, created_at, decided_at)
       VALUES (?, ?, 'aporia_memo', 'paradox-non-substantial-ground.md', ?, ?, 'pending', NULL, NULL, ?, NULL)`,
    ).run(
      'wbp:paradox-ground-memo',
      nagarjunaSrc?.id ?? null,
      `# Paradox Memo — Emptiness Enables Concrete Being\n\n- **Node**: \`prx:non-substantial-ground\` (\`resolution_blocked: true\`)\n- **Pole A**: \`pos:dependent-co-arising\` (Nāgārjuna, MMK XXIV.18)\n- **Pole B**: \`cpt:absolute-emptiness\` (Nishitani, *Religion and Nothingness*)\n- **Guard**: Do not flatten this non-dual tension into nihilism or substantialist metaphysics.`,
      'Curator memo summarizing the preserved paradox node for derived vault notes (never modifies Class 1 sources).',
      now,
    );
    db.prepare(
      `INSERT OR IGNORE INTO writeback_proposals
       (id, source_id, proposal_type, target_filename, proposed_markdown, rationale, status, decision_id, written_path, created_at, decided_at)
       VALUES (?, ?, 'cross_tradition_note', 'kyoto-eckhart-scope-guard.md', ?, ?, 'pending', NULL, NULL, ?, NULL)`,
    ).run(
      'wbp:kyoto-eckhart-scope',
      nishitaniSrc?.id ?? null,
      `# Editorial Scope Note — Śūnyatā and Gottheit\n\n- **Edge**: \`RESONATES_WITH\` (status: \`editorial\`)\n- **Reification Guard**: Structural resemblance between apophatic subtraction of substance and Eckhart's poverty of spirit does not establish historical transmission or metaphysical identity.`,
      'Records the editorial reification guard in derived reading notes upon human approval.',
      now,
    );

    db.prepare(
      `INSERT OR REPLACE INTO workspace_meta (key, value) VALUES ('sample_mode', 'true')`,
    ).run();
    db.prepare(
      `INSERT OR REPLACE INTO workspace_meta (key, value) VALUES ('initialized', 'true')`,
    ).run();
    db.prepare(
      `INSERT OR REPLACE INTO workspace_meta (key, value) VALUES ('schema_version', ?)`,
    ).run(SCHEMA_VERSION);
  });

  return {
    sourcesLoaded: SAMPLE_SOURCES.length,
    nodesCount: listNodes(false).length,
    edgesCount: listEdges(false).length,
  };
}

/**
 * Switches out of Sample Corpus mode to an empty user workspace (preserves vault files on disk).
 */
export function clearDerivedStoreForEmptyWorkspace(): void {
  const db = getDb();
  withTransaction(() => {
    db.exec(`
      DELETE FROM edges;
      DELETE FROM discourse_edges;
      DELETE FROM adjudications;
      DELETE FROM aliases;
      DELETE FROM compiled_pages;
      DELETE FROM jobs;
      DELETE FROM segments;
      DELETE FROM source_aliases;
      DELETE FROM quote_withheld;
      DELETE FROM schema_requests;
      DELETE FROM sources_fts;
      DELETE FROM quotes_fts;
      DELETE FROM nodes;
      DELETE FROM sources;
    `);
    db.prepare(
      `INSERT OR REPLACE INTO workspace_meta (key, value) VALUES ('sample_mode', 'false')`,
    ).run();
    db.prepare(
      `INSERT OR REPLACE INTO workspace_meta (key, value) VALUES ('initialized', 'true')`,
    ).run();
  });
}

/**
 * Rebuildability test & action (Goal G6 & EC-28):
 * Deletes derived tables (segments, quotes, Layer B discourse edges, FTS5, and sample/cached edges),
 * deterministically rebuilds from immutable vault files + extraction cache, and compares before/after IDs!
 */
export function rebuildDerivedFromVault(): {
  beforeNodeCount: number;
  afterNodeCount: number;
  beforeEdgeCount: number;
  afterEdgeCount: number;
  identicalEdgeIds: boolean;
  rebuiltSources: number;
  elapsedMs: number;
} {
  const startMs = Date.now();
  const db = getDb();

  const beforeNodes = listNodes(false);
  const beforeEdges = listEdges(false);
  const beforeEdgeIdSet = new Set(beforeEdges.map((e) => e.id));
  // Deterministic replay order sorted by immutable SHA-256 ASC (S03 / EC-25)
  const sources = listSources()
    .filter((s) => s.status !== 'removed' && s.status !== 'refused')
    .sort((a, b) => a.sha256.localeCompare(b.sha256));
  const isSampleMode =
    db.prepare(`SELECT value FROM workspace_meta WHERE key = 'sample_mode'`).get()?.value ===
    'true';

  // Preserve Class 3 curated records (user-synthesized, wikilink-curated, decision, aliases, adjudications)
  const userEdgesSnapshot = beforeEdges.filter(
    (e) => e.extractor.model !== 'archival-curated-v1' && e.extractor.model !== 'archival-curated-v2',
  );
  const userNodesSnapshot = beforeNodes.filter(
    (n) =>
      (!SAMPLE_NODES.some((sn) => sn.id === n.id) && n.type !== 'quote' && n.type !== 'source') ||
      (n.type === 'decision' && !SAMPLE_NODES.some((sn) => sn.id === n.id)),
  );
  const aliasesSnapshot = db.prepare(`SELECT * FROM aliases`).all();
  const adjudicationsSnapshot = db.prepare(`SELECT * FROM adjudications`).all();

  withTransaction(() => {
    db.exec(`
      DELETE FROM edges;
      DELETE FROM discourse_edges;
      DELETE FROM adjudications;
      DELETE FROM aliases;
      DELETE FROM segments;
      DELETE FROM sources_fts;
      DELETE FROM quotes_fts;
      DELETE FROM nodes;
    `);
  });

  // Re-register and deterministically re-segment / re-harvest every surviving vault source
  let rebuiltSources = 0;
  for (const s of sources) {
    if (s.status === 'ocr_required' || s.status === 'too_short') continue;
    const text = readVaultText(s.path);
    const segResult = segmentText(text);
    const quotes = harvestQuotes(s.id, text);
    const disc = computeDiscourseCooccurrence(s.id, text, APP_CONFIG.WINDOW_SIZE);

    withTransaction(() => {
      db.prepare(
        `INSERT OR IGNORE INTO nodes
         (id, type, label, canonical_key, data_json, provisional, retired, schema_version, created_at)
         VALUES (?, 'source', ?, ?, ?, 0, 0, ?, ?)`,
      ).run(
        s.id,
        s.title,
        s.sha256,
        JSON.stringify(
          defaultDataForNode('source', s.title, {
            path: s.path,
            sha256: s.sha256,
            bytes: s.bytes,
            ingested_at: s.ingested_at,
            media_type: s.media_type,
          }),
        ),
        SCHEMA_VERSION,
        s.ingested_at,
      );

      for (const seg of segResult.segments) {
        db.prepare(
          `INSERT INTO segments (id, source_id, seg_index, start_offset, end_offset, heading_path, text, seg_hash)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          `seg:${s.id.slice(4)}-${seg.index}`,
          s.id,
          seg.index,
          seg.start,
          seg.end,
          seg.heading_path,
          seg.text,
          seg.seg_hash,
        );
        db.prepare(
          `INSERT INTO sources_fts (source_id, heading_path, content, start_offset, end_offset)
           VALUES (?, ?, ?, ?, ?)`,
        ).run(s.id, seg.heading_path, seg.text, seg.start, seg.end);
      }

      for (const q of quotes) {
        const shortLabel = q.text.length > 64 ? `${q.text.slice(0, 61)}…` : q.text;
        db.prepare(
          `INSERT OR IGNORE INTO nodes
           (id, type, label, canonical_key, data_json, provisional, retired, schema_version, created_at)
           VALUES (?, 'quote', ?, ?, ?, 0, 0, ?, ?)`,
        ).run(
          q.id,
          shortLabel,
          `${s.id}|${q.start}|${q.end}`,
          JSON.stringify(
            defaultDataForNode('quote', shortLabel, {
              source_id: s.id,
              start: q.start,
              end: q.end,
              text: q.text,
              verified: true,
              kind: q.kind,
            }),
          ),
          SCHEMA_VERSION,
          s.ingested_at,
        );
        db.prepare(`INSERT INTO quotes_fts (quote_id, source_id, quote_text) VALUES (?, ?, ?)`).run(
          q.id,
          s.id,
          q.text,
        );
      }

      for (const de of disc) {
        db.prepare(
          `INSERT OR REPLACE INTO discourse_edges (id, term_a, term_b, weight, window_size, source_id)
           VALUES (?, ?, ?, ?, ?, ?)`,
        ).run(de.id, de.term_a, de.term_b, de.weight, de.window_size, de.source_id);
      }
    });
    rebuiltSources++;
  }

  if (isSampleMode) {
    loadSampleCorpus();
  }

  // Re-verify and restore non-sample extracted nodes & edges from vault slices
  if (userNodesSnapshot.length > 0 || userEdgesSnapshot.length > 0) {
    withTransaction(() => {
      for (const n of userNodesSnapshot) {
        db.prepare(
          `INSERT OR IGNORE INTO nodes
           (id, type, label, canonical_key, data_json, provisional, retired, schema_version, created_at, superseded_by)
           VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
        ).run(
          n.id,
          n.type,
          n.label,
          n.canonical_key,
          JSON.stringify(n.data),
          n.provisional ? 1 : 0,
          n.schema,
          n.created_at,
          n.superseded_by,
        );
      }
      for (const e of userEdgesSnapshot) {
        db.prepare(
          `INSERT OR IGNORE INTO edges
           (id, type, from_id, to_id, status, evidence_json, warrant, scope_note, contest_note, confidence, extractor_json, schema_version, created_at, supersedes, retired, source_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        ).run(
          e.id,
          e.type,
          e.from,
          e.to,
          e.status,
          JSON.stringify(e.evidence),
          e.warrant,
          e.scope_note,
          e.contest_note,
          e.confidence,
          JSON.stringify(e.extractor),
          e.schema,
          e.created_at,
          e.supersedes,
          e.source_id ?? null,
        );
      }
      for (const a of aliasesSnapshot) {
        const targetExists = db.prepare(`SELECT 1 FROM nodes WHERE id = ?`).get(String(a.canonical_node_id));
        if (targetExists) {
          db.prepare(
            `INSERT OR IGNORE INTO aliases (id, surface_form, canonical_node_id, source_note, created_at)
             VALUES (?, ?, ?, ?, ?)`,
          ).run(
            String(a.id),
            String(a.surface_form),
            String(a.canonical_node_id),
            String(a.source_note),
            String(a.created_at),
          );
        }
      }
      for (const adj of adjudicationsSnapshot) {
        const aExists = db.prepare(`SELECT 1 FROM nodes WHERE id = ?`).get(String(adj.candidate_a_id));
        const bExists = db.prepare(`SELECT 1 FROM nodes WHERE id = ?`).get(String(adj.candidate_b_id));
        if (aExists && bExists) {
          db.prepare(
            `INSERT OR IGNORE INTO adjudications (id, candidate_a_id, candidate_b_id, similarity, status, reason, decided_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            String(adj.id),
            String(adj.candidate_a_id),
            String(adj.candidate_b_id),
            Number(adj.similarity),
            String(adj.status),
            adj.reason ? String(adj.reason) : null,
            adj.decided_at ? String(adj.decided_at) : null,
          );
        }
      }
    });
  }

  const afterNodes = listNodes(false);
  const afterEdges = listEdges(false);
  const afterEdgeIdSet = new Set(afterEdges.map((e) => e.id));
  const identicalEdgeIds =
    beforeEdgeIdSet.size === afterEdgeIdSet.size &&
    Array.from(beforeEdgeIdSet).every((id) => afterEdgeIdSet.has(id));

  withTransaction(() => {
    db.prepare(
      `INSERT INTO audit_events (id, event_type, target_id, details_json, created_at)
       VALUES (?, 'graph_rebuilt', 'vault', ?, ?)`,
    ).run(
      `evt:${crypto.randomUUID().slice(0, 12)}`,
      JSON.stringify({
        rebuilt_sources: rebuiltSources,
        before_edges: beforeEdges.length,
        after_edges: afterEdges.length,
        identical_edge_ids: identicalEdgeIds,
      }),
      new Date().toISOString(),
    );
  });

  return {
    beforeNodeCount: beforeNodes.length,
    afterNodeCount: afterNodes.length,
    beforeEdgeCount: beforeEdges.length,
    afterEdgeCount: afterEdges.length,
    identicalEdgeIds,
    rebuiltSources,
    elapsedMs: Date.now() - startMs,
  };
}

/**
 * Ensures the workspace starts populated with labelled Sample Corpus Mode on first visit
 * so every surface is immediately inspectable and verifiable (per §I.4 #5, announced on screen).
 */
export function ensureInitialized(): { isSampleMode: boolean } {
  const db = getDb();
  const initRow = db.prepare(`SELECT value FROM workspace_meta WHERE key = 'initialized'`).get();
  if (!initRow) {
    loadSampleCorpus();
    return { isSampleMode: true };
  }
  const sampleRow = db.prepare(`SELECT value FROM workspace_meta WHERE key = 'sample_mode'`).get();
  const isSampleMode = sampleRow?.value === 'true';
  const schemaRow = db.prepare(`SELECT value FROM workspace_meta WHERE key = 'schema_version'`).get();
  // Additive schema upgrade: when upgrading an existing v1 sample workspace to v2.0.0, cleanly rebuild into v2.0.0
  if (isSampleMode && schemaRow?.value !== SCHEMA_VERSION) {
    rebuildDerivedFromVault();
  }
  return { isSampleMode };
}

export function buildNodeIdForLabel(type: NodeType, label: string): string {
  return computeNodeId(type, label);
}

export interface CommitCompanionProposalInput {
  proposalId?: string;
  proposalType: 'node' | 'hyperedge';
  title: string;
  nodeType?: string;
  parentNodeId?: string;
  memberNodeIds?: string[];
  relationType?: string;
  philosophicalNotes: string;
  rationale: string;
  externalReferences?: string[];
}

export interface CommitCompanionProposalResult {
  nodeId: string | null;
  edgeIds: string[];
  decisionNodeId: string;
}

/**
 * Commits an explicitly user-approved Dialectical Companion Ontological Proposal Card
 * through the single write module and all 10 Stage-5 write invariants.
 * - Never modifies immutable Class 1 vault files.
 * - Every newly proposed cross-link or conceptual edge carries status='editorial' with explicit warrant & scope_note.
 * - Records a first-class Schema 2.0.0 `decision` node preserving human sovereignty.
 */
export function commitApprovedCompanionProposal(
  input: CommitCompanionProposalInput,
): CommitCompanionProposalResult {
  ensureInitialized();
  const db = getDb();
  const now = new Date().toISOString();

  const existingNodes = listNodes(false);
  const existingEdges = listEdges(false);
  const existingNodeMap = new Map(existingNodes.map((n) => [n.id, n]));
  const sourceIds = new Set(listSources().map((s) => s.id));

  const allowedNodeTypes: NodeType[] = [
    'concept',
    'thinker',
    'term',
    'position',
    'argument',
    'aporia',
    'tradition',
  ];
  const resolvedNodeType: NodeType =
    input.nodeType && allowedNodeTypes.includes(input.nodeType as NodeType)
      ? (input.nodeType as NodeType)
      : 'concept';

  const allowedEditorialEdgeTypes: EdgeType[] = [
    'RESONATES_WITH',
    'INCOMMENSURABLE_WITH',
    'RECASTS',
    'DEVELOPS',
    'CRITIQUES',
    'SUPPORTS',
    'ANTICIPATES',
    'UNDERMINES',
  ];
  const resolvedEdgeType: EdgeType =
    input.relationType && allowedEditorialEdgeTypes.includes(input.relationType as EdgeType)
      ? (input.relationType as EdgeType)
      : 'RESONATES_WITH';

  const extractor: ExtractorMeta = {
    stage: 'companion-proposal',
    model: 'companion-approved',
    version: SCHEMA_VERSION,
    prompt_sha: sha256Hex(input.proposalId ?? input.title).slice(0, 12),
    run_id: `prop:${input.proposalId ?? crypto.randomUUID().slice(0, 8)}`,
  };

  const newNodes: GraphNodeRecord[] = [];
  const newEdges: GraphEdgeRecord[] = [];
  let createdNodeId: string | null = null;

  const scopeNote =
    input.externalReferences && input.externalReferences.length > 0
      ? `Curator-approved editorial addition (${input.externalReferences.join('; ')}). Structural analogy or conceptual linkage does not imply unverified textual identity.`
      : 'Curator-approved editorial addition from Dialectical Companion. Scope limited to comparative conceptual mapping until primary vault spans are compiled.';

  if (input.proposalType === 'node') {
    const canonicalKey = slugifyKey(input.title);
    const candidateId = computeNodeId(resolvedNodeType, canonicalKey);
    createdNodeId = candidateId;
    if (!existingNodeMap.has(candidateId)) {
      const nodeRec: GraphNodeRecord = {
        id: candidateId,
        type: resolvedNodeType,
        label: input.title,
        canonical_key: canonicalKey,
        data: defaultDataForNode(resolvedNodeType, input.title, {
          gloss: input.philosophicalNotes,
          editorial_rationale: input.rationale,
          external_references: input.externalReferences ?? [],
        }),
        provisional: false,
        retired: false,
        schema: SCHEMA_VERSION,
        created_at: now,
        superseded_by: null,
      };
      newNodes.push(nodeRec);
    }

    const anchorIds = new Set<string>();
    if (input.parentNodeId && existingNodeMap.has(input.parentNodeId)) {
      anchorIds.add(input.parentNodeId);
    }
    for (const mid of input.memberNodeIds ?? []) {
      if (existingNodeMap.has(mid)) anchorIds.add(mid);
    }

    for (const anchorId of anchorIds) {
      if (anchorId === candidateId) continue;
      const edgeId = computeEdgeId(
        `companion:${input.proposalId ?? now}`,
        0,
        input.title.length,
        resolvedEdgeType,
        candidateId,
        anchorId,
      );
      if (!existingEdges.some((e) => e.id === edgeId)) {
        newEdges.push({
          id: edgeId,
          type: resolvedEdgeType,
          from: candidateId,
          to: anchorId,
          status: 'editorial',
          evidence: [],
          warrant: `${input.rationale} — ${input.philosophicalNotes}`.slice(0, 500),
          scope_note: scopeNote,
          contest_note: null,
          confidence: 0.78,
          extractor,
          schema: SCHEMA_VERSION,
          created_at: now,
          supersedes: null,
          source_id: null,
        });
      }
    }
  } else {
    // Hyperedge / cross-branch bridge proposal connecting verified member nodes
    const validMembers = (input.memberNodeIds ?? []).filter((id) => existingNodeMap.has(id));
    if (input.parentNodeId && existingNodeMap.has(input.parentNodeId) && !validMembers.includes(input.parentNodeId)) {
      validMembers.unshift(input.parentNodeId);
    }
    if (validMembers.length < 2) {
      throw new Error('Hyperedge bridge approval requires at least two verified graph nodes.');
    }
    for (let i = 0; i < validMembers.length - 1; i++) {
      const fromId = validMembers[i];
      const toId = validMembers[i + 1];
      if (fromId === toId) continue;
      const edgeId = computeEdgeId(
        `companion:${input.proposalId ?? now}:${i}`,
        0,
        input.title.length,
        resolvedEdgeType,
        fromId,
        toId,
      );
      if (!existingEdges.some((e) => e.id === edgeId)) {
        newEdges.push({
          id: edgeId,
          type: resolvedEdgeType,
          from: fromId,
          to: toId,
          status: 'editorial',
          evidence: [],
          warrant: `${input.title}: ${input.rationale}`.slice(0, 500),
          scope_note: scopeNote,
          contest_note: null,
          confidence: 0.78,
          extractor,
          schema: SCHEMA_VERSION,
          created_at: now,
          supersedes: null,
          source_id: null,
        });
      }
    }
  }

  // Run all 10 Stage-5 Write Invariants BEFORE committing to SQLite
  const candidateAllNodes = [...existingNodes, ...newNodes];
  const candidateAllEdges = [...existingEdges, ...newEdges];
  const audit = runWriteInvariants({
    nodes: candidateAllNodes,
    edges: candidateAllEdges,
    sourceIds,
  });
  if (!audit.passed) {
    const summary = audit.violations.map((v) => `${v.code}: ${v.message}`).join('; ');
    throw new Error(`Stage-5 write invariant blocked proposal merge: ${summary}`);
  }

  let decisionNodeId = '';
  withTransaction(() => {
    for (const n of newNodes) {
      db.prepare(
        `INSERT OR IGNORE INTO nodes
         (id, type, label, canonical_key, data_json, provisional, retired, schema_version, created_at, superseded_by)
         VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, NULL)`,
      ).run(
        n.id,
        n.type,
        n.label,
        n.canonical_key,
        JSON.stringify(n.data),
        n.schema,
        n.created_at,
      );
    }
    for (const e of newEdges) {
      db.prepare(
        `INSERT OR IGNORE INTO edges
         (id, type, from_id, to_id, status, evidence_json, warrant, scope_note, contest_note, confidence, extractor_json, schema_version, created_at, supersedes, retired, source_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)`,
      ).run(
        e.id,
        e.type,
        e.from,
        e.to,
        e.status,
        JSON.stringify(e.evidence),
        e.warrant,
        e.scope_note,
        e.contest_note,
        e.confidence,
        JSON.stringify(e.extractor),
        e.schema,
        e.created_at,
        e.supersedes,
      );
    }

    const subjectIds = [
      ...(createdNodeId ? [createdNodeId] : []),
      ...newEdges.map((e) => e.id),
    ];
    decisionNodeId = insertDecisionNodeTx({
      decisionType: 'writeback_approval',
      actor: 'curator',
      rationale: `Approved Dialectical Companion ${input.proposalType} proposal '${input.title}': ${input.rationale}`,
      subjectIds: subjectIds.length > 0 ? subjectIds : [input.title],
      outcome: `merged_${input.proposalType}`,
      now,
    });

    db.prepare(
      `INSERT INTO audit_events (id, event_type, target_id, details_json, created_at)
       VALUES (?, 'companion_proposal_approved', ?, ?, ?)`,
    ).run(
      `evt:${crypto.randomUUID().slice(0, 12)}`,
      createdNodeId ?? newEdges[0]?.id ?? input.title,
      JSON.stringify({
        proposal_id: input.proposalId ?? null,
        proposal_type: input.proposalType,
        title: input.title,
        decision_node_id: decisionNodeId,
        created_edge_ids: newEdges.map((e) => e.id),
      }),
      now,
    );
  });

  return {
    nodeId: createdNodeId,
    edgeIds: newEdges.map((e) => e.id),
    decisionNodeId,
  };
}

export interface ForgeSynthesisInput {
  parentIds: string[];
  title: string;
  summary: string;
  content?: string;
  eraYear?: number | null;
}

export interface ForgeSynthesisResult {
  node: GraphNodeRecord;
  edgeIds: string[];
  decisionNodeId: string;
}

/**
 * Forges a unified Constructive Synthesis node connected to >=2 parent nodes via explicit
 * Schema 2.0.0 DEVELOPS edges, records a first-class `decision` node, and commits inside
 * a single BEGIN IMMEDIATE transaction after all 10 Stage-5 write invariants pass.
 * Never mutates Class 1 immutable vault files (`data/vault/`).
 */
export function forgeSynthesisNode(input: ForgeSynthesisInput): ForgeSynthesisResult {
  ensureInitialized();
  const db = getDb();
  const now = new Date().toISOString();

  const cleanTitle = (input.title ?? '').normalize('NFC').trim().slice(0, 200);
  const cleanSummary = (input.summary ?? '').normalize('NFC').trim().slice(0, 2000);
  const cleanContent = (input.content ?? cleanSummary).normalize('NFC').trim().slice(0, 100000);

  if (!cleanTitle) {
    throw new Error('Synthesis title is required.');
  }
  if (!cleanSummary) {
    throw new Error('Synthesis thesis/summary is required.');
  }

  const existingNodes = listNodes(false);
  const existingEdges = listEdges(false);
  const existingNodeMap = new Map(existingNodes.map((n) => [n.id, n]));
  const sourceIds = new Set(listSources().map((s) => s.id));

  const uniqueParentIds = Array.from(
    new Set((input.parentIds ?? []).filter((id) => typeof id === 'string' && existingNodeMap.has(id))),
  );
  if (uniqueParentIds.length < 2) {
    throw new Error('Constructive Synthesis requires at least two existing parent graph nodes.');
  }

  const resolvedEraYear =
    typeof input.eraYear === 'number' &&
    Number.isFinite(input.eraYear) &&
    input.eraYear >= -4000 &&
    input.eraYear <= 2200
      ? Math.round(input.eraYear)
      : null;

  let canonicalKey = slugifyKey(cleanTitle);
  let synthId = computeNodeId('position', canonicalKey);
  if (existingNodeMap.has(synthId)) {
    const suffix = sha256Hex(`${cleanTitle}|${uniqueParentIds.join(',')}|${now}`).slice(0, 6);
    canonicalKey = `${canonicalKey}-${suffix}`;
    synthId = computeNodeId('position', canonicalKey);
  }

  const synthNode: GraphNodeRecord = {
    id: synthId,
    type: 'position',
    label: cleanTitle,
    canonical_key: canonicalKey,
    data: defaultDataForNode('position', cleanTitle, {
      thesis: cleanSummary,
      gloss: cleanSummary,
      notes_markdown: cleanContent,
      workstation_kind: 'CONSTRUCTIVE_SYNTHESIS',
      provenance: 'user-synthesized',
      synthesis_parent_ids: uniqueParentIds,
      ...(resolvedEraYear !== null ? { era_year: resolvedEraYear } : {}),
    }),
    provisional: false,
    retired: false,
    schema: SCHEMA_VERSION,
    created_at: now,
    superseded_by: null,
  };

  const runId = `synth:${crypto.randomUUID().slice(0, 8)}`;
  const extractor: ExtractorMeta = {
    stage: 'workstation-synthesis',
    model: 'user-synthesized',
    version: SCHEMA_VERSION,
    prompt_sha: sha256Hex(`${synthId}|${uniqueParentIds.join(',')}`).slice(0, 12),
    run_id: runId,
  };

  const newEdges: GraphEdgeRecord[] = [];
  for (const parentId of uniqueParentIds) {
    const parentNode = existingNodeMap.get(parentId)!;
    const edgeId = computeEdgeId(
      `synthesis:${synthId}`,
      0,
      cleanSummary.length,
      'DEVELOPS',
      synthId,
      parentId,
    );
    newEdges.push({
      id: edgeId,
      type: 'DEVELOPS',
      from: synthId,
      to: parentId,
      status: 'editorial',
      evidence: [],
      warrant: `SYNTHESIZES "${parentNode.label}": ${cleanSummary}`.slice(0, 500),
      scope_note:
        'Constructive philosophical synthesis forged in Nihiltheos Workstation integrating multiple parent nodes.',
      contest_note: null,
      confidence: 0.88,
      extractor,
      schema: SCHEMA_VERSION,
      created_at: now,
      supersedes: null,
      source_id: null,
    });
  }

  const audit = runWriteInvariants({
    nodes: [...existingNodes, synthNode],
    edges: [...existingEdges, ...newEdges],
    sourceIds,
  });
  if (!audit.passed) {
    const summary = audit.violations.map((v) => `${v.code}: ${v.message}`).join('; ');
    throw new Error(`Stage-5 write invariant blocked synthesis node: ${summary}`);
  }

  let decisionNodeId = '';
  withTransaction(() => {
    db.prepare(
      `INSERT INTO nodes
       (id, type, label, canonical_key, data_json, provisional, retired, schema_version, created_at, superseded_by)
       VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, NULL)`,
    ).run(
      synthNode.id,
      synthNode.type,
      synthNode.label,
      synthNode.canonical_key,
      JSON.stringify(synthNode.data),
      synthNode.schema,
      synthNode.created_at,
    );

    for (const e of newEdges) {
      db.prepare(
        `INSERT OR IGNORE INTO edges
         (id, type, from_id, to_id, status, evidence_json, warrant, scope_note, contest_note, confidence, extractor_json, schema_version, created_at, supersedes, retired, source_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)`,
      ).run(
        e.id,
        e.type,
        e.from,
        e.to,
        e.status,
        JSON.stringify(e.evidence),
        e.warrant,
        e.scope_note,
        e.contest_note,
        e.confidence,
        JSON.stringify(e.extractor),
        e.schema,
        e.created_at,
        e.supersedes,
      );
    }

    decisionNodeId = insertDecisionNodeTx({
      decisionType: 'writeback_approval',
      actor: 'curator',
      rationale: `Forged Constructive Synthesis "${cleanTitle}" from parents [${uniqueParentIds.join(', ')}]: ${cleanSummary}`,
      subjectIds: [synthNode.id, ...newEdges.map((e) => e.id)],
      outcome: 'forged_synthesis',
      now,
    });

    db.prepare(
      `INSERT INTO audit_events (id, event_type, target_id, details_json, created_at)
       VALUES (?, 'workstation_synthesis_forged', ?, ?, ?)`,
    ).run(
      `evt:${crypto.randomUUID().slice(0, 12)}`,
      synthNode.id,
      JSON.stringify({
        title: cleanTitle,
        parent_ids: uniqueParentIds,
        edge_ids: newEdges.map((e) => e.id),
        decision_node_id: decisionNodeId,
      }),
      now,
    );
  });

  return {
    node: synthNode,
    edgeIds: newEdges.map((e) => e.id),
    decisionNodeId,
  };
}

export interface SyncWikiLinksInput {
  sourceNodeId: string;
  markdown: string;
}

export interface SyncWikiLinksResult {
  sourceNodeId: string;
  createdNodes: GraphNodeRecord[];
  createdEdges: GraphEdgeRecord[];
  alreadySyncedCount: number;
  totalParsedLinks: number;
}

/**
 * Parses `[[Target]]` and `[[relation::Target]]` WikiLinks from a node's scholarly Markdown
 * notes, saves the Markdown cleanly into `node.data.notes_markdown`, and idempotently persists
 * any missing concept nodes and typed editorial edges inside a single BEGIN IMMEDIATE transaction.
 */
export function syncWikiLinksToGraph(input: SyncWikiLinksInput): SyncWikiLinksResult {
  ensureInitialized();
  const db = getDb();
  const now = new Date().toISOString();

  if (typeof input.sourceNodeId !== 'string' || !input.sourceNodeId.trim()) {
    throw new Error('sourceNodeId is required.');
  }
  if (typeof input.markdown !== 'string') {
    throw new Error('markdown must be a string.');
  }
  const cleanMarkdown = input.markdown.normalize('NFC').slice(0, 100000);

  const existingNodes = listNodes(false);
  const existingEdges = listEdges(false);
  const existingNodeMap = new Map(existingNodes.map((n) => [n.id, n]));
  const sourceIds = new Set(listSources().map((s) => s.id));

  const sourceNode = existingNodeMap.get(input.sourceNodeId);
  if (!sourceNode) {
    throw new Error(`Source node "${input.sourceNodeId}" not found.`);
  }

  const diff = computeWikiLinkGraphDiff(
    { id: sourceNode.id, label: sourceNode.label, canonicalKey: sourceNode.canonical_key },
    cleanMarkdown,
    existingNodes.map((n) => ({ id: n.id, label: n.label, canonicalKey: n.canonical_key })),
    existingEdges.map((e) => ({ from: e.from, to: e.to, type: e.type, retired: e.retired })),
  );

  const createdNodes: GraphNodeRecord[] = [];
  const createdByNormTitle = new Map<string, GraphNodeRecord>();

  for (const missingTitle of diff.missingTargets) {
    const cleanTarget = missingTitle.normalize('NFC').trim().slice(0, 160);
    if (!cleanTarget) continue;
    const canonicalKey = slugifyKey(cleanTarget);
    const candidateId = computeNodeId('concept', canonicalKey);
    const existingCollision = existingNodeMap.get(candidateId);
    if (existingCollision) {
      createdByNormTitle.set(normalizeWikiTitle(cleanTarget), existingCollision);
      continue;
    }

    const nodeRec: GraphNodeRecord = {
      id: candidateId,
      type: 'concept',
      label: cleanTarget,
      canonical_key: canonicalKey,
      data: defaultDataForNode('concept', cleanTarget, {
        gloss: `Curated concept spawned via [[WikiLink]] from "${sourceNode.label}".`,
        provenance: 'wikilink-curated',
      }),
      provisional: false,
      retired: false,
      schema: SCHEMA_VERSION,
      created_at: now,
      superseded_by: null,
    };
    createdNodes.push(nodeRec);
    createdByNormTitle.set(normalizeWikiTitle(cleanTarget), nodeRec);
  }

  const existingEdgeKeySet = new Set(
    existingEdges.map((e) => `${e.from}|${e.to}|${e.type}`),
  );
  const existingEdgeIdSet = new Set(existingEdges.map((e) => e.id));
  const createdEdges: GraphEdgeRecord[] = [];
  const runId = `wikilink:${crypto.randomUUID().slice(0, 8)}`;

  for (const item of diff.newLinks) {
    const targetId =
      item.targetNodeId ?? createdByNormTitle.get(item.link.normalizedTitle)?.id ?? null;
    if (!targetId || targetId === sourceNode.id) continue;

    const dedupeKey = `${sourceNode.id}|${targetId}|${item.link.schemaEdgeType}`;
    if (existingEdgeKeySet.has(dedupeKey)) continue;

    const mapping = WIKILINK_TO_SCHEMA_EDGE[item.link.relation];
    const edgeId = computeEdgeId(
      `wikilink:${sourceNode.id}:${item.link.relation}`,
      0,
      item.link.raw.length,
      item.link.schemaEdgeType,
      sourceNode.id,
      targetId,
    );
    if (existingEdgeIdSet.has(edgeId)) continue;

    const extractor: ExtractorMeta = {
      stage: 'workstation-wikilink',
      model: 'wikilink-curated',
      version: SCHEMA_VERSION,
      prompt_sha: sha256Hex(`${sourceNode.id}|${item.link.raw}`).slice(0, 12),
      run_id: runId,
    };

    const edgeRec: GraphEdgeRecord = {
      id: edgeId,
      type: item.link.schemaEdgeType,
      from: sourceNode.id,
      to: targetId,
      status: 'editorial',
      evidence: [],
      warrant: `[${mapping.displayLabel}] Curated WikiLink from "${sourceNode.label}" to "${item.link.targetTitle}".`.slice(
        0,
        500,
      ),
      scope_note: mapping.requiresScopeNote
        ? `Curated comparative WikiLink parallel (${sourceNode.label} ↔ ${item.link.targetTitle}). Structural parallel does not assert unverified primary-source identity.`
        : null,
      contest_note: null,
      confidence: 0.82,
      extractor,
      schema: SCHEMA_VERSION,
      created_at: now,
      supersedes: null,
      source_id: null,
    };

    existingEdgeKeySet.add(dedupeKey);
    existingEdgeIdSet.add(edgeId);
    createdEdges.push(edgeRec);
  }

  const updatedSourceData: Record<string, unknown> = {
    ...sourceNode.data,
    notes_markdown: cleanMarkdown,
  };
  const updatedSourceNode: GraphNodeRecord = {
    ...sourceNode,
    data: updatedSourceData,
  };

  const candidateAllNodes = existingNodes
    .map((n) => (n.id === sourceNode.id ? updatedSourceNode : n))
    .concat(createdNodes);
  const candidateAllEdges = [...existingEdges, ...createdEdges];

  const audit = runWriteInvariants({
    nodes: candidateAllNodes,
    edges: candidateAllEdges,
    sourceIds,
  });
  if (!audit.passed) {
    const summary = audit.violations.map((v) => `${v.code}: ${v.message}`).join('; ');
    throw new Error(`Stage-5 write invariant blocked WikiLink sync: ${summary}`);
  }

  withTransaction(() => {
    db.prepare(`UPDATE nodes SET data_json = ? WHERE id = ?`).run(
      JSON.stringify(updatedSourceData),
      sourceNode.id,
    );

    for (const n of createdNodes) {
      db.prepare(
        `INSERT OR IGNORE INTO nodes
         (id, type, label, canonical_key, data_json, provisional, retired, schema_version, created_at, superseded_by)
         VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, NULL)`,
      ).run(
        n.id,
        n.type,
        n.label,
        n.canonical_key,
        JSON.stringify(n.data),
        n.schema,
        n.created_at,
      );
    }

    for (const e of createdEdges) {
      db.prepare(
        `INSERT OR IGNORE INTO edges
         (id, type, from_id, to_id, status, evidence_json, warrant, scope_note, contest_note, confidence, extractor_json, schema_version, created_at, supersedes, retired, source_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)`,
      ).run(
        e.id,
        e.type,
        e.from,
        e.to,
        e.status,
        JSON.stringify(e.evidence),
        e.warrant,
        e.scope_note,
        e.contest_note,
        e.confidence,
        JSON.stringify(e.extractor),
        e.schema,
        e.created_at,
        e.supersedes,
      );
    }

    db.prepare(
      `INSERT INTO audit_events (id, event_type, target_id, details_json, created_at)
       VALUES (?, 'workstation_wikilinks_synced', ?, ?, ?)`,
    ).run(
      `evt:${crypto.randomUUID().slice(0, 12)}`,
      sourceNode.id,
      JSON.stringify({
        created_node_ids: createdNodes.map((n) => n.id),
        created_edge_ids: createdEdges.map((e) => e.id),
        already_synced_count: diff.alreadySyncedCount,
      }),
      now,
    );
  });

  return {
    sourceNodeId: sourceNode.id,
    createdNodes,
    createdEdges,
    alreadySyncedCount: diff.alreadySyncedCount,
    totalParsedLinks: diff.parsedLinks.length,
  };
}

export interface CreateWorkstationNodeInput {
  title: string;
  nodeType?: string;
  gloss?: string;
  content?: string;
  eraYear?: number | null;
}

export interface CreateWorkstationNodeResult {
  node: GraphNodeRecord;
  created: boolean;
}

const WORKSTATION_CREATABLE_TYPES: ReadonlySet<NodeType> = new Set<NodeType>([
  'concept',
  'thinker',
  'position',
  'term',
  'argument',
  'aporia',
  'tradition',
  'text',
]);

/**
 * Creates a curated Schema 2.0.0 node from the Command Palette (`Ctrl/Cmd + K`),
 * enforcing Stage-5 write invariants and idempotency.
 */
export function createWorkstationNode(
  input: CreateWorkstationNodeInput,
): CreateWorkstationNodeResult {
  ensureInitialized();
  const db = getDb();
  const now = new Date().toISOString();

  const cleanTitle = (input.title ?? '').normalize('NFC').trim().slice(0, 200);
  if (!cleanTitle) {
    throw new Error('Node title is required.');
  }

  const resolvedType: NodeType =
    input.nodeType &&
    isValidNodeType(input.nodeType) &&
    WORKSTATION_CREATABLE_TYPES.has(input.nodeType)
      ? input.nodeType
      : 'concept';

  const existingNodes = listNodes(false);
  const existingEdges = listEdges(false);
  const existingNodeMap = new Map(existingNodes.map((n) => [n.id, n]));
  const sourceIds = new Set(listSources().map((s) => s.id));

  const canonicalKey = slugifyKey(cleanTitle);
  const id = computeNodeId(resolvedType, canonicalKey);
  const existing = existingNodeMap.get(id);
  if (existing) {
    return { node: existing, created: false };
  }

  const cleanGloss = (input.gloss ?? '').normalize('NFC').trim().slice(0, 1500);
  const cleanContent = (input.content ?? '').normalize('NFC').trim().slice(0, 100000);
  const resolvedEraYear =
    typeof input.eraYear === 'number' &&
    Number.isFinite(input.eraYear) &&
    input.eraYear >= -4000 &&
    input.eraYear <= 2200
      ? Math.round(input.eraYear)
      : null;

  const nodeRec: GraphNodeRecord = {
    id,
    type: resolvedType,
    label: cleanTitle,
    canonical_key: canonicalKey,
    data: defaultDataForNode(resolvedType, cleanTitle, {
      ...(cleanGloss ? { gloss: cleanGloss } : {}),
      ...(cleanContent ? { notes_markdown: cleanContent } : {}),
      ...(resolvedEraYear !== null ? { era_year: resolvedEraYear } : {}),
      provenance: 'workstation-curated',
    }),
    provisional: false,
    retired: false,
    schema: SCHEMA_VERSION,
    created_at: now,
    superseded_by: null,
  };

  const audit = runWriteInvariants({
    nodes: [...existingNodes, nodeRec],
    edges: existingEdges,
    sourceIds,
  });
  if (!audit.passed) {
    const summary = audit.violations.map((v) => `${v.code}: ${v.message}`).join('; ');
    throw new Error(`Stage-5 write invariant blocked node creation: ${summary}`);
  }

  withTransaction(() => {
    db.prepare(
      `INSERT OR IGNORE INTO nodes
       (id, type, label, canonical_key, data_json, provisional, retired, schema_version, created_at, superseded_by)
       VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, NULL)`,
    ).run(
      nodeRec.id,
      nodeRec.type,
      nodeRec.label,
      nodeRec.canonical_key,
      JSON.stringify(nodeRec.data),
      nodeRec.schema,
      nodeRec.created_at,
    );

    db.prepare(
      `INSERT INTO audit_events (id, event_type, target_id, details_json, created_at)
       VALUES (?, 'workstation_node_created', ?, ?, ?)`,
    ).run(
      `evt:${crypto.randomUUID().slice(0, 12)}`,
      nodeRec.id,
      JSON.stringify({ label: nodeRec.label, type: nodeRec.type }),
      now,
    );
  });

  return { node: nodeRec, created: true };
}

export interface UpdateNodeNotesResult {
  nodeId: string;
  savedAt: string;
}

/**
 * Persists Markdown / LaTeX scholarly notes onto an existing node without syncing WikiLinks
 * or altering immutable vault files (`data/vault/`).
 */
export function updateNodeNotes(input: {
  nodeId: string;
  markdown: string;
}): UpdateNodeNotesResult {
  ensureInitialized();
  const db = getDb();
  const now = new Date().toISOString();

  if (typeof input.nodeId !== 'string' || !input.nodeId.trim()) {
    throw new Error('nodeId is required.');
  }
  if (typeof input.markdown !== 'string') {
    throw new Error('markdown must be a string.');
  }
  const cleanMarkdown = input.markdown.normalize('NFC').slice(0, 100000);

  const existingNodes = listNodes(false);
  const existingEdges = listEdges(false);
  const sourceIds = new Set(listSources().map((s) => s.id));
  const target = existingNodes.find((n) => n.id === input.nodeId);
  if (!target) {
    throw new Error(`Node "${input.nodeId}" not found.`);
  }

  const updatedData: Record<string, unknown> = {
    ...target.data,
    notes_markdown: cleanMarkdown,
  };
  const updatedNode: GraphNodeRecord = { ...target, data: updatedData };

  const audit = runWriteInvariants({
    nodes: existingNodes.map((n) => (n.id === target.id ? updatedNode : n)),
    edges: existingEdges,
    sourceIds,
  });
  if (!audit.passed) {
    const summary = audit.violations.map((v) => `${v.code}: ${v.message}`).join('; ');
    throw new Error(`Stage-5 write invariant blocked notes update: ${summary}`);
  }

  withTransaction(() => {
    db.prepare(`UPDATE nodes SET data_json = ? WHERE id = ?`).run(
      JSON.stringify(updatedData),
      target.id,
    );
  });

  return { nodeId: target.id, savedAt: now };
}

