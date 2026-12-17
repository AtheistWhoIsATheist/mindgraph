import test from 'node:test';
import assert from 'node:assert/strict';
import { computeFixedSeedLayout, computeGraphAnalytics, findShortestPath } from './graph';
import {
  SCHEMA_VERSION,
  defaultDataForNode,
  type ExtractorMeta,
  type GraphEdgeRecord,
  type GraphNodeRecord,
} from '../schema';

const TEST_EXTRACTOR: ExtractorMeta = {
  model: 'test-model',
  version: '2.0.0',
  prompt_sha: 'abc12345',
  run_id: 'run:test',
};

function makeNode(
  id: string,
  type: GraphNodeRecord['type'],
  label: string,
  provisional = false,
  extraData: Record<string, unknown> = {},
): GraphNodeRecord {
  return {
    id,
    type,
    label,
    canonical_key: id,
    data: { ...defaultDataForNode(type, label), ...extraData },
    provisional,
    retired: false,
    schema: SCHEMA_VERSION,
    created_at: '2026-11-27T00:00:00Z',
    superseded_by: null,
  };
}

function makeEdge(
  id: string,
  from: string,
  to: string,
  overrides: Partial<GraphEdgeRecord> = {},
): GraphEdgeRecord {
  return {
    id,
    type: 'DEVELOPS',
    from,
    to,
    status: 'textual',
    evidence: [{ source_id: 'src:1', start: 0, end: 20, quote_id: 'qte:1', verified: true }],
    warrant: null,
    scope_note: null,
    contest_note: null,
    confidence: 0.9,
    extractor: TEST_EXTRACTOR,
    schema: SCHEMA_VERSION,
    created_at: '2026-11-27T00:00:00Z',
    supersedes: null,
    ...overrides,
  };
}

test('computeGraphAnalytics detects communities, brokers, structural holes, excludes provisional and decision nodes, and runs Max-Disparity checks', () => {
  const nodes: GraphNodeRecord[] = [
    makeNode('cpt:sunyata', 'concept', 'Sunyata', false, { tradition_ids: ['trd:kyoto-school'] }),
    makeNode('thn:nishitani', 'thinker', 'Nishitani Keiji', false, { tradition_ids: ['trd:kyoto-school'] }),
    makeNode('trm:ku', 'term', 'Kū (空)', false, { tradition_ids: ['trd:kyoto-school'] }),
    makeNode('cpt:nothingness', 'concept', 'Das Nichts', false, { tradition_ids: ['trd:phenomenology'] }),
    makeNode('thn:heidegger', 'thinker', 'Martin Heidegger', false, { tradition_ids: ['trd:phenomenology'] }),
    makeNode('trm:angst', 'term', 'Angst', false, { tradition_ids: ['trd:phenomenology'] }),
    makeNode('apo:groundlessness', 'aporia', 'Groundlessness'),
    makeNode('cpt:provisional-dup', 'concept', 'Provisional Duplicate', true),
    makeNode('dec:curator-log', 'decision', 'Curator Decision Record'),
  ];

  const edges: GraphEdgeRecord[] = [
    makeEdge('e:1', 'thn:nishitani', 'cpt:sunyata'),
    makeEdge('e:2', 'cpt:sunyata', 'trm:ku'),
    makeEdge('e:3', 'thn:nishitani', 'trm:ku'),
    makeEdge('e:4', 'thn:heidegger', 'cpt:nothingness'),
    makeEdge('e:5', 'cpt:nothingness', 'trm:angst'),
    makeEdge('e:6', 'thn:heidegger', 'trm:angst'),
    makeEdge('e:7', 'cpt:sunyata', 'apo:groundlessness'),
    makeEdge('e:8', 'apo:groundlessness', 'cpt:nothingness'),
    makeEdge('e:9', 'cpt:sunyata', 'cpt:provisional-dup'),
    makeEdge('e:res', 'cpt:sunyata', 'cpt:nothingness', {
      type: 'RESONATES_WITH',
      status: 'editorial',
      evidence: [],
      warrant: 'Comparative framing between Kyoto School and Phenomenology.',
      scope_note: 'Requires proof of shared phenomenological method beyond surface negation.',
    }),
  ];

  const result = computeGraphAnalytics(nodes, edges, 1.0);
  assert.equal(result.provisionalExcludedCount, 1);
  assert.equal(result.degrees['cpt:provisional-dup'], undefined);
  assert.equal(result.degrees['dec:curator-log'], undefined, 'Decision nodes must be excluded from conceptual analytics');
  assert.ok(result.communities.length >= 2);
  for (const c of result.communities) {
    assert.ok(!/^Cluster\s+\d+$/i.test(c.name));
  }
  assert.ok(result.brokers.length > 0);
  assert.match(result.structuralHoleDisclaimer, /Absence of an edge is not evidence/);
  assert.match(result.coverageBias.caption, /leans on these three concepts/);

  // Max-Disparity Invariance stress test must inspect the cross-tradition RESONATES_WITH edge
  assert.equal(result.maxDisparityChecks.length, 1);
  assert.equal(result.maxDisparityChecks[0].edgeId, 'e:res');
  assert.equal(result.maxDisparityChecks[0].hasScopeNote, true);
  assert.ok(
    ['structural_resonance', 'false_cognate_risk', 'incommensurable_preserved'].includes(
      result.maxDisparityChecks[0].verdict,
    ),
  );

  const path = findShortestPath('thn:nishitani', 'thn:heidegger', edges);
  assert.ok(path);
});

