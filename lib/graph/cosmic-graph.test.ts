import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatDisplayLabel,
  sanitizeMetric,
  sanitizeText,
  sanitizeUrl,
  verifyProvenanceSpan,
} from './sanitize';
import { parseMarkdownHierarchy } from './markdown-parser';
import {
  buildCanonicalFromMarkdown,
  buildCanonicalFromWorkspace,
  CANONICAL_LAYOUT_SEED,
  computeDeterministicCosmicLayout,
  MODALITY_ADAPTERS,
  resolveEdgeKindSpec,
  resolveNodeVisualSpec,
  type CanonicalCorpusModel,
} from './model';
import {
  buildVisibilityState,
  collapseAllBranches,
  collapseToDepth,
  computeBreadcrumbs,
  computeFocusSet,
  computeSearchMatches,
  expandAllBranches,
  getKeyboardNeighbor,
} from './navigation';
import { exportGraphToJson, exportGraphToMarkdown, exportGraphToSvg } from './export';
import {
  CameraSpringController,
  CosmicPhysicsEngine,
  computeParallelEdgeOffsets,
  computeTrimmedBezierGeometry,
  evaluateQuadraticBezier,
  solveScreenSpaceLabels,
  type LabelCandidateInput,
} from './physics-engine';
import {
  CosmicPhysicsEngine3D,
  computeTrimmedBezier3D,
  evaluateBezier3D,
  solveProjectedLabels3D,
  type ProjectedLabelCandidate3D,
} from './physics-engine-3d';
import type { EnrichedEdgeRecord } from '@/components/types';
import type { GraphNodeRecord } from '@/lib/schema';

test('1. Adversarial Markdown parser: code fences, deep nesting (20), duplicate/empty headings, attributed blockquotes, Unicode/math, headingless files', () => {
  const adversarialMd = [
    '# Śūnyatā & Ω-Nihiltheism ∀x (∅ ⇒ ∞) 🌌',
    '',
    'Introductory prose linking [[Nishitani Keiji]] and [Safe Link](https://example.org/essay) and [Bad Link](javascript:alert(1)).',
    '',
    '```python',
    '# THIS IS A PYTHON COMMENT INSIDE A CODE FENCE — NOT A HEADING',
    '## ALSO NOT A HEADING',
    'def emptiness():',
    '    return None',
    '```',
    '',
    '~~~bash',
    '# ANOTHER FENCED COMMENT',
    '~~~',
    '',
    '## ',
    '## Dialectical Tension',
    '> Emptiness is not a vacuum standing over against being. — Nishitani Keiji',
    '',
    '- Level A concept',
    '  - Level B sub-concept',
    '    - Level C nested list',
    '      - Level D deep branch',
    '        - Level E deeper branch',
    '          - Level F depth 8+',
    '            - Level G',
    '              - Level H',
    '                - Level I',
    '                  - Level J',
    '                    - Level K',
    '                      - Level L',
    '                        - Level M',
    '                          - Level N',
    '                            - Level O',
    '                              - Level P',
    '                                - Level Q',
    '                                  - Level R',
    '                                    - Level S',
    '                                      - Level T (depth >= 20)',
    '',
    '## Dialectical Tension',
    'Duplicate heading must receive a distinct deterministic ID and reference [[Dialectical Tension]].',
  ].join('\n');

  const docA = parseMarkdownHierarchy(adversarialMd, { sourcePath: 'vault/test-adversarial.md' });
  const docB = parseMarkdownHierarchy(adversarialMd, { sourcePath: 'vault/test-adversarial.md' });

  // Deterministic IDs across parses
  assert.deepEqual(
    docA.nodes.map((n) => n.id),
    docB.nodes.map((n) => n.id),
  );

  // Code-fence `#` MUST NOT create headings
  assert.equal(
    docA.nodes.some((n) => n.label.includes('PYTHON COMMENT') || n.label.includes('ANOTHER FENCED')),
    false,
  );
  assert.equal(docA.stats.codeBlockCount, 2);

  // Deep nesting preserved (depth >= 20)
  assert.ok(docA.stats.maxDepth >= 20, `Expected maxDepth >= 20, got ${docA.stats.maxDepth}`);

  // Duplicate headings receive distinct IDs & empty heading receives clean fallback
  const dupHeadings = docA.nodes.filter((n) => n.label === 'Dialectical Tension');
  assert.equal(dupHeadings.length, 2);
  assert.notEqual(dupHeadings[0].id, dupHeadings[1].id);
  assert.ok(docA.nodes.some((n) => n.label.startsWith('Untitled Section')));

  // Attributed blockquote extracted with thinker attribution
  assert.equal(docA.quotes.length, 1);
  assert.equal(docA.quotes[0].attribution, 'Nishitani Keiji');
  assert.ok(docA.quotes[0].text.includes('Emptiness is not a vacuum'));

  // Unsafe javascript: link stripped, safe https: link preserved
  const rootLinks = docA.nodes[0].links;
  assert.ok(rootLinks.some((l) => l.target === 'https://example.org/essay'));
  assert.equal(rootLinks.some((l) => l.target.includes('javascript:')), false);

  // Headingless file produces valid synthetic root without crashing
  const headingless = parseMarkdownHierarchy('Pure paragraph with > no headings at all.\n\n- lone item', {
    sourcePath: 'raw/headingless.md',
  });
  assert.ok(headingless.nodes.length >= 2);
  assert.equal(headingless.rootId, headingless.nodes[0].id);
});

