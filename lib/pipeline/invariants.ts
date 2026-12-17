import {
  EDGE_TYPE_SPECS,
  FORBIDDEN_METADATA_RELATION_KEYS,
  isValidEdgeStatus,
  isValidEdgeType,
  isValidNodeType,
  type GraphEdgeRecord,
  type GraphNodeRecord,
} from '../schema';

export interface InvariantViolation {
  code:
    | 'DANGLING_ENDPOINT'
    | 'INVALID_EDGE_TYPE'
    | 'INVALID_NODE_TYPE'
    | 'UNVERIFIED_TEXTUAL_EDGE'
    | 'MISSING_EVIDENCE'
    | 'INFLUENCED_BY_CYCLE'
    | 'DUPLICATE_ID'
    | 'ORPHAN_QUOTE'
    | 'MISSING_SCOPE_NOTE'
    | 'COMPARATIVE_STATUS_VIOLATION'
    | 'MISSING_WARRANT'
    | 'CONTRADICTS_SINGLE_SIDE'
    | 'PARADOX_MALFORMED'
    | 'DISTINCTION_MALFORMED'
    | 'METADATA_ESCAPE_HATCH'
    | 'COUNT_MISMATCH';
  message: string;
  entityId?: string;
}

export interface InvariantAuditInput {
  nodes: GraphNodeRecord[];
  edges: GraphEdgeRecord[];
  sourceIds: Set<string>;
  expectedNodeCount?: number;
  expectedEdgeCount?: number;
}

export interface InvariantAuditResult {
  passed: boolean;
  invariantCount: 10;
  violations: InvariantViolation[];
}

/**
 * Recursively inspects any nested object/array inside `data_json` for EC-35 forbidden
 * untyped relation keys (`related_to`, `connected_to`, `links_to`, `relations`, `edges`, etc.).
 */
export function findForbiddenMetadataKey(
  value: unknown,
  prefix = '',
  seen = new WeakSet<object>(),
): string | null {
  if (!value || typeof value !== 'object') return null;
  if (seen.has(value as object)) return null;
  seen.add(value as object);

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const found = findForbiddenMetadataKey(value[i], `${prefix}[${i}]`, seen);
      if (found) return found;
    }
    return null;
  }

  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const pathLabel = prefix ? `${prefix}.${key}` : key;
    if (FORBIDDEN_METADATA_RELATION_KEYS.has(key.toLowerCase())) {
      return pathLabel;
    }
    const nested = findForbiddenMetadataKey(child, pathLabel, seen);
    if (nested) return nested;
  }
  return null;
}

/**
 * Checks whether the INFLUENCED_BY subgraph contains any directed cycle (EC-12).
 */
export function detectInfluencedByCycle(edges: GraphEdgeRecord[]): string[] | null {
  const adj = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.type !== 'INFLUENCED_BY' || edge.retired) continue;
    const list = adj.get(edge.from) ?? [];
    list.push(edge.to);
    adj.set(edge.from, list);
  }

  const state = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=visited
  const stack: string[] = [];

  function dfs(node: string): string[] | null {
    state.set(node, 1);
    stack.push(node);

    for (const next of adj.get(node) ?? []) {
      const nextState = state.get(next) ?? 0;
      if (nextState === 1) {
        const cycleStart = stack.indexOf(next);
        return [...stack.slice(cycleStart), next];
      }
      if (nextState === 0) {
        const found = dfs(next);
        if (found) return found;
      }
    }

    stack.pop();
    state.set(node, 2);
    return null;
  }

  for (const node of adj.keys()) {
    if ((state.get(node) ?? 0) === 0) {
      const cycle = dfs(node);
      if (cycle) return cycle;
    }
  }
  return null;
}

/**
 * Runs all 10 Stage-5 Write Invariants (apex-v2 §3 Stage 5):
 * 1. Zero dangling edge endpoints
 * 2. Zero node or edge types outside closed schema 2.0.0 (and zero metadata escape hatches EC-35)
 * 3. Zero textual edges without >= 1 code-verified span (and zero edges with neither evidence nor warrant)
 * 4. Zero cycles in INFLUENCED_BY (DAG invariant)
 * 5. Zero duplicate node IDs or deterministic edge IDs
 * 6. Zero quote nodes without resolvable source + valid codepoint range
 * 7. Zero RESONATES_WITH edges with an empty scope_note (and editorial status floor)
 * 8. Zero paradox nodes with < 2 HAS_POLE edges or resolution_blocked !== true
 * 9. Zero distinction nodes with !== 2 CONTRASTS edges (when distinction nodes exist with active constraint)
 * 10. Per-source report counts reconcile identically with committed DB rows
 */
