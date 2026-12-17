import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeEgoNeighborhood,
  computeWorkbenchMetrics,
  findDialecticalPaths,
  getNodeHeatScore,
  interpolateHeatColor,
  type GraphLayoutPreset,
} from './analytics-workbench';
import { computeWikiLinkGraphDiff, extractWikiLinks } from './wikilink-sync';
import { CosmicPhysicsEngine3D } from './physics-engine-3d';
import { CosmicPhysicsEngine } from './physics-engine';
import type { CanonicalCorpusModel, CanonicalEdge, CanonicalNode } from './model';
import { getDb, listEdges, listNodes } from '../store/db';
import {
  createWorkstationNode,
  ensureInitialized,
  forgeSynthesisNode,
  syncWikiLinksToGraph,
  updateNodeNotes,
} from '../store/write';

function makeNode(
  id: string,
  label: string,
  nodeType: CanonicalNode['nodeType'] = 'concept',
  metadata: Record<string, unknown> = {},
): CanonicalNode {
  return {
    id,
    slug: id,
    label,
    nodeType,
    parentId: null,
    childrenIds: [],
    communityId: 0,
    degree: 0,
    betweenness: 0,
    epistemicWeight: 1,
    provisional: false,
    isParadox: nodeType === 'paradox',
    isOrphan: false,
    sourcePath: null,
    sourceRange: null,
    gloss: `Gloss for ${label}`,
    aliases: [],
    quotes: [],
    metadata,
  };
}

function makeEdge(id: string, source: string, target: string): CanonicalEdge {
  return {
    id,
    source,
    target,
    kind: 'explicit_citation',
    relationLabel: 'DEVELOPS',
    origin: 'explicit',
    status: 'textual',
    weight: 1,
    confidence: 0.9,
    rationale: 'Test edge',
  };
}

function makeModel(nodes: CanonicalNode[], edges: CanonicalEdge[]): CanonicalCorpusModel {
  const deg = new Map<string, number>();
  for (const n of nodes) deg.set(n.id, 0);
  for (const e of edges) {
    deg.set(e.source, (deg.get(e.source) ?? 0) + 1);
    deg.set(e.target, (deg.get(e.target) ?? 0) + 1);
  }
  const finalizedNodes = nodes.map((n) => ({
    ...n,
    degree: deg.get(n.id) ?? 0,
    isOrphan: (deg.get(n.id) ?? 0) === 0,
  }));
  const byId = new Map(finalizedNodes.map((n) => [n.id, n]));
  const edgeById = new Map(edges.map((e) => [e.id, e]));
  const childrenById = new Map<string, string[]>();
  const parentById = new Map<string, string | null>();
  const adjacency = new Map<string, string[]>();
  for (const n of finalizedNodes) {
    childrenById.set(n.id, []);
    parentById.set(n.id, null);
    adjacency.set(n.id, []);
  }
  for (const e of edges) {
    adjacency.get(e.source)?.push(e.target);
    adjacency.get(e.target)?.push(e.source);
  }
  const orphanIds = finalizedNodes.filter((n) => n.isOrphan).map((n) => n.id);
  return {
    mode: 'knowledge_graph',
    nodes: finalizedNodes,
    edges,
    byId,
    edgeById,
    childrenById,
    parentById,
    adjacency,
    orphanIds,
    rootId: finalizedNodes[0]?.id ?? null,
    stats: {
      totalNodes: finalizedNodes.length,
      totalEdges: edges.length,
      explicitEdgeCount: edges.length,
      latentEdgeCount: 0,
      orphanCount: orphanIds.length,
    },
  };
}