test('2. Corpus adapter resilience: orphan preservation (degree === 0), explicit vs latent edges, zero-count modalities, custom:* fallback', () => {
  const sampleNodes: GraphNodeRecord[] = [
    { id: 'n:hub', type: 'thinker', label: 'L-54: Nishitani Keiji', canonical_key: 'thinker:nishitani', data: { gloss: 'Kyoto School thinker' }, provisional: false, retired: false, schema: '2.0.0', created_at: '2026-01-01', superseded_by: null },
    { id: 'n:concept', type: 'concept', label: 'Śūnyatā', canonical_key: 'concept:sunyata', data: { gloss: 'Absolute emptiness' }, provisional: false, retired: false, schema: '2.0.0', created_at: '2026-01-01', superseded_by: null },
    { id: 'n:orphan', type: 'aporia', label: 'Isolated Aporia', canonical_key: 'aporia:isolated', data: { gloss: 'Unlinked orphan concept' }, provisional: false, retired: false, schema: '2.0.0', created_at: '2026-01-01', superseded_by: null },
    { id: 'n:future', type: 'paradox', label: 'Non-Dual Paradox', canonical_key: 'paradox:non-dual', data: {}, provisional: false, retired: false, schema: '2.0.0', created_at: '2026-01-01', superseded_by: null },
  ];

  const sampleEdges: EnrichedEdgeRecord[] = [
    {
      id: 'e:explicit',
      type: 'DEFINES',
      from: 'n:hub',
      to: 'n:concept',
      status: 'textual',
      evidence: [],
      evidence_resolved: [],
      warrant: 'Direct textual grounding',
      scope_note: null,
      contest_note: null,
      confidence: 0.96,
      extractor: { model: 'test', version: '2.0.0', prompt_sha: 'abc' },
      schema: '2.0.0',
      created_at: '2026-01-01',
      supersedes: null,
    },
    {
      id: 'e:latent',
      type: 'RESONATES_WITH',
      from: 'n:concept',
      to: 'n:future',
      status: 'inferential',
      evidence: [],
      evidence_resolved: [],
      warrant: 'Inferred structural resonance',
      scope_note: 'Comparative hypothesis only',
      contest_note: null,
      confidence: 0.62,
      extractor: { model: 'test', version: '2.0.0', prompt_sha: 'abc' },
      schema: '2.0.0',
      created_at: '2026-01-01',
      supersedes: null,
    },
  ];

  const model = buildCanonicalFromWorkspace({
    layer: 'A',
    nodes: sampleNodes,
    edges: sampleEdges,
    discourseEdges: [],
    nodeToCommunity: { 'n:hub': 0, 'n:concept': 0, 'n:orphan': 1, 'n:future': 0 },
    degrees: { 'n:hub': 1, 'n:concept': 2, 'n:orphan': 0, 'n:future': 1 },
    betweenness: { 'n:hub': 0, 'n:concept': 1, 'n:orphan': 0, 'n:future': 0 },
    sizeMeasure: 'degree',
  });

  // Orphan node preserved and explicitly flagged
  assert.equal(model.nodes.length, 4);
  assert.equal(model.byId.get('n:orphan')?.isOrphan, true);
  assert.deepEqual(model.orphanIds, ['n:orphan']);

  // Cryptic internal ID prefix `L-54:` stripped from display label
  assert.equal(model.byId.get('n:hub')?.label, 'Nishitani Keiji');

  // Explicit vs latent edges strictly distinguished
  assert.equal(model.edgeById.get('e:explicit')?.origin, 'explicit');
  assert.equal(model.edgeById.get('e:explicit')?.kind, 'explicit_citation');
  assert.equal(model.edgeById.get('e:latent')?.origin, 'inferred');
  assert.equal(model.edgeById.get('e:latent')?.kind, 'latent_link');

  // Unknown future custom:* registries never crash
  assert.equal(resolveNodeVisualSpec('custom:phenomenology').key, 'custom');
  assert.equal(resolveEdgeKindSpec('custom:dialectic').kind, 'custom');
  assert.ok(MODALITY_ADAPTERS.length >= 6);
});

test('3. Deterministic seeded layout reproducibility (d3.randomLcg) and non-mutation of CanonicalCorpusModel', () => {
  const md = '# Root\n## Branch A\n- Leaf A1\n- Leaf A2\n## Branch B\n- Leaf B1\n- Leaf B2';
  const doc = parseMarkdownHierarchy(md, { sourcePath: 'vault/repro.md' });
  const model = buildCanonicalFromMarkdown(doc);
  const snapshotBefore = JSON.stringify(model.nodes);

  const layout1 = computeDeterministicCosmicLayout(model, { width: 1200, height: 700, seed: CANONICAL_LAYOUT_SEED });
  const layout2 = computeDeterministicCosmicLayout(model, { width: 1200, height: 700, seed: CANONICAL_LAYOUT_SEED });

  assert.equal(JSON.stringify(model.nodes), snapshotBefore, 'Layout must never mutate CanonicalCorpusModel');
  for (const n of model.nodes) {
    assert.deepEqual(layout1.positions.get(n.id), layout2.positions.get(n.id));
  }
  assert.ok(layout1.quadtree.size() === model.nodes.length);
});

test('4. Non-mutating collapsed search, descendant pills, focus isolation, breadcrumbs & keyboard traversal', () => {
  const md = [
    '# Nihiltheism',
    '## Nietzsche',
    '- Eternal Recurrence',
    '- Amor Fati',
    '  - Affirmation of Abyss',
    '## Nishitani',
    '- Field of Śūnyatā',
  ].join('\n');

  const model = buildCanonicalFromMarkdown(parseMarkdownHierarchy(md, { sourcePath: 'vault/nav.md' }));
  const layout = computeDeterministicCosmicLayout(model, { width: 1000, height: 640 });

  const nietzsche = model.nodes.find((n) => n.label === 'Nietzsche')!;
  const abyss = model.nodes.find((n) => n.label === 'Affirmation of Abyss')!;

  // Collapse Nietzsche branch
  const collapsed = collapseToDepth(model, 1);
  assert.ok(collapsed.has(nietzsche.id));
  const collapsedBefore = Array.from(collapsed).sort();

  // Without search: descendants hidden and descendant count pill = 3
  const visNoSearch = buildVisibilityState(model, collapsed, []);
  assert.equal(visNoSearch.visibleNodeIds.has(abyss.id), false);
  assert.equal(visNoSearch.collapsedDescendantCounts.get(nietzsche.id), 3);

  // Search for hidden leaf: temporarily reveals match & ancestors WITHOUT mutating `collapsed`
  const matches = computeSearchMatches(model, 'Abyss');
  assert.deepEqual(matches, [abyss.id]);

  const visWithSearch = buildVisibilityState(model, collapsed, matches);
  assert.equal(visWithSearch.visibleNodeIds.has(abyss.id), true);
  assert.equal(visWithSearch.tempRevealedNodeIds.has(abyss.id), true);
  assert.deepEqual(Array.from(collapsed).sort(), collapsedBefore, 'collapsedIds must NOT be mutated by search');

  // Breadcrumbs & Focus Set
  const crumbs = computeBreadcrumbs(model, abyss.id);
  assert.deepEqual(
    crumbs.map((c) => c.label),
    ['Nihiltheism', 'Nietzsche', 'Amor Fati', 'Affirmation of Abyss'],
  );

  const focus = computeFocusSet(model, nietzsche.id);
  assert.ok(focus && focus.nodeIds.has(nietzsche.id));
  assert.ok(focus && focus.nodeIds.has(model.rootId!));

  // Collapse all / expand all + arrow traversal
  assert.ok(collapseAllBranches(model).size >= 2);
  assert.equal(expandAllBranches().size, 0);

  const nextId = getKeyboardNeighbor(model, layout, model.rootId, 'ArrowRight', visWithSearch.visibleNodeIds);
  assert.ok(nextId !== null);
});