test('computeGraphAnalytics emits lowModularityWarning when modularity Q < 0.3', () => {
  // Single complete K4 clique has modularity Q = 0 (< 0.3)
  const nodes: GraphNodeRecord[] = [
    makeNode('cpt:1', 'concept', 'Concept One'),
    makeNode('cpt:2', 'concept', 'Concept Two'),
    makeNode('cpt:3', 'concept', 'Concept Three'),
    makeNode('cpt:4', 'concept', 'Concept Four'),
  ];
  const edges: GraphEdgeRecord[] = [
    makeEdge('e:12', 'cpt:1', 'cpt:2'),
    makeEdge('e:13', 'cpt:1', 'cpt:3'),
    makeEdge('e:14', 'cpt:1', 'cpt:4'),
    makeEdge('e:23', 'cpt:2', 'cpt:3'),
    makeEdge('e:24', 'cpt:2', 'cpt:4'),
    makeEdge('e:34', 'cpt:3', 'cpt:4'),
  ];
  const result = computeGraphAnalytics(nodes, edges, 1.0);
  assert.ok(result.modularity < 0.3, `Expected Q < 0.3 for K4, got ${result.modularity}`);
  assert.ok(result.lowModularityWarning, 'Expected lowModularityWarning when Q < 0.3');
});

test('computeFixedSeedLayout produces identical coordinates and spreads nodes across 2D interior without wall-clamping', () => {
  const ids = Array.from({ length: 24 }, (_, i) => `n:${String(i).padStart(2, '0')}`);
  const edges = [
    { from: 'n:00', to: 'n:01' },
    { from: 'n:01', to: 'n:02' },
    { from: 'n:02', to: 'n:03' },
    { from: 'n:03', to: 'n:00' },
    { from: 'n:04', to: 'n:05' },
    { from: 'n:05', to: 'n:06' },
    { from: 'n:06', to: 'n:07' },
    { from: 'n:02', to: 'n:04' },
    { from: 'n:08', to: 'n:09' },
    { from: 'n:09', to: 'n:10' },
    { from: 'n:10', to: 'n:04' },
    { from: 'n:11', to: 'n:12' },
    { from: 'n:12', to: 'n:00' },
  ];
  const pos1 = computeFixedSeedLayout(ids, edges, 1000, 640);
  const pos2 = computeFixedSeedLayout(ids, edges, 1000, 640);
  assert.deepEqual(pos1, pos2);

  const ys = Object.values(pos1).map((p) => p.y);
  const interiorY = ys.filter((y) => y > 120 && y < 520).length;
  assert.ok(
    interiorY >= 10,
    `Expected at least 10 of 24 nodes in interior Y band (120..520), got ${interiorY}`,
  );
  for (const p of Object.values(pos1)) {
    assert.ok(p.x >= 50 && p.x <= 950, `x=${p.x} out of interior viewport bounds`);
    assert.ok(p.y >= 40 && p.y <= 600, `y=${p.y} out of interior viewport bounds`);
  }
});