test('computeWorkbenchMetrics handles empty graphs, bridge brokers, and degree-0 orphans with zero NaN', () => {
  const empty = computeWorkbenchMetrics([], []);
  assert.equal(empty.size, 0);

  // Two triangles joined by a single bridge node `bridge` + an isolated orphan `orphan`
  const nodes = [
    makeNode('a1', 'Nietzsche', 'thinker', { era_year: 1882 }),
    makeNode('a2', 'Death of God', 'concept'),
    makeNode('bridge', 'Abyssal Groundlessness', 'concept'),
    makeNode('b1', 'Nishitani', 'thinker', { era_year: 1961 }),
    makeNode('b2', 'Sunyata', 'concept'),
    makeNode('orphan', 'Silent Remainder', 'aporia'),
  ];
  const edges = [
    makeEdge('e1', 'a1', 'a2'),
    makeEdge('e2', 'a1', 'bridge'),
    makeEdge('e3', 'a2', 'bridge'),
    makeEdge('e4', 'bridge', 'b1'),
    makeEdge('e5', 'bridge', 'b2'),
    makeEdge('e6', 'b1', 'b2'),
  ];

  const metrics = computeWorkbenchMetrics(nodes, edges);
  assert.equal(metrics.size, nodes.length);

  const bridgeStats = metrics.get('bridge')!;
  const orphanStats = metrics.get('orphan')!;

  assert.equal(bridgeStats.betweennessCentrality, 1);
  assert.equal(bridgeStats.degree, 4);
  assert.equal(orphanStats.degree, 0);
  assert.equal(orphanStats.betweennessCentrality, 0);
  assert.ok(Number.isFinite(orphanStats.rawPageRank) && orphanStats.rawPageRank > 0);

  for (const [, m] of metrics) {
    assert.ok(Number.isFinite(m.pageRank) && m.pageRank >= 0 && m.pageRank <= 1);
    assert.ok(
      Number.isFinite(m.betweennessCentrality) &&
        m.betweennessCentrality >= 0 &&
        m.betweennessCentrality <= 1,
    );
    assert.ok(
      Number.isFinite(m.degreeCentrality) &&
        m.degreeCentrality >= 0 &&
        m.degreeCentrality <= 1,
    );
  }

  assert.equal(interpolateHeatColor(0).toUpperCase(), '#60A5FA');
  assert.equal(interpolateHeatColor(1).toUpperCase(), '#F5B041');
  assert.equal(getNodeHeatScore(metrics, 'bridge', 'betweenness'), 1);
});

test('findDialecticalPaths finds shortest path and bounded parallel chains up to depth 5', () => {
  const nodes = [
    makeNode('s', 'Source'),
    makeNode('m1', 'Mid A'),
    makeNode('m2', 'Mid B'),
    makeNode('m3', 'Mid C'),
    makeNode('t', 'Target'),
    makeNode('iso', 'Isolated'),
  ];
  const edges = [
    // Shortest 2-hop path: s -> m1 -> t
    makeEdge('e_sm1', 's', 'm1'),
    makeEdge('e_m1t', 'm1', 't'),
    // Parallel 3-hop chain: s -> m2 -> m3 -> t
    makeEdge('e_sm2', 's', 'm2'),
    makeEdge('e_m2m3', 'm2', 'm3'),
    makeEdge('e_m3t', 'm3', 't'),
  ];

  const res = findDialecticalPaths('s', 't', nodes, edges, 5, 12);
  assert.equal(res.reachable, true);
  assert.deepEqual(res.shortestPath, ['s', 'm1', 't']);
  assert.deepEqual(Array.from(res.shortestEdgeIds).sort(), ['e_m1t', 'e_sm1']);
  assert.equal(res.parallelPathCount, 1);
  assert.ok(res.allChainEdgeIds.has('e_m2m3'));

  const unreachable = findDialecticalPaths('s', 'iso', nodes, edges, 5, 12);
  assert.equal(unreachable.reachable, false);
  assert.equal(unreachable.shortestEdgeIds.size, 0);
});

test('computeEgoNeighborhood accurately isolates 1-hop, 2-hop, and 3-hop neighborhoods', () => {
  const edges = [
    makeEdge('e1', 'n0', 'n1'),
    makeEdge('e2', 'n1', 'n2'),
    makeEdge('e3', 'n2', 'n3'),
    makeEdge('e4', 'n3', 'n4'),
  ];

  assert.equal(computeEgoNeighborhood(['n0'], null, edges), null);

  const hop1 = computeEgoNeighborhood(['n0'], 1, edges)!;
  assert.deepEqual(Array.from(hop1.nodeIds).sort(), ['n0', 'n1']);
  assert.deepEqual(Array.from(hop1.edgeIds), ['e1']);

  const hop2 = computeEgoNeighborhood(['n0'], 2, edges)!;
  assert.deepEqual(Array.from(hop2.nodeIds).sort(), ['n0', 'n1', 'n2']);
  assert.deepEqual(Array.from(hop2.edgeIds).sort(), ['e1', 'e2']);

  const hop3 = computeEgoNeighborhood(['n0'], 3, edges)!;
  assert.deepEqual(Array.from(hop3.nodeIds).sort(), ['n0', 'n1', 'n2', 'n3']);
  assert.equal(hop3.nodeIds.has('n4'), false);
});