test('5. XSS, unsafe URL sanitization, NaN/Infinity metric guards & provenance span checks', () => {
  assert.equal(
    sanitizeText('<script>alert(1)</script><img src=x onerror=alert(2)><b>Emptiness</b>'),
    'Emptiness',
  );
  assert.equal(formatDisplayLabel('l2Phenom: Groundless Abyss'), 'Groundless Abyss');
  assert.equal(formatDisplayLabel('L1Report', 'Fallback Label'), 'Fallback Label');

  assert.equal(sanitizeUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeUrl('  JaVaScRiPt:alert(1)'), null);
  assert.equal(sanitizeUrl('vbscript:msgbox(1)'), null);
  assert.equal(sanitizeUrl('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(sanitizeUrl('//evil.example/payload'), null);
  assert.equal(sanitizeUrl('https://plato.stanford.edu/entries/nishitani/'), 'https://plato.stanford.edu/entries/nishitani/');
  assert.equal(sanitizeUrl('/wiki/concepts/sunyata'), '/wiki/concepts/sunyata');

  assert.equal(sanitizeMetric(NaN, 0), 0);
  assert.equal(sanitizeMetric(Infinity, 1), 1);
  assert.equal(sanitizeMetric(-Infinity, 0), 0);
  assert.equal(sanitizeMetric(0.87, 0, 0, 1), 0.87);

  const vault = 'Emptiness is identical with concrete suchness.';
  const okSpan = verifyProvenanceSpan({
    sourcePath: 'vault/01.md',
    start: 0,
    end: 9,
    quoteText: 'Emptiness',
    vaultText: vault,
  });
  assert.equal(okSpan.verified, true);

  const fabricatedSpan = verifyProvenanceSpan({
    sourcePath: 'vault/01.md',
    start: 0,
    end: 9,
    quoteText: 'Fabricated quote',
    vaultText: vault,
  });
  assert.equal(fabricatedSpan.verified, false);
});

test('6. Publication exports (SVG cosmic/transparent, Markdown, JSON) & 500/1500/3000/5000-node scale benchmarks', () => {
  const md = '# Cosmic Root\n## Sunyata\n> Emptiness empties itself. — Nishitani\n## Abgrund';
  const model = buildCanonicalFromMarkdown(parseMarkdownHierarchy(md, { sourcePath: 'vault/export.md' }));
  const layout = computeDeterministicCosmicLayout(model, { width: 1000, height: 640 });

  const svgCosmic = exportGraphToSvg(model, layout, { background: 'cosmic' });
  assert.ok(svgCosmic.startsWith('<svg ') && svgCosmic.includes('nt-cosmic-void'));
  assert.ok(svgCosmic.includes('Q '), 'SVG export must use organic Bezier curves');

  const svgTransparent = exportGraphToSvg(model, layout, { background: 'transparent' });
  assert.equal(svgTransparent.includes('fill="url(#nt-cosmic-void)"'), false);

  const mdOut = exportGraphToMarkdown(model);
  assert.ok(mdOut.includes('# Nihiltheos Ω') && mdOut.includes('Emptiness empties itself.'));

  const jsonOut = JSON.parse(exportGraphToJson(model, layout));
  assert.equal(jsonOut.nodes.length, model.nodes.length);
  assert.equal(jsonOut.seed, CANONICAL_LAYOUT_SEED);

  // Synthetic scale benchmark: 100, 500, 1000, 2500, 5000 nodes
  const sizes = [100, 500, 1000, 2500, 5000];
  for (const count of sizes) {
    const tBuild0 = performance.now();
    const synthNodes: GraphNodeRecord[] = [];
    const synthEdges: EnrichedEdgeRecord[] = [];
    const nodeToCommunity: Record<string, number> = {};
    const degrees: Record<string, number> = {};
    const betweenness: Record<string, number> = {};

    for (let i = 0; i < count; i++) {
      const id = `n:${i}`;
      const comm = i % 12;
      synthNodes.push({
        id,
        type: i % 5 === 0 ? 'concept' : i % 5 === 1 ? 'thinker' : i % 5 === 2 ? 'term' : i % 5 === 3 ? 'text' : 'position',
        label: `Concept ${i}`,
        canonical_key: `bench:${i}`,
        data: {},
        provisional: false,
        retired: false,
        schema: '2.0.0',
        created_at: '2026-01-01',
        superseded_by: null,
      });
      nodeToCommunity[id] = comm;
      degrees[id] = i % 40 === 0 ? 0 : 2; // preserve 2.5% orphans
      betweenness[id] = 0.01;
      if (i > 0 && i % 40 !== 0) {
        const parent = Math.floor((i - 1) / 3);
        synthEdges.push({
          id: `e:${i}`,
          type: i % 4 === 0 ? 'RESONATES_WITH' : 'DEFINES',
          from: `n:${parent}`,
          to: id,
          status: i % 4 === 0 ? 'inferential' : 'textual',
          evidence: [],
          evidence_resolved: [],
          warrant: null,
          scope_note: null,
          contest_note: null,
          confidence: 0.85,
          extractor: { model: 'bench', version: '2.0.0', prompt_sha: '0' },
          schema: '2.0.0',
          created_at: '2026-01-01',
          supersedes: null,
        });
      }
    }

    const canon: CanonicalCorpusModel = buildCanonicalFromWorkspace({
      layer: 'A',
      nodes: synthNodes,
      edges: synthEdges,
      discourseEdges: [],
      nodeToCommunity,
      degrees,
      betweenness,
      sizeMeasure: 'degree',
    });
    const buildMs = performance.now() - tBuild0;
    const synthLayout = computeDeterministicCosmicLayout(canon, { width: 1440, height: 900 });

    // Simulated frustum-culled frame pass (check all nodes & edges against viewport + 50 quadtree hits)
    const tFrame0 = performance.now();
    let visibleNodes = 0;
    let visibleEdges = 0;
    for (const nd of canon.nodes) {
      const p = synthLayout.positions.get(nd.id);
      if (p && p.x >= -200 && p.x <= 1640 && p.y >= -200 && p.y <= 1100) visibleNodes++;
    }
    for (const ed of canon.edges) {
      const a = synthLayout.positions.get(ed.source);
      const b = synthLayout.positions.get(ed.target);
      if (a && b && ((a.x >= -200 && a.x <= 1640) || (b.x >= -200 && b.x <= 1640))) visibleEdges++;
    }
    for (let q = 0; q < 50; q++) {
      synthLayout.quadtree.find(q * 20, q * 15, 24);
    }
    const frameSimMs = performance.now() - tFrame0;

    assert.equal(canon.nodes.length, count);
    assert.ok(synthLayout.quadtree.size() === count);
    assert.ok(visibleNodes >= 0 && visibleEdges >= 0);
    assert.ok(frameSimMs < 16.7, `Frustum-culled frame simulation exceeded 16.7ms budget at ${count} nodes (${frameSimMs.toFixed(2)}ms)`);
    assert.ok(buildMs + synthLayout.computeMs < 4000, `Build + layout exceeded 4s at ${count} nodes`);
  }
});

test('7. Live Markdown scratchpad edit preserves rootId, valid node selection IDs, and adds new headings deterministically', () => {
  const initialMd = '# Abyssal Root\n## Sunyata\n- Emptiness\n';
  const editedMd = `${initialMd}## Live Abyssal Synthesis\n> Nothingness illuminates being. — Nishitani\n`;

  const modelBefore = buildCanonicalFromMarkdown(
    parseMarkdownHierarchy(initialMd, { sourcePath: 'vault/live-sync.md' }),
  );
  const modelAfter = buildCanonicalFromMarkdown(
    parseMarkdownHierarchy(editedMd, { sourcePath: 'vault/live-sync.md' }),
  );

  // Root ID stays identical so camera zoom/pan key `${mode}:${rootId}` never resets on live edits
  assert.equal(modelBefore.rootId, modelAfter.rootId);

  // Existing selected node ID remains valid across edits
  const sunyataBefore = modelBefore.nodes.find((n) => n.label === 'Sunyata')!;
  assert.ok(modelAfter.byId.has(sunyataBefore.id), 'Selected node ID must survive live Markdown edits');

  // Newly added heading and attributed quote appear deterministically
  const added = modelAfter.nodes.find((n) => n.label === 'Live Abyssal Synthesis');
  assert.ok(added, 'Newly appended heading must appear in parsed Cosmic outline');
  assert.equal(added.quotes.length, 1);
  assert.equal(added.quotes[0].attribution, 'Nishitani');
});

test('8. CosmicPhysicsEngine: deterministic seeding, monotonic alpha decay, zero NaN/Infinity, collision separation, and bounded orphan halo', () => {
  const sampleNodes: GraphNodeRecord[] = [
    { id: 'n:hub', type: 'thinker', label: 'Nishitani Keiji', canonical_key: 'thinker:nishitani', data: {}, provisional: false, retired: false, schema: '2.0.0', created_at: '2026-01-01', superseded_by: null },
    { id: 'n:c1', type: 'concept', label: 'Śūnyatā', canonical_key: 'concept:sunyata', data: {}, provisional: false, retired: false, schema: '2.0.0', created_at: '2026-01-01', superseded_by: null },
    { id: 'n:c2', type: 'concept', label: 'Absolute Nothingness', canonical_key: 'concept:nothingness', data: {}, provisional: false, retired: false, schema: '2.0.0', created_at: '2026-01-01', superseded_by: null },
    { id: 'n:p1', type: 'paradox', label: 'Form is Emptiness', canonical_key: 'paradox:form-emptiness', data: {}, provisional: false, retired: false, schema: '2.0.0', created_at: '2026-01-01', superseded_by: null },
    { id: 'n:orphan1', type: 'aporia', label: 'Unbound Aporia I', canonical_key: 'aporia:1', data: {}, provisional: false, retired: false, schema: '2.0.0', created_at: '2026-01-01', superseded_by: null },
    { id: 'n:orphan2', type: 'aporia', label: 'Unbound Aporia II', canonical_key: 'aporia:2', data: {}, provisional: false, retired: false, schema: '2.0.0', created_at: '2026-01-01', superseded_by: null },
  ];
  const sampleEdges: EnrichedEdgeRecord[] = [
    { id: 'e:1', type: 'DEFINES', from: 'n:hub', to: 'n:c1', status: 'textual', evidence: [], evidence_resolved: [], warrant: 'w', scope_note: null, contest_note: null, confidence: 0.95, extractor: { model: 'test', version: '2.0.0', prompt_sha: 'a' }, schema: '2.0.0', created_at: '2026-01-01', supersedes: null },
    { id: 'e:2', type: 'DEVELOPS', from: 'n:c1', to: 'n:c2', status: 'textual', evidence: [], evidence_resolved: [], warrant: 'w', scope_note: null, contest_note: null, confidence: 0.92, extractor: { model: 'test', version: '2.0.0', prompt_sha: 'a' }, schema: '2.0.0', created_at: '2026-01-01', supersedes: null },
    { id: 'e:3', type: 'RESONATES_WITH', from: 'n:c2', to: 'n:p1', status: 'inferential', evidence: [], evidence_resolved: [], warrant: 'w', scope_note: 's', contest_note: null, confidence: 0.72, extractor: { model: 'test', version: '2.0.0', prompt_sha: 'a' }, schema: '2.0.0', created_at: '2026-01-01', supersedes: null },
    { id: 'e:4', type: 'CRITIQUES', from: 'n:p1', to: 'n:hub', status: 'textual', evidence: [], evidence_resolved: [], warrant: 'w', scope_note: null, contest_note: null, confidence: 0.88, extractor: { model: 'test', version: '2.0.0', prompt_sha: 'a' }, schema: '2.0.0', created_at: '2026-01-01', supersedes: null },
  ];

  const model = buildCanonicalFromWorkspace({
    layer: 'A',
    nodes: sampleNodes,
    edges: sampleEdges,
    discourseEdges: [],
    nodeToCommunity: { 'n:hub': 0, 'n:c1': 0, 'n:c2': 0, 'n:p1': 1, 'n:orphan1': 2, 'n:orphan2': 2 },
    degrees: { 'n:hub': 2, 'n:c1': 2, 'n:c2': 2, 'n:p1': 2, 'n:orphan1': 0, 'n:orphan2': 0 },
    betweenness: { 'n:hub': 0.4, 'n:c1': 0.3, 'n:c2': 0.2, 'n:p1': 0.2, 'n:orphan1': 0, 'n:orphan2': 0 },
    sizeMeasure: 'degree',
  });

  const engineA = new CosmicPhysicsEngine(model, { seed: CANONICAL_LAYOUT_SEED, resolution: 1.0 });
  const engineB = new CosmicPhysicsEngine(model, { seed: CANONICAL_LAYOUT_SEED, resolution: 1.0 });

  // Deterministic initial coordinates across two instances with identical seed
  for (const nd of engineA.nodes) {
    const other = engineB.nodeById.get(nd.id)!;
    assert.equal(Number(nd.x.toFixed(4)), Number(other.x.toFixed(4)));
    assert.equal(Number(nd.y.toFixed(4)), Number(other.y.toFixed(4)));
  }

  // Monotonic alpha decay toward equilibrium
  const alphaStart = engineA.getAlpha();
  assert.ok(alphaStart > 0.01, 'Engine must start warm/active');
  let prevAlpha = alphaStart;
  for (let i = 0; i < 320; i++) {
    const t = engineA.tick(1, 60);
    assert.ok(t.alpha <= prevAlpha + 1e-6, 'Alpha must decay monotonically without external reheat');
    prevAlpha = t.alpha;
    if (t.status === 'EQUILIBRIUM') break;
  }
  assert.equal(engineA.getStatus(), 'EQUILIBRIUM');

  // Zero NaN/Infinity & strict collision separation (no two orbs overlap inside core radii)
  for (let i = 0; i < engineA.nodes.length; i++) {
    const a = engineA.nodes[i];
    assert.ok(Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.vx) && Number.isFinite(a.vy));
    for (let j = i + 1; j < engineA.nodes.length; j++) {
      const b = engineA.nodes[j];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      assert.ok(
        dist >= a.radius + b.radius,
        `Nodes ${a.id} and ${b.id} overlapped (${dist.toFixed(1)} < ${(a.radius + b.radius).toFixed(1)})`,
      );
    }
  }

  // Orphans remain finitely bounded within outer halo (never drift to infinity)
  for (const orphanId of ['n:orphan1', 'n:orphan2']) {
    const orp = engineA.nodeById.get(orphanId)!;
    const radial = Math.hypot(orp.x, orp.y);
    assert.ok(radial > 40 && radial < 1800, `Orphan ${orphanId} drifted out of stable halo bounds (${radial.toFixed(1)})`);
  }
});

test('9. Parallel Bezier curvature separation, perimeter trimming, and quadratic midpoint evaluation', () => {
  const parallelEdges = [
    { id: 'e:ab', source: 'n:a', target: 'n:b', kind: 'explicit_citation', origin: 'explicit', relationLabel: 'DEFINES', status: 'textual', confidence: 0.9, weight: 1, rationale: null },
    { id: 'e:ba', source: 'n:b', target: 'n:a', kind: 'explicit_citation', origin: 'explicit', relationLabel: 'CRITIQUES', status: 'textual', confidence: 0.9, weight: 1, rationale: null },
  ] as const;

  const offsets = computeParallelEdgeOffsets(parallelEdges);
  const offAB = offsets.get('e:ab')!;
  const offBA = offsets.get('e:ba')!;
  assert.ok(offAB && offBA);
  assert.ok(Math.abs(offAB.parallelOffset) >= 18 && Math.abs(offBA.parallelOffset) >= 18);

  const geomAB = computeTrimmedBezierGeometry(0, 0, 14, 240, 0, 14, offAB.parallelOffset);
  const geomBA = computeTrimmedBezierGeometry(240, 0, 14, 0, 0, 14, offBA.parallelOffset);

  // Endpoints must be cleanly trimmed outside orb radii
  assert.ok(Math.hypot(geomAB.x0 - 0, geomAB.y0 - 0) > 14);
  assert.ok(Math.hypot(geomAB.x1 - 240, geomAB.y1 - 0) > 14);

  // Bidirectional parallel curves must bulge on opposite sides of the chord (y_mid signs opposite)
  const midAB = evaluateQuadraticBezier(geomAB, 0.5);
  const midBA = evaluateQuadraticBezier(geomBA, 0.5);
  assert.ok(Math.abs(midAB.y - midBA.y) > 18, `Bidirectional parallel curves collided: midAB.y=${midAB.y}, midBA.y=${midBA.y}`);
  assert.ok(Math.abs(midAB.x - geomAB.midX) < 1e-6 && Math.abs(midAB.y - geomAB.midY) < 1e-6);
});

test('10. Screen-space AABB label collision solver (Auto/All/Minimal), drag propagation, Play/Pause/Reheat & CameraSpringController', () => {
  // Overlapping candidates at identical screen anchor: solver must enforce strict priority & zero overlap
  const candidates: LabelCandidateInput[] = [
    { id: 'n:low', text: 'General Leaf', sx: 400, sy: 300, width: 96, height: 20, priority: 20, isActive: false, isCollapsedPill: false, isHub: false, forceShow: false },
    { id: 'n:hub', text: 'Major Thinker Hub', sx: 402, sy: 302, width: 120, height: 22, priority: 65, isActive: false, isCollapsedPill: false, isHub: true, forceShow: false },
    { id: 'n:selected', text: 'Selected Core', sx: 400, sy: 300, width: 110, height: 22, priority: 100, isActive: true, isCollapsedPill: false, isHub: false, forceShow: true },
    { id: 'n:far', text: 'Distant Concept', sx: 820, sy: 540, width: 105, height: 20, priority: 30, isActive: false, isCollapsedPill: false, isHub: false, forceShow: false },
  ];

  // Auto mode at zoom 1.0: selected wins overlap over low/hub; far is placed cleanly; zero box overlaps
  const placedAuto = solveScreenSpaceLabels(candidates, { mode: 'auto', zoom: 1.0 });
  assert.equal(placedAuto[0].id, 'n:selected', 'Highest priority selected label must be placed first');
  assert.ok(placedAuto.some((p) => p.id === 'n:far'));
  for (let i = 0; i < placedAuto.length; i++) {
    for (let j = i + 1; j < placedAuto.length; j++) {
      const a = placedAuto[i].box;
      const b = placedAuto[j].box;
      const overlaps = !(a.x1 < b.x0 || a.x0 > b.x1 || a.y1 < b.y0 || a.y0 > b.y1);
      assert.equal(overlaps, false, `Auto placed labels overlapped: ${placedAuto[i].id} & ${placedAuto[j].id}`);
    }
  }

  // Minimal mode: drops distant non-hub general label, keeps selected + hub/nudged
  const placedMin = solveScreenSpaceLabels(candidates, { mode: 'minimal', zoom: 1.0 });
  assert.equal(placedMin.some((p) => p.id === 'n:far'), false, 'Minimal mode must hide distant general labels');
  assert.equal(placedMin.some((p) => p.id === 'n:selected'), true);

  // All mode: micro-nudges overlapping labels so more labels survive without intersecting
  const placedAll = solveScreenSpaceLabels(candidates, { mode: 'all', zoom: 1.0 });
  assert.ok(placedAll.length >= placedAuto.length, 'All mode must render >= Auto mode labels via micro-nudging');
  assert.ok(placedAll.length > placedMin.length, 'All mode must render strictly more labels than Minimal mode');

  // Physics Play/Pause, Reheat, and Elastic Drag Propagation
  const md = '# Root Hub\n## Linked A\n- Child A1\n## Linked B';
  const model = buildCanonicalFromMarkdown(parseMarkdownHierarchy(md, { sourcePath: 'vault/drag.md' }));
  const engine = new CosmicPhysicsEngine(model, { seed: CANONICAL_LAYOUT_SEED });
  engine.settleSynchronously(160);
  assert.equal(engine.getStatus(), 'EQUILIBRIUM');

  // Pause freezes simulation; Reheat wakes it up
  engine.pause();
  assert.equal(engine.getStatus(), 'PAUSED');
  engine.reheat(0.65);
  assert.equal(engine.getStatus(), 'SIMULATING');

  // Dragging root reheats alphaTarget and pulls connected neighbor via Hooke spring
  const root = engine.nodeById.get(model.rootId!)!;
  const neighbor = engine.nodes.find((n) => n.id !== root.id)!;
  const neighborBeforeX = neighbor.x;
  const neighborBeforeY = neighbor.y;

  engine.startDrag(root.id, root.x + 180, root.y + 120);
  engine.moveDrag(root.id, root.x + 220, root.y + 160);
  for (let t = 0; t < 24; t++) {
    engine.tick(1, 60);
  }
  const neighborDelta = Math.hypot(neighbor.x - neighborBeforeX, neighbor.y - neighborBeforeY);
  assert.ok(neighborDelta > 1.5, `Expected elastic drag to propagate to connected neighbor (delta=${neighborDelta.toFixed(2)})`);
  engine.endDrag(root.id, false);

  // Critically damped CameraSpringController converges smoothly and cancels immediately on user input
  const cam = new CameraSpringController({ x: 0, y: 0, k: 1 });
  cam.setTarget({ x: 320, y: -180, k: 1.8 });
  assert.equal(cam.isAnimating(), true);
  cam.step(0.016);
  assert.ok(cam.current.x > 10 && cam.current.x < 320);
  cam.cancel();
  assert.equal(cam.isAnimating(), false);
  cam.setTarget({ x: 100, y: 50, k: 1.5 });
  for (let i = 0; i < 120; i++) cam.step(0.016);
  assert.equal(cam.isAnimating(), false);
  assert.equal(cam.current.x, 100);
  assert.equal(cam.current.k, 1.5);
});

test('11. CosmicPhysicsEngine3D: Fibonacci-sphere 3D determinism, true Z dispersion, spherical collision separation, and bounded orphan shell', () => {
  const sampleNodes: GraphNodeRecord[] = [
    { id: 'n:hub', type: 'thinker', label: 'Nishitani Keiji', canonical_key: 'thinker:nishitani', data: {}, provisional: false, retired: false, schema: '2.0.0', created_at: '2026-01-01', superseded_by: null },
    { id: 'n:c1', type: 'concept', label: 'Śūnyatā', canonical_key: 'concept:sunyata', data: {}, provisional: false, retired: false, schema: '2.0.0', created_at: '2026-01-01', superseded_by: null },
    { id: 'n:c2', type: 'concept', label: 'Absolute Nothingness', canonical_key: 'concept:nothingness', data: {}, provisional: false, retired: false, schema: '2.0.0', created_at: '2026-01-01', superseded_by: null },
    { id: 'n:p1', type: 'paradox', label: 'Form is Emptiness', canonical_key: 'paradox:form-emptiness', data: {}, provisional: false, retired: false, schema: '2.0.0', created_at: '2026-01-01', superseded_by: null },
    { id: 'n:t1', type: 'tradition', label: 'Kyoto School', canonical_key: 'tradition:kyoto', data: {}, provisional: false, retired: false, schema: '2.0.0', created_at: '2026-01-01', superseded_by: null },
    { id: 'n:orphan1', type: 'aporia', label: 'Unbound Aporia I', canonical_key: 'aporia:1', data: {}, provisional: false, retired: false, schema: '2.0.0', created_at: '2026-01-01', superseded_by: null },
    { id: 'n:orphan2', type: 'aporia', label: 'Unbound Aporia II', canonical_key: 'aporia:2', data: {}, provisional: false, retired: false, schema: '2.0.0', created_at: '2026-01-01', superseded_by: null },
  ];
  const sampleEdges: EnrichedEdgeRecord[] = [
    { id: 'e:1', type: 'DEFINES', from: 'n:hub', to: 'n:c1', status: 'textual', evidence: [], evidence_resolved: [], warrant: 'w', scope_note: null, contest_note: null, confidence: 0.95, extractor: { model: 'test', version: '2.0.0', prompt_sha: 'a' }, schema: '2.0.0', created_at: '2026-01-01', supersedes: null },
    { id: 'e:2', type: 'DEVELOPS', from: 'n:c1', to: 'n:c2', status: 'textual', evidence: [], evidence_resolved: [], warrant: 'w', scope_note: null, contest_note: null, confidence: 0.92, extractor: { model: 'test', version: '2.0.0', prompt_sha: 'a' }, schema: '2.0.0', created_at: '2026-01-01', supersedes: null },
    { id: 'e:3', type: 'RESONATES_WITH', from: 'n:c2', to: 'n:p1', status: 'inferential', evidence: [], evidence_resolved: [], warrant: 'w', scope_note: 's', contest_note: null, confidence: 0.72, extractor: { model: 'test', version: '2.0.0', prompt_sha: 'a' }, schema: '2.0.0', created_at: '2026-01-01', supersedes: null },
    { id: 'e:4', type: 'CRITIQUES', from: 'n:p1', to: 'n:t1', status: 'textual', evidence: [], evidence_resolved: [], warrant: 'w', scope_note: null, contest_note: null, confidence: 0.88, extractor: { model: 'test', version: '2.0.0', prompt_sha: 'a' }, schema: '2.0.0', created_at: '2026-01-01', supersedes: null },
  ];

  const model = buildCanonicalFromWorkspace({
    layer: 'A',
    nodes: sampleNodes,
    edges: sampleEdges,
    discourseEdges: [],
    nodeToCommunity: { 'n:hub': 0, 'n:c1': 0, 'n:c2': 0, 'n:p1': 1, 'n:t1': 1, 'n:orphan1': 2, 'n:orphan2': 2 },
    degrees: { 'n:hub': 1, 'n:c1': 2, 'n:c2': 2, 'n:p1': 2, 'n:t1': 1, 'n:orphan1': 0, 'n:orphan2': 0 },
    betweenness: { 'n:hub': 0.2, 'n:c1': 0.3, 'n:c2': 0.4, 'n:p1': 0.3, 'n:t1': 0.1, 'n:orphan1': 0, 'n:orphan2': 0 },
    sizeMeasure: 'degree',
  });

  const engA = new CosmicPhysicsEngine3D(model, { seed: CANONICAL_LAYOUT_SEED, resolution: 1.0 });
  const engB = new CosmicPhysicsEngine3D(model, { seed: CANONICAL_LAYOUT_SEED, resolution: 1.0 });

  // Deterministic 3D coordinates across identical seeds
  for (const nd of engA.nodes) {
    const other = engB.nodeById.get(nd.id)!;
    assert.equal(Number(nd.x.toFixed(4)), Number(other.x.toFixed(4)));
    assert.equal(Number(nd.y.toFixed(4)), Number(other.y.toFixed(4)));
    assert.equal(Number(nd.z.toFixed(4)), Number(other.z.toFixed(4)));
  }

  // Monotonic decay to equilibrium
  let prevAlpha = engA.getAlpha();
  for (let i = 0; i < 360; i++) {
    const tel = engA.tick(1, 60);
    assert.ok(tel.alpha <= prevAlpha + 1e-6);
    prevAlpha = tel.alpha;
    if (tel.status === 'EQUILIBRIUM') break;
  }
  assert.equal(engA.getStatus(), 'EQUILIBRIUM');

  // True 3D dispersion across Z axis (not flat 2D plane) + strict 3D spherical collision separation
  const zs = engA.nodes.map((nd) => nd.z);
  const zSpread = Math.max(...zs) - Math.min(...zs);
  assert.ok(zSpread > 25, `Expected true 3D Z-axis spread > 25, got ${zSpread.toFixed(2)}`);

  for (let i = 0; i < engA.nodes.length; i++) {
    const a = engA.nodes[i];
    assert.ok(Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.z));
    for (let j = i + 1; j < engA.nodes.length; j++) {
      const b = engA.nodes[j];
      const dist3d = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
      assert.ok(
        dist3d >= a.radius + b.radius,
        `3D spheres ${a.id} & ${b.id} intersected (${dist3d.toFixed(1)} < ${(a.radius + b.radius).toFixed(1)})`,
      );
    }
  }

  // Orphans preserved (zero pruning) & bounded in calm outer 3D shell
  assert.equal(engA.nodes.length, sampleNodes.length);
  for (const oid of ['n:orphan1', 'n:orphan2']) {
    const orp = engA.nodeById.get(oid)!;
    const radial3d = Math.hypot(orp.x, orp.y, orp.z);
    assert.ok(radial3d > 60 && radial3d < 1200, `Orphan ${oid} escaped 3D outer shell (${radial3d.toFixed(1)})`);
  }

  // Bounding sphere finite and positive
  const bs = engA.getBoundingSphere();
  assert.ok(Number.isFinite(bs.radius) && bs.radius > 40);
});

