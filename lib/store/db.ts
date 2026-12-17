import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { APP_CONFIG } from '../config';
import type {
  DiscourseEdgeRecord,
  EdgeStatus,
  EdgeType,
  GraphEdgeRecord,
  GraphNodeRecord,
  JobState,
  NodeType,
  SourceStatus,
} from '../schema';

export interface SourceRow {
  id: string;
  sha256: string;
  path: string;
  original_filename: string;
  title: string;
  thinker_hint: string;
  tradition_hint: string;
  bytes: number;
  media_type: string;
  language: string;
  status: SourceStatus;
  refusal_reason: string | null;
  deficiency: string | null;
  sampled: boolean;
  sampled_chars: number | null;
  total_chars: number | null;
  ingested_at: string;
  is_sample: boolean;
  aliases: Array<{ alias_path: string; original_filename: string; added_at: string }>;
}

export interface JobRow {
  id: string;
  source_id: string;
  state: JobState;
  stage: string;
  started_at: string;
  finished_at: string | null;
  report: Record<string, unknown> | null;
  error_reason: string | null;
}

export interface AliasRow {
  id: string;
  surface_form: string;
  canonical_node_id: string;
  canonical_label?: string;
  source_note: string;
  created_at: string;
}

export interface AdjudicationRow {
  id: string;
  candidate_a_id: string;
  candidate_b_id: string;
  candidate_a_label?: string;
  candidate_b_label?: string;
  similarity: number;
  status: 'pending' | 'merged' | 'declined';
  reason: string | null;
  decided_at: string | null;
}

export interface CompiledPageRow {
  id: string;
  source_id: string;
  version: number;
  authoritative: boolean;
  superseded_by: string | null;
  supersedes: string | null;
  summary_note: string;
  sampled: boolean;
  sampled_note: string | null;
  created_at: string;
}

export interface WritebackProposalRow {
  id: string;
  source_id: string | null;
  proposal_type: 'append_note' | 'aporia_memo' | 'cross_tradition_note' | 'glossary_entry';
  target_filename: string;
  proposed_markdown: string;
  rationale: string;
  status: 'pending' | 'approved' | 'rejected';
  decision_id: string | null;
  written_path: string | null;
  created_at: string;
  decided_at: string | null;
}

export interface RetrievalRunRow {
  id: string;
  query: string;
  mode: string;
  route_path: 'fast' | 'deep';
  route_reasons: string[];
  weights: Record<string, number>;
  historical_neutral: boolean;
  candidates_count: number;
  status: string;
  latency_ms: number;
  created_at: string;
}


const globalForDb = globalThis as unknown as {
  __nihiltheosDb?: DatabaseSync;
};