test('extractWikiLinks and computeWikiLinkGraphDiff parse typed relations and stay idempotent', () => {
  const md = [
    'See [[grounds::Absolute Emptiness]] and [[parallels::Apophatic Horizon|Horizon]].',
    'Duplicate [[grounds::absolute   emptiness]] should dedupe.',
    'Plain [[Sunyata]] defaults to parallels.',
    '```ts',
    'const ignored = "[[critiques::Code Block Ghost]]";',
    '```',
  ].join('\n');

  const links = extractWikiLinks(md);
  assert.equal(links.length, 3);
  assert.equal(links[0].relation, 'grounds');
  assert.equal(links[0].schemaEdgeType, 'SUPPORTS');
  assert.equal(links[1].relation, 'parallels');
  assert.equal(links[1].targetTitle, 'Apophatic Horizon');
  assert.equal(links[1].schemaEdgeType, 'RESONATES_WITH');
  assert.equal(links[2].targetTitle, 'Sunyata');

  const diff = computeWikiLinkGraphDiff(
    { id: 'c:src', label: 'Void-Trial' },
    md,
    [
      { id: 'c:src', label: 'Void-Trial' },
      { id: 'c:sunyata', label: 'Sunyata' },
    ],
    [{ from: 'c:src', to: 'c:sunyata', type: 'RESONATES_WITH' }],
  );

  assert.equal(diff.alreadySyncedCount, 1);
  assert.deepEqual(diff.missingTargets, ['Absolute Emptiness', 'Apophatic Horizon']);
  assert.equal(diff.newLinks.length, 2);
});

test('3D and 2D physics engines support all 4 layout presets with zero NaN and 100% orphan retention', () => {
  const nodes = [
    makeNode('t1', 'Nietzsche', 'thinker', { era_year: 1882 }),
    makeNode('t2', 'Heidegger', 'thinker', { era_year: 1929 }),
    makeNode('s1', 'Apophatic Synthesis', 'synthesis', {
      workstation_kind: 'CONSTRUCTIVE_SYNTHESIS',
    }),
    makeNode('c1', 'Timeless Void', 'concept'),
    makeNode('o1', 'Orphan Fragment', 'aporia'),
  ];
  const edges = [
    makeEdge('e1', 's1', 't1'),
    makeEdge('e2', 's1', 't2'),
    makeEdge('e3', 't2', 'c1'),
  ];
  const model = makeModel(nodes, edges);
  const presets: GraphLayoutPreset[] = ['force', 'radial', 'dialectical', 'temporal'];

  const engine3d = new CosmicPhysicsEngine3D(model, { resolution: 1.0 });
  const engine2d = new CosmicPhysicsEngine(model, { resolution: 1.0 });

  for (const preset of presets) {
    engine3d.setLayoutPreset(preset);
    engine2d.setLayoutPreset(preset);
    for (let i = 0; i < 65; i++) {
      engine3d.tick(60);
      engine2d.tick(60);
    }
    assert.equal(engine3d.nodes.length, nodes.length);
    assert.equal(engine2d.nodes.length, nodes.length);
    for (const n of engine3d.nodes) {
      assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y) && Number.isFinite(n.z));
    }
    for (const n of engine2d.nodes) {
      assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y));
    }
  }

  // In temporal mode, Nietzsche (1882) sits strictly left of Heidegger (1929)
  const n3d1 = engine3d.nodeById.get('t1')!;
  const n3d2 = engine3d.nodeById.get('t2')!;
  assert.ok(n3d1.x < n3d2.x, `Expected 1882 (${n3d1.x}) < 1929 (${n3d2.x}) in 3D temporal layout`);

  const n2d1 = engine2d.nodeById.get('t1')!;
  const n2d2 = engine2d.nodeById.get('t2')!;
  assert.ok(n2d1.x < n2d2.x, `Expected 1882 (${n2d1.x}) < 1929 (${n2d2.x}) in 2D temporal layout`);
});