test('S08 analytical precision: HHI on star graph, Delta rho_AB on disconnected cliques, and damped PageRank sum = 1', () => {
  // 5-node star graph: hub deg = 4, 4 leaves deg = 1 each -> total deg = 8
  // Shares: [4/8, 1/8, 1/8, 1/8, 1/8] -> HHI = 0.25 + 4*(1/64) = 0.3125
  const starNodes: GraphNodeRecord[] = [
    makeNode('cpt:hub', 'concept', 'Hub'),
    makeNode('cpt:l1', 'concept', 'Leaf 1'),
    makeNode('cpt:l2', 'concept', 'Leaf 2'),
    makeNode('cpt:l3', 'concept', 'Leaf 3'),
    makeNode('cpt:l4', 'concept', 'Leaf 4'),
  ];
  const starEdges: GraphEdgeRecord[] = [
    makeEdge('e:s1', 'cpt:l1', 'cpt:hub'),
    makeEdge('e:s2', 'cpt:l2', 'cpt:hub'),
    makeEdge('e:s3', 'cpt:l3', 'cpt:hub'),
    makeEdge('e:s4', 'cpt:l4', 'cpt:hub'),
  ];
  const starRes = computeGraphAnalytics(starNodes, starEdges, 1.0);
  assert.ok(
    Math.abs(starRes.coverageBias.hhi - 0.3125) < 1e-4,
    `Expected exact star HHI 0.3125, got ${starRes.coverageBias.hhi}`,
  );
  assert.equal(starRes.betweenness['cpt:hub'], 1);
  const prSum = Object.values(starRes.pageRank).reduce((acc, v) => acc + v, 0);
  assert.ok(Math.abs(prSum - 1) < 1e-4, `Expected PageRank sum ~ 1.0, got ${prSum}`);
  assert.ok(
    starRes.pageRank['cpt:hub'] > starRes.pageRank['cpt:l1'],
    'Sink hub pointed to by all leaves must have strictly highest PageRank',
  );

  // Two disconnected K3 triangles: internal density = 1.0 each, inter-density = 0 -> densityDeficit = 1.0
  const cliqueNodes: GraphNodeRecord[] = [
    makeNode('cpt:a1', 'concept', 'A1'),
    makeNode('cpt:a2', 'concept', 'A2'),
    makeNode('cpt:a3', 'concept', 'A3'),
    makeNode('cpt:b1', 'concept', 'B1'),
    makeNode('cpt:b2', 'concept', 'B2'),
    makeNode('cpt:b3', 'concept', 'B3'),
  ];
  const cliqueEdges: GraphEdgeRecord[] = [
    makeEdge('e:a12', 'cpt:a1', 'cpt:a2'),
    makeEdge('e:a23', 'cpt:a2', 'cpt:a3'),
    makeEdge('e:a31', 'cpt:a3', 'cpt:a1'),
    makeEdge('e:b12', 'cpt:b1', 'cpt:b2'),
    makeEdge('e:b23', 'cpt:b2', 'cpt:b3'),
    makeEdge('e:b31', 'cpt:b3', 'cpt:b1'),
  ];
  const cliqueRes = computeGraphAnalytics(cliqueNodes, cliqueEdges, 1.0);
  assert.ok(cliqueRes.structuralHoles.length >= 1);
  assert.equal(cliqueRes.structuralHoles[0].densityDeficit, 1);
});
