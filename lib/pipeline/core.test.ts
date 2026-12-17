import test from 'node:test';
import assert from 'node:assert/strict';
import {
  codepointToUtf16Index,
  computeEdgeId,
  findCodepointRange,
  normalizeNFC,
  sliceByCodepoints,
  utf16ToCodepointIndex,
  verifySpan,
} from './verify';
import { segmentText, detectBinaryOrScannedPdf } from './segment';
import { harvestQuotes } from './harvest';
import { computeDiscourseCooccurrence } from './cooccurrence';
import { runWriteInvariants } from './invariants';
import { routeQuery, scoreHybridCandidate } from '../retrieval';
import {
  EDGE_TYPES,
  NODE_TYPES,
  SCHEMA_VERSION,
  defaultDataForNode,
  isValidEdgeType,
  isValidNodeType,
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

const SAMPLE_TEXT = `# On Nothingness and Sunyata

Nishitani examines Nietzschean nihilism through the standpoint of sunyata.

> Nihilism, for Nietzsche, is not a conclusion but a horizon that withdraws as it is approached, and this withdrawal is itself the sign of a question left unasked.

Later he notes that "emptiness is not a vacuum standing over against being, but the field on which being appears."
`;

test('Schema 2.0.0 closed enumerations include 14 node types and 20 edge types', () => {
  assert.equal(SCHEMA_VERSION, '2.0.0');
  assert.equal(NODE_TYPES.length, 14);
  assert.equal(EDGE_TYPES.length, 20);
  assert.equal(isValidNodeType('paradox'), true);
  assert.equal(isValidNodeType('decision'), true);
  assert.equal(isValidEdgeType('SLICED_FROM'), true);
  assert.equal(isValidEdgeType('EDITION_OF'), true);
  assert.equal(isValidEdgeType('HAS_POLE'), true);
  assert.equal(isValidEdgeType('CONTRASTS'), true);
  assert.equal(isValidEdgeType('related_to'), false);
  assert.equal(isValidEdgeType('associated_with'), false);
  assert.equal(isValidEdgeType('connected_to'), false);
});

test('EC-29 Canonical Offset Law: Unicode NFC codepoint slicing across Greek, Sanskrit IAST, CJK, and surrogate pairs', () => {
  // Includes combining mark (NFD decomposed e + acute), polytonic Greek, Sanskrit IAST, CJK, and U+10300 (surrogate pair in UTF-16)
  const rawNfd = 'Cafe\u0301 \u{10300} \u03c4\u1f78 \u03bc\u1f74 \u1f44\u03bd — śūnyatā (道元 / 空) — non-being.';
  const target = 'śūnyatā (道元 / 空)';
  const range = findCodepointRange(rawNfd, target);
  assert.ok(range, 'Expected to locate multi-script target in NFC codepoints');

  const sliced = sliceByCodepoints(rawNfd, range.start, range.end);
  assert.equal(sliced, normalizeNFC(target));

  // Verify UTF-16 vs codepoint index divergence caused by surrogate pair U+10300
  const nfc = normalizeNFC(rawNfd);
  const utf16Start = codepointToUtf16Index(nfc, range.start);
  assert.ok(utf16Start > range.start, 'UTF-16 index must exceed codepoint index after U+10300 surrogate pair');
  assert.equal(utf16ToCodepointIndex(nfc, utf16Start), range.start);

  // verifySpan must accept exact NFC codepoint range and reject raw UTF-16 offset mismatch
  const verified = verifySpan(rawNfd, range.start, range.end, target);
  assert.equal(verified.ok, true);
  assert.equal(verified.slice, normalizeNFC(target));

  const wrongUtf16Attempt = verifySpan(rawNfd, utf16Start, utf16Start + target.length, target);
  assert.equal(wrongUtf16Attempt.ok, false);
});

test('verifySpan slices exact substring and rejects paraphrases (EC-07)', () => {
  const quote =
    'Nihilism, for Nietzsche, is not a conclusion but a horizon that withdraws as it is approached, and this withdrawal is itself the sign of a question left unasked.';
  const range = findCodepointRange(SAMPLE_TEXT, quote);
  assert.ok(range);

  const exact = verifySpan(SAMPLE_TEXT, range.start, range.end, quote);
  assert.equal(exact.ok, true);
  assert.equal(exact.slice, quote);

  const paraphrase =
    'Nihilism is not a conclusion but a horizon that withdraws as it is approached.';
  const failed = verifySpan(SAMPLE_TEXT, range.start, range.end, paraphrase);
  assert.equal(failed.ok, false);
  assert.match(failed.reason ?? '', /Span mismatch/);

  const oob = verifySpan(SAMPLE_TEXT, -1, 10);
  assert.equal(oob.ok, false);
});

test('segmentText tracks heading paths and flags too_short sources (EC-02)', () => {
  const shortRes = segmentText('Too brief.');
  assert.equal(shortRes.deficiency, 'too_short');
  assert.equal(shortRes.segments.length, 0);

  const validRes = segmentText(SAMPLE_TEXT);
  assert.equal(validRes.deficiency, null);
  assert.ok(validRes.segments.length >= 2);
  assert.equal(validRes.segments[0].heading_path, 'On Nothingness and Sunyata');
});

test('detectBinaryOrScannedPdf flags PDF without text layer as ocr_required (EC-01)', () => {
  const fakePdf = Buffer.from('%PDF-1.7\n1 0 obj << /Type /Page >> endobj\n%%EOF', 'latin1');
  const check = detectBinaryOrScannedPdf(fakePdf, 'application/pdf');
  assert.equal(check.refuse, true);
  assert.equal(check.status, 'ocr_required');
});

test('harvestQuotes deterministically extracts verified blockquotes and quoted sentences in NFC codepoints', () => {
  const quotes = harvestQuotes('src:test1234', SAMPLE_TEXT);
  assert.equal(quotes.length, 2);
  assert.equal(quotes[0].verified, true);
  assert.equal(sliceByCodepoints(SAMPLE_TEXT, quotes[0].start, quotes[0].end), quotes[0].text);
  assert.equal(sliceByCodepoints(SAMPLE_TEXT, quotes[1].start, quotes[1].end), quotes[1].text);
});

test('computeEdgeId is deterministic for identical inputs (EC-28)', () => {
  const id1 = computeEdgeId('sha9f2c', 100, 240, 'CRITIQUES', 'thn:nishitani', 'pos:nihilism');
  const id2 = computeEdgeId('sha9f2c', 100, 240, 'CRITIQUES', 'thn:nishitani', 'pos:nihilism');
  assert.equal(id1, id2);
  assert.ok(id1.startsWith('e:'));
});

test('computeDiscourseCooccurrence separates Layer B with window size and weight', () => {
  const repeated =
    'sunyata emptiness nihilism sunyata emptiness nihilism sunyata emptiness field being sunyata emptiness';
  const edges = computeDiscourseCooccurrence('src:test1234', repeated, 6);
  assert.ok(edges.length > 0);
  const pair = edges.find((e) => e.term_a === 'emptiness' && e.term_b === 'sunyata');
  assert.ok(pair);
  assert.equal(pair.window_size, 6);
  assert.ok(pair.weight >= 3);
});

test('runWriteInvariants enforces all 10 Stage-5 invariants including Paradox (8), Distinction (9), and EC-35 Metadata Escape Hatch (10)', () => {
  const sourceIds = new Set(['src:1']);
  const nodes: GraphNodeRecord[] = [
    {
      id: 'thn:a',
      type: 'thinker',
      label: 'Thinker A',
      canonical_key: 'thinker-a',
      data: { ...defaultDataForNode('thinker', 'Thinker A'), related_to: ['thn:b'] }, // EC-35 violation
      provisional: false,
      retired: false,
      schema: SCHEMA_VERSION,
      created_at: '2026-11-27T00:00:00Z',
      superseded_by: null,
    },
    {
      id: 'thn:b',
      type: 'thinker',
      label: 'Thinker B',
      canonical_key: 'thinker-b',
      data: defaultDataForNode('thinker', 'Thinker B'),
      provisional: false,
      retired: false,
      schema: SCHEMA_VERSION,
      created_at: '2026-11-27T00:00:00Z',
      superseded_by: null,
    },
    {
      id: 'prx:broken',
      type: 'paradox',
      label: 'Broken Paradox',
      canonical_key: 'broken-paradox',
      data: {
        ...defaultDataForNode('paradox', 'Broken Paradox'),
        resolution_blocked: false, // Invariant 8 violation + missing 2 HAS_POLE edges
      },
      provisional: false,
      retired: false,
      schema: SCHEMA_VERSION,
      created_at: '2026-11-27T00:00:00Z',
      superseded_by: null,
    },
    {
      id: 'dst:broken',
      type: 'distinction',
      label: 'Broken Distinction',
      canonical_key: 'broken-distinction',
      data: defaultDataForNode('distinction', 'Broken Distinction'), // Invariant 9 violation: 0 CONTRASTS edges instead of 2
      provisional: false,
      retired: false,
      schema: SCHEMA_VERSION,
      created_at: '2026-11-27T00:00:00Z',
      superseded_by: null,
    },
  ];

  const badEdges: GraphEdgeRecord[] = [
    {
      id: 'e:unverified',
      type: 'CRITIQUES',
      from: 'thn:a',
      to: 'thn:b',
      status: 'textual',
      evidence: [],
      warrant: null,
      scope_note: null,
      contest_note: null,
      confidence: 0.9,
      extractor: TEST_EXTRACTOR,
      schema: SCHEMA_VERSION,
      created_at: '2026-11-27T00:00:00Z',
      supersedes: null,
    },
    {
      id: 'e:resonate-no-scope',
      type: 'RESONATES_WITH',
      from: 'thn:a',
      to: 'thn:b',
      status: 'editorial',
      evidence: [],
      warrant: 'Editorial comparison',
      scope_note: null,
      contest_note: null,
      confidence: 0.7,
      extractor: TEST_EXTRACTOR,
      schema: SCHEMA_VERSION,
      created_at: '2026-11-27T00:00:00Z',
      supersedes: null,
    },
    {
      id: 'e:cycle1',
      type: 'INFLUENCED_BY',
      from: 'thn:a',
      to: 'thn:b',
      status: 'inferential',
      evidence: [],
      warrant: 'A influenced by B',
      scope_note: null,
      contest_note: null,
      confidence: 0.7,
      extractor: TEST_EXTRACTOR,
      schema: SCHEMA_VERSION,
      created_at: '2026-11-27T00:00:00Z',
      supersedes: null,
    },
    {
      id: 'e:cycle2',
      type: 'INFLUENCED_BY',
      from: 'thn:b',
      to: 'thn:a',
      status: 'inferential',
      evidence: [],
      warrant: 'B influenced by A',
      scope_note: null,
      contest_note: null,
      confidence: 0.7,
      extractor: TEST_EXTRACTOR,
      schema: SCHEMA_VERSION,
      created_at: '2026-11-27T00:00:00Z',
      supersedes: null,
    },
  ];

  const audit = runWriteInvariants({ nodes, edges: badEdges, sourceIds });
  assert.equal(audit.passed, false);
  const codes = new Set(audit.violations.map((v) => v.code));
  assert.ok(codes.has('UNVERIFIED_TEXTUAL_EDGE'));
  assert.ok(codes.has('MISSING_SCOPE_NOTE'));
  assert.ok(codes.has('INFLUENCED_BY_CYCLE'));
  assert.ok(codes.has('PARADOX_MALFORMED'));
  assert.ok(codes.has('DISTINCTION_MALFORMED'));
  assert.ok(codes.has('METADATA_ESCAPE_HATCH'));
});

test('Adaptive Query Routing Gate & 5-Signal Hybrid Scoring obey fast/deep routing, historical_neutral, and epistemic ordering', () => {
  const fastRoute = routeQuery('Meister Eckhart sermon', 'auto');
  assert.equal(fastRoute.path, 'fast');

  const deepParadox = routeQuery('Resolve the paradox between emptiness and being', 'auto');
  assert.equal(deepParadox.path, 'deep');
  assert.ok(deepParadox.reasons.some((r) => /Paradox/i.test(r)));

  const forcedFast = routeQuery('Resolve the paradox between emptiness and being', 'fast');
  assert.equal(forcedFast.path, 'fast');

  const nowMs = Date.parse('2026-11-27T12:00:00Z');
  const textualScore = scoreHybridCandidate({
    candidateId: 'e:textual',
    label: 'Textual Claim',
    kind: 'edge',
    queryText: 'sunyata emptiness',
    substantiveTokens: ['sunyata', 'emptiness'],
    candidateText: 'sunyata emptiness field of being',
    graphCentrality: 0.8,
    createdAtIso: '2026-10-01T00:00:00Z',
    status: 'textual',
    historicalNeutral: true,
    nowMs,
  });

  const editorialScore = scoreHybridCandidate({
    candidateId: 'e:editorial',
    label: 'Editorial Claim',
    kind: 'edge',
    queryText: 'sunyata emptiness',
    substantiveTokens: ['sunyata', 'emptiness'],
    candidateText: 'sunyata emptiness field of being',
    graphCentrality: 0.8,
    createdAtIso: '2026-11-27T11:00:00Z',
    status: 'editorial',
    historicalNeutral: true,
    nowMs,
  });

  // historical_neutral zeros out s_rec so older textual evidence outranks newer editorial claim
  assert.equal(textualScore.s_rec, 0);
  assert.equal(editorialScore.s_rec, 0);
  assert.ok(textualScore.s_ep > editorialScore.s_ep);
  assert.ok(textualScore.total > editorialScore.total);

  // With historical_neutral = false, recency is positive and higher for newer records
  const withRecency = scoreHybridCandidate({
    candidateId: 'e:recent',
    label: 'Recent Claim',
    kind: 'edge',
    queryText: 'sunyata emptiness',
    substantiveTokens: ['sunyata', 'emptiness'],
    candidateText: 'sunyata emptiness field of being',
    graphCentrality: 0.8,
    createdAtIso: '2026-11-27T11:00:00Z',
    status: 'textual',
    historicalNeutral: false,
    nowMs,
  });
  assert.ok(withRecency.s_rec > 0.9);
});

test('S02 sliceAndVerifySpan enforces SHA-256 integrity, BOM stripping, astral Unicode triple coordinates, and anchor matching', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { sha256Hex, sliceAndVerifySpan } = await import('./verify');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindgraph-s02-'));
  const filePath = path.join(tmpDir, 'astral.txt');
  const payload = '\uFEFF𝔖𝔢𝔦𝔫 und 無 — τὸ τί ἦν εἶναι (śūnyatā)';
  const buf = Buffer.from(payload, 'utf8');
  fs.writeFileSync(filePath, buf);
  const sha = sha256Hex(buf);

  const strippedNfc = payload.replace(/^\uFEFF/, '').normalize('NFC');
  const target = 'τὸ τί ἦν εἶναι';
  const range = findCodepointRange(strippedNfc, target);
  assert.ok(range, 'Expected to locate polytonic Greek span after astral Fraktur characters');

  const okRes = await sliceAndVerifySpan({
    sourceId: 'src:astral-test',
    vaultFilePath: filePath,
    expectedSha256: sha,
    cpStart: range.start,
    cpEnd: range.end,
    expectedAnchorPrefix: 'τὸ τί',
  });
  assert.equal(okRes.verified, true);
  if (okRes.verified) {
    assert.equal(okRes.verbatimText, target.normalize('NFC'));
    // Four astral Fraktur characters (𝔖𝔢𝔦𝔫) each take 2 UTF-16 code units -> utf16Start must exceed cpStart by 4
    assert.equal(okRes.utf16Start - okRes.cpStart, 4);
    assert.ok(okRes.utf8ByteStart > okRes.utf16Start);
  }

  const badAnchor = await sliceAndVerifySpan({
    sourceId: 'src:astral-test',
    vaultFilePath: filePath,
    expectedSha256: sha,
    cpStart: range.start,
    cpEnd: range.end,
    expectedAnchorPrefix: 'wrong prefix',
  });
  assert.equal(badAnchor.verified, false);
  if (!badAnchor.verified) {
    assert.equal(badAnchor.reason, 'anchor_mismatch');
  }

  const badHash = await sliceAndVerifySpan({
    sourceId: 'src:astral-test',
    vaultFilePath: filePath,
    expectedSha256: '0'.repeat(64),
    cpStart: range.start,
    cpEnd: range.end,
  });
  assert.equal(badHash.verified, false);
  if (!badHash.verified) {
    assert.equal(badHash.reason, 'vault_hash_mismatch');
  }

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('S04 EC-35 recursive metadata scanner blocks nested untyped relation smuggling and S16 EC-22 blocks vault-notes traversal', async () => {
  const { findForbiddenMetadataKey } = await import('./invariants');
  const { writeApprovedVaultNote } = await import('../store/vault');

  assert.equal(
    findForbiddenMetadataKey({ safe: { nested: [{ links_to: ['cpt:x'] }] } }),
    'safe.nested[0].links_to',
  );
  assert.equal(
    findForbiddenMetadataKey({ annotations: { deep: { extra_relations: [] } } }),
    'annotations.deep.extra_relations',
  );
  assert.equal(findForbiddenMetadataKey({ gloss: 'clean metadata', tags: ['apophatic'] }), null);

  assert.throws(
    () => writeApprovedVaultNote('../escape.md', 'malicious write'),
    /Path traversal rejected/,
  );
  assert.throws(
    () => writeApprovedVaultNote('/etc/passwd', 'malicious write'),
    /Path traversal rejected/,
  );
});
