'use client';

import { useState } from 'react';
import { Loader2, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { EDGE_STATUSES } from '@/lib/schema';
import { useActionFeedback } from '@/lib/ui/action-feedback';
import type { SourceReaderTarget, WorkspaceState } from './types';

interface AuditSurfaceProps {
  state: WorkspaceState;
  onRefresh: () => Promise<void>;
  onOpenSource: (target: SourceReaderTarget) => void;
}

type DrilldownKind =
  | null
  | 'sources_all'
  | 'sources_compiled'
  | 'sources_excerpted'
  | 'sources_refused'
  | 'edges_all'
  | 'edges_textual'
  | 'edges_inferential'
  | 'edges_editorial'
  | 'edges_disputed'
  | 'quotes_verified'
  | 'quotes_withheld'
  | 'nodes_provisional';

export default function AuditSurface({
  state,
  onRefresh,
  onOpenSource,
}: AuditSurfaceProps) {
  const { notify } = useActionFeedback();
  const [drilldown, setDrilldown] = useState<DrilldownKind>('sources_all');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [adjReasons, setAdjReasons] = useState<Record<string, string>>({});
  const [wbReasons, setWbReasons] = useState<Record<string, string>>({});
  const [showNewProposal, setShowNewProposal] = useState(false);
  const [newWbFilename, setNewWbFilename] = useState('reading-note.md');
  const [newWbMarkdown, setNewWbMarkdown] = useState('');
  const [newWbRationale, setNewWbRationale] = useState('');
  const [removeTargetId, setRemoveTargetId] = useState<string | null>(null);
  const [removeConfirmInput, setRemoveConfirmInput] = useState('');

  const [verifyReport, setVerifyReport] = useState<{
    ok: boolean;
    edgesSampled: number;
    spansChecked: number;
    spansPassed: number;
    invariantCount?: number;
    invariantsPassed: boolean;
    failures: Array<{ edgeId: string; reason: string }>;
  } | null>(null);

  const [rebuildReport, setRebuildReport] = useState<{
    beforeNodeCount: number;
    afterNodeCount: number;
    beforeEdgeCount: number;
    afterEdgeCount: number;
    identicalEdgeIds: boolean;
    rebuiltSources: number;
    elapsedMs: number;
  } | null>(null);

  // Source counts (strictly summing to total registered sources per §II.6 & Rubric #10)
  const compiledSources = state.sources.filter((s) => s.status === 'compiled');
  const excerptedSources = state.sources.filter(
    (s) => s.status === 'excerpted' || s.status === 'registered',
  );
  const refusedSources = state.sources.filter(
    (s) =>
      s.status === 'refused' ||
      s.status === 'ocr_required' ||
      s.status === 'too_short' ||
      s.status === 'failed_with_reason' ||
      s.status === 'removed',
  );

  const verifiedQuotes = state.nodes.filter((n) => n.type === 'quote' && Boolean(n.data?.verified));
  const provisionalNodes = state.nodes.filter((n) => n.provisional);
  const decisionNodes = state.nodes.filter((n) => n.type === 'decision');
  const nodeMap = new Map(state.nodes.map((n) => [n.id, n]));

  const edgesByStatus = Object.fromEntries(
    EDGE_STATUSES.map((st) => [st, state.edges.filter((e) => e.status === st)]),
  ) as Record<(typeof EDGE_STATUSES)[number], typeof state.edges>;

  const runAuditPost = async (action: string, extra: Record<string, unknown> = {}) => {
    setBusyAction(action);
    setFeedback(null);
    try {
      const res = await fetch('/api/audit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...extra }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `Audit action "${action}" failed.`);
      return json;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Audit operation failed.';
      setFeedback({ kind: 'error', text: msg });
      notify({
        severity: 'error',
        title: 'Audit action failed',
        detail: msg,
        dedupeKey: `audit-${action}`,
      });
      return null;
    } finally {
      setBusyAction(null);
    }
  };

  const handleVerify50 = async () => {
    notify({
      severity: 'active',
      title: 'Verifying spans against vault…',
      dedupeKey: 'audit-verify',
    });
    const json = await runAuditPost('verify_sample_50');
    if (json) {
      setVerifyReport(json);
      const text = `Live vault audit checked ${json.spansChecked} span(s) across ${json.edgesSampled} edge(s): ${json.spansPassed}/${json.spansChecked} passed substring verification; invariants ${json.invariantsPassed ? 'passed' : 'failed'}.`;
      setFeedback({ kind: json.ok ? 'ok' : 'error', text });
      notify({
        severity: json.ok ? 'success' : 'error',
        title: json.ok
          ? `Verified ${json.spansPassed}/${json.spansChecked} spans against vault`
          : 'Vault span audit detected mismatch',
        detail: `Invariants ${json.invariantsPassed ? 'passed' : 'failed'}.`,
        dedupeKey: 'audit-verify',
      });
    }
  };

  const handleRebuild = async () => {
    notify({
      severity: 'active',
      title: 'Rebuilding derived store from vault…',
      dedupeKey: 'audit-rebuild',
    });
    const json = await runAuditPost('rebuild');
    if (json?.rebuild) {
      setRebuildReport(json.rebuild);
      await onRefresh();
      const text = `Rebuilt derived store from ${json.rebuild.rebuiltSources} immutable vault file(s) in ${json.rebuild.elapsedMs} ms. Edge IDs identical: ${json.rebuild.identicalEdgeIds ? 'yes' : 'no'}.`;
      setFeedback({ kind: json.rebuild.identicalEdgeIds ? 'ok' : 'error', text });
      notify({
        severity: json.rebuild.identicalEdgeIds ? 'success' : 'warning',
        title: `Vault rebuild complete (${json.rebuild.elapsedMs}ms)`,
        detail: `Deterministic Edge IDs identical: ${json.rebuild.identicalEdgeIds ? 'yes' : 'no'}.`,
        dedupeKey: 'audit-rebuild',
      });
    }
  };

  const handleAdjudicate = async (id: string, decision: 'merged' | 'declined') => {
    const reason = (adjReasons[id] ?? '').trim();
    if (!reason) {
      const text = 'Enter a recorded scholarly reason before merging or declining a candidate pair.';
      setFeedback({ kind: 'error', text });
      notify({ severity: 'warning', title: 'Scholarly reason required', detail: text, dedupeKey: 'audit-adj' });
      return;
    }
    const json = await runAuditPost('adjudicate', { adjudicationId: id, decision, reason });
    if (json) {
      await onRefresh();
      const text = `Adjudication ${id} recorded as ${decision}; decision node and provenance preserved in audit trail.`;
      setFeedback({ kind: 'ok', text });
      notify({ severity: 'success', title: `Adjudication ${decision}`, detail: text, dedupeKey: 'audit-adj' });
    }
  };

  const handleReviewWriteback = async (proposalId: string, decision: 'approved' | 'rejected') => {
    const rationale = (wbReasons[proposalId] ?? '').trim();
    if (!rationale) {
      const text = 'Enter an explicit rationale before approving or rejecting a write-back proposal.';
      setFeedback({ kind: 'error', text });
      notify({ severity: 'warning', title: 'Rationale required', detail: text, dedupeKey: 'audit-wb' });
      return;
    }
    const json = await runAuditPost('review_writeback', { proposalId, decision, rationale });
    if (json) {
      await onRefresh();
      const text =
        decision === 'approved'
          ? `Write-back ${proposalId} approved -> wrote ${json.writtenPath} and recorded decision node ${json.decisionId}.`
          : `Write-back ${proposalId} rejected and recorded in decision node ${json.decisionId}.`;
      setFeedback({ kind: 'ok', text });
      notify({
        severity: 'success',
        title: decision === 'approved' ? 'Write-back note approved' : 'Write-back rejected',
        detail: text,
        dedupeKey: 'audit-wb',
      });
    }
  };

  const handleCreateWriteback = async (e: React.FormEvent) => {
    e.preventDefault();
    const json = await runAuditPost('create_writeback', {
      proposalType: 'append_note',
      targetFilename: newWbFilename,
      proposedMarkdown: newWbMarkdown,
      rationale: newWbRationale,
    });
    if (json) {
      setShowNewProposal(false);
      setNewWbMarkdown('');
      setNewWbRationale('');
      await onRefresh();
      const text = `Queued write-back proposal ${json.proposal.id} (pending human review; Class 1 vault files untouched).`;
      setFeedback({ kind: 'ok', text });
      notify({ severity: 'success', title: 'Write-back proposal queued', detail: text, dedupeKey: 'audit-wb' });
    }
  };

  const handleTwoStepRemove = async (sourceId: string) => {
    setBusyAction('remove_source');
    setFeedback(null);
    try {
      const res = await fetch(`/api/source/${encodeURIComponent(sourceId)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmationPhrase: removeConfirmInput }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Removal confirmation failed.');
      setRemoveTargetId(null);
      setRemoveConfirmInput('');
      await onRefresh();
      const text = `Source ${json.removedSourceId} marked removed. ${json.orphanedEdgesRetired} dependent edge(s) retired and logged in audit trail.`;
      setFeedback({ kind: 'ok', text });
      notify({ severity: 'success', title: 'Source removed & logged', detail: text, dedupeKey: 'audit-remove' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Source removal failed.';
      setFeedback({ kind: 'error', text: msg });
      notify({ severity: 'error', title: 'Source removal failed', detail: msg, dedupeKey: 'audit-remove' });
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="max-w-6xl mx-auto px-6 py-8 space-y-10">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-6 border-b border-border-subtle">
        <div>
          <h1 className="font-serif-display text-2xl font-semibold text-ink-primary">
            Audit Ledger &amp; Provenance
          </h1>
          <p className="text-sm text-ink-secondary mt-1 max-w-2xl">
            Every claim in Layer A is countable by status; every registered source is accounted for
            without silent drops. Click any count below to inspect the exact rows it summarizes.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            data-testid="audit-verify-btn"
            disabled={busyAction !== null}
            onClick={handleVerify50}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-border-subtle rounded-md bg-surface text-ink-primary hover:bg-surface-hover disabled:opacity-50 active:scale-[0.98] transition-all whitespace-nowrap"
          >
            {busyAction === 'verify_sample_50' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <ShieldCheck className="w-3.5 h-3.5" />
            )}
            {busyAction === 'verify_sample_50' ? 'Verifying…' : 'Verify Spans vs Vault'}
          </button>
          <button
            type="button"
            data-testid="audit-rebuild-btn"
            disabled={busyAction !== null}
            onClick={handleRebuild}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md bg-accent text-accent-on hover:opacity-90 disabled:opacity-50 active:scale-[0.98] transition-all whitespace-nowrap"
          >
            {busyAction === 'rebuild' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            {busyAction === 'rebuild' ? 'Rebuilding…' : 'Rebuild from Vault'}
          </button>
        </div>
      </div>

      {feedback && (
        <div
          role="status"
          className={`p-4 rounded-md border text-sm ${
            feedback.kind === 'error'
              ? 'border-danger/35 bg-danger/10 text-danger'
              : 'border-teal/35 bg-teal/10 text-teal'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* 5-Question Reconciled Ledger Grid (Every count clickable!) */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="border border-border-subtle rounded-md bg-surface p-4 space-y-2">
          <div className="text-xs text-ink-secondary">1. Sources Registered</div>
          <button
            type="button"
            onClick={() => setDrilldown('sources_all')}
            className="text-2xl font-mono-num font-semibold text-ink-primary hover:text-accent-ink transition-colors"
          >
            {state.sources.length}
          </button>
          <div className="text-xs font-mono-num text-ink-muted flex flex-wrap gap-x-2">
            <button type="button" onClick={() => setDrilldown('sources_compiled')} className="hover:text-ink-primary hover:underline">
              {compiledSources.length} compiled
            </button>
            <span aria-hidden="true">·</span>
            <button type="button" onClick={() => setDrilldown('sources_excerpted')} className="hover:text-ink-primary hover:underline">
              {excerptedSources.length} excerpted
            </button>
            <span aria-hidden="true">·</span>
            <button type="button" onClick={() => setDrilldown('sources_refused')} className="hover:text-ink-primary hover:underline">
              {refusedSources.length} refused/other
            </button>
          </div>
        </div>

        <div className="border border-border-subtle rounded-md bg-surface p-4 space-y-2">
          <div className="text-xs text-ink-secondary">2. Layer A Assertions</div>
          <button
            type="button"
            onClick={() => setDrilldown('edges_all')}
            className="text-2xl font-mono-num font-semibold text-ink-primary hover:text-accent-ink transition-colors"
          >
            {state.edges.length}
          </button>
          <div className="text-xs font-mono-num text-ink-muted flex flex-wrap gap-x-2">
            <button type="button" onClick={() => setDrilldown('edges_textual')} className="hover:text-ink-primary hover:underline">
              {edgesByStatus.textual.length} txt
            </button>
            <button type="button" onClick={() => setDrilldown('edges_inferential')} className="hover:text-ink-primary hover:underline">
              {edgesByStatus.inferential.length} inf
            </button>
            <button type="button" onClick={() => setDrilldown('edges_editorial')} className="hover:text-ink-primary hover:underline">
              {edgesByStatus.editorial.length} ed
            </button>
            <button type="button" onClick={() => setDrilldown('edges_disputed')} className="hover:text-ink-primary hover:underline">
              {edgesByStatus.disputed.length} disp
            </button>
          </div>
        </div>

        <div className="border border-border-subtle rounded-md bg-surface p-4 space-y-2">
          <div className="text-xs text-ink-secondary">3. Quotes Verified / Withheld</div>
          <div className="flex items-baseline gap-2">
            <button
              type="button"
              onClick={() => setDrilldown('quotes_verified')}
              className="text-2xl font-mono-num font-semibold text-ink-primary hover:text-accent-ink transition-colors"
            >
              {verifiedQuotes.length}
            </button>
            <span className="text-xs text-ink-muted">/</span>
            <button
              type="button"
              onClick={() => setDrilldown('quotes_withheld')}
              className="text-base font-mono-num text-ink-secondary hover:text-ink-primary hover:underline"
            >
              {state.withheldQuotes.length} withheld
            </button>
          </div>
          <div className="text-xs text-ink-muted">
            0 unverified textual quotes permitted
          </div>
        </div>

        <div className="border border-border-subtle rounded-md bg-surface p-4 space-y-2">
          <div className="text-xs text-ink-secondary">4. Provisional Nodes</div>
          <button
            type="button"
            onClick={() => setDrilldown('nodes_provisional')}
            className="text-2xl font-mono-num font-semibold text-ink-primary hover:text-accent-ink transition-colors"
          >
            {provisionalNodes.length}
          </button>
          <div className="text-xs text-ink-muted">
            Excluded from centrality stats until adjudicated
          </div>
        </div>

        <div className="border border-border-subtle rounded-md bg-surface p-4 space-y-2">
          <div className="text-xs text-ink-secondary">5. Layer B Co-occurrence</div>
          <div className="text-2xl font-mono-num font-semibold text-ink-primary">
            {state.discourseEdges.length}
          </div>
          <div className="text-xs text-ink-muted">
            Separate table · window {state.config.windowSize} · not assertion
          </div>
        </div>
      </section>

      {/* Live verification / rebuild result banners */}
      {(verifyReport || rebuildReport) && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs font-mono-num">
          {verifyReport && (
            <div className="p-4 border border-border-subtle rounded-md bg-surface space-y-1 text-ink-secondary">
              <div className="font-sans font-semibold text-sm text-ink-primary">
                Live Substring Verification Audit
              </div>
              <div>
                Sampled edges: {verifyReport.edgesSampled} · Verified spans:{' '}
                {verifyReport.spansPassed}/{verifyReport.spansChecked}
              </div>
              <div>
                {verifyReport.invariantCount ?? 10} Write invariants (Schema {state.config.schemaVersion}):{' '}
                {verifyReport.invariantsPassed ? 'PASS' : 'FAIL'}
              </div>
            </div>
          )}
          {rebuildReport && (
            <div className="p-4 border border-border-subtle rounded-md bg-surface space-y-1 text-ink-secondary">
              <div className="font-sans font-semibold text-sm text-ink-primary">
                Deterministic Vault Rebuild Proof (G6)
              </div>
              <div>
                Nodes: {rebuildReport.beforeNodeCount} → {rebuildReport.afterNodeCount} · Edges:{' '}
                {rebuildReport.beforeEdgeCount} → {rebuildReport.afterEdgeCount}
              </div>
              <div>
                Identical Edge IDs: {rebuildReport.identicalEdgeIds ? 'TRUE' : 'FALSE'} (
                {rebuildReport.elapsedMs} ms)
              </div>
            </div>
          )}
        </div>
      )}

      {/* Drill-down Table */}
      {drilldown && (
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-ink-primary">
              Ledger Drill-Down: <span className="font-mono-num text-sm">{drilldown}</span>
            </h2>
            <span className="text-xs text-ink-muted">
              Click any metric tile above to switch rows
            </span>
          </div>

          <div className="overflow-x-auto border border-border-subtle rounded-md bg-surface">
            {drilldown.startsWith('sources_') && (
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-border-subtle text-xs text-ink-secondary">
                    <th className="py-2.5 px-4 font-medium">Source ID &amp; Title</th>
                    <th className="py-2.5 px-3 font-medium">Status</th>
                    <th className="py-2.5 px-3 font-medium text-right">Bytes</th>
                    <th className="py-2.5 px-4 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-subtle">
                  {(drilldown === 'sources_compiled'
                    ? compiledSources
                    : drilldown === 'sources_excerpted'
                      ? excerptedSources
                      : drilldown === 'sources_refused'
                        ? refusedSources
                        : state.sources
                  ).map((s) => (
                    <tr key={s.id} className="hover:bg-surface-hover/50 transition-colors">
                      <td className="py-2.5 px-4">
                        <div className="font-medium text-ink-primary">
                          {s.title}
                        </div>
                        <div className="text-xs font-mono-num text-ink-muted">
                          {s.id} · {s.path}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-xs font-mono-num text-ink-secondary">
                        {s.status}
                        {s.refusal_reason ? ` — ${s.refusal_reason}` : ''}
                      </td>
                      <td className="py-2.5 px-3 text-xs font-mono-num text-right text-ink-primary">
                        {s.bytes.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-4 text-right text-xs space-x-3 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onOpenSource({ sourceId: s.id })}
                          className="text-accent-ink hover:underline font-medium"
                        >
                          Read
                        </button>
                        {s.status !== 'removed' && (
                          <button
                            type="button"
                            onClick={() => {
                              setRemoveTargetId(s.id);
                              setRemoveConfirmInput('');
                            }}
                            className="inline-flex items-center gap-1 text-danger hover:underline"
                          >
                            <Trash2 className="w-3 h-3" />
                            Remove
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {drilldown.startsWith('edges_') && (
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-border-subtle text-xs text-ink-secondary">
                    <th className="py-2.5 px-4 font-medium">Edge</th>
                    <th className="py-2.5 px-3 font-medium">Status</th>
                    <th className="py-2.5 px-3 font-medium">Extractor</th>
                    <th className="py-2.5 px-4 font-medium text-right">Span</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-subtle">
                  {(drilldown === 'edges_all'
                    ? state.edges
                    : edgesByStatus[drilldown.replace('edges_', '') as (typeof EDGE_STATUSES)[number]]
                  ).map((e) => {
                    const ev = e.evidence_resolved[0];
                    return (
                      <tr key={e.id} className="hover:bg-surface-hover/50 transition-colors">
                        <td className="py-2.5 px-4 text-xs">
                          <span className="font-medium text-ink-primary">
                            {nodeMap.get(e.from)?.label ?? e.from}
                          </span>{' '}
                          <span className="font-mono-num text-ink-secondary">
                            —[{e.type}]→
                          </span>{' '}
                          <span className="font-medium text-ink-primary">
                            {nodeMap.get(e.to)?.label ?? e.to}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-xs font-mono-num text-ink-secondary">
                          {e.status}
                        </td>
                        <td className="py-2.5 px-3 text-xs font-mono-num text-ink-muted">
                          {e.extractor.model}
                        </td>
                        <td className="py-2.5 px-4 text-right text-xs">
                          {ev ? (
                            <button
                              type="button"
                              onClick={() =>
                                onOpenSource({
                                  sourceId: ev.source_id,
                                  start: ev.start,
                                  end: ev.end,
                                })
                              }
                              className="font-mono-num text-accent-ink hover:underline"
                            >
                              {ev.start}–{ev.end}
                            </button>
                          ) : (
                            <span className="text-ink-muted">warrant-only</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}

            {drilldown === 'quotes_verified' && (
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-border-subtle text-xs text-ink-secondary">
                    <th className="py-2.5 px-4 font-medium">Verified Quotation</th>
                    <th className="py-2.5 px-4 font-medium text-right">Offset</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-subtle">
                  {verifiedQuotes.map((q) => {
                    const srcId = String(q.data?.source_id ?? '');
                    const start = Number(q.data?.start ?? 0);
                    const end = Number(q.data?.end ?? 0);
                    return (
                      <tr key={q.id} className="hover:bg-surface-hover/50 transition-colors">
                        <td className="py-2.5 px-4 text-xs text-ink-primary">
                          “{String(q.data?.text ?? q.label)}”
                        </td>
                        <td className="py-2.5 px-4 text-right text-xs whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => onOpenSource({ sourceId: srcId, start, end })}
                            className="font-mono-num text-accent-ink hover:underline"
                          >
                            {start}–{end}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}

            {drilldown === 'quotes_withheld' && (
              <div className="p-4 text-xs text-ink-secondary">
                {state.withheldQuotes.length === 0 ? (
                  <p>Zero quotes withheld for span mismatch.</p>
                ) : (
                  <ul className="divide-y divide-border-subtle">
                    {state.withheldQuotes.map((w) => (
                      <li key={w.id} className="py-2 font-mono-num">
                        {w.source_id} · seg {w.segment_index} ({w.start_offset}–{w.end_offset}) —{' '}
                        {w.reason}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {drilldown === 'nodes_provisional' && (
              <div className="p-4 text-xs text-ink-secondary">
                {provisionalNodes.length === 0 ? (
                  <p>No provisional nodes pending adjudication.</p>
                ) : (
                  <ul className="divide-y divide-border-subtle">
                    {provisionalNodes.map((n) => (
                      <li key={n.id} className="py-2 flex justify-between">
                        <span className="font-medium text-ink-primary">
                          {n.label} ({n.type})
                        </span>
                        <span className="font-mono-num text-ink-muted">{n.id} · excluded from statistics</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Two-Step Confirmed Source Removal Dialog (EC-27) */}
      {removeTargetId && (
        <section className="p-5 border border-danger/40 bg-danger/10 rounded-md space-y-3">
          <h3 className="text-sm font-semibold text-danger">
            Confirm Explicit Source Removal (Two-Step Logged Action)
          </h3>
          <p className="text-xs text-ink-primary">
            Removing <span className="font-mono-num font-semibold">{removeTargetId}</span> retires
            all Layer A edges derived from this source, deletes its FTS5 and Layer B indexes, and
            retains an audit event recording the removal and orphaned edge count. Type{' '}
            <span className="font-mono-num font-semibold">{removeTargetId}</span> to confirm:
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="text"
              value={removeConfirmInput}
              onChange={(e) => setRemoveConfirmInput(e.target.value)}
              placeholder={removeTargetId}
              className="px-3 py-1.5 text-xs font-mono-num rounded border border-border-subtle bg-surface text-ink-primary placeholder:text-ink-muted focus:outline-none focus:border-accent"
            />
            <button
              type="button"
              disabled={busyAction !== null || removeConfirmInput.trim() !== removeTargetId}
              onClick={() => handleTwoStepRemove(removeTargetId)}
              className="px-3.5 py-1.5 text-xs font-medium rounded bg-danger text-accent-on disabled:opacity-40"
            >
              Confirm Removal
            </button>
            <button
              type="button"
              onClick={() => setRemoveTargetId(null)}
              className="px-3 py-1.5 text-xs text-ink-secondary hover:text-ink-primary"
            >
              Cancel
            </button>
          </div>
        </section>
      )}

      {/* Tier 3 Adjudication Queue + Tier 2 Alias Table */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 pt-4 border-t border-border-subtle">
        {/* Adjudication Queue (EC-11: never auto-merge!) */}
        <section className="space-y-3">
          <h2 className="text-base font-semibold text-ink-primary">
            Tier 3 Adjudication Queue
          </h2>
          <p className="text-xs text-ink-secondary">
            Candidate pairs above similarity threshold are queued for human decision and never
            auto-merged.
          </p>

          {state.adjudications.length === 0 ? (
            <p className="text-xs text-ink-secondary">No adjudication pairs recorded.</p>
          ) : (
            <ul className="space-y-3">
              {state.adjudications.map((adj) => (
                <li
                  key={adj.id}
                  className="p-4 border border-border-subtle rounded-md bg-surface space-y-2.5 text-xs"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-ink-primary">
                      {adj.candidate_a_label} ↔ {adj.candidate_b_label}
                    </span>
                    <span className="font-mono-num text-ink-muted">
                      sim {adj.similarity.toFixed(2)} · {adj.status}
                    </span>
                  </div>
                  {adj.status === 'pending' ? (
                    <div className="space-y-2">
                      <input
                        type="text"
                        value={adjReasons[adj.id] ?? ''}
                        onChange={(e) =>
                          setAdjReasons((prev) => ({ ...prev, [adj.id]: e.target.value }))
                        }
                        placeholder="Record scholarly reason for merge or distinction…"
                        className="w-full px-2.5 py-1.5 rounded border border-border-subtle bg-canvas text-ink-primary placeholder:text-ink-muted focus:outline-none focus:border-accent"
                      />
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => handleAdjudicate(adj.id, 'merged')}
                          className="px-3 py-1 rounded bg-accent text-accent-on font-medium hover:opacity-90"
                        >
                          Merge &amp; Preserve Alias
                        </button>
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => handleAdjudicate(adj.id, 'declined')}
                          className="px-3 py-1 rounded border border-border-subtle text-ink-primary hover:bg-surface-hover"
                        >
                          Keep Distinct
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p className="text-ink-secondary">
                      Decision ({adj.status}): {adj.reason}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Tier 2 Inspectable Alias Table */}
        <section className="space-y-3">
          <h2 className="text-base font-semibold text-ink-primary">
            Tier 2 Alias Table ({state.aliases.length})
          </h2>
          <p className="text-xs text-ink-secondary">
            Surface forms mapped deterministically to canonical node IDs (data, not code).
          </p>
          <div className="border border-border-subtle rounded-md bg-surface overflow-hidden">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-border-subtle text-ink-secondary">
                  <th className="py-2 px-3 font-medium">Surface Form</th>
                  <th className="py-2 px-3 font-medium">Canonical Node</th>
                  <th className="py-2 px-3 font-medium">Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {state.aliases.map((a) => (
                  <tr key={a.id}>
                    <td className="py-2 px-3 font-medium text-ink-primary">
                      {a.surface_form}
                    </td>
                    <td className="py-2 px-3 font-mono-num text-ink-muted">
                      {a.canonical_label ?? a.canonical_node_id}
                    </td>
                    <td className="py-2 px-3 text-ink-secondary">
                      {a.source_note}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {/* Vault Sovereignty — Write-Back Governance Queue (WRITEBACK_MODE = proposal_only) */}
      <section className="pt-6 border-t border-border-subtle space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-ink-primary">
              Vault Sovereignty — Write-Back Proposal Queue ({state.writebackProposals.length})
            </h2>
            <p className="text-xs text-ink-secondary mt-0.5">
              Mode: <span className="font-mono-num">{state.config.writebackMode ?? 'proposal_only'}</span>.
              Class 1 immutable sources in <span className="font-mono-num">data/vault/</span> are never modified;
              approved notes write strictly inside <span className="font-mono-num">data/vault-notes/</span> with a first-class <span className="font-mono-num">decision</span> node.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowNewProposal((v) => !v)}
            className="px-3 py-1.5 text-xs font-medium border border-border-subtle rounded-md bg-surface text-ink-primary hover:bg-surface-hover transition-colors"
          >
            {showNewProposal ? 'Close form' : 'Propose Vault Note'}
          </button>
        </div>

        {showNewProposal && (
          <form
            onSubmit={handleCreateWriteback}
            className="p-4 border border-border-subtle rounded-md bg-surface space-y-3 text-xs"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="text-ink-secondary">Target note filename (.md)</span>
                <input
                  type="text"
                  required
                  value={newWbFilename}
                  onChange={(e) => setNewWbFilename(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded border border-border-subtle bg-canvas text-ink-primary font-mono-num focus:outline-none focus:border-accent"
                />
              </label>
              <label className="space-y-1">
                <span className="text-ink-secondary">Curator rationale</span>
                <input
                  type="text"
                  required
                  value={newWbRationale}
                  onChange={(e) => setNewWbRationale(e.target.value)}
                  placeholder="Why should this note be written to data/vault-notes/?"
                  className="w-full px-2.5 py-1.5 rounded border border-border-subtle bg-canvas text-ink-primary placeholder:text-ink-muted focus:outline-none focus:border-accent"
                />
              </label>
            </div>
            <label className="block space-y-1">
              <span className="text-ink-secondary">Proposed Markdown content</span>
              <textarea
                rows={3}
                required
                value={newWbMarkdown}
                onChange={(e) => setNewWbMarkdown(e.target.value)}
                placeholder="# Reading Note..."
                className="w-full px-2.5 py-1.5 rounded border border-border-subtle bg-canvas text-ink-primary placeholder:text-ink-muted font-mono-num focus:outline-none focus:border-accent"
              />
            </label>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={busyAction !== null}
                className="px-3.5 py-1.5 rounded bg-accent text-accent-on font-medium hover:opacity-90"
              >
                Queue Proposal
              </button>
            </div>
          </form>
        )}

        {state.writebackProposals.length === 0 ? (
          <p className="text-xs text-ink-secondary">
            No write-back proposals queued.
          </p>
        ) : (
          <ul className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {state.writebackProposals.map((prop) => (
              <li
                key={prop.id}
                className="p-4 border border-border-subtle rounded-md bg-surface space-y-2.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono-num font-semibold text-ink-primary">
                    {prop.target_filename}
                  </span>
                  <span className="font-mono-num text-ink-muted">
                    {prop.proposal_type} · <strong className="text-ink-primary">{prop.status}</strong>
                  </span>
                </div>
                <pre className="whitespace-pre-wrap font-mono-num text-[11px] p-2.5 rounded bg-canvas border border-border-subtle text-ink-primary max-h-32 overflow-y-auto">
                  {prop.proposed_markdown}
                </pre>
                <p className="text-ink-secondary">{prop.rationale}</p>

                {prop.status === 'pending' ? (
                  <div className="space-y-2 pt-1">
                    <input
                      type="text"
                      value={wbReasons[prop.id] ?? ''}
                      onChange={(e) =>
                        setWbReasons((prev) => ({ ...prev, [prop.id]: e.target.value }))
                      }
                      placeholder="Record approval or rejection rationale…"
                      className="w-full px-2.5 py-1.5 rounded border border-border-subtle bg-canvas text-ink-primary placeholder:text-ink-muted focus:outline-none focus:border-accent"
                    />
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => handleReviewWriteback(prop.id, 'approved')}
                        className="px-3 py-1 rounded bg-accent text-accent-on font-medium hover:opacity-90"
                      >
                        Approve &amp; Write Note
                      </button>
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => handleReviewWriteback(prop.id, 'rejected')}
                        className="px-3 py-1 rounded border border-border-subtle text-ink-primary hover:bg-surface-hover"
                      >
                        Reject
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="font-mono-num text-[11px] text-ink-muted">
                    decision: {prop.decision_id ?? 'recorded'}
                    {prop.written_path ? ` · file: ${prop.written_path}` : ''}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* First-Class Decision Nodes & Recent 5-Signal Retrieval Runs */}
      <section className="pt-6 border-t border-border-subtle grid grid-cols-1 lg:grid-cols-2 gap-8 items-start">
        <div className="space-y-3">
          <h2 className="text-base font-semibold text-ink-primary">
            First-Class Decision Nodes ({decisionNodes.length})
          </h2>
          <p className="text-xs text-ink-secondary">
            Every human adjudication, contest, removal, or write-back ruling is stored as a first-class <span className="font-mono-num">decision</span> node.
          </p>
          <div className="border border-border-subtle rounded-md bg-surface divide-y divide-border-subtle text-xs max-h-60 overflow-y-auto">
            {decisionNodes.length === 0 ? (
              <p className="p-4 text-ink-secondary">No decision nodes recorded.</p>
            ) : (
              decisionNodes.map((dn) => (
                <div key={dn.id} className="p-3 space-y-1">
                  <div className="flex justify-between gap-2 font-mono-num">
                    <span className="font-semibold text-ink-primary">{dn.id}</span>
                    <span className="text-ink-muted">
                      {String(dn.data?.decision_type ?? 'decision')} · {String(dn.data?.actor ?? 'curator')}
                    </span>
                  </div>
                  <div className="text-ink-primary">{String(dn.data?.rationale ?? dn.label)}</div>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="space-y-3">
          <h2 className="text-base font-semibold text-ink-primary">
            Recent 5-Signal Retrieval Runs ({state.retrievalRuns.length})
          </h2>
          <p className="text-xs text-ink-secondary">
            Auditable routing gate and ranking telemetry recorded on every Answer query.
          </p>
          <div className="border border-border-subtle rounded-md bg-surface divide-y divide-border-subtle text-xs max-h-60 overflow-y-auto">
            {state.retrievalRuns.length === 0 ? (
              <p className="p-4 text-ink-secondary">
                Run a query in Search Answer mode to inspect logged retrieval telemetry.
              </p>
            ) : (
              state.retrievalRuns.slice(0, 12).map((rr) => (
                <div key={rr.id} className="p-3 space-y-1">
                  <div className="flex justify-between gap-2 font-mono-num">
                    <span className="text-accent-ink uppercase font-semibold">
                      {rr.route_path}
                    </span>
                    <span className="text-ink-muted">
                      {rr.status} · {rr.candidates_count} cands · {rr.latency_ms} ms
                    </span>
                  </div>
                  <div className="text-ink-primary truncate">{rr.query}</div>
                </div>
              ))
            )}
          </div>
        </div>
      </section>

      {/* Workspace Mode Controls & Recent Audit Events */}
      <section className="pt-6 border-t border-border-subtle grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        <div className="lg:col-span-5 space-y-3">
          <h2 className="text-base font-semibold text-ink-primary">
            Workspace Corpus Mode
          </h2>
          <p className="text-xs text-ink-secondary leading-relaxed">
            Sample fixtures are strictly isolated in Sample Corpus Mode and announced in the
            interface. Switch to an empty workspace to build solely from your own files, or reload
            the 4 verbatim archival texts at any time.
          </p>
          <div className="flex flex-wrap gap-2">
            {state.isSampleMode ? (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={async () => {
                  const ok = await runAuditPost('clear_sample');
                  if (ok) {
                    await onRefresh();
                    const text =
                      'Switched to empty workspace. Drop or paste your own sources in Ingest.';
                    setFeedback({ kind: 'ok', text });
                    notify({
                      severity: 'success',
                      title: 'Switched to empty workspace',
                      detail: text,
                      dedupeKey: 'audit-mode',
                    });
                  }
                }}
                className="px-3.5 py-2 text-xs font-medium border border-border-subtle rounded-md bg-surface text-ink-primary hover:bg-surface-hover active:scale-[0.98] transition-all"
              >
                Switch to empty workspace
              </button>
            ) : (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={async () => {
                  const ok = await runAuditPost('load_sample');
                  if (ok) {
                    await onRefresh();
                    const text = 'Loaded labelled Sample Corpus Mode (4 verbatim archival texts).';
                    setFeedback({ kind: 'ok', text });
                    notify({
                      severity: 'success',
                      title: 'Sample Corpus loaded',
                      detail: text,
                      dedupeKey: 'audit-mode',
                    });
                  }
                }}
                className="px-3.5 py-2 text-xs font-medium border border-border-subtle rounded-md bg-surface text-ink-primary hover:bg-surface-hover active:scale-[0.98] transition-all"
              >
                Load Sample Corpus Mode
              </button>
            )}
          </div>
        </div>

        <div className="lg:col-span-7 space-y-3">
          <h2 className="text-base font-semibold text-ink-primary">
            Recent Audit Events ({state.auditEvents.length})
          </h2>
          {state.auditEvents.length === 0 ? (
            <p className="text-xs text-ink-secondary">
              No correction, adjudication, or rebuild events recorded yet.
            </p>
          ) : (
            <ul className="border border-border-subtle rounded-md bg-surface divide-y divide-border-subtle text-xs max-h-60 overflow-y-auto">
              {state.auditEvents.slice(0, 15).map((ev) => (
                <li key={ev.id} className="px-4 py-2.5 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <span className="font-mono-num font-medium text-ink-primary">
                      {ev.event_type}
                    </span>{' '}
                    <span className="font-mono-num text-ink-muted">
                      · {ev.target_id}
                    </span>
                  </div>
                  <span className="font-mono-num text-ink-muted shrink-0">
                    {ev.created_at.slice(0, 19).replace('T', ' ')}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