test('SQLite workstation persistence helpers pass Stage-5 invariants and remain idempotent', () => {
  ensureInitialized();
  const db = getDb();
  const createdNodeIds: string[] = [];
  const createdEdgeIds: string[] = [];
  const createdDecisionIds: string[] = [];

  try {
    // 1. Create two test concept nodes via createWorkstationNode
    const a = createWorkstationNode({
      title: '__Test Parent Alpha',
      nodeType: 'concept',
      gloss: 'First test parent for Constructive Synthesis.',
      eraYear: 1885,
    });
    assert.equal(a.created, true);
    createdNodeIds.push(a.node.id);

    // Second call is idempotent
    const aAgain = createWorkstationNode({ title: '__Test Parent Alpha', nodeType: 'concept' });
    assert.equal(aAgain.created, false);
    assert.equal(aAgain.node.id, a.node.id);

    const b = createWorkstationNode({
      title: '__Test Parent Beta',
      nodeType: 'concept',
      gloss: 'Second test parent for Constructive Synthesis.',
      eraYear: 1961,
    });
    createdNodeIds.push(b.node.id);

    // 2. Forge a Constructive Synthesis node linking A and B
    const forged = forgeSynthesisNode({
      parentIds: [a.node.id, b.node.id],
      title: '__Test Forged Synthesis',
      summary: 'Dialectical integration of Alpha and Beta without erasing difference.',
      content:
        'Thesis: $$\\Omega = \\alpha \\oplus \\beta$$ linking [[grounds::__Test Parent Alpha]].',
      eraYear: 2026,
    });
    createdNodeIds.push(forged.node.id);
    createdDecisionIds.push(forged.decisionNodeId);
    createdEdgeIds.push(...forged.edgeIds);

    assert.equal(forged.edgeIds.length, 2);
    assert.equal(forged.node.data.workstation_kind, 'CONSTRUCTIVE_SYNTHESIS');
    assert.ok(listNodes(false).some((n) => n.id === forged.node.id));
    assert.ok(
      listNodes(false).some((n) => n.id === forged.decisionNodeId && n.type === 'decision'),
    );

    // 3. Save plain notes + sync [[relation::Title]] WikiLinks idempotently
    const saved = updateNodeNotes({
      nodeId: forged.node.id,
      markdown: 'Saved note with $E = mc^2$.',
    });
    assert.equal(saved.nodeId, forged.node.id);

    const sync1 = syncWikiLinksToGraph({
      sourceNodeId: forged.node.id,
      markdown:
        'Connects [[grounds::__Test Wiki Target]] and [[parallels::__Test Parent Beta]].',
    });
    assert.equal(sync1.createdNodes.length, 1);
    assert.equal(sync1.createdEdges.length, 2);
    for (const n of sync1.createdNodes) createdNodeIds.push(n.id);
    for (const e of sync1.createdEdges) createdEdgeIds.push(e.id);

    // Verify RESONATES_WITH edge carries mandatory scope_note
    const parallelEdge = listEdges(false).find(
      (e) => e.from === forged.node.id && e.to === b.node.id && e.type === 'RESONATES_WITH',
    );
    assert.ok(
      parallelEdge &&
        typeof parallelEdge.scope_note === 'string' &&
        parallelEdge.scope_note.length > 0,
    );

    // Re-running sync on identical Markdown creates zero duplicates
    const sync2 = syncWikiLinksToGraph({
      sourceNodeId: forged.node.id,
      markdown:
        'Connects [[grounds::__Test Wiki Target]] and [[parallels::__Test Parent Beta]].',
    });
    assert.equal(sync2.createdNodes.length, 0);
    assert.equal(sync2.createdEdges.length, 0);
    assert.equal(sync2.alreadySyncedCount, 2);
  } finally {
    // Clean up synthetic test records so the workspace SQLite database stays pristine
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const eid of createdEdgeIds) {
        db.prepare('DELETE FROM edges WHERE id = ?').run(eid);
      }
      for (const nid of [...createdNodeIds, ...createdDecisionIds]) {
        db.prepare('DELETE FROM edges WHERE from_id = ? OR to_id = ?').run(nid, nid);
        db.prepare('DELETE FROM audit_events WHERE target_id = ?').run(nid);
        db.prepare('DELETE FROM nodes WHERE id = ?').run(nid);
      }
      db.exec('COMMIT');
    } catch {
      db.exec('ROLLBACK');
    }
  }
});
