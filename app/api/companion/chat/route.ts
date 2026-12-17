import { FunctionCallingConfigMode, type Content, type Part } from '@google/genai';
import { NextRequest } from 'next/server';
import crypto from 'node:crypto';
import { computeGraphAnalytics } from '@/lib/analytics/graph';
import {
  buildGraphSnapshot,
  extractNodeNotes,
  findNearestCandidates,
  sanitizeGraphText,
  serializeGraphContext,
  serializeOntologyIndex,
  type ActiveGraphContextState,
  type GraphSnapshot,
} from '@/lib/companion/graph-adapter';
import {
  COMPANION_MODEL,
  GRAPH_TOOL_DECLARATIONS,
  resolveThinkingLevel,
} from '@/lib/companion/server-tools';
import {
  HERMENEUTIC_MODES,
  NIHILTHEISTIC_SYSTEM_INSTRUCTION,
  type CompanionUsage,
  type HermeneuticMode,
  type RawHistoryContent,
  type StagedProposal,
  type ToolActionRecord,
} from '@/lib/companion/types';
import { getGeminiClient, hasGeminiKey } from '@/lib/gemini';
import { listEdges, listNodes } from '@/lib/store/db';
import { ensureInitialized } from '@/lib/store/write';

export const runtime = 'nodejs';

interface ChatRequestBody {
  userInput: string;
  mode: HermeneuticMode;
  deepAudit?: boolean;
  activeNodeId?: string | null;
  selectedEdgeId?: string | null;
  autoSync?: boolean;
  zoom?: number;
  activeLens?: ActiveGraphContextState['activeLens'];
  visibleNodeCount?: number;
  history?: RawHistoryContent[];
}

function isValidMode(val: unknown): val is HermeneuticMode {
  return typeof val === 'string' && Object.prototype.hasOwnProperty.call(HERMENEUTIC_MODES, val);
}

function isRetryableStatus(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(429|500|502|503|504|RESOURCE_EXHAUSTED|UNAVAILABLE|INTERNAL)\b/i.test(msg);
}

async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

