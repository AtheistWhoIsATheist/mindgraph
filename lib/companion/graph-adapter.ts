import type { GraphAnalyticsResult } from '../analytics/graph';
import type { GraphEdgeRecord, GraphNodeRecord } from '../schema';
import type { GraphLensFilter, HermeneuticMode } from './types';

export interface HyperedgeBridge {
  id: string;
  relType: string;
  label: string;
  members: string[];
  summary: string;
  sourceEdgeIds: string[];
}

export interface PillarSummary {
  id: string;
  label: string;
  nodeCount: number;
  summary: string;
}

export interface GraphSnapshot {
  graphRev: string;
  conceptualNodes: GraphNodeRecord[];
  conceptualEdges: GraphEdgeRecord[];
  nodeMap: Map<string, GraphNodeRecord>;
  pillars: PillarSummary[];
  nodeToPillar: Map<string, string>;
  hyperedgeBridges: HyperedgeBridge[];
  degrees: Record<string, number>;
}

export interface ActiveGraphContextState {
  mode: HermeneuticMode;
  autoSync: boolean;
  activeNodeId: string | null;
  selectedEdgeId: string | null;
  zoom: number;
  activeLens: GraphLensFilter | null;
  visibleNodeCount: number;
  searchQuery?: string;
}

/**
 * Deterministic FNV-1a 32-bit hex hash (zero Node crypto dependency so it runs identically on client & server).
 */
