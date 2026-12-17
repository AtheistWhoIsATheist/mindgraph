'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Check,
  ChevronDown,
  ChevronRight,
  Compass,
  Download,
  Edit3,
  Link2,
  Loader2,
  Pin,
  PinOff,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Star,
  X,
} from 'lucide-react';
import { useActionFeedback } from '@/lib/ui/action-feedback';
import { parseBufferedCitations } from '@/lib/companion/citations';
import {
  buildGraphSnapshot,
  deriveStarterChips,
  extractNodeNotes,
} from '@/lib/companion/graph-adapter';
import { buildVertexSftRecords, serializeVertexSftJsonl } from '@/lib/companion/sft-export';
import {
  HERMENEUTIC_MODES,
  HERMENEUTIC_MODE_LIST,
  type CompanionMessage,
  type CompanionUsage,
  type GraphLensFilter,
  type HermeneuticMode,
  type HighlightStyle,
  type RawHistoryContent,
  type StagedProposal,
  type ToolActionRecord,
} from '@/lib/companion/types';
import type { WorkspaceState } from './types';

export interface CompanionCanvasBridge {
  focusNode: (nodeId: string, syncContext?: boolean) => void;
  highlightPath: (nodeIds: string[], edgeIds: string[], style: HighlightStyle, clearPrevious: boolean) => void;
  applyLens: (filter: GraphLensFilter | null) => void;
}

interface DialecticalCompanionDrawerProps {
  open: boolean;
  onClose: () => void;
  state: WorkspaceState;
  activeNodeId: string | null;
  selectedEdgeId: string | null;
  currentZoom: number;
  activeLens: GraphLensFilter | null;
  canvasBridge: CompanionCanvasBridge;
  onGraphMutated: (focusNodeId?: string | null) => Promise<void>;
}

/**
 * Safe inline Markdown + buffered [[node_id|Node Label]] citation renderer (zero raw HTML injection).
 */
function renderInlineWithCitations(
  text: string,
  isComplete: boolean,
  validNodeMap: Map<string, { id: string; label: string; type: string; gloss: string }>,
  onFocusPill: (nodeId: string) => void,
) {
  const validIds = new Set(validNodeMap.keys());
  const { segments, pendingBuffer } = parseBufferedCitations(text, isComplete, validIds);

  const renderStyledText = (str: string, keyPrefix: string) => {
    // Support **bold** and *italic* and `code` cleanly via React nodes
    const parts = str.split(/(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g);
    return parts.map((part, idx) => {
      if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
        return (
          <strong key={`${keyPrefix}-b-${idx}`} className="font-semibold text-ink-primary">
            {part.slice(2, -2)}
          </strong>
        );
      }
      if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
        return (
          <em key={`${keyPrefix}-i-${idx}`} className="italic">
            {part.slice(1, -1)}
          </em>
        );
      }
      if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
        return (
          <code
            key={`${keyPrefix}-c-${idx}`}
            className="px-1 py-0.5 rounded bg-surface-hover text-ink-primary font-mono-num text-[11px]"
          >
            {part.slice(1, -1)}
          </code>
        );
      }
      return <span key={`${keyPrefix}-t-${idx}`}>{part}</span>;
    });
  };

  return (
    <>
      {segments.map((seg, idx) => {
        if (seg.kind === 'text') {
          return <span key={`seg-${idx}`}>{renderStyledText(seg.text, `seg-${idx}`)}</span>;
        }
        if (seg.kind === 'external_lineage') {
          return (
            <span
              key={`seg-${idx}`}
              title="Concept or text drawn from broader comparative scholarship outside the live graph"
              className="inline-flex items-center mx-0.5 px-1.5 py-0.5 rounded text-[10px] font-mono-num border border-border-subtle bg-surface-hover text-ink-secondary align-baseline"
            >
              External Lineage
            </span>
          );
        }
        if (seg.kind === 'unmapped_pill') {
          return (
            <span
              key={`seg-${idx}`}
              className="inline-flex items-center mx-0.5 px-1.5 py-0.5 rounded text-[11px] border border-dashed border-border-strong text-ink-secondary"
              title={`Node ID "${seg.nodeId}" is not present in the active graph`}
            >
              {seg.label} <span className="ml-1 text-[10px] font-mono-num text-ink-muted">(unmapped)</span>
            </span>
          );
        }
        const meta = validNodeMap.get(seg.nodeId);
        return (
          <button
            key={`seg-${idx}`}
            type="button"
            onClick={() => onFocusPill(seg.nodeId)}
            title={meta ? `${meta.type} · ${meta.gloss}` : seg.nodeId}
            className="inline-flex items-center gap-1 mx-0.5 px-1.5 py-0.5 rounded text-[11px] font-medium border border-teal/40 bg-teal/10 text-teal hover:bg-teal/20 transition-colors cursor-pointer align-baseline"
          >
            <Compass className="w-2.5 h-2.5 shrink-0" />
            <span>{seg.label}</span>
          </button>
        );
      })}
      {pendingBuffer ? (
        <span className="inline-block w-1.5 h-3 ml-0.5 bg-accent/60 align-middle" />
      ) : null}
    </>
  );
}