test('12. 3D elastic drag propagation, 3D trimmed Bezier binormal separation, and Reduced FX synchronous pre-settle', () => {
  const md = '# Abyssal Core\n## Emptiness\n- Field of Śūnyatā\n## Groundless Ground';
  const model = buildCanonicalFromMarkdown(parseMarkdownHierarchy(md, { sourcePath: 'vault/drag3d.md' }));

  // Reduced motion pre-settles synchronously to EQUILIBRIUM on construction
  const staticEng = new CosmicPhysicsEngine3D(model, { seed: CANONICAL_LAYOUT_SEED, reducedMotion: true });
  assert.equal(staticEng.getStatus(), 'EQUILIBRIUM');

  // Elastic 3D drag pulls connected neighbors across all 3 axes
  const eng = new CosmicPhysicsEngine3D(model, { seed: CANONICAL_LAYOUT_SEED });
  eng.settleSynchronously(160);
  const root = eng.nodeById.get(model.rootId!)!;
  const neighbor = eng.nodes.find((nd) => nd.id !== root.id)!;
  const before = { x: neighbor.x, y: neighbor.y, z: neighbor.z };

  eng.startDrag(root.id, root.x + 150, root.y + 90, root.z + 140);
  eng.moveDrag(root.id, root.x + 210, root.y + 120, root.z + 180);
  for (let i = 0; i < 24; i++) eng.tick(1, 60);

  const delta3d = Math.hypot(neighbor.x - before.x, neighbor.y - before.y, neighbor.z - before.z);
  assert.ok(delta3d > 1.5, `Expected 3D drag to propagate to neighbor (delta3d=${delta3d.toFixed(2)})`);
  eng.endDrag(root.id, false);

  // 3D Trimmed Bezier conduit perimeter trimming + parallel binormal separation
  const gPos = computeTrimmedBezier3D(0, 0, 0, 12, 220, 40, -60, 12, 24);
  const gNeg = computeTrimmedBezier3D(0, 0, 0, 12, 220, 40, -60, 12, -24);

  const startClearance = Math.hypot(gPos.x0, gPos.y0, gPos.z0);
  const endClearance = Math.hypot(gPos.x1 - 220, gPos.y1 - 40, gPos.z1 + 60);
  assert.ok(startClearance > 12 && endClearance > 12, '3D Bezier endpoints must trim cleanly outside sphere perimeters');

  const midPos = evaluateBezier3D(gPos, 0.5);
  const midNeg = evaluateBezier3D(gNeg, 0.5);
  const sep = Math.hypot(midPos.x - midNeg.x, midPos.y - midNeg.y, midPos.z - midNeg.z);
  assert.ok(sep > 18, `3D parallel Bezier curves collided (sep=${sep.toFixed(2)})`);

  // End tangent normalized for ConeGeometry arrowhead orientation
  const tanLen = Math.hypot(gPos.endTanX, gPos.endTanY, gPos.endTanZ);
  assert.ok(Math.abs(tanLen - 1) < 1e-5);
});