function executeGraphTool(
  name: string,
  rawArgs: Record<string, unknown>,
  snapshot: GraphSnapshot,
): {
  response: Record<string, unknown>;
  clientAction?: ToolActionRecord;
  proposal?: StagedProposal;
} {
  const args = rawArgs ?? {};

  if (name === 'focus_node') {
    const nodeId = typeof args.node_id === 'string' ? args.node_id.trim() : '';
    const node = snapshot.nodeMap.get(nodeId);
    if (!node) {
      return {
        response: {
          status: 'not_found',
          requested_id: nodeId,
          nearest_candidates: findNearestCandidates(nodeId, snapshot.conceptualNodes, 5),
          recovery_hint:
            'Re-invoke focus_node once with one of the exact verified node_id values in nearest_candidates.',
        },
      };
    }
    const resp = {
      status: 'ok',
      applied: true,
      data: {
        focused_node_id: node.id,
        label: node.label,
        node_type: node.type,
        expand_depth: typeof args.expand_depth === 'number' ? args.expand_depth : 1,
        sync_context: args.sync_context !== false,
      },
    };
    return {
      response: resp,
      clientAction: {
        id: `tool_${crypto.randomUUID().slice(0, 8)}`,
        name: 'focus_node',
        args: {
          node_id: node.id,
          expand_depth: resp.data.expand_depth,
          sync_context: resp.data.sync_context,
          reason: typeof args.reason === 'string' ? args.reason : `Focus ${node.label}`,
        },
        result: resp,
        applied: true,
      },
    };
  }

  if (name === 'highlight_path') {
    const requestedNodes = Array.isArray(args.node_ids)
      ? args.node_ids.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : [];
    const validNodes = requestedNodes.filter((id) => snapshot.nodeMap.has(id));
    const missingNodes = requestedNodes.filter((id) => !snapshot.nodeMap.has(id));

    if (validNodes.length === 0) {
      return {
        response: {
          status: 'not_found',
          requested_id: missingNodes[0] ?? '',
          missing_ids: missingNodes,
          nearest_candidates: findNearestCandidates(
            missingNodes[0] ?? '',
            snapshot.conceptualNodes,
            5,
          ),
          recovery_hint:
            'Re-invoke highlight_path with verified node_ids from nearest_candidates or <ontology_index>.',
        },
      };
    }

    const requestedHyperedges = Array.isArray(args.hyperedge_ids)
      ? args.hyperedge_ids.filter((x): x is string => typeof x === 'string')
      : [];
    const validEdgeIds = new Set<string>();
    const edgeIdSet = new Set(snapshot.conceptualEdges.map((e) => e.id));
    const bridgeMap = new Map(snapshot.hyperedgeBridges.map((b) => [b.id, b]));
    for (const hid of requestedHyperedges) {
      if (edgeIdSet.has(hid)) validEdgeIds.add(hid);
      const br = bridgeMap.get(hid);
      if (br) {
        for (const eid of br.sourceEdgeIds) validEdgeIds.add(eid);
      }
    }
    // Also include connecting edges directly between validNodes
    const validNodeSet = new Set(validNodes);
    for (const e of snapshot.conceptualEdges) {
      if (validNodeSet.has(e.from) && validNodeSet.has(e.to)) {
        validEdgeIds.add(e.id);
      }
    }

    const style =
      args.style === 'lineage' ||
      args.style === 'dialectical_tension' ||
      args.style === 'apophatic_bridge' ||
      args.style === 'synthesis'
        ? args.style
        : 'synthesis';

    const resp = {
      status: 'ok',
      applied: true,
      data: {
        highlighted_nodes: validNodes.length,
        node_ids: validNodes,
        edge_ids: Array.from(validEdgeIds),
        skipped_unknown_ids: missingNodes,
        style,
      },
    };
    return {
      response: resp,
      clientAction: {
        id: `tool_${crypto.randomUUID().slice(0, 8)}`,
        name: 'highlight_path',
        args: {
          node_ids: validNodes,
          hyperedge_ids: Array.from(validEdgeIds),
          style,
          clear_previous: args.clear_previous !== false,
          reason: typeof args.reason === 'string' ? args.reason : 'Highlight conceptual trajectory',
        },
        result: resp,
        applied: true,
      },
    };
  }

  if (name === 'filter_graph_lens') {
    const action = args.action === 'reset' ? 'reset' : 'apply';
    const pillarIds = Array.isArray(args.pillar_ids)
      ? args.pillar_ids.filter((x): x is string => typeof x === 'string')
      : undefined;
    const relationTypes = Array.isArray(args.relation_types)
      ? args.relation_types.filter((x): x is string => typeof x === 'string')
      : undefined;
    const keyword = typeof args.keyword === 'string' && args.keyword.trim() ? args.keyword.trim() : undefined;
    const maxDepth = typeof args.max_depth === 'number' ? args.max_depth : undefined;

    const resp = {
      status: 'ok',
      applied: true,
      data: {
        action,
        pillar_ids: pillarIds ?? [],
        relation_types: relationTypes ?? [],
        keyword: keyword ?? null,
        max_depth: maxDepth ?? null,
      },
    };
    return {
      response: resp,
      clientAction: {
        id: `tool_${crypto.randomUUID().slice(0, 8)}`,
        name: 'filter_graph_lens',
        args: {
          action,
          pillar_ids: pillarIds,
          relation_types: relationTypes,
          keyword,
          max_depth: maxDepth,
          reason: typeof args.reason === 'string' ? args.reason : `Lens ${action}`,
        },
        result: resp,
        applied: true,
      },
    };
  }

  if (name === 'inspect_hyperedge_cluster') {
    const hyperedgeId = typeof args.hyperedge_id === 'string' ? args.hyperedge_id.trim() : '';
    const nodeId = typeof args.node_id === 'string' ? args.node_id.trim() : '';
    const include2Hop = Boolean(args.include_2hop_context);

    if (hyperedgeId) {
      const bridge = snapshot.hyperedgeBridges.find((b) => b.id === hyperedgeId);
      const edge = snapshot.conceptualEdges.find((e) => e.id === hyperedgeId);
      if (bridge) {
        const members = bridge.members.map((id) => {
          const n = snapshot.nodeMap.get(id);
          return n ? { id: n.id, label: n.label, type: n.type, notes: extractNodeNotes(n) } : { id };
        });
        const resp = {
          status: 'ok',
          applied: true,
          data: {
            hyperedge_id: bridge.id,
            rel_type: bridge.relType,
            label: bridge.label,
            summary: bridge.summary,
            members,
          },
        };
        return {
          response: resp,
          clientAction: {
            id: `tool_${crypto.randomUUID().slice(0, 8)}`,
            name: 'inspect_hyperedge_cluster',
            args: { hyperedge_id: bridge.id, include_2hop_context: include2Hop },
            result: resp,
            applied: true,
          },
        };
      }
      if (edge) {
        const resp = {
          status: 'ok',
          applied: true,
          data: {
            edge_id: edge.id,
            type: edge.type,
            status: edge.status,
            from: snapshot.nodeMap.get(edge.from)?.label ?? edge.from,
            to: snapshot.nodeMap.get(edge.to)?.label ?? edge.to,
            warrant: edge.warrant,
            scope_note: edge.scope_note,
            contest_note: edge.contest_note,
            evidence_spans: edge.evidence.length,
          },
        };
        return {
          response: resp,
          clientAction: {
            id: `tool_${crypto.randomUUID().slice(0, 8)}`,
            name: 'inspect_hyperedge_cluster',
            args: { hyperedge_id: edge.id, include_2hop_context: include2Hop },
            result: resp,
            applied: true,
          },
        };
      }
    }

    if (nodeId) {
      const node = snapshot.nodeMap.get(nodeId);
      if (!node) {
        return {
          response: {
            status: 'not_found',
            requested_id: nodeId,
            nearest_candidates: findNearestCandidates(nodeId, snapshot.conceptualNodes, 5),
            recovery_hint: 'Re-invoke inspect_hyperedge_cluster with a verified node_id from nearest_candidates.',
          },
        };
      }
      const incident = snapshot.conceptualEdges
        .filter((e) => e.from === node.id || e.to === node.id)
        .map((e) => ({
          edge_id: e.id,
          type: e.type,
          status: e.status,
          direction: e.from === node.id ? 'outgoing' : 'incoming',
          other_id: e.from === node.id ? e.to : e.from,
          other_label: snapshot.nodeMap.get(e.from === node.id ? e.to : e.from)?.label ?? '',
          warrant: e.warrant,
          scope_note: e.scope_note,
        }));
      const resp = {
        status: 'ok',
        applied: true,
        data: {
          node_id: node.id,
          label: node.label,
          type: node.type,
          notes: extractNodeNotes(node),
          incident_relations: incident,
        },
      };
      return {
        response: resp,
        clientAction: {
          id: `tool_${crypto.randomUUID().slice(0, 8)}`,
          name: 'inspect_hyperedge_cluster',
          args: { node_id: node.id, include_2hop_context: include2Hop },
          result: resp,
          applied: true,
        },
      };
    }

    return {
      response: {
        status: 'not_found',
        requested_id: hyperedgeId || nodeId,
        nearest_candidates: findNearestCandidates(hyperedgeId || nodeId, snapshot.conceptualNodes, 5),
        recovery_hint: 'Provide a verified hyperedge_id or node_id from <ontology_index> or <graph_context>.',
      },
    };
  }

  if (name === 'propose_node_or_hyperedge') {
    const proposalType = args.proposal_type === 'hyperedge' ? 'hyperedge' : 'node';
    const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : 'Untitled Concept Proposal';
    const philosophicalNotes =
      typeof args.philosophical_notes === 'string' && args.philosophical_notes.trim()
        ? args.philosophical_notes.trim()
        : 'Proposed philosophical addition awaiting curator review.';
    const rationale =
      typeof args.rationale === 'string' && args.rationale.trim()
        ? args.rationale.trim()
        : 'Fills an identified conceptual gap in the graph.';
    const parentNodeId =
      typeof args.parent_node_id === 'string' && snapshot.nodeMap.has(args.parent_node_id.trim())
        ? args.parent_node_id.trim()
        : undefined;
    const memberNodeIds = Array.isArray(args.member_node_ids)
      ? args.member_node_ids.filter((id): id is string => typeof id === 'string' && snapshot.nodeMap.has(id))
      : undefined;
    const externalReferences = Array.isArray(args.external_references)
      ? args.external_references.filter((r): r is string => typeof r === 'string')
      : undefined;

    const proposalId = `prop_${crypto.randomUUID().slice(0, 10)}`;
    const proposal: StagedProposal = {
      proposal_id: proposalId,
      proposal_type: proposalType,
      title,
      parent_node_id: parentNodeId,
      member_node_ids: memberNodeIds,
      relation_type: typeof args.relation_type === 'string' ? args.relation_type : 'RESONATES_WITH',
      pillar_id: typeof args.pillar_id === 'string' ? args.pillar_id : undefined,
      philosophical_notes: philosophicalNotes,
      rationale,
      external_references: externalReferences,
      status: 'pending',
    };

    const resp = {
      status: 'staged_for_approval',
      proposal_id: proposalId,
      graph_mutated: false,
      summary: `Staged ${proposalType} proposal '${title}'${parentNodeId ? ` anchored to ${parentNodeId}` : ''} pending explicit user click on Approve & Merge.`,
    };

    return {
      response: resp,
      proposal,
      clientAction: {
        id: `tool_${crypto.randomUUID().slice(0, 8)}`,
        name: 'propose_node_or_hyperedge',
        args: {
          proposal_type: proposalType,
          title,
          parent_node_id: parentNodeId,
          member_node_ids: memberNodeIds,
          relation_type: proposal.relation_type,
        },
        result: resp,
        applied: true,
      },
    };
  }

  return {
    response: {
      status: 'unknown_tool',
      requested_tool: name,
    },
  };
}