function FormattedScholarlyBody({
  text,
  isComplete,
  validNodeMap,
  onFocusPill,
}: {
  text: string;
  isComplete: boolean;
  validNodeMap: Map<string, { id: string; label: string; type: string; gloss: string }>;
  onFocusPill: (nodeId: string) => void;
}) {
  const paragraphs = text.split(/\n{2,}/);
  return (
    <div className="space-y-2.5 text-[13px] leading-relaxed text-ink-primary">
      {paragraphs.map((para, pIdx) => {
        const lines = para.split('\n');
        const isList = lines.every((l) => /^\s*([-*]|\d+\.)\s+/.test(l) || !l.trim());
        if (isList && lines.some((l) => l.trim())) {
          return (
            <ul key={`p-${pIdx}`} className="list-disc pl-4 space-y-1">
              {lines
                .filter((l) => l.trim())
                .map((l, lIdx) => (
                  <li key={`li-${lIdx}`}>
                    {renderInlineWithCitations(
                      l.replace(/^\s*([-*]|\d+\.)\s+/, ''),
                      isComplete || pIdx < paragraphs.length - 1,
                      validNodeMap,
                      onFocusPill,
                    )}
                  </li>
                ))}
            </ul>
          );
        }
        return (
          <p key={`p-${pIdx}`} className="whitespace-pre-wrap">
            {renderInlineWithCitations(
              para,
              isComplete || pIdx < paragraphs.length - 1,
              validNodeMap,
              onFocusPill,
            )}
          </p>
        );
      })}
    </div>
  );
}