function runMigrations(db: DatabaseSync): void {
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspace_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sources (
      id TEXT PRIMARY KEY,
      sha256 TEXT NOT NULL UNIQUE,
      path TEXT NOT NULL,
      original_filename TEXT NOT NULL,
      title TEXT NOT NULL,
      thinker_hint TEXT NOT NULL DEFAULT '',
      tradition_hint TEXT NOT NULL DEFAULT '',
      bytes INTEGER NOT NULL,
      media_type TEXT NOT NULL,
      language TEXT NOT NULL DEFAULT 'en',
      status TEXT NOT NULL,
      refusal_reason TEXT,
      deficiency TEXT,
      sampled INTEGER NOT NULL DEFAULT 0,
      sampled_chars INTEGER,
      total_chars INTEGER,
      ingested_at TEXT NOT NULL,
      is_sample INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS source_aliases (
      id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL REFERENCES sources(id),
      alias_path TEXT NOT NULL,
      original_filename TEXT NOT NULL,
      added_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS segments (
      id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL REFERENCES sources(id),
      seg_index INTEGER NOT NULL,
      start_offset INTEGER NOT NULL,
      end_offset INTEGER NOT NULL,
      heading_path TEXT NOT NULL,
      text TEXT NOT NULL,
      seg_hash TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS nodes (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      label TEXT NOT NULL,
      canonical_key TEXT NOT NULL,
      data_json TEXT NOT NULL,
      provisional INTEGER NOT NULL DEFAULT 0,
      retired INTEGER NOT NULL DEFAULT 0,
      schema_version TEXT NOT NULL,
      created_at TEXT NOT NULL,
      superseded_by TEXT
    );

    CREATE TABLE IF NOT EXISTS aliases (
      id TEXT PRIMARY KEY,
      surface_form TEXT NOT NULL,
      canonical_node_id TEXT NOT NULL REFERENCES nodes(id),
      source_note TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS adjudications (
      id TEXT PRIMARY KEY,
      candidate_a_id TEXT NOT NULL REFERENCES nodes(id),
      candidate_b_id TEXT NOT NULL REFERENCES nodes(id),
      similarity REAL NOT NULL,
      status TEXT NOT NULL,
      reason TEXT,
      decided_at TEXT
    );

    -- Layer A: Typed, span-anchored philosophical assertions
    CREATE TABLE IF NOT EXISTS edges (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      from_id TEXT NOT NULL REFERENCES nodes(id),
      to_id TEXT NOT NULL REFERENCES nodes(id),
      status TEXT NOT NULL,
      evidence_json TEXT NOT NULL,
      warrant TEXT,
      scope_note TEXT,
      contest_note TEXT,
      confidence REAL NOT NULL,
      extractor_json TEXT NOT NULL,
      schema_version TEXT NOT NULL,
      created_at TEXT NOT NULL,
      supersedes TEXT,
      retired INTEGER NOT NULL DEFAULT 0,
      source_id TEXT
    );

    -- Layer B: Deterministic discourse co-occurrence (strictly separated from Layer A)
    CREATE TABLE IF NOT EXISTS discourse_edges (
      id TEXT PRIMARY KEY,
      term_a TEXT NOT NULL,
      term_b TEXT NOT NULL,
      weight INTEGER NOT NULL,
      window_size INTEGER NOT NULL,
      source_id TEXT NOT NULL REFERENCES sources(id)
    );

    CREATE TABLE IF NOT EXISTS extraction_cache (
      cache_key TEXT PRIMARY KEY,
      response_json TEXT NOT NULL,
      model TEXT NOT NULL,
      prompt_sha TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL REFERENCES sources(id),
      state TEXT NOT NULL,
      stage TEXT NOT NULL,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      report_json TEXT,
      error_reason TEXT
    );

    CREATE TABLE IF NOT EXISTS compiled_pages (
      id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL REFERENCES sources(id),
      version INTEGER NOT NULL,
      authoritative INTEGER NOT NULL DEFAULT 1,
      superseded_by TEXT,
      supersedes TEXT,
      summary_note TEXT NOT NULL,
      sampled INTEGER NOT NULL DEFAULT 0,
      sampled_note TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS schema_requests (
      id TEXT PRIMARY KEY,
      requested_type TEXT NOT NULL,
      kind TEXT NOT NULL,
      context_source_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_events (
      id TEXT PRIMARY KEY,
      event_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      details_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS quote_withheld (
      id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      segment_index INTEGER NOT NULL,
      start_offset INTEGER NOT NULL,
      end_offset INTEGER NOT NULL,
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_edges_from ON edges(from_id);
    CREATE INDEX IF NOT EXISTS idx_edges_to ON edges(to_id);
    CREATE INDEX IF NOT EXISTS idx_edges_type ON edges(type);
    CREATE INDEX IF NOT EXISTS idx_edges_status ON edges(status);
    CREATE INDEX IF NOT EXISTS idx_nodes_type ON nodes(type);
    CREATE INDEX IF NOT EXISTS idx_segments_source ON segments(source_id);
    CREATE INDEX IF NOT EXISTS idx_discourse_source ON discourse_edges(source_id);

    CREATE TABLE IF NOT EXISTS writeback_proposals (
      id TEXT PRIMARY KEY,
      source_id TEXT,
      proposal_type TEXT NOT NULL,
      target_filename TEXT NOT NULL,
      proposed_markdown TEXT NOT NULL,
      rationale TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      decision_id TEXT,
      written_path TEXT,
      created_at TEXT NOT NULL,
      decided_at TEXT
    );

    CREATE TABLE IF NOT EXISTS retrieval_runs (
      id TEXT PRIMARY KEY,
      query TEXT NOT NULL,
      mode TEXT NOT NULL,
      route_path TEXT NOT NULL,
      route_reasons_json TEXT NOT NULL,
      weights_json TEXT NOT NULL,
      historical_neutral INTEGER NOT NULL DEFAULT 0,
      candidates_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_writeback_status ON writeback_proposals(status);
    CREATE INDEX IF NOT EXISTS idx_retrieval_created ON retrieval_runs(created_at DESC);

    CREATE VIRTUAL TABLE IF NOT EXISTS sources_fts USING fts5(
      source_id UNINDEXED,
      heading_path,
      content,
      start_offset UNINDEXED,
      end_offset UNINDEXED
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS quotes_fts USING fts5(
      quote_id UNINDEXED,
      source_id UNINDEXED,
      quote_text
    );
  `);

  db.prepare(
    `INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)`,
  ).run(APP_CONFIG.SCHEMA_VERSION, new Date().toISOString());
}

const DB_PATH = path.join(process.cwd(), 'data', 'nihiltheos.sqlite');

export function getDb(): DatabaseSync {
  if (!globalForDb.__nihiltheosDb) {
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    const db = new DatabaseSync(DB_PATH);
    runMigrations(db);
    globalForDb.__nihiltheosDb = db;
  }
  return globalForDb.__nihiltheosDb;
}

export function getWorkspaceMeta(key: string): string | null {
  const db = getDb();
  const row = db.prepare(`SELECT value FROM workspace_meta WHERE key = ?`).get(key);
  return row ? String(row.value) : null;
}

export function listSources(): SourceRow[] {
  const db = getDb();
  const rows = db.prepare(`SELECT * FROM sources ORDER BY ingested_at DESC, id ASC`).all();
  const aliasRows = db.prepare(`SELECT * FROM source_aliases ORDER BY added_at ASC`).all();
  const aliasMap = new Map<
    string,
    Array<{ alias_path: string; original_filename: string; added_at: string }>
  >();

  for (const a of aliasRows) {
    const sid = String(a.source_id);
    const list = aliasMap.get(sid) ?? [];
    list.push({
      alias_path: String(a.alias_path),
      original_filename: String(a.original_filename),
      added_at: String(a.added_at),
    });
    aliasMap.set(sid, list);
  }

  return rows.map((r) => ({
    id: String(r.id),
    sha256: String(r.sha256),
    path: String(r.path),
    original_filename: String(r.original_filename),
    title: String(r.title),
    thinker_hint: String(r.thinker_hint ?? ''),
    tradition_hint: String(r.tradition_hint ?? ''),
    bytes: Number(r.bytes),
    media_type: String(r.media_type),
    language: String(r.language),
    status: String(r.status) as SourceStatus,
    refusal_reason: r.refusal_reason ? String(r.refusal_reason) : null,
    deficiency: r.deficiency ? String(r.deficiency) : null,
    sampled: Number(r.sampled) === 1,
    sampled_chars: r.sampled_chars != null ? Number(r.sampled_chars) : null,
    total_chars: r.total_chars != null ? Number(r.total_chars) : null,
    ingested_at: String(r.ingested_at),
    is_sample: Number(r.is_sample) === 1,
    aliases: aliasMap.get(String(r.id)) ?? [],
  }));
}

export function getSourceById(sourceId: string): SourceRow | null {
  return listSources().find((s) => s.id === sourceId) ?? null;
}

export function listNodes(includeRetired = false): GraphNodeRecord[] {
  const db = getDb();
  const rows = includeRetired
    ? db.prepare(`SELECT * FROM nodes ORDER BY type ASC, label ASC`).all()
    : db.prepare(`SELECT * FROM nodes WHERE retired = 0 ORDER BY type ASC, label ASC`).all();

  return rows.map((r) => ({
    id: String(r.id),
    type: String(r.type) as NodeType,
    label: String(r.label),
    canonical_key: String(r.canonical_key),
    data: JSON.parse(String(r.data_json)) as Record<string, unknown>,
    provisional: Number(r.provisional) === 1,
    retired: Number(r.retired) === 1,
    schema: String(r.schema_version),
    created_at: String(r.created_at),
    superseded_by: r.superseded_by ? String(r.superseded_by) : null,
  }));
}

export function listEdges(includeRetired = false): GraphEdgeRecord[] {
  const db = getDb();
  const rows = includeRetired
    ? db.prepare(`SELECT * FROM edges ORDER BY created_at DESC, id ASC`).all()
    : db.prepare(`SELECT * FROM edges WHERE retired = 0 ORDER BY created_at DESC, id ASC`).all();

  return rows.map((r) => ({
    id: String(r.id),
    type: String(r.type) as EdgeType,
    from: String(r.from_id),
    to: String(r.to_id),
    status: String(r.status) as EdgeStatus,
    evidence: JSON.parse(String(r.evidence_json)),
    warrant: r.warrant ? String(r.warrant) : null,
    scope_note: r.scope_note ? String(r.scope_note) : null,
    contest_note: r.contest_note ? String(r.contest_note) : null,
    confidence: Number(r.confidence),
    extractor: JSON.parse(String(r.extractor_json)),
    schema: String(r.schema_version),
    created_at: String(r.created_at),
    supersedes: r.supersedes ? String(r.supersedes) : null,
    retired: Number(r.retired) === 1,
    source_id: r.source_id ? String(r.source_id) : null,
  }));
}

export function listDiscourseEdges(): DiscourseEdgeRecord[] {
  const db = getDb();
  const rows = db
    .prepare(`SELECT * FROM discourse_edges ORDER BY weight DESC, term_a ASC`)
    .all();
  return rows.map((r) => ({
    id: String(r.id),
    term_a: String(r.term_a),
    term_b: String(r.term_b),
    weight: Number(r.weight),
    window_size: Number(r.window_size),
    source_id: String(r.source_id),
  }));
}

export function listJobs(): JobRow[] {
  const db = getDb();
  const rows = db.prepare(`SELECT * FROM jobs ORDER BY started_at DESC, id ASC`).all();
  return rows.map((r) => ({
    id: String(r.id),
    source_id: String(r.source_id),
    state: String(r.state) as JobState,
    stage: String(r.stage),
    started_at: String(r.started_at),
    finished_at: r.finished_at ? String(r.finished_at) : null,
    report: r.report_json ? (JSON.parse(String(r.report_json)) as Record<string, unknown>) : null,
    error_reason: r.error_reason ? String(r.error_reason) : null,
  }));
}

export function listCompiledPages(): CompiledPageRow[] {
  const db = getDb();
  const rows = db
    .prepare(`SELECT * FROM compiled_pages ORDER BY source_id ASC, version DESC`)
    .all();
  return rows.map((r) => ({
    id: String(r.id),
    source_id: String(r.source_id),
    version: Number(r.version),
    authoritative: Number(r.authoritative) === 1,
    superseded_by: r.superseded_by ? String(r.superseded_by) : null,
    supersedes: r.supersedes ? String(r.supersedes) : null,
    summary_note: String(r.summary_note),
    sampled: Number(r.sampled) === 1,
    sampled_note: r.sampled_note ? String(r.sampled_note) : null,
    created_at: String(r.created_at),
  }));
}

export function listAliases(): AliasRow[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT a.*, n.label as canonical_label
       FROM aliases a
       LEFT JOIN nodes n ON n.id = a.canonical_node_id
       ORDER BY a.surface_form ASC`,
    )
    .all();
  return rows.map((r) => ({
    id: String(r.id),
    surface_form: String(r.surface_form),
    canonical_node_id: String(r.canonical_node_id),
    canonical_label: r.canonical_label ? String(r.canonical_label) : undefined,
    source_note: String(r.source_note),
    created_at: String(r.created_at),
  }));
}

export function listAdjudications(): AdjudicationRow[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT adj.*, na.label as label_a, nb.label as label_b
       FROM adjudications adj
       LEFT JOIN nodes na ON na.id = adj.candidate_a_id
       LEFT JOIN nodes nb ON nb.id = adj.candidate_b_id
       ORDER BY CASE WHEN adj.status = 'pending' THEN 0 ELSE 1 END, adj.similarity DESC`,
    )
    .all();
  return rows.map((r) => ({
    id: String(r.id),
    candidate_a_id: String(r.candidate_a_id),
    candidate_b_id: String(r.candidate_b_id),
    candidate_a_label: r.label_a ? String(r.label_a) : String(r.candidate_a_id),
    candidate_b_label: r.label_b ? String(r.label_b) : String(r.candidate_b_id),
    similarity: Number(r.similarity),
    status: String(r.status) as AdjudicationRow['status'],
    reason: r.reason ? String(r.reason) : null,
    decided_at: r.decided_at ? String(r.decided_at) : null,
  }));
}

export function listWithheldQuotes(): Array<{
  id: string;
  source_id: string;
  segment_index: number;
  start_offset: number;
  end_offset: number;
  reason: string;
  created_at: string;
}> {
  const db = getDb();
  return db
    .prepare(`SELECT * FROM quote_withheld ORDER BY created_at DESC`)
    .all()
    .map((r) => ({
      id: String(r.id),
      source_id: String(r.source_id),
      segment_index: Number(r.segment_index),
      start_offset: Number(r.start_offset),
      end_offset: Number(r.end_offset),
      reason: String(r.reason),
      created_at: String(r.created_at),
    }));
}

export function listSchemaRequests(): Array<{
  id: string;
  requested_type: string;
  kind: string;
  context_source_id: string | null;
  created_at: string;
}> {
  const db = getDb();
  return db
    .prepare(`SELECT * FROM schema_requests ORDER BY created_at DESC`)
    .all()
    .map((r) => ({
      id: String(r.id),
      requested_type: String(r.requested_type),
      kind: String(r.kind),
      context_source_id: r.context_source_id ? String(r.context_source_id) : null,
      created_at: String(r.created_at),
    }));
}

export function listAuditEvents(limit = 50): Array<{
  id: string;
  event_type: string;
  target_id: string;
  details: Record<string, unknown>;
  created_at: string;
}> {
  const db = getDb();
  return db
    .prepare(`SELECT * FROM audit_events ORDER BY created_at DESC LIMIT ?`)
    .all(limit)
    .map((r) => ({
      id: String(r.id),
      event_type: String(r.event_type),
      target_id: String(r.target_id),
      details: JSON.parse(String(r.details_json)) as Record<string, unknown>,
      created_at: String(r.created_at),
    }));
}

export function listWritebackProposals(): WritebackProposalRow[] {
  const db = getDb();
  return db
    .prepare(
      `SELECT * FROM writeback_proposals
       ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END, created_at DESC`,
    )
    .all()
    .map((r) => ({
      id: String(r.id),
      source_id: r.source_id ? String(r.source_id) : null,
      proposal_type: String(r.proposal_type) as WritebackProposalRow['proposal_type'],
      target_filename: String(r.target_filename),
      proposed_markdown: String(r.proposed_markdown),
      rationale: String(r.rationale),
      status: String(r.status) as WritebackProposalRow['status'],
      decision_id: r.decision_id ? String(r.decision_id) : null,
      written_path: r.written_path ? String(r.written_path) : null,
      created_at: String(r.created_at),
      decided_at: r.decided_at ? String(r.decided_at) : null,
    }));
}

export function listRetrievalRuns(limit = 20): RetrievalRunRow[] {
  const db = getDb();
  return db
    .prepare(`SELECT * FROM retrieval_runs ORDER BY created_at DESC LIMIT ?`)
    .all(limit)
    .map((r) => ({
      id: String(r.id),
      query: String(r.query),
      mode: String(r.mode),
      route_path: (String(r.route_path) === 'deep' ? 'deep' : 'fast') as 'fast' | 'deep',
      route_reasons: JSON.parse(String(r.route_reasons_json)) as string[],
      weights: JSON.parse(String(r.weights_json)) as Record<string, number>,
      historical_neutral: Number(r.historical_neutral) === 1,
      candidates_count: Number(r.candidates_count),
      status: String(r.status),
      latency_ms: Number(r.latency_ms),
      created_at: String(r.created_at),
    }));
}

export function recordRetrievalRun(input: {
  id: string;
  query: string;
  mode: string;
  route_path: 'fast' | 'deep';
  route_reasons: string[];
  weights: Record<string, number>;
  historical_neutral: boolean;
  candidates_count: number;
  status: string;
  latency_ms: number;
}): void {
  const db = getDb();
  db.prepare(
    `INSERT OR REPLACE INTO retrieval_runs
     (id, query, mode, route_path, route_reasons_json, weights_json, historical_neutral, candidates_count, status, latency_ms, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.id,
    input.query,
    input.mode,
    input.route_path,
    JSON.stringify(input.route_reasons),
    JSON.stringify(input.weights),
    input.historical_neutral ? 1 : 0,
    input.candidates_count,
    input.status,
    input.latency_ms,
    new Date().toISOString(),
  );
}