export function runWriteInvariants(input: InvariantAuditInput): InvariantAuditResult {
  const violations: InvariantViolation[] = [];
  const nodeIds = new Set<string>();
  const edgeIds = new Set<string>();
  const activeNodesById = new Map<string, GraphNodeRecord>();

  // Invariants 2, 5, 6 + EC-35 metadata escape hatch guard
  for (const node of input.nodes) {
    if (nodeIds.has(node.id)) {
      violations.push({
        code: 'DUPLICATE_ID',
        entityId: node.id,
        message: `Duplicate node ID ${node.id}`,
      });
    }
    nodeIds.add(node.id);
    if (!node.retired) activeNodesById.set(node.id, node);

    if (!isValidNodeType(node.type)) {
      violations.push({
        code: 'INVALID_NODE_TYPE',
        entityId: node.id,
        message: `Node ${node.id} has type "${node.type}" outside closed v2.0.0 enumeration`,
      });
    }

    // EC-35: recursively block untyped relations smuggled at any nesting depth in metadata_json
    const forbiddenPath = findForbiddenMetadataKey(node.data);
    if (forbiddenPath) {
      violations.push({
        code: 'METADATA_ESCAPE_HATCH',
        entityId: node.id,
        message: `Node ${node.id} contains forbidden untyped relation key "${forbiddenPath}" inside metadata`,
      });
    }

    if (node.type === 'quote') {
      const srcId = String(node.data?.source_id ?? '');
      const start = Number(node.data?.start ?? -1);
      const end = Number(node.data?.end ?? -1);
      if (!srcId || !input.sourceIds.has(srcId) || !Number.isInteger(start) || !Number.isInteger(end) || end <= start) {
        violations.push({
          code: 'ORPHAN_QUOTE',
          entityId: node.id,
          message: `Quote ${node.id} lacks resolvable source "${srcId}" or valid codepoint range [${start}, ${end})`,
        });
      }
    }
  }

  const hasPoleCounts = new Map<string, number>();
  const contrastsCounts = new Map<string, number>();

  // Invariants 1, 2, 3, 5, 7
  for (const edge of input.edges) {
    if (edgeIds.has(edge.id)) {
      violations.push({
        code: 'DUPLICATE_ID',
        entityId: edge.id,
        message: `Duplicate edge ID ${edge.id}`,
      });
    }
    edgeIds.add(edge.id);

    // 1. No dangling endpoints
    if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) {
      violations.push({
        code: 'DANGLING_ENDPOINT',
        entityId: edge.id,
        message: `Edge ${edge.id} references missing endpoint(s): ${edge.from} -> ${edge.to}`,
      });
    }

    // 2. Closed edge enumeration
    if (!isValidEdgeType(edge.type)) {
      violations.push({
        code: 'INVALID_EDGE_TYPE',
        entityId: edge.id,
        message: `Edge ${edge.id} has disallowed type "${edge.type}"`,
      });
      continue;
    }

    if (!isValidEdgeStatus(edge.status)) {
      violations.push({
        code: 'INVALID_EDGE_TYPE',
        entityId: edge.id,
        message: `Edge ${edge.id} has invalid status "${edge.status}"`,
      });
      continue;
    }

    if (!edge.retired) {
      if (edge.type === 'HAS_POLE') {
        hasPoleCounts.set(edge.from, (hasPoleCounts.get(edge.from) ?? 0) + 1);
      }
      if (edge.type === 'CONTRASTS') {
        contrastsCounts.set(edge.from, (contrastsCounts.get(edge.from) ?? 0) + 1);
      }
    }

    const spec = EDGE_TYPE_SPECS[edge.type];

    // Evidence existence check
    const verifiedSpans = (edge.evidence ?? []).filter(
      (ev) => ev.verified && input.sourceIds.has(ev.source_id) && ev.end > ev.start,
    );

    if ((edge.evidence ?? []).length === 0 && !edge.warrant) {
      violations.push({
        code: 'MISSING_EVIDENCE',
        entityId: edge.id,
        message: `Edge ${edge.id} (${edge.type}) carries neither evidence spans nor a warrant`,
      });
    }

    // 3. No textual edge without a verified span
    if (edge.status === 'textual' && verifiedSpans.length === 0) {
      violations.push({
        code: 'UNVERIFIED_TEXTUAL_EDGE',
        entityId: edge.id,
        message: `Textual edge ${edge.id} (${edge.type}) lacks a verified source span`,
      });
    }

    // Inferential / editorial warrant check
    if ((edge.status === 'inferential' || edge.status === 'editorial') && !edge.warrant?.trim()) {
      violations.push({
        code: 'MISSING_WARRANT',
        entityId: edge.id,
        message: `Edge ${edge.id} (${edge.type}, status=${edge.status}) requires a non-empty warrant`,
      });
    }

    // Comparative editorial-only guard
    if (spec.editorialOnly && edge.status !== 'editorial' && edge.status !== 'disputed') {
      violations.push({
        code: 'COMPARATIVE_STATUS_VIOLATION',
        entityId: edge.id,
        message: `Edge ${edge.id} (${edge.type}) must be editorial or disputed, never "${edge.status}"`,
      });
    }

    // 7. Reification guard: RESONATES_WITH requires scope_note
    if (spec.requiresScopeNote && !edge.scope_note?.trim()) {
      violations.push({
        code: 'MISSING_SCOPE_NOTE',
        entityId: edge.id,
        message: `Comparative edge ${edge.id} (RESONATES_WITH) rejected: missing mandatory scope_note`,
      });
    }

    // CONTRADICTS requires spans on both sides
    if (spec.requiresBothSideSpans && verifiedSpans.length < 2) {
      violations.push({
        code: 'CONTRADICTS_SINGLE_SIDE',
        entityId: edge.id,
        message: `CONTRADICTS edge ${edge.id} requires verified spans on both sides (found ${verifiedSpans.length})`,
      });
    }
  }

  // 4. Acyclic INFLUENCED_BY
  const cycle = detectInfluencedByCycle(input.edges);
  if (cycle) {
    violations.push({
      code: 'INFLUENCED_BY_CYCLE',
      message: `INFLUENCED_BY cycle detected: ${cycle.join(' -> ')}`,
    });
  }

  // 8. Paradox integrity: >= 2 HAS_POLE edges AND resolution_blocked === true
  for (const node of activeNodesById.values()) {
    if (node.type === 'paradox') {
      const poleCount = hasPoleCounts.get(node.id) ?? 0;
      const blocked = node.data?.resolution_blocked === true;
      if (!blocked || poleCount < 2) {
        violations.push({
          code: 'PARADOX_MALFORMED',
          entityId: node.id,
          message: `Paradox ${node.id} requires resolution_blocked=true (got ${String(node.data?.resolution_blocked)}) and >= 2 HAS_POLE edges (got ${poleCount})`,
        });
      }
    }
    // 9. Distinction integrity: exact cardinality 2 CONTRASTS edges
    if (node.type === 'distinction' && node.data?.constraint_active !== false) {
      const contrastCount = contrastsCounts.get(node.id) ?? 0;
      if (contrastCount !== 2) {
        violations.push({
          code: 'DISTINCTION_MALFORMED',
          entityId: node.id,
          message: `Distinction ${node.id} requires exactly 2 CONTRASTS edges (found ${contrastCount})`,
        });
      }
    }
  }

  // 10. Count reconciliation
  if (
    input.expectedNodeCount !== undefined &&
    input.nodes.length !== input.expectedNodeCount
  ) {
    violations.push({
      code: 'COUNT_MISMATCH',
      message: `Node count mismatch: expected ${input.expectedNodeCount}, found ${input.nodes.length}`,
    });
  }
  if (
    input.expectedEdgeCount !== undefined &&
    input.edges.length !== input.expectedEdgeCount
  ) {
    violations.push({
      code: 'COUNT_MISMATCH',
      message: `Edge count mismatch: expected ${input.expectedEdgeCount}, found ${input.edges.length}`,
    });
  }

  return {
    passed: violations.length === 0,
    invariantCount: 10,
    violations,
  };
}