export default function DialecticalCompanionDrawer({
  open,
  onClose,
  state,
  activeNodeId,
  selectedEdgeId,
  currentZoom,
  activeLens,
  canvasBridge,
  onGraphMutated,
}: DialecticalCompanionDrawerProps) {
  const { notify } = useActionFeedback();
  const [mode, setMode] = useState<HermeneuticMode>('EXEGESIS');
  const [deepAudit, setDeepAudit] = useState(false);
  const [autoSync, setAutoSync] = useState(true);
  const [pinnedNodeId, setPinnedNodeId] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [messages, setMessages] = useState<CompanionMessage[]>([]);
  const [rawHistory, setRawHistory] = useState<RawHistoryContent[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [openThoughtIds, setOpenThoughtIds] = useState<Set<string>>(new Set());
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [sftOptIn, setSftOptIn] = useState(false);
  const [editingProposalId, setEditingProposalId] = useState<string | null>(null);
  const [proposalDraft, setProposalDraft] = useState<{
    title: string;
    philosophical_notes: string;
    rationale: string;
  }>({ title: '', philosophical_notes: '', rationale: '' });
  const [proposalBusyId, setProposalBusyId] = useState<string | null>(null);
  const [proposalError, setProposalError] = useState<string | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);
  const activeTurnIdRef = useRef(0);
  const feedEndRef = useRef<HTMLDivElement | null>(null);

  // Build deterministic snapshot for node validation, graph_rev, and starter chips
  const snapshot = useMemo(
    () => buildGraphSnapshot(state.nodes, state.edges, state.analytics),
    [state.nodes, state.edges, state.analytics],
  );

  // Reset append-only rolling history cleanly when graph_rev changes so <ontology_index> prefix stays accurate
  const lastGraphRevRef = useRef(snapshot.graphRev);
  useEffect(() => {
    if (lastGraphRevRef.current !== snapshot.graphRev) {
      lastGraphRevRef.current = snapshot.graphRev;
      setRawHistory([]);
    }
  }, [snapshot.graphRev]);

  const effectiveFocusNodeId = autoSync ? activeNodeId : pinnedNodeId;
  const effectiveFocusNode = useMemo(
    () => (effectiveFocusNodeId ? snapshot.nodeMap.get(effectiveFocusNodeId) ?? null : null),
    [effectiveFocusNodeId, snapshot.nodeMap],
  );

  const validNodeMap = useMemo(() => {
    const m = new Map<string, { id: string; label: string; type: string; gloss: string }>();
    for (const n of snapshot.conceptualNodes) {
      m.set(n.id, {
        id: n.id,
        label: n.label,
        type: n.type,
        gloss: extractNodeNotes(n),
      });
    }
    return m;
  }, [snapshot.conceptualNodes]);

  const starterChips = useMemo(
    () => deriveStarterChips(effectiveFocusNode, mode, state.nodes, state.edges),
    [effectiveFocusNode, mode, state.nodes, state.edges],
  );

  const incidentCount = useMemo(() => {
    if (!effectiveFocusNode) return snapshot.hyperedgeBridges.length;
    return snapshot.conceptualEdges.filter(
      (e) => e.from === effectiveFocusNode.id || e.to === effectiveFocusNode.id,
    ).length;
  }, [effectiveFocusNode, snapshot.conceptualEdges, snapshot.hyperedgeBridges.length]);

  const lastUsage: CompanionUsage | null = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].usage) return messages[i].usage!;
    }
    return null;
  }, [messages]);

  const goldCount = useMemo(
    () => messages.filter((m) => m.role === 'model' && m.isGold).length,
    [messages],
  );

  // Escape key closes drawer cleanly
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    feedEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, streaming]);

  const handleStopGenerating = () => {
    activeTurnIdRef.current += 1;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setStreaming(false);
    setMessages((prev) =>
      prev.map((m) => (m.isStreaming ? { ...m, isStreaming: false } : m)),
    );
    notify({
      severity: 'info',
      title: 'Generation stopped',
      dedupeKey: 'companion-stream',
    });
  };

  const applyToolActionToCanvas = (action: ToolActionRecord) => {
    if (action.name === 'focus_node' && typeof action.args.node_id === 'string') {
      const syncCtx = action.args.sync_context !== false;
      canvasBridge.focusNode(action.args.node_id, syncCtx);
      if (!autoSync && syncCtx) {
        setPinnedNodeId(action.args.node_id);
      }
    } else if (action.name === 'highlight_path') {
      const nodeIds = Array.isArray(action.args.node_ids)
        ? (action.args.node_ids as string[])
        : [];
      const edgeIds = Array.isArray(action.args.hyperedge_ids)
        ? (action.args.hyperedge_ids as string[])
        : [];
      const style = (action.args.style as HighlightStyle) ?? 'synthesis';
      const clearPrev = action.args.clear_previous !== false;
      canvasBridge.highlightPath(nodeIds, edgeIds, style, clearPrev);
    } else if (action.name === 'filter_graph_lens') {
      if (action.args.action === 'reset') {
        canvasBridge.applyLens(null);
      } else {
        canvasBridge.applyLens({
          pillarIds: Array.isArray(action.args.pillar_ids)
            ? (action.args.pillar_ids as string[])
            : undefined,
          relationTypes: Array.isArray(action.args.relation_types)
            ? (action.args.relation_types as string[])
            : undefined,
          keyword: typeof action.args.keyword === 'string' ? action.args.keyword : undefined,
          maxDepth: typeof action.args.max_depth === 'number' ? action.args.max_depth : undefined,
          reason: typeof action.args.reason === 'string' ? action.args.reason : undefined,
        });
      }
    }
  };

  const sendMessage = async (promptText: string) => {
    const trimmed = promptText.trim();
    if (!trimmed || streaming) return;

    const turnId = activeTurnIdRef.current + 1;
    activeTurnIdRef.current = turnId;
    const controller = new AbortController();
    abortControllerRef.current = controller;

    const userMsgId = `u_turn_${turnId}`;
    const modelMsgId = `m_turn_${turnId}`;
    const nowIso = new Date().toISOString();

    setInput('');
    setStreaming(true);
    setProposalError(null);
    setMessages((prev) => [
      ...prev,
      {
        id: userMsgId,
        role: 'user',
        mode,
        text: trimmed,
        createdAt: nowIso,
      },
      {
        id: modelMsgId,
        role: 'model',
        mode,
        text: '',
        thoughtText: '',
        toolActions: [],
        proposals: [],
        isStreaming: true,
        createdAt: nowIso,
      },
    ]);

    // Checkpoint compaction only above 16 turns (> 32 raw contents) to keep Implicit Prefix Cache hot
    const historyToSend = rawHistory.length > 32 ? [] : rawHistory;

    try {
      const res = await fetch('/api/companion/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          userInput: trimmed,
          mode,
          deepAudit,
          activeNodeId: effectiveFocusNodeId,
          selectedEdgeId,
          autoSync,
          zoom: currentZoom,
          activeLens,
          visibleNodeCount: snapshot.conceptualNodes.length,
          history: historyToSend,
        }),
      });

      if (!res.ok || !res.body) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || `Companion request failed (${res.status}).`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let sseBuffer = '';

      while (true) {
        if (controller.signal.aborted || turnId !== activeTurnIdRef.current) {
          await reader.cancel().catch(() => {});
          break;
        }
        const { done, value } = await reader.read();
        if (done) break;
        if (controller.signal.aborted || turnId !== activeTurnIdRef.current) break;

        sseBuffer += decoder.decode(value, { stream: true });
        const frames = sseBuffer.split('\n\n');
        sseBuffer = frames.pop() ?? '';

        for (const frame of frames) {
          if (controller.signal.aborted || turnId !== activeTurnIdRef.current) break;
          let eventName = 'message';
          const dataLines: string[] = [];
          for (const line of frame.split('\n')) {
            if (line.startsWith('event:')) {
              eventName = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              dataLines.push(line.slice(5).trim());
            }
          }
          if (dataLines.length === 0) continue;

          let payload: Record<string, unknown>;
          try {
            payload = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
          } catch {
            continue;
          }

          if (eventName === 'meta' && typeof payload.xmlUserPayload === 'string') {
            const xmlPayload = payload.xmlUserPayload;
            setMessages((prev) =>
              prev.map((m) => (m.id === userMsgId ? { ...m, xmlUserPayload: xmlPayload } : m)),
            );
          } else if (eventName === 'thought' && typeof payload.delta === 'string') {
            const delta = payload.delta;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === modelMsgId ? { ...m, thoughtText: `${m.thoughtText ?? ''}${delta}` } : m,
              ),
            );
          } else if (eventName === 'text' && typeof payload.delta === 'string') {
            const delta = payload.delta;
            setMessages((prev) =>
              prev.map((m) => (m.id === modelMsgId ? { ...m, text: `${m.text}${delta}` } : m)),
            );
          } else if (eventName === 'tool_action') {
            const action = payload as unknown as ToolActionRecord;
            applyToolActionToCanvas(action);
            setMessages((prev) =>
              prev.map((m) =>
                m.id === modelMsgId
                  ? { ...m, toolActions: [...(m.toolActions ?? []), action] }
                  : m,
              ),
            );
          } else if (eventName === 'proposal') {
            const proposal = payload as unknown as StagedProposal;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === modelMsgId
                  ? { ...m, proposals: [...(m.proposals ?? []), proposal] }
                  : m,
              ),
            );
          } else if (eventName === 'usage') {
            const usage = payload as unknown as CompanionUsage;
            setMessages((prev) =>
              prev.map((m) => (m.id === modelMsgId ? { ...m, usage } : m)),
            );
          } else if (eventName === 'history_append' && Array.isArray(payload.contents)) {
            const appended = payload.contents as RawHistoryContent[];
            setRawHistory((prev) => [...(prev.length > 32 ? [] : prev), ...appended]);
          } else if (eventName === 'error' && typeof payload.error === 'string') {
            const errMsg = payload.error;
            setMessages((prev) =>
              prev.map((m) => (m.id === modelMsgId ? { ...m, error: errMsg, isStreaming: false } : m)),
            );
          }
        }
      }
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        const message = err instanceof Error ? err.message : 'Companion request failed.';
        setMessages((prev) =>
          prev.map((m) => (m.id === modelMsgId ? { ...m, error: message, isStreaming: false } : m)),
        );
      }
    } finally {
      if (turnId === activeTurnIdRef.current) {
        setStreaming(false);
        setMessages((prev) =>
          prev.map((m) => (m.id === modelMsgId ? { ...m, isStreaming: false } : m)),
        );
      }
    }
  };

  const handleApproveProposal = async (msgId: string, proposal: StagedProposal) => {
    setProposalBusyId(proposal.proposal_id);
    setProposalError(null);
    const isEditing = editingProposalId === proposal.proposal_id;
    const payload = {
      proposal_id: proposal.proposal_id,
      proposal_type: proposal.proposal_type,
      title: isEditing ? proposalDraft.title : proposal.title,
      parent_node_id: proposal.parent_node_id,
      member_node_ids: proposal.member_node_ids,
      relation_type: proposal.relation_type,
      philosophical_notes: isEditing ? proposalDraft.philosophical_notes : proposal.philosophical_notes,
      rationale: isEditing ? proposalDraft.rationale : proposal.rationale,
      external_references: proposal.external_references,
    };

    try {
      const res = await fetch('/api/companion/proposals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Could not merge proposal.');

      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId
            ? {
                ...m,
                proposals: (m.proposals ?? []).map((p) =>
                  p.proposal_id === proposal.proposal_id
                    ? {
                        ...p,
                        title: payload.title,
                        philosophical_notes: payload.philosophical_notes,
                        rationale: payload.rationale,
                        status: 'approved',
                        committedNodeId: json.nodeId ?? undefined,
                        committedEdgeIds: json.edgeIds ?? [],
                        decisionNodeId: json.decisionNodeId ?? undefined,
                      }
                    : p,
                ),
              }
            : m,
        ),
      );
      setEditingProposalId(null);
      await onGraphMutated(json.nodeId ?? null);
      notify({
        severity: 'success',
        title: `Merged proposal: ${payload.title}`,
        detail: `Decision node ${json.decisionNodeId ?? 'recorded'} saved.`,
        dedupeKey: 'companion-proposal',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Proposal merge failed.';
      setProposalError(msg);
      notify({
        severity: 'error',
        title: 'Proposal merge failed',
        detail: msg,
        dedupeKey: 'companion-proposal',
      });
    } finally {
      setProposalBusyId(null);
    }
  };

  const handleDismissProposal = (msgId: string, proposalId: string) => {
    setMessages((prev) =>
      prev.map((m) =>
        m.id === msgId
          ? {
              ...m,
              proposals: (m.proposals ?? []).map((p) =>
                p.proposal_id === proposalId ? { ...p, status: 'dismissed' } : p,
              ),
            }
          : m,
      ),
    );
    if (editingProposalId === proposalId) setEditingProposalId(null);
    notify({
      severity: 'info',
      title: 'Proposal dismissed',
      detail: 'Canonical graph left unchanged.',
      dedupeKey: 'companion-proposal',
    });
  };

  const handleExportSft = () => {
    const records = buildVertexSftRecords(messages);
    if (records.length === 0) {
      notify({
        severity: 'warning',
        title: 'No Gold responses marked for export',
        dedupeKey: 'sft-export',
      });
      return;
    }
    const filename = `nihiltheos-sft-${snapshot.graphRev}.jsonl`;
    const jsonl = serializeVertexSftJsonl(messages);
    const blob = new Blob([jsonl], { type: 'application/x-ndjson;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    notify({
      severity: 'success',
      title: `Downloaded ${filename}`,
      detail: `${records.length} Gold SFT record(s) exported locally.`,
      dedupeKey: 'sft-export',
    });
  };

  if (!open) return null;

  return (
    <aside
      aria-label="Nihiltheistic Dialectical Companion"
      data-testid="companion-drawer"
      className="nt-drawer-glass fixed inset-x-0 bottom-0 h-[78vh] z-40 lg:static lg:inset-auto lg:h-[calc(100vh-3.5rem)] lg:sticky lg:top-14 lg:w-[410px] xl:w-[430px] shrink-0 flex flex-col border-t lg:border-t-0 lg:border-l border-border-strong shadow-xl lg:shadow-none"
    >
      {/* Drawer Header */}
      <div className="px-4 py-3 border-b border-border-subtle bg-surface/80 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 text-accent-ink shrink-0" />
            <h2 className="font-serif-display text-sm font-semibold text-ink-primary truncate">
              Dialectical Companion
            </h2>
          </div>
          <p className="text-[11px] font-mono-num text-ink-muted">
            gemini-4-hydrogen · rev {snapshot.graphRev}
          </p>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setDiagnosticsOpen((v) => !v)}
            aria-label="Toggle prefix cache and SFT diagnostics"
            aria-expanded={diagnosticsOpen}
            className={`p-1.5 rounded border text-xs transition-colors ${
              diagnosticsOpen
                ? 'border-accent text-accent-ink bg-accent/10'
                : 'border-transparent text-ink-secondary hover:bg-surface-hover hover:text-ink-primary'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setMessages([]);
              setRawHistory([]);
              setProposalError(null);
              notify({
                severity: 'info',
                title: 'Conversation cleared',
                dedupeKey: 'companion-clear',
              });
            }}
            aria-label="Clear companion conversation"
            className="p-1.5 rounded text-ink-secondary hover:bg-surface-hover hover:text-ink-primary active:scale-[0.96] transition-all"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Dialectical Companion"
            className="p-1.5 rounded text-ink-secondary hover:bg-surface-hover hover:text-ink-primary transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Optional Prefix Cache Diagnostics & Opt-In SFT Panel */}
      {diagnosticsOpen && (
        <div className="px-4 py-3 border-b border-border-subtle bg-surface-hover/80 space-y-2.5 text-[11px]">
          <div className="flex items-center justify-between font-mono-num text-ink-secondary">
            <span>Implicit Prefix Cache</span>
            <span className="text-ink-primary">
              cached: {lastUsage?.cachedContentTokenCount ?? 0} · prompt: {lastUsage?.promptTokenCount ?? 0}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 pt-1 border-t border-border-subtle">
            <label className="inline-flex items-center gap-1.5 text-ink-primary cursor-pointer">
              <input
                type="checkbox"
                checked={sftOptIn}
                onChange={(e) => setSftOptIn(e.target.checked)}
                className="accent-accent"
              />
              <span>Opt-in local SFT curation (.jsonl)</span>
            </label>
            {sftOptIn && (
              <button
                type="button"
                onClick={handleExportSft}
                disabled={goldCount === 0}
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-accent text-accent-on disabled:opacity-40 font-medium"
              >
                <Download className="w-3 h-3" />
                Export ({goldCount})
              </button>
            )}
          </div>
          <p className="text-[10px] text-ink-muted leading-snug">
            Local-only privacy: SFT export is disabled by default and never uploads automatically. Mark
            verified responses Gold to export Vertex AI Gemini JSONL locally.
          </p>
        </div>
      )}

      {/* Focus Context Ribbon + 5-Way Hermeneutic Mode Selector */}
      <div className="px-4 py-3 border-b border-border-subtle bg-canvas/70 space-y-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[10px] font-mono-num uppercase tracking-wide text-ink-muted">
              Focus Context · {incidentCount} {effectiveFocusNode ? 'incident links' : 'cross-bridges'}
            </div>
            <div
              className="text-xs font-semibold text-ink-primary truncate mt-0.5"
              title={effectiveFocusNode ? `${effectiveFocusNode.id} — ${extractNodeNotes(effectiveFocusNode)}` : 'Global corpus hubs'}
            >
              {effectiveFocusNode ? effectiveFocusNode.label : 'Global Corpus Overview (select any node)'}
            </div>
            {effectiveFocusNode && (
              <div className="text-[10px] font-mono-num text-ink-muted truncate">
                {effectiveFocusNode.type} · {effectiveFocusNode.id}
              </div>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => {
                if (autoSync) {
                  setPinnedNodeId(activeNodeId);
                  setAutoSync(false);
                } else {
                  setAutoSync(true);
                }
              }}
              aria-label={autoSync ? 'Disable Auto-Sync and pin context' : 'Enable Auto-Sync with canvas'}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[10px] font-mono-num transition-colors ${
                autoSync
                  ? 'border-teal/45 text-teal bg-teal/10'
                  : 'border-border-subtle text-ink-secondary hover:bg-surface-hover'
              }`}
            >
              {autoSync ? <Pin className="w-2.5 h-2.5" /> : <PinOff className="w-2.5 h-2.5" />}
              {autoSync ? 'Auto-Sync' : 'Pinned'}
            </button>
            {!autoSync && activeNodeId && activeNodeId !== pinnedNodeId && (
              <button
                type="button"
                onClick={() => setPinnedNodeId(activeNodeId)}
                className="px-2 py-1 rounded border border-accent text-[10px] font-medium text-accent-ink hover:bg-accent/10"
              >
                Sync to Selected
              </button>
            )}
          </div>
        </div>

        {/* 5-Way Hermeneutic Mode Selector */}
        <div className="space-y-1.5">
          <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Hermeneutic Mode">
            {HERMENEUTIC_MODE_LIST.map((m) => {
              const active = mode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setMode(m.id)}
                  title={m.description}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium border transition-colors ${
                    active
                      ? 'border-accent bg-accent text-accent-on'
                      : 'border-border-subtle bg-surface text-ink-secondary hover:text-ink-primary hover:bg-surface-hover'
                  }`}
                >
                  <span>{m.shortLabel}</span>
                  <span
                    className={`font-mono-num text-[9px] px-1 rounded ${
                      active
                        ? 'bg-accent-on/15 text-accent-on'
                        : 'bg-surface-hover text-ink-muted'
                    }`}
                  >
                    {m.thinkingTier}
                  </span>
                </button>
              );
            })}
          </div>
          <div className="flex items-center justify-between text-[10px] text-ink-muted">
            <span className="truncate pr-2">{HERMENEUTIC_MODES[mode].description}</span>
            <label className="inline-flex items-center gap-1 shrink-0 font-mono-num cursor-pointer text-ink-secondary">
              <input
                type="checkbox"
                checked={deepAudit}
                onChange={(e) => setDeepAudit(e.target.checked)}
                className="accent-accent"
              />
              <span>XHIGH</span>
            </label>
          </div>
        </div>
      </div>

      {/* Message Feed */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
        {messages.length === 0 ? (
          <div className="space-y-3">
            <div className="p-3.5 rounded-md border border-border-subtle bg-surface text-xs text-ink-secondary leading-relaxed">
              <strong className="text-ink-primary block mb-1">
                Graph-Native Dialectical Inquiry
              </strong>
              Ask about any thinker, paradox, or apophatic lineage. Verified graph concepts appear as
              clickable pills that focus the D3 force graph; structural additions stage read-only cards
              requiring your explicit <strong className="text-ink-primary">Approve &amp; Merge</strong>.
            </div>

            <div className="space-y-1.5">
              <div className="text-[10px] font-mono-num uppercase tracking-wide text-ink-muted">
                Suggested {HERMENEUTIC_MODES[mode].shortLabel} Inquiries
              </div>
              {starterChips.map((chip, idx) => (
                <button
                  key={`chip-${idx}`}
                  type="button"
                  onClick={() => sendMessage(chip)}
                  className="w-full text-left px-3 py-2 rounded-md border border-border-subtle bg-surface hover:border-accent hover:bg-surface-hover text-xs text-ink-primary transition-colors leading-snug"
                >
                  {chip}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => {
            if (msg.role === 'user') {
              return (
                <div key={msg.id} className="flex justify-end">
                  <div className="max-w-[88%] px-3.5 py-2.5 rounded-md bg-accent text-accent-on text-xs leading-relaxed">
                    <div className="text-[10px] font-mono-num opacity-80 mb-1">
                      {HERMENEUTIC_MODES[msg.mode].shortLabel}
                    </div>
                    <div className="whitespace-pre-wrap">{msg.text}</div>
                  </div>
                </div>
              );
            }

            const thoughtOpen = openThoughtIds.has(msg.id);
            return (
              <div
                key={msg.id}
                className="rounded-md border border-border-subtle bg-surface p-3.5 space-y-3"
              >
                {/* Collapsed Reasoning Trace Accordion (part.thought === true) */}
                {msg.thoughtText && msg.thoughtText.trim().length > 0 && (
                  <div className="rounded border border-border-subtle bg-canvas">
                    <button
                      type="button"
                      onClick={() =>
                        setOpenThoughtIds((prev) => {
                          const next = new Set(prev);
                          if (next.has(msg.id)) next.delete(msg.id);
                          else next.add(msg.id);
                          return next;
                        })
                      }
                      aria-expanded={thoughtOpen}
                      className="w-full px-2.5 py-1.5 flex items-center justify-between text-[11px] font-mono-num text-ink-secondary hover:text-ink-primary"
                    >
                      <span className="inline-flex items-center gap-1">
                        {thoughtOpen ? (
                          <ChevronDown className="w-3 h-3" />
                        ) : (
                          <ChevronRight className="w-3 h-3" />
                        )}
                        Reasoning Trace ({msg.thoughtText.length} chars)
                      </span>
                      <span>{HERMENEUTIC_MODES[msg.mode].thinkingTier}</span>
                    </button>
                    {thoughtOpen && (
                      <div className="px-2.5 pb-2.5 pt-1 border-t border-border-subtle text-[11px] font-mono-num text-ink-secondary whitespace-pre-wrap max-h-48 overflow-y-auto leading-relaxed">
                        {msg.thoughtText}
                      </div>
                    )}
                  </div>
                )}

                {/* Inline Tool Action Badges with Replay / Reset Lens */}
                {msg.toolActions && msg.toolActions.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {msg.toolActions.map((act) => (
                      <div
                        key={act.id}
                        className="inline-flex items-center gap-1.5 px-2 py-1 rounded border border-border-subtle bg-surface-hover text-[10px] font-mono-num text-ink-primary"
                      >
                        <Link2 className="w-2.5 h-2.5 text-accent-ink" />
                        <span>{act.name}</span>
                        {(act.name === 'focus_node' ||
                          act.name === 'highlight_path' ||
                          act.name === 'filter_graph_lens') && (
                          <button
                            type="button"
                            onClick={() => applyToolActionToCanvas(act)}
                            className="text-accent-ink hover:underline"
                          >
                            Replay
                          </button>
                        )}
                        {act.name === 'filter_graph_lens' && act.args.action === 'apply' && (
                          <button
                            type="button"
                            onClick={() => canvasBridge.applyLens(null)}
                            className="text-warning hover:underline"
                          >
                            Reset Lens
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {/* Main Streaming Scholarly Prose with Buffered Clickable Pills */}
                {msg.text ? (
                  <FormattedScholarlyBody
                    text={msg.text}
                    isComplete={!msg.isStreaming}
                    validNodeMap={validNodeMap}
                    onFocusPill={(nid) => canvasBridge.focusNode(nid, autoSync)}
                  />
                ) : msg.isStreaming ? (
                  <div className="inline-flex items-center gap-1.5 text-xs font-mono-num text-ink-muted">
                    <Loader2 className="w-3 h-3 animate-spin text-accent-ink" />
                    <span>Synthesizing grounded response…</span>
                  </div>
                ) : null}

                {/* Error display */}
                {msg.error && (
                  <div className="p-2.5 rounded border border-danger/35 bg-danger/10 text-xs text-danger">
                    {msg.error}
                  </div>
                )}

                {/* Approval-Gated Ontological Proposal Cards */}
                {msg.proposals && msg.proposals.length > 0 && (
                  <div className="space-y-2.5 pt-1">
                    {msg.proposals.map((prop) => {
                      const isEditing = editingProposalId === prop.proposal_id;
                      const isBusy = proposalBusyId === prop.proposal_id;
                      return (
                        <div
                          key={prop.proposal_id}
                          data-testid="proposal-card"
                          className="rounded-md border border-warning/40 bg-warning/10 p-3 space-y-2 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono-num text-[10px] font-semibold uppercase text-warning">
                              Ontological Proposal · {prop.proposal_type}
                            </span>
                            <span className="font-mono-num text-[10px] text-ink-muted">
                              {prop.status}
                            </span>
                          </div>

                          {isEditing ? (
                            <div className="space-y-2">
                              <input
                                type="text"
                                aria-label="Proposal title"
                                value={proposalDraft.title}
                                onChange={(e) =>
                                  setProposalDraft((d) => ({ ...d, title: e.target.value }))
                                }
                                className="w-full px-2 py-1 text-xs rounded border border-border-subtle bg-surface text-ink-primary focus:outline-none focus:border-accent"
                              />
                              <textarea
                                rows={2}
                                aria-label="Proposal philosophical notes"
                                value={proposalDraft.philosophical_notes}
                                onChange={(e) =>
                                  setProposalDraft((d) => ({
                                    ...d,
                                    philosophical_notes: e.target.value,
                                  }))
                                }
                                className="w-full px-2 py-1 text-xs rounded border border-border-subtle bg-surface text-ink-primary focus:outline-none focus:border-accent"
                              />
                              <textarea
                                rows={2}
                                aria-label="Proposal rationale"
                                value={proposalDraft.rationale}
                                onChange={(e) =>
                                  setProposalDraft((d) => ({ ...d, rationale: e.target.value }))
                                }
                                className="w-full px-2 py-1 text-xs rounded border border-border-subtle bg-surface text-ink-primary focus:outline-none focus:border-accent"
                              />
                            </div>
                          ) : (
                            <>
                              <div className="font-semibold text-ink-primary">
                                {prop.title}
                              </div>
                              <p className="text-ink-secondary leading-relaxed">
                                {prop.philosophical_notes}
                              </p>
                              <p className="text-[11px] text-ink-secondary">
                                <strong className="text-ink-primary">Rationale:</strong> {prop.rationale}
                              </p>
                              {prop.parent_node_id && (
                                <div className="font-mono-num text-[10px] text-ink-muted">
                                  Anchor: {prop.parent_node_id} · relation: {prop.relation_type ?? 'RESONATES_WITH'} (editorial)
                                </div>
                              )}
                            </>
                          )}

                          {prop.status === 'pending' ? (
                            <div className="flex flex-wrap items-center gap-1.5 pt-1">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleApproveProposal(msg.id, prop)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-accent text-accent-on text-[11px] font-medium hover:opacity-90 disabled:opacity-50"
                              >
                                <Check className="w-3 h-3" />
                                {isBusy ? 'Merging…' : 'Approve & Merge'}
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => {
                                  if (isEditing) {
                                    setEditingProposalId(null);
                                  } else {
                                    setEditingProposalId(prop.proposal_id);
                                    setProposalDraft({
                                      title: prop.title,
                                      philosophical_notes: prop.philosophical_notes,
                                      rationale: prop.rationale,
                                    });
                                  }
                                }}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border-subtle bg-surface hover:bg-surface-hover text-[11px] text-ink-primary"
                              >
                                <Edit3 className="w-3 h-3" />
                                {isEditing ? 'Cancel Edit' : 'Edit Fields'}
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleDismissProposal(msg.id, prop.proposal_id)}
                                className="px-2 py-1 rounded text-[11px] text-ink-secondary hover:text-ink-primary hover:underline"
                              >
                                Dismiss
                              </button>
                            </div>
                          ) : prop.status === 'approved' ? (
                            <div className="text-[11px] font-mono-num text-teal">
                              Merged into Schema 2.0.0 ({prop.committedNodeId ?? 'bridge'}) · decision{' '}
                              {prop.decisionNodeId}
                            </div>
                          ) : (
                            <div className="text-[11px] font-mono-num text-ink-muted">
                              Dismissed — canonical graph unchanged.
                            </div>
                          )}
                        </div>
                      );
                    })}
                    {proposalError && (
                      <div className="text-[11px] text-danger">{proposalError}</div>
                    )}
                  </div>
                )}

                {/* Turn Footer: Usage + Opt-In Mark Gold */}
                {!msg.isStreaming && msg.text && (
                  <div className="pt-2 border-t border-border-subtle flex items-center justify-between text-[10px] font-mono-num text-ink-muted">
                    <span>
                      {msg.usage?.cachedContentTokenCount
                        ? `cached ${msg.usage.cachedContentTokenCount} tok`
                        : HERMENEUTIC_MODES[msg.mode].shortLabel}
                    </span>
                    {sftOptIn && (
                      <button
                        type="button"
                        onClick={() =>
                          setMessages((prev) =>
                            prev.map((m) => (m.id === msg.id ? { ...m, isGold: !m.isGold } : m)),
                          )
                        }
                        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border transition-colors ${
                          msg.isGold
                            ? 'border-warning bg-warning/10 text-warning'
                            : 'border-border-subtle text-ink-secondary hover:text-ink-primary'
                        }`}
                      >
                        <Star className="w-2.5 h-2.5" />
                        {msg.isGold ? 'Gold' : 'Mark Gold'}
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
        <div ref={feedEndRef} />
      </div>

      {/* Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          sendMessage(input);
        }}
        className="p-3 border-t border-border-subtle bg-surface/85 space-y-2"
      >
        <div className="relative">
          <textarea
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                sendMessage(input);
              }
            }}
            placeholder={`Interrogate in ${HERMENEUTIC_MODES[mode].shortLabel} mode… (Enter to send, Shift+Enter newline)`}
            aria-label="Dialectical Companion prompt"
            className="w-full resize-none px-3 py-2 text-xs rounded-md border border-border-subtle bg-canvas text-ink-primary placeholder:text-ink-muted focus:outline-none focus:border-accent"
          />
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-mono-num text-ink-muted">
            {activeLens ? 'Lens active · ' : ''}
            {HERMENEUTIC_MODES[mode].thinkingTier}
            {deepAudit ? ' → XHIGH' : ''}
          </span>
          {streaming ? (
            <button
              type="button"
              onClick={handleStopGenerating}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-danger text-accent-on text-xs font-medium hover:opacity-90"
            >
              <Square className="w-3 h-3" />
              Stop Generating
            </button>
          ) : (
            <button
              type="submit"
              disabled={!input.trim()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-accent text-accent-on text-xs font-medium hover:opacity-90 disabled:opacity-45"
            >
              <Send className="w-3 h-3" />
              Send
            </button>
          )}
        </div>
      </form>
    </aside>
  );
}