export function deterministicHashHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Sanitizes Markmap / HTML / untrusted node notes before embedding into XML envelopes:
 * 1. Converts <br> / block boundaries to spaces and strips raw HTML tags.
 * 2. Neutralizes XML delimiter tags (</graph_context>, </ontology_index>, </user_input>, <system>, ]]>).
 * 3. Escapes all XML entities (&, <, >, ", ').
 */
export function sanitizeGraphText(raw: unknown, maxChars?: number): string {
  if (raw == null) return '';
  let text = String(raw);
  // Normalize HTML breaks/tags before XML escaping
  text = text
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/?(span|div|p|code|pre|strong|em|b|i|a|ul|ol|li|h[1-6])\b[^>]*>/gi, ' ')
    .replace(/\]\]>/g, ']] >')
    .replace(/<\/?(graph_context|ontology_index|user_input|system_instructions|system|override)\b[^>]*>/gi, (m) =>
      `[inert:${m.replace(/[<>]/g, '')}]`,
    )
    .replace(/\s+/g, ' ')
    .trim();

  if (maxChars && text.length > maxChars) {
    text = `${text.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
  }

  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Extracts readable scholarly notes from any Schema 2.0.0 node's data payload.
 */
export function extractNodeNotes(node: GraphNodeRecord): string {
  const d = node.data ?? {};
  const parts: string[] = [];
  for (const key of ['gloss', 'thesis', 'question', 'statement', 'why_unresolvable', 'collapse_mode', 'conclusion', 'text', 'dates', 'period', 'region']) {
    const val = d[key];
    if (typeof val === 'string' && val.trim()) {
      parts.push(val.trim());
    }
  }
  if (d.apophatic_guard === true) {
    parts.push('[apophatic_guard: non-substantialist term resisting positive reification]');
  }
  if (d.resolution_blocked === true) {
    parts.push('[resolution_blocked: irreducible paradox preserved]');
  }
  return parts.join(' · ') || `${node.type} node in Nihiltheos Ω.`;
}

/**
 * Builds a deterministic, adapter-wrapped GraphSnapshot from Schema 2.0.0 nodes, edges, and analytics.
 * Synthesizes n-ary hyperedge clusters from paradox (`HAS_POLE`), distinction (`CONTRASTS`), and
 * cross-tradition comparative bridges (`RESONATES_WITH`, `INCOMMENSURABLE_WITH`, `RECASTS`, `CRITIQUES`).
 */
export function buildGraphSnapshot(
  allNodes: GraphNodeRecord[],
  allEdges: GraphEdgeRecord[],
  analytics: GraphAnalyticsResult,
): GraphSnapshot {
  const conceptualNodes = allNodes
    .filter((n) => !n.retired && n.type !== 'quote' && n.type !== 'source' && n.type !== 'decision')
    .sort((a, b) => a.id.localeCompare(b.id));

  const nodeMap = new Map(conceptualNodes.map((n) => [n.id, n]));
  const conceptualEdges = allEdges
    .filter((e) => !e.retired && nodeMap.has(e.from) && nodeMap.has(e.to))
    .sort((a, b) => a.id.localeCompare(b.id));

  // Build deterministic pillar taxonomy from communities
  const nodeToPillar = new Map<string, string>();
  const pillars: PillarSummary[] = analytics.communities.map((comm) => {
    const pid = `p_${comm.id}`;
    for (const memberId of comm.memberIds) {
      if (nodeMap.has(memberId)) {
        nodeToPillar.set(memberId, pid);
      }
    }
    return {
      id: pid,
      label: comm.name,
      nodeCount: comm.memberIds.filter((id) => nodeMap.has(id)).length,
      summary: `Anchor: ${nodeMap.get(comm.anchorNodeId)?.label ?? comm.anchorNodeId}; distinctive term: ${comm.distinctiveTerm}; internal density ${comm.internalDensity.toFixed(2)}.`,
    };
  });

  for (const n of conceptualNodes) {
    if (!nodeToPillar.has(n.id)) {
      nodeToPillar.set(n.id, 'p_unassigned');
    }
  }

  // Synthesize n-ary Hyperedge Bridges from Paradox poles, Distinction contrasts, and cross-tradition comparative edges
  const hyperedgeBridges: HyperedgeBridge[] = [];

  for (const n of conceptualNodes) {
    if (n.type === 'paradox') {
      const poleEdges = conceptualEdges.filter((e) => e.from === n.id && e.type === 'HAS_POLE');
      if (poleEdges.length >= 2) {
        hyperedgeBridges.push({
          id: `he_${n.id}`,
          relType: 'paradox_poles',
          label: `Paradox Cluster: ${n.label}`,
          members: [n.id, ...poleEdges.map((e) => e.to)],
          summary: extractNodeNotes(n),
          sourceEdgeIds: poleEdges.map((e) => e.id),
        });
      }
    } else if (n.type === 'distinction') {
      const contrastEdges = conceptualEdges.filter((e) => e.from === n.id && e.type === 'CONTRASTS');
      if (contrastEdges.length >= 2) {
        hyperedgeBridges.push({
          id: `he_${n.id}`,
          relType: 'distinction_contrast',
          label: `Distinction Cluster: ${n.label}`,
          members: [n.id, ...contrastEdges.map((e) => e.to)],
          summary: extractNodeNotes(n),
          sourceEdgeIds: contrastEdges.map((e) => e.id),
        });
      }
    }
  }

  // Add cross-pillar / comparative relational bridges
  for (const e of conceptualEdges) {
    const pFrom = nodeToPillar.get(e.from);
    const pTo = nodeToPillar.get(e.to);
    const isComparative =
      e.type === 'RESONATES_WITH' ||
      e.type === 'INCOMMENSURABLE_WITH' ||
      e.type === 'RECASTS' ||
      e.type === 'CRITIQUES' ||
      e.type === 'CONTRADICTS';
    if (isComparative || (pFrom && pTo && pFrom !== pTo)) {
      const fromLabel = nodeMap.get(e.from)?.label ?? e.from;
      const toLabel = nodeMap.get(e.to)?.label ?? e.to;
      hyperedgeBridges.push({
        id: e.id,
        relType: e.type,
        label: `${fromLabel} —[${e.type}]→ ${toLabel}`,
        members: [e.from, e.to],
        summary: [e.status, e.warrant, e.scope_note, e.contest_note].filter(Boolean).join(' · ') || `${e.type} (${e.status})`,
        sourceEdgeIds: [e.id],
      });
    }
  }

  hyperedgeBridges.sort((a, b) => a.id.localeCompare(b.id));

  // Content-hash graph_rev so <ontology_index> stays byte-identical until canonical graph mutates
  const revSeed = [
    ...conceptualNodes.map((n) => `${n.id}:${n.type}:${n.label}`),
    '|',
    ...conceptualEdges.map((e) => `${e.id}:${e.type}:${e.from}:${e.to}:${e.status}`),
  ].join('\n');
  const graphRev = deterministicHashHex(revSeed);

  return {
    graphRev,
    conceptualNodes,
    conceptualEdges,
    nodeMap,
    pillars,
    nodeToPillar,
    hyperedgeBridges,
    degrees: analytics.degrees,
  };
}

/**
 * Serializes the byte-stable leading <ontology_index> block (sorted id ASC)
 * designed to maximize Gemini 4.x Implicit Prefix Caching hits across multi-turn sessions.
 */
export function serializeOntologyIndex(snapshot: GraphSnapshot): string {
  const pillarLines = snapshot.pillars
    .map(
      (p) =>
        `    <pillar id="${sanitizeGraphText(p.id)}" label="${sanitizeGraphText(p.label, 80)}" node_count="${p.nodeCount}" summary="${sanitizeGraphText(p.summary, 180)}"/>`,
    )
    .join('\n');

  const edgeTypeCounts = new Map<string, number>();
  for (const e of snapshot.conceptualEdges) {
    edgeTypeCounts.set(e.type, (edgeTypeCounts.get(e.type) ?? 0) + 1);
  }
  const edgeOntLines = Array.from(edgeTypeCounts.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([type, count]) => `    <edge_type name="${sanitizeGraphText(type)}" count="${count}"/>`)
    .join('\n');

  const tsvRows = snapshot.conceptualNodes
    .map((n) => {
      const pid = snapshot.nodeToPillar.get(n.id) ?? 'p_unassigned';
      return `${sanitizeGraphText(n.id)}\t${sanitizeGraphText(pid)}\t${sanitizeGraphText(n.type)}\t${sanitizeGraphText(n.label, 80)}`;
    })
    .join('\n');

  return [
    `<ontology_index version="2.0" graph_rev="${snapshot.graphRev}" total_nodes="${snapshot.conceptualNodes.length}" total_edges="${snapshot.conceptualEdges.length}" total_hyperedges="${snapshot.hyperedgeBridges.length}" data_trust="inert_ontology_data">`,
    `  <pillar_taxonomy>`,
    pillarLines,
    `  </pillar_taxonomy>`,
    `  <edge_ontology>`,
    edgeOntLines,
    `  </edge_ontology>`,
    `  <node_index format="tsv" columns="node_id,pillar_id,node_type,escaped_label">`,
    tsvRows,
    `  </node_index>`,
    `</ontology_index>`,
  ].join('\n');
}

/**
 * Serializes the dynamic per-turn <graph_context> envelope bounded to ~1,800 tokens (~7,200 chars)
 * using 4-tier priority packing. Cold-start unselected states emit status="none" with top pillar hubs.
 */
export function serializeGraphContext(
  snapshot: GraphSnapshot,
  activeState: ActiveGraphContextState,
  budgetChars = 7200,
): string {
  const activeNode = activeState.activeNodeId ? snapshot.nodeMap.get(activeState.activeNodeId) ?? null : null;

  // Build adjacency for 1-hop and 2-hop ego-network traversal
  const adj = new Map<string, Array<{ neighborId: string; edge: GraphEdgeRecord }>>();
  for (const n of snapshot.conceptualNodes) adj.set(n.id, []);
  for (const e of snapshot.conceptualEdges) {
    adj.get(e.from)?.push({ neighborId: e.to, edge: e });
    adj.get(e.to)?.push({ neighborId: e.from, edge: e });
  }

  // Active Focus XML (Tier 1)
  let activeFocusXml: string;
  let lineageXml = '  <lineage_path/>';
  const hop1Ids = new Set<string>();
  const hop2Ids = new Set<string>();
  const hopRelMap = new Map<string, string>();

  if (activeNode) {
    const pillar = snapshot.nodeToPillar.get(activeNode.id) ?? 'p_unassigned';
    const notes = extractNodeNotes(activeNode);
    activeFocusXml = [
      `  <active_focus status="selected" node_id="${sanitizeGraphText(activeNode.id)}" node_type="${sanitizeGraphText(activeNode.type)}" pillar="${sanitizeGraphText(pillar)}" provisional="${activeNode.provisional ? 'true' : 'false'}">`,
      `    <label>${sanitizeGraphText(activeNode.label, 120)}</label>`,
      `    <notes>${sanitizeGraphText(notes, 800)}</notes>`,
      `  </active_focus>`,
    ].join('\n');

    // Derive lineage path via tradition -> thinker/parent -> activeNode
    const steps: Array<{ depth: number; id: string; label: string }> = [];
    const tradIds = Array.isArray(activeNode.data?.tradition_ids)
      ? (activeNode.data.tradition_ids as string[])
      : [];
    const firstTrad = tradIds.map((tid) => snapshot.nodeMap.get(tid)).find(Boolean);
    if (firstTrad && firstTrad.id !== activeNode.id) {
      steps.push({ depth: 0, id: firstTrad.id, label: firstTrad.label });
    }
    const incoming = snapshot.conceptualEdges.find(
      (e) => e.to === activeNode.id && (e.type === 'DEVELOPS' || e.type === 'INFLUENCED_BY' || e.type === 'HAS_POLE' || e.type === 'CONTRASTS'),
    );
    if (incoming && incoming.from !== firstTrad?.id && incoming.from !== activeNode.id) {
      const parent = snapshot.nodeMap.get(incoming.from);
      if (parent) steps.push({ depth: steps.length, id: parent.id, label: parent.label });
    }
    steps.push({ depth: steps.length, id: activeNode.id, label: activeNode.label });

    lineageXml = [
      `  <lineage_path>`,
      ...steps.map(
        (s) =>
          `    <step depth="${s.depth}" node_id="${sanitizeGraphText(s.id)}" label="${sanitizeGraphText(s.label, 90)}"/>`,
      ),
      `  </lineage_path>`,
    ].join('\n');

    // Collect 1-hop and 2-hop neighbors
    for (const item of adj.get(activeNode.id) ?? []) {
      if (item.neighborId !== activeNode.id) {
        hop1Ids.add(item.neighborId);
        if (!hopRelMap.has(item.neighborId)) {
          hopRelMap.set(item.neighborId, `${item.edge.type}:${item.edge.status}`);
        }
      }
    }
    for (const h1 of hop1Ids) {
      for (const item of adj.get(h1) ?? []) {
        if (item.neighborId !== activeNode.id && !hop1Ids.has(item.neighborId)) {
          hop2Ids.add(item.neighborId);
          if (!hopRelMap.has(item.neighborId)) {
            hopRelMap.set(item.neighborId, `2hop_via_${h1}:${item.edge.type}`);
          }
        }
      }
    }
  } else {
    activeFocusXml = `  <active_focus status="none" node_id="" pillar="" depth="0"><label>No single node selected (global corpus view)</label><notes>Cold-start overview: inspect pillar hubs and high-degree bridges below.</notes></active_focus>`;
    // Populate ego neighborhood with top pillar hubs (traditions, paradoxes, highest-degree nodes)
    const rankedHubs = [...snapshot.conceptualNodes].sort(
      (a, b) =>
        (b.type === 'paradox' ? 1 : 0) - (a.type === 'paradox' ? 1 : 0) ||
        (snapshot.degrees[b.id] ?? 0) - (snapshot.degrees[a.id] ?? 0) ||
        a.id.localeCompare(b.id),
    );
    for (const hub of rankedHubs.slice(0, 12)) {
      hop1Ids.add(hub.id);
      hopRelMap.set(hub.id, `pillar_hub_deg_${snapshot.degrees[hub.id] ?? 0}`);
    }
  }

  // Order candidate ego-neighborhood nodes by priority tier (Tier 2: hop1 degree DESC -> Tier 4: hop2 degree DESC, id ASC)
  const sortByDeg = (ids: string[]) =>
    ids.sort((a, b) => (snapshot.degrees[b] ?? 0) - (snapshot.degrees[a] ?? 0) || a.localeCompare(b));

  const orderedNeighborIds = [
    ...sortByDeg(Array.from(hop1Ids)),
    ...sortByDeg(Array.from(hop2Ids)),
  ];

  // Select incident hyperedge bridges (or top 5 bridges on cold-start)
  const relevantBridges = activeNode
    ? snapshot.hyperedgeBridges.filter(
        (b) => b.members.includes(activeNode.id) || b.members.some((m) => hop1Ids.has(m)),
      )
    : snapshot.hyperedgeBridges.slice(0, 8);

  const lensSummary = activeState.activeLens
    ? `keyword=${activeState.activeLens.keyword ?? ''};pillars=${(activeState.activeLens.pillarIds ?? []).join(',')};rels=${(activeState.activeLens.relationTypes ?? []).join(',')}`
    : 'none';

  const viewportXml = `  <viewport_state zoom="${activeState.zoom.toFixed(2)}" active_lens="${sanitizeGraphText(lensSummary)}" visible_node_count="${activeState.visibleNodeCount}" selected_edge="${sanitizeGraphText(activeState.selectedEdgeId ?? 'none')}" search_query="${sanitizeGraphText(activeState.searchQuery ?? '', 80)}"/>`;

  const headerLines = [
    `<graph_context rev="${snapshot.graphRev}" auto_sync="${activeState.autoSync ? 'true' : 'false'}" data_trust="inert_ontology_data">`,
    `  <active_mode>${activeState.mode}</active_mode>`,
    activeFocusXml,
    lineageXml,
    viewportXml,
  ];
  const baseOverhead = headerLines.join('\n').length + 180;
  const remainingBudget = Math.max(1200, budgetChars - baseOverhead);
  const nodeBudgetChars = Math.floor(remainingBudget * 0.58);
  const bridgeBudgetChars = remainingBudget - nodeBudgetChars;

  // Pack ego_neighborhood within budget
  const packedNodes: string[] = [];
  let usedNodeChars = 0;
  let truncatedNodes = 0;
  for (const nid of orderedNeighborIds) {
    const n = snapshot.nodeMap.get(nid);
    if (!n) continue;
    const hop = hop1Ids.has(nid) ? 1 : 2;
    const rel = hopRelMap.get(nid) ?? 'neighbor';
    const pillar = snapshot.nodeToPillar.get(nid) ?? 'p_unassigned';
    const line = `    <node id="${sanitizeGraphText(n.id)}" hop="${hop}" type="${sanitizeGraphText(n.type)}" rel="${sanitizeGraphText(rel)}" pillar="${sanitizeGraphText(pillar)}" deg="${snapshot.degrees[n.id] ?? 0}" label="${sanitizeGraphText(n.label, 90)}"/>`;
    if (usedNodeChars + line.length + 1 <= nodeBudgetChars) {
      packedNodes.push(line);
      usedNodeChars += line.length + 1;
    } else {
      truncatedNodes++;
    }
  }

  // Pack hyperedge_bridges within budget
  const packedBridges: string[] = [];
  let usedBridgeChars = 0;
  let truncatedBridges = 0;
  for (const br of relevantBridges) {
    const line = [
      `    <hyperedge id="${sanitizeGraphText(br.id)}" rel_type="${sanitizeGraphText(br.relType)}" label="${sanitizeGraphText(br.label, 100)}">`,
      `      <members>${br.members.map((m) => sanitizeGraphText(m)).join(', ')}</members>`,
      `      <summary>${sanitizeGraphText(br.summary, 220)}</summary>`,
      `    </hyperedge>`,
    ].join('\n');
    if (usedBridgeChars + line.length + 1 <= bridgeBudgetChars) {
      packedBridges.push(line);
      usedBridgeChars += line.length + 1;
    } else {
      truncatedBridges++;
    }
  }

  return [
    ...headerLines,
    `  <ego_neighborhood max_hops="2" truncated_nodes="${truncatedNodes}">`,
    ...packedNodes,
    `  </ego_neighborhood>`,
    `  <hyperedge_bridges count="${packedBridges.length}" truncated_hyperedges="${truncatedBridges}">`,
    ...packedBridges,
    `  </hyperedge_bridges>`,
    `</graph_context>`,
  ].join('\n');
}

/**
 * Deterministic nearest-candidate lookup for tool self-correction when an unknown ID is supplied.
 */
export function findNearestCandidates(
  requestedId: string,
  nodes: GraphNodeRecord[],
  limit = 5,
): Array<{ node_id: string; label: string; type: string }> {
  const needle = requestedId.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const tokens = needle.split(/\s+/).filter(Boolean);

  const scored = nodes.map((n) => {
    const hay = `${n.id} ${n.label} ${n.canonical_key}`.toLowerCase();
    let score = 0;
    if (hay.includes(needle) && needle.length >= 2) score += 10;
    for (const t of tokens) {
      if (hay.includes(t)) score += 3;
    }
    return { node: n, score };
  });

  scored.sort((a, b) => b.score - a.score || a.node.id.localeCompare(b.node.id));
  return scored.slice(0, limit).map(({ node }) => ({
    node_id: node.id,
    label: node.label,
    type: node.type,
  }));
}

/**
 * Deterministically derives 3-4 node-reactive starter chips from the active node, incident bridges, and mode.
 */
export function deriveStarterChips(
  activeNode: GraphNodeRecord | null,
  mode: HermeneuticMode,
  nodes: GraphNodeRecord[],
  edges: GraphEdgeRecord[],
): string[] {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const paradox = nodes.find((n) => n.type === 'paradox');

  if (!activeNode) {
    switch (mode) {
      case 'EXEGESIS':
        return [
          'Unpack Meister Eckhart’s Gottheit vs. Gott distinction and focus its node on the canvas.',
          'Trace Nāgārjuna’s śūnyatā lineage and highlight its core conceptual neighborhood.',
          'Inspect the paradox of emptiness enabling concrete being across the graph.',
        ];
      case 'DIALECTICAL_SYNTHESIS':
        return [
          'Synthesize how Nishitani overcomes Nietzschean nihilism via Heidegger’s Ab-grund and illuminate that path.',
          'Compare Eckhartian Gottheit and Nishitani’s śūnyatā without collapsing their traditions.',
          'Highlight the bridge between Madhyamaka dependent origination and existential groundlessness.',
        ];
      case 'APOPHATIC_INQUIRY':
        return [
          'Apply apophatic unsaying to classical onto-theology and focus the key apophatic anchor.',
          'Strip substantialist illusions from "nothingness" across Heidegger and Nishitani.',
          'Examine how via negativa resists collapsing into privative nihilism.',
        ];
      case 'CARTOGRAPHER':
        return [
          'Audit topological gaps between Eckhart and Kyoto School, and stage a proposal for Kitaro Nishida’s Basho.',
          'Check whether Simone Weil’s decreation is mapped; if absent, stage an approval-gated node proposal.',
          'Identify under-connected thinkers and suggest a disciplined cross-tradition bridge.',
        ];
      case 'PARADOX_STRESS_TEST':
        return [
          paradox
            ? `Stress-test "${paradox.label}": why doesn’t emptiness collapse into passive nihilism?`
            : 'Stress-test whether Nihiltheism collapses into aestheticized pop-cynicism.',
          'Steelman a naturalist critique of Heidegger’s Das Nichts and Nishitani’s śūnyatā.',
          'Test whether cross-tradition resonance between Eckhart and Nishitani is a false cognate.',
        ];
    }
  }

  const incident = edges.filter((e) => e.from === activeNode.id || e.to === activeNode.id);
  const firstNeighbor = incident
    .map((e) => nodeMap.get(e.from === activeNode.id ? e.to : e.from))
    .find((n) => n && n.type !== 'quote' && n.type !== 'source' && n.type !== 'decision');

  const label = activeNode.label;
  const neighborLabel = firstNeighbor?.label ?? 'its nearest tradition anchor';

  switch (mode) {
    case 'EXEGESIS':
      return [
        `Unpack "${label}" in detail, trace its lineage, and situate "${neighborLabel}".`,
        `Inspect the full relational cluster around "${label}" and explain its primary textual stakes.`,
        `How does "${label}" resist onto-theological reification within this graph?`,
      ];
    case 'DIALECTICAL_SYNTHESIS':
      return [
        `Synthesize "${label}" with "${neighborLabel}" and illuminate their path on the graph.`,
        `What converges—and what remains irreducibly distinct—between "${label}" and cross-tradition neighbors?`,
        `Filter the graph lens to emphasize the key dialectical tensions touching "${label}".`,
      ];
    case 'APOPHATIC_INQUIRY':
      return [
        `Apply disciplined aphairesis to "${label}" to dismantle any residual onto-theological substrate.`,
        `How does "${label}" hold open a luminous aporia rather than a flat negation?`,
        `Contrast the kataphatic surface and apophatic depth of "${label}".`,
      ];
    case 'CARTOGRAPHER':
      return [
        `Audit structural gaps adjacent to "${label}" and stage an approval-gated node proposal if a mediator is missing.`,
        `Check whether a missing comparative figure bridges "${label}" to another tradition, and propose a node or bridge.`,
        `Inspect "${label}"'s incident edges and identify the highest-leverage ontological refinement.`,
      ];
    case 'PARADOX_STRESS_TEST':
      return [
        `Subject "${label}" to a steelmanned naturalist or analytic counter-argument.`,
        `Where could "${label}" fracture into passive nihilism or false-cognate syncretism?`,
        `Test the tension between "${label}" and "${neighborLabel}" without collapsing either pole.`,
      ];
  }
}