export async function POST(req: NextRequest) {
  let body: ChatRequestBody;
  try {
    body = (await req.json()) as ChatRequestBody;
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON request body.' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const userInput = typeof body.userInput === 'string' ? body.userInput.trim() : '';
  if (!userInput) {
    return new Response(JSON.stringify({ error: 'userInput is required.' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (!hasGeminiKey()) {
    return new Response(
      JSON.stringify({
        error:
          'GEMINI_API_KEY is not configured on the server. Add it in Settings > Secrets to enable the Dialectical Companion.',
      }),
      { status: 503, headers: { 'Content-Type': 'application/json' } },
    );
  }

  const mode: HermeneuticMode = isValidMode(body.mode) ? body.mode : 'EXEGESIS';
  const deepAudit = Boolean(body.deepAudit);

  ensureInitialized();
  const nodes = listNodes(false);
  const edges = listEdges(false);
  const analytics = computeGraphAnalytics(nodes, edges);
  const snapshot = buildGraphSnapshot(nodes, edges, analytics);

  const ontologyIndexXml = serializeOntologyIndex(snapshot);
  const graphContextXml = serializeGraphContext(snapshot, {
    mode,
    autoSync: body.autoSync !== false,
    activeNodeId: body.activeNodeId ?? null,
    selectedEdgeId: body.selectedEdgeId ?? null,
    zoom: typeof body.zoom === 'number' ? body.zoom : 1,
    activeLens: body.activeLens ?? null,
    visibleNodeCount:
      typeof body.visibleNodeCount === 'number' ? body.visibleNodeCount : snapshot.conceptualNodes.length,
  });

  // Neutralize closing user_input tags inside raw user input while preserving natural prose
  const safeUserText = userInput.replace(/<\/user_input>/gi, '[/user_input]');
  const priorHistory: Content[] = Array.isArray(body.history)
    ? body.history
        .slice(-32)
        .filter((h) => (h.role === 'user' || h.role === 'model') && Array.isArray(h.parts))
        .map((h) => ({ role: h.role, parts: h.parts as Part[] }))
    : [];

  // Place byte-identical <ontology_index> strictly at the start of Turn 1 so rolling append-only history maximizes Implicit Prefix Caching
  const includeLeadingOntology = priorHistory.length === 0;
  const userTurnXml = [
    ...(includeLeadingOntology ? [ontologyIndexXml] : []),
    graphContextXml,
    `<user_input>${sanitizeGraphText(safeUserText)}</user_input>`,
  ].join('\n');

  const userTurnContent: Content = {
    role: 'user',
    parts: [{ text: userTurnXml }],
  };

  const conversationContents: Content[] = [...priorHistory, userTurnContent];
  const appendedContents: Content[] = [userTurnContent];

  const ai = getGeminiClient();
  const thinkingLevel = resolveThinkingLevel(mode, deepAudit);
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        if (req.signal.aborted) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          // Stream closed by client
        }
      };

      send('meta', {
        model: COMPANION_MODEL,
        mode,
        thinkingLevel,
        graphRev: snapshot.graphRev,
        xmlUserPayload: userTurnXml,
      });

      const seenCallKeys = new Set<string>();
      const MAX_TOOL_ROUNDS = 3;
      let latestUsage: CompanionUsage = {};

      try {
        for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
          if (req.signal.aborted) break;

          const isFinalForcedTextRound = round === MAX_TOOL_ROUNDS;
          const config = {
            systemInstruction: NIHILTHEISTIC_SYSTEM_INSTRUCTION,
            thinkingConfig: {
              thinkingLevel,
              includeThoughts: true,
            },
            tools: [{ functionDeclarations: GRAPH_TOOL_DECLARATIONS }],
            ...(isFinalForcedTextRound
              ? {
                  toolConfig: {
                    functionCallingConfig: {
                      mode: FunctionCallingConfigMode.NONE,
                    },
                  },
                }
              : {}),
          };

          // Exponential backoff with jitter pre-first-token (max 3 retries on 429/5xx)
          let responseStream: Awaited<ReturnType<typeof ai.models.generateContentStream>> | null = null;
          for (let attempt = 0; attempt < 3; attempt++) {
            if (req.signal.aborted) break;
            try {
              responseStream = await ai.models.generateContentStream({
                model: COMPANION_MODEL,
                contents: conversationContents,
                config,
              });
              break;
            } catch (err) {
              if (attempt < 2 && isRetryableStatus(err) && !req.signal.aborted) {
                const delayMs = Math.min(4000, 450 * Math.pow(2, attempt) + Math.floor(Math.random() * 250));
                await sleep(delayMs, req.signal);
                continue;
              }
              throw err;
            }
          }

          if (!responseStream || req.signal.aborted) break;

          // Collect verbatim candidate parts (preserving encrypted thoughtSignature fields intact!)
          const accumulatedParts: Part[] = [];
          const pendingFunctionCalls: Array<{
            id?: string;
            name: string;
            args: Record<string, unknown>;
          }> = [];

          for await (const chunk of responseStream) {
            if (req.signal.aborted) break;

            if (chunk.usageMetadata) {
              const um = chunk.usageMetadata as Record<string, unknown>;
              latestUsage = {
                promptTokenCount: typeof um.promptTokenCount === 'number' ? um.promptTokenCount : latestUsage.promptTokenCount,
                candidatesTokenCount:
                  typeof um.candidatesTokenCount === 'number'
                    ? um.candidatesTokenCount
                    : latestUsage.candidatesTokenCount,
                cachedContentTokenCount:
                  typeof um.cachedContentTokenCount === 'number'
                    ? um.cachedContentTokenCount
                    : latestUsage.cachedContentTokenCount,
                thoughtsTokenCount:
                  typeof um.thoughtsTokenCount === 'number'
                    ? um.thoughtsTokenCount
                    : latestUsage.thoughtsTokenCount,
                totalTokenCount:
                  typeof um.totalTokenCount === 'number' ? um.totalTokenCount : latestUsage.totalTokenCount,
              };
            }

            const parts = chunk.candidates?.[0]?.content?.parts ?? [];
            for (const part of parts) {
              // Preserve verbatim part (including thoughtSignature) for multi-turn tool replay
              accumulatedParts.push(part);

              const pRecord = part as Record<string, unknown>;
              if (pRecord.thought === true && typeof part.text === 'string' && part.text.length > 0) {
                send('thought', { delta: part.text });
              } else if (typeof part.text === 'string' && part.text.length > 0) {
                send('text', { delta: part.text });
              }

              if (part.functionCall && part.functionCall.name) {
                pendingFunctionCalls.push({
                  id: part.functionCall.id,
                  name: part.functionCall.name,
                  args: (part.functionCall.args as Record<string, unknown>) ?? {},
                });
              }
            }
          }

          if (req.signal.aborted) break;

          if (accumulatedParts.length > 0) {
            const modelContent: Content = { role: 'model', parts: accumulatedParts };
            conversationContents.push(modelContent);
            appendedContents.push(modelContent);
          }

          if (pendingFunctionCalls.length === 0 || isFinalForcedTextRound) {
            break;
          }

          // Execute tool calls deterministically, deduplicating identical invocations
          const functionResponseParts: Part[] = [];
          for (const fc of pendingFunctionCalls) {
            const dedupeKey = `${fc.name}:${JSON.stringify(fc.args)}`;
            let toolResponsePayload: Record<string, unknown>;
            if (seenCallKeys.has(dedupeKey)) {
              toolResponsePayload = {
                status: 'deduplicated',
                note: 'Identical tool call already executed earlier in this turn.',
              };
            } else {
              seenCallKeys.add(dedupeKey);
              const executed = executeGraphTool(fc.name, fc.args, snapshot);
              toolResponsePayload = executed.response;
              if (executed.clientAction) {
                send('tool_action', executed.clientAction);
              }
              if (executed.proposal) {
                send('proposal', executed.proposal);
              }
            }

            functionResponseParts.push({
              functionResponse: {
                ...(fc.id ? { id: fc.id } : {}),
                name: fc.name,
                response: toolResponsePayload,
              },
            });
          }

          const toolResultContent: Content = {
            role: 'user',
            parts: functionResponseParts,
          };
          conversationContents.push(toolResultContent);
          appendedContents.push(toolResultContent);
        }

        send('usage', latestUsage);
        // Strip thought parts from stored client history while keeping text, functionCall, thoughtSignature, and functionResponse intact
        send('history_append', {
          contents: appendedContents,
        });
        send('done', { aborted: req.signal.aborted });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Companion stream failed.';
        send('error', { error: message });
      } finally {
        try {
          controller.close();
        } catch {
          // Already closed
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
