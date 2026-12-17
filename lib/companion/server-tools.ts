import { Type, ThinkingLevel, type FunctionDeclaration } from '@google/genai';
import type { HermeneuticMode } from './types';

export const COMPANION_MODEL = 'gemini-4-hydrogen';

/**
 * Calibrates native Gemini 4.x ThinkingLevel strictly by Hermeneutic Mode.
 * Supports optional XHIGH deep-audit escalation on gemini-4-hydrogen.
 */
export function resolveThinkingLevel(mode: HermeneuticMode, deepAudit = false): ThinkingLevel {
  if (deepAudit) {
    return ThinkingLevel.XHIGH;
  }
  switch (mode) {
    case 'EXEGESIS':
      return ThinkingLevel.LOW;
    case 'CARTOGRAPHER':
      return ThinkingLevel.MEDIUM;
    case 'DIALECTICAL_SYNTHESIS':
    case 'APOPHATIC_INQUIRY':
    case 'PARADOX_STRESS_TEST':
      return ThinkingLevel.HIGH;
  }
}

/**
 * Five canonical @google/genai FunctionDeclarations using Type enum.
 * Kept strictly server-side so browser bundles never import @google/genai.
 */
export const GRAPH_TOOL_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'focus_node',
    description:
      'Pan, zoom, and select a verified node in the D3 force-directed graph viewport, optionally syncing companion context.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        node_id: {
          type: Type.STRING,
          description: 'Verified node_id present in <ontology_index> or <graph_context>.',
        },
        expand_depth: {
          type: Type.INTEGER,
          description: 'Neighborhood hop radius (1 or 2) to emphasize around the focused node.',
        },
        sync_context: {
          type: Type.BOOLEAN,
          description: 'Whether to sync the companion Focus Context Ribbon to this node.',
        },
        reason: {
          type: Type.STRING,
          description: 'Concise scholarly reason for focusing this node.',
        },
      },
      required: ['node_id', 'reason'],
    },
  },
  {
    name: 'highlight_path',
    description:
      'Illuminate a conceptual trajectory of verified nodes and optional connecting edges/bridges in the D3 graph.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        node_ids: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Ordered array of verified node_ids forming the trajectory.',
        },
        hyperedge_ids: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Optional verified edge_ids or cluster IDs bridging the trajectory.',
        },
        style: {
          type: Type.STRING,
          enum: ['lineage', 'dialectical_tension', 'apophatic_bridge', 'synthesis'],
          description: 'Visual highlight style reflecting the philosophical relation.',
        },
        clear_previous: {
          type: Type.BOOLEAN,
          description: 'Whether to clear previous highlights before applying this trajectory.',
        },
        reason: {
          type: Type.STRING,
          description: 'Concise scholarly reason for illuminating this path.',
        },
      },
      required: ['node_ids', 'reason'],
    },
  },
  {
    name: 'filter_graph_lens',
    description:
      'Apply or reset a non-destructive graph lens emphasizing matching pillars, relation types, or keywords while dimming peripheral nodes.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        action: {
          type: Type.STRING,
          enum: ['apply', 'reset'],
          description: 'Apply a filter lens or reset back to full visibility.',
        },
        pillar_ids: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Optional community/pillar IDs (e.g., p_0, p_1) or tradition IDs to emphasize.',
        },
        relation_types: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Optional Schema 2.0.0 edge types (e.g., CRITIQUES, RESONATES_WITH, HAS_POLE).',
        },
        keyword: {
          type: Type.STRING,
          description: 'Optional keyword substring filter over node labels and glosses.',
        },
        max_depth: {
          type: Type.INTEGER,
          description: 'Optional hop depth bound around active focus.',
        },
        reason: {
          type: Type.STRING,
          description: 'Concise scholarly rationale for applying or resetting the lens.',
        },
      },
      required: ['action', 'reason'],
    },
  },
  {
    name: 'inspect_hyperedge_cluster',
    description:
      'Read-only GraphRAG drill-down returning full untruncated annotations, quotes, member nodes, and incident relations for a specific node or cluster/edge.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        hyperedge_id: {
          type: Type.STRING,
          description: 'Verified edge_id or cluster ID (e.g., he_prx:non-substantial-ground) to inspect.',
        },
        node_id: {
          type: Type.STRING,
          description: 'Verified node_id to inspect with full incident neighborhood.',
        },
        include_2hop_context: {
          type: Type.BOOLEAN,
          description: 'Whether to include 2-hop neighboring nodes in the read-only inspection.',
        },
      },
    },
  },
  {
    name: 'propose_node_or_hyperedge',
    description:
      'Stage a read-only Ontological Proposal Card for a new philosophical concept/node or relational bridge. Never mutates canonical graph state until the user clicks Approve & Merge.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        proposal_type: {
          type: Type.STRING,
          enum: ['node', 'hyperedge'],
          description: 'Whether proposing a new philosophical node or a cross-branch relational bridge.',
        },
        title: {
          type: Type.STRING,
          description: 'Scholarly label for the proposed concept, thinker, term, or bridge.',
        },
        parent_node_id: {
          type: Type.STRING,
          description: 'Optional verified anchor node_id to connect the proposed node to.',
        },
        member_node_ids: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Optional array of verified member node_ids bridged by this proposal.',
        },
        relation_type: {
          type: Type.STRING,
          description: 'Schema 2.0.0 edge type (e.g., RESONATES_WITH, DEVELOPS, CRITIQUES, INCOMMENSURABLE_WITH).',
        },
        pillar_id: {
          type: Type.STRING,
          description: 'Optional tradition or community pillar ID.',
        },
        philosophical_notes: {
          type: Type.STRING,
          description: 'Substantive philosophical gloss or scope note.',
        },
        rationale: {
          type: Type.STRING,
          description: 'Cartographic justification explaining what gap this addition resolves.',
        },
        external_references: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Optional list of scholarly references tagged [External Lineage].',
        },
      },
      required: ['proposal_type', 'title', 'philosophical_notes', 'rationale'],
    },
  },
];