test('13. solveProjectedLabels3D: clips behind-camera NDC, enforces priority + depth tie-break, zero overlap, and Auto/All/Minimal modes', () => {
  const candidates: ProjectedLabelCandidate3D[] = [
    { id: 'n:behind', text: 'Behind Camera', sx: 400, sy: 300, ndcZ: 1.4, width: 90, height: 20, priority: 900, isActive: false, isCollapsedPill: false, isHub: true, forceShow: true, accentHex: '#38E8FF' },
    { id: 'n:deep', text: 'Deep Background', sx: 500, sy: 300, ndcZ: 0.85, width: 100, height: 20, priority: 100, isActive: false, isCollapsedPill: false, isHub: false, forceShow: false, accentHex: '#F5B041' },
    { id: 'n:near', text: 'Near Foreground', sx: 502, sy: 301, ndcZ: 0.15, width: 100, height: 20, priority: 100, isActive: false, isCollapsedPill: false, isHub: false, forceShow: false, accentHex: '#F5B041' },
    { id: 'n:selected', text: 'Selected Hub', sx: 200, sy: 200, ndcZ: 0.3, width: 110, height: 22, priority: 1000, isActive: true, isCollapsedPill: false, isHub: true, forceShow: true, accentHex: '#38E8FF' },
    { id: 'n:far-general', text: 'Distant Concept', sx: 900, sy: 500, ndcZ: 0.5, width: 100, height: 20, priority: 80, isActive: false, isCollapsedPill: false, isHub: false, forceShow: false, accentHex: '#60A5FA' },
  ];

  const autoPlaced = solveProjectedLabels3D(candidates, { mode: 'auto' });
  // Behind-camera node clipped
  assert.equal(autoPlaced.some((p) => p.id === 'n:behind'), false);
  // Nearer foreground node beats deeper background node of equal priority at overlapping screen coords
  assert.equal(autoPlaced.some((p) => p.id === 'n:near'), true);
  assert.equal(autoPlaced.some((p) => p.id === 'n:deep'), false);
  assert.equal(autoPlaced[0].id, 'n:selected');

  // Minimal hides non-hub general nodes
  const minPlaced = solveProjectedLabels3D(candidates, { mode: 'minimal' });
  assert.equal(minPlaced.some((p) => p.id === 'n:far-general'), false);
  assert.equal(minPlaced.some((p) => p.id === 'n:selected'), true);

  // All mode micro-nudges so more labels survive with zero overlap
  const allPlaced = solveProjectedLabels3D(candidates, { mode: 'all' });
  assert.ok(allPlaced.length >= autoPlaced.length);
  assert.ok(allPlaced.length > minPlaced.length);
  for (let i = 0; i < allPlaced.length; i++) {
    for (let j = i + 1; j < allPlaced.length; j++) {
      const a = allPlaced[i].box;
      const b = allPlaced[j].box;
      const overlaps = !(a.x1 < b.x0 || a.x0 > b.x1 || a.y1 < b.y0 || a.y0 > b.y1);
      assert.equal(overlaps, false, `3D projected labels overlapped: ${allPlaced[i].id} & ${allPlaced[j].id}`);
    }
  }
});



