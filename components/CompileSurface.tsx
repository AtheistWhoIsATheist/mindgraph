'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Cpu,
  Loader2,
  Play,
  RotateCcw,
  Square,
  X,
  XCircle,
} from 'lucide-react';
import { formatPipelineError } from '@/lib/pipeline/error-format';
import { useActionFeedback } from '@/lib/ui/action-feedback';
import type {
  CompileStreamEvent,
  JobItemStatus,
  JobItemTelemetry,
} from '@/lib/ui/action-feedback-types';
import {
  computeAggregatePercent,
  computeRollingEtaSeconds,
  consumeNdjsonStream,
  formatDurationCompact,
  formatJobProgressBadge,
  isJobActiveState,
  isJobStalled,
} from '@/lib/ui/progress-math';
import type { SourceReaderTarget, WorkspaceState } from './types';

interface CompileSurfaceProps {
  state: WorkspaceState;
  initialSelectedIds?: string[] | null;
  onConsumeInitialSelection?: () => void;
  onRefresh: () => Promise<void>;
  onOpenSource: (target: SourceReaderTarget) => void;
  onOpenGraph: () => void;
}

function renderItemBadge(status: JobItemStatus) {
  switch (status) {
    case 'done':
      return { text: 'Done ✓', cls: 'text-[#34D399]' };
    case 'running':
      return { text: 'Running', cls: 'text-[#38E8FF]' };
    case 'failed':
      return { text: 'Failed', cls: 'text-[#FB7185]' };
    case 'cancelled':
      return { text: 'Cancelled', cls: 'text-[#F5B041]' };
    case 'skipped':
      return { text: 'Skipped', cls: 'text-[#F5B041]' };
    default:
      return { text: 'Queued', cls: 'text-slate-400' };
  }
}

function sanitizeUiError(raw: string, fallbackGuidance?: string, rawTech?: string) {
  if (raw.includes('{') || raw.includes('}')) {
    const formatted = formatPipelineError(raw);
    return {
      headline: formatted.headline,
      guidance: fallbackGuidance ?? formatted.guidance,
      technicalDetail: rawTech ?? formatted.technicalDetail,
    };
  }
  return {
    headline: raw,
    guidance: fallbackGuidance ?? null,
    technicalDetail: rawTech ?? null,
  };
}

export default function CompileSurface({
  state,
  initialSelectedIds,
  onConsumeInitialSelection,
  onRefresh,
  onOpenSource,
  onOpenGraph,
}: CompileSurfaceProps) {
  const { startJob, updateJob, cancelJob, dismissJob, jobs } = useActionFeedback();

  const compilableSources = useMemo(
    () =>
      state.sources.filter(
        (s) => s.status === 'registered' || s.status === 'excerpted' || s.status === 'compiled',
      ),
    [state.sources],
  );

  const [prevInitialSeed, setPrevInitialSeed] = useState<string[] | null | undefined>(
    initialSelectedIds,
  );
  const [selectedIds, setSelectedIds] = useState<string[]>(() => {
    if (initialSelectedIds && initialSelectedIds.length > 0) {
      return initialSelectedIds;
    }
    const uncompiled = compilableSources
      .filter((s) => s.status !== 'compiled')
      .map((s) => s.id);
    return uncompiled.length > 0 ? uncompiled : compilableSources.slice(0, 2).map((s) => s.id);
  });

  if (initialSelectedIds !== prevInitialSeed) {
    setPrevInitialSeed(initialSelectedIds);
    if (initialSelectedIds && initialSelectedIds.length > 0) {
      setSelectedIds(initialSelectedIds);
    }
  }

  useEffect(() => {
    if (initialSelectedIds && initialSelectedIds.length > 0) {
      onConsumeInitialSelection?.();
    }
  }, [initialSelectedIds, onConsumeInitialSelection]);

  const [mode, setMode] = useState<'deterministic' | 'gemini'>(
    state.geminiConfigured ? 'gemini' : 'deterministic',
  );
  const [running, setRunning] = useState(false);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [detailsExpanded, setDetailsExpanded] = useState(true);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [validationMessage, setValidationMessage] = useState<string | null>(null);
  const [activePageSourceId, setActivePageSourceId] = useState<string | null>(
    compilableSources[0]?.id ?? null,
  );

  const abortRef = useRef<AbortController | null>(null);
  const runLockRef = useRef(false);
  const runCompileBatchRef = useRef<
    ((ids: string[], modeOverride?: 'deterministic' | 'gemini') => Promise<void>) | null
  >(null);

  const trackedJob = useMemo(() => {
    if (activeJobId) {
      const found = jobs.find((j) => j.id === activeJobId && !j.dismissed);
      if (found) return found;
    }
    const latestCompile = [...jobs]
      .reverse()
      .find((j) => j.kind === 'compile' && !j.dismissed);
    return latestCompile ?? null;
  }, [activeJobId, jobs]);

  const isTrackedActive = Boolean(trackedJob && isJobActiveState(trackedJob.state));

  useEffect(() => {
    if (!isTrackedActive) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isTrackedActive]);

  const toggleSelect = (id: string) => {
    setValidationMessage(null);
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const selectedSources = compilableSources.filter((s) => selectedIds.includes(s.id));
  const selectedTotalChars = selectedSources.reduce(
    (acc, s) => acc + Math.min(s.total_chars ?? s.bytes, state.config.chunkChars),
    0,
  );
  const estTokens = Math.ceil(selectedTotalChars / 4);

  const runCompileBatch = useCallback(
    async (idsToCompile: string[], modeOverride?: 'deterministic' | 'gemini') => {
      if (runLockRef.current) return;
      if (idsToCompile.length === 0) {
        setValidationMessage(
          'Select at least one source from the left list before running compilation.',
        );
        return;
      }

      const activeMode = modeOverride ?? mode;
      if (modeOverride && modeOverride !== mode) {
        setMode(modeOverride);
      }

      runLockRef.current = true;
      setRunning(true);
      setValidationMessage(null);
      setDetailsExpanded(true);

      const controller = new AbortController();
      abortRef.current = controller;

      const sourceMap = new Map(state.sources.map((s) => [s.id, s]));
      const initialItems = idsToCompile.slice(0, 10).map((id) => ({
        id,
        label: sourceMap.get(id)?.title ?? id,
      }));

      let localItems: JobItemTelemetry[] = initialItems.map((it) => ({
        id: it.id,
        label: it.label,
        status: 'queued',
        percent: 0,
        stage: 'Queued',
      }));
      let localPercent = 0;

      // Single-surface rule: this inline card is the SOLE notice while on Compile.
      // EmbeddedStatusRail mirrors it automatically ONLY when the user navigates to another tab.
      const jobId = startJob({
        kind: 'compile',
        modeUsed: activeMode,
        title: `Compiling ${initialItems.length} source${initialItems.length === 1 ? '' : 's'} (${activeMode})`,
        stage: 'Connecting to pipeline…',
        items: initialItems,
        cancellable: true,
        onCancel: () => {
          controller.abort();
        },
        onRetryFailed: (failedIds) => {
          void runCompileBatchRef.current?.(failedIds, activeMode);
        },
      });
      setActiveJobId(jobId);

      let terminalReceived = false;

      try {
        const res = await fetch('/api/compile', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/x-ndjson',
          },
          signal: controller.signal,
          body: JSON.stringify({
            sourceIds: idsToCompile,
            mode: activeMode,
            maxBatchSize: 10,
          }),
        });

        if (!res.ok) {
          const errJson = (await res.json().catch(() => ({}))) as {
            error?: string;
            guidance?: string;
            technicalDetail?: string;
          };
          const formatted = formatPipelineError(
            errJson.error || `Compilation request failed (${res.status}).`,
          );
          const err = new Error(formatted.headline) as Error & {
            guidance?: string;
            technicalDetail?: string;
          };
          err.guidance = errJson.guidance ?? formatted.guidance;
          err.technicalDetail = errJson.technicalDetail ?? formatted.technicalDetail;
          throw err;
        }

        if (!res.body) {
          throw new Error('Server did not return a progress stream.');
        }

        const streamOutcome = await consumeNdjsonStream<CompileStreamEvent>(
          res.body,
          (ev) => {
            if (ev.type === 'start') {
              localItems = ev.items.map((it) => ({
                id: it.id,
                label: it.label,
                status: 'queued',
                percent: 0,
                stage: 'Queued',
              }));
              updateJob(jobId, {
                state: 'RUNNING',
                stage: `Queued ${ev.total} source(s)…`,
                items: localItems,
                heartbeat: true,
              });
            } else if (ev.type === 'item_stage') {
              localItems = localItems.map((it) =>
                it.id === ev.sourceId
                  ? {
                      ...it,
                      status: 'running',
                      percent: Math.min(99, Math.max(it.percent, ev.percent)),
                      stage: ev.stage,
                      quotesVerified: ev.quotesVerified ?? it.quotesVerified,
                      quotesWithheld: ev.quotesWithheld ?? it.quotesWithheld,
                    }
                  : it,
              );
              localPercent = computeAggregatePercent(localItems, 'RUNNING', localPercent);
              updateJob(jobId, {
                state: 'RUNNING',
                stage: ev.stage,
                activeItemId: ev.sourceId,
                activeItemLabel: ev.label,
                percent: localPercent,
                items: localItems,
                heartbeat: true,
              });
            } else if (ev.type === 'heartbeat') {
              updateJob(jobId, {
                stage: ev.stage,
                activeItemId: ev.sourceId,
                activeItemLabel: ev.label,
                heartbeat: true,
              });
            } else if (ev.type === 'item_done') {
              localItems = localItems.map((it) =>
                it.id === ev.sourceId
                  ? {
                      ...it,
                      status: 'done',
                      percent: 100,
                      stage: 'Verified & committed',
                      quotesVerified: ev.quotesVerified,
                      quotesWithheld: ev.quotesWithheld,
                      edgesCommitted: ev.edgesCommitted,
                      elapsedMs: ev.elapsedMs,
                      detail: `${ev.quotesVerified} verified quotes · ${ev.edgesCommitted} edges`,
                    }
                  : it,
              );
              localPercent = computeAggregatePercent(localItems, 'RUNNING', localPercent);
              updateJob(jobId, {
                items: localItems,
                percent: localPercent,
                stage: `Finished ${ev.label}`,
                heartbeat: true,
              });
            } else if (ev.type === 'item_error') {
              const clean = sanitizeUiError(ev.error, ev.guidance, ev.technicalDetail);
              localItems = localItems.map((it) =>
                it.id === ev.sourceId
                  ? {
                      ...it,
                      status: 'failed',
                      // Never jump a failed item to 100% — preserve honest last achieved %
                      percent: Math.min(99, it.percent),
                      stage: 'Stopped with error',
                      error: clean.headline,
                      technicalDetail: clean.technicalDetail ?? undefined,
                      retryable: ev.retryable ?? true,
                      elapsedMs: ev.elapsedMs,
                    }
                  : it,
              );
              localPercent = computeAggregatePercent(localItems, 'RUNNING', localPercent);
              updateJob(jobId, {
                items: localItems,
                percent: localPercent,
                stage: clean.headline,
                guidance: clean.guidance,
                technicalDetail: clean.technicalDetail,
                heartbeat: true,
              });
            } else if (ev.type === 'complete') {
              terminalReceived = true;
              const failedOutcomes = ev.outcomes.filter((o) => !o.ok);
              const failedIds = failedOutcomes.map((o) => o.sourceId);
              const firstOk = ev.outcomes.find((o) => o.ok);
              if (firstOk) {
                setActivePageSourceId(firstOk.sourceId);
              }

              if (ev.cancelled) {
                localItems = localItems.map((it) =>
                  it.status === 'queued' || it.status === 'running'
                    ? { ...it, status: 'cancelled', percent: Math.min(99, it.percent), stage: 'Cancelled' }
                    : it,
                );
                const finalPct = computeAggregatePercent(localItems, 'CANCELLED', localPercent);
                const msg = `Compilation cancelled safely after ${ev.processed} completed source(s). Committed vault & SQLite items preserved.`;
                updateJob(jobId, {
                  state: 'CANCELLED',
                  items: localItems,
                  percent: finalPct,
                  stage: 'Cancelled',
                  summary: msg,
                  guidance: 'Previously committed sources remain intact in SQLite.',
                  quotesVerifiedTotal: ev.quotesVerifiedTotal,
                  quotesWithheldTotal: ev.quotesWithheldTotal,
                  completionAction:
                    ev.processed > 0 ? { label: 'View in Graph', kind: 'open_graph' } : null,
                });
              } else if (failedIds.length > 0) {
                const succeeded = Math.max(0, ev.processed - failedIds.length);
                const firstFailed = failedOutcomes[0];
                const clean = sanitizeUiError(
                  firstFailed?.error ?? 'Extraction or invariant check stopped early.',
                  firstFailed?.guidance,
                  firstFailed?.technicalDetail,
                );
                const nextState = succeeded > 0 ? 'PARTIAL_FAILURE' : 'FAILED';
                const finalPct = computeAggregatePercent(localItems, nextState, localPercent);
                const summary =
                  succeeded > 0
                    ? `${succeeded} source(s) compiled, ${failedIds.length} failed — ${clean.headline}`
                    : clean.headline;

                updateJob(jobId, {
                  state: nextState,
                  items: localItems,
                  percent: finalPct,
                  stage: succeeded > 0 ? 'Partial completion' : 'Stopped with error',
                  summary,
                  guidance:
                    clean.guidance ??
                    'No partial data was stored for the failed source. Retry shortly or run Deterministic (0 spend) mode.',
                  error: clean.headline,
                  technicalDetail: clean.technicalDetail,
                  retryable: firstFailed?.retryable ?? true,
                  quotesVerifiedTotal: ev.quotesVerifiedTotal,
                  quotesWithheldTotal: ev.quotesWithheldTotal,
                  completionAction:
                    succeeded > 0 ? { label: 'Refresh Graph', kind: 'refresh_graph' } : null,
                });
              } else {
                const msg = `Compiled ${ev.processed} source(s) (${activeMode}): ${ev.quotesVerifiedTotal} quotes verified, ${ev.quotesWithheldTotal} withheld. All 10 invariants passed.`;
                updateJob(jobId, {
                  state: 'COMPLETED',
                  items: localItems,
                  percent: 100,
                  stage: 'Complete',
                  summary: msg,
                  guidance: null,
                  error: null,
                  technicalDetail: null,
                  quotesVerifiedTotal: ev.quotesVerifiedTotal,
                  quotesWithheldTotal: ev.quotesWithheldTotal,
                  completionAction: { label: 'Refresh Graph', kind: 'refresh_graph' },
                });
              }
            }
          },
          controller.signal,
        );

        await onRefresh();

        if (!terminalReceived && (streamOutcome.aborted || controller.signal.aborted)) {
          localItems = localItems.map((it) =>
            it.status === 'queued' || it.status === 'running'
              ? { ...it, status: 'cancelled', percent: Math.min(99, it.percent), stage: 'Cancelled' }
              : it,
          );
          const doneCount = localItems.filter((it) => it.status === 'done').length;
          const finalPct = computeAggregatePercent(localItems, 'CANCELLED', localPercent);
          const msg = `Compilation cancelled safely. ${doneCount} completed source(s) preserved in SQLite.`;
          updateJob(jobId, {
            state: 'CANCELLED',
            items: localItems,
            percent: finalPct,
            stage: 'Cancelled',
            summary: msg,
            completionAction:
              doneCount > 0 ? { label: 'View in Graph', kind: 'open_graph' } : null,
          });
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError' || controller.signal.aborted) {
          const doneCount = localItems.filter((it) => it.status === 'done').length;
          const msg = `Compilation cancelled safely. ${doneCount} completed source(s) preserved.`;
          localItems = localItems.map((it) =>
            it.status === 'queued' || it.status === 'running'
              ? { ...it, status: 'cancelled', percent: Math.min(99, it.percent), stage: 'Cancelled' }
              : it,
          );
          const finalPct = computeAggregatePercent(localItems, 'CANCELLED', localPercent);
          updateJob(jobId, {
            state: 'CANCELLED',
            items: localItems,
            percent: finalPct,
            stage: 'Cancelled',
            summary: msg,
          });
          await onRefresh();
        } else {
          const richErr = err as Error & { guidance?: string; technicalDetail?: string };
          const formatted = formatPipelineError(err);
          const headline = richErr.guidance ? richErr.message : formatted.headline;
          const guidance = richErr.guidance ?? formatted.guidance;
          const technicalDetail = richErr.technicalDetail ?? formatted.technicalDetail;

          localItems = localItems.map((it) =>
            it.status === 'queued' || it.status === 'running'
              ? {
                  ...it,
                  status: 'failed',
                  percent: Math.min(99, it.percent),
                  stage: 'Stopped with error',
                  error: headline,
                }
              : it,
          );
          const finalPct = computeAggregatePercent(localItems, 'FAILED', localPercent);
          updateJob(jobId, {
            state: 'FAILED',
            items: localItems,
            percent: finalPct,
            stage: 'Stopped with error',
            error: headline,
            summary: headline,
            guidance,
            technicalDetail,
            retryable: true,
          });
        }
      } finally {
        abortRef.current = null;
        runLockRef.current = false;
        setRunning(false);
      }
    },
    [mode, onRefresh, startJob, state.sources, updateJob],
  );

  useEffect(() => {
    runCompileBatchRef.current = runCompileBatch;
  }, [runCompileBatch]);

  const handleCancelCompile = () => {
    if (trackedJob) {
      cancelJob(trackedJob.id);
    }
    abortRef.current?.abort();
  };

  // Quotes and compiled pages for the currently inspected source
  const inspectedSource =
    state.sources.find((s) => s.id === activePageSourceId) ?? compilableSources[0] ?? null;

  const sourcePages = inspectedSource
    ? state.compiledPages.filter((p) => p.source_id === inspectedSource.id)
    : [];
  const authoritativePage = sourcePages.find((p) => p.authoritative) ?? sourcePages[0] ?? null;
  const supersededPages = sourcePages.filter((p) => !p.authoritative);

  const sourceQuotes = inspectedSource
    ? state.nodes
        .filter((n) => n.type === 'quote' && String(n.data?.source_id ?? '') === inspectedSource.id)
        .sort((a, b) => Number(a.data?.start ?? 0) - Number(b.data?.start ?? 0))
    : [];

  const sourceEdges = inspectedSource
    ? state.edges.filter((e) => e.source_id === inspectedSource.id)
    : [];

  const nodeLabelMap = new Map(state.nodes.map((n) => [n.id, n.label]));

  // Derived telemetry for inline Compile Progress Card
  const trackedElapsedMs = trackedJob
    ? (trackedJob.finishedAt ?? nowMs) - trackedJob.startedAt
    : 0;
  const trackedEtaSec =
    trackedJob && isTrackedActive
      ? computeRollingEtaSeconds(trackedElapsedMs, trackedJob.percent)
      : null;
  const trackedStalled = Boolean(trackedJob && isJobStalled(trackedJob, nowMs));
  const runningIdx = trackedJob
    ? Math.max(
        1,
        trackedJob.items.findIndex((it) => it.status === 'running') + 1 ||
          trackedJob.completedCount + trackedJob.failedCount,
      )
    : 0;
  const progressBadge = trackedJob ? formatJobProgressBadge(trackedJob) : null;
  const failedItemIds = trackedJob
    ? trackedJob.items.filter((it) => it.status === 'failed').map((it) => it.id)
    : [];
  const showDeterministicFallback = Boolean(
    trackedJob &&
      !isTrackedActive &&
      failedItemIds.length > 0 &&
      (trackedJob.modeUsed ?? mode) === 'gemini',
  );

  return (
    <div className="max-w-6xl mx-auto px-6 py-8 space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-6 border-b border-border-subtle">
        <div>
          <h1 className="font-serif-display text-2xl font-semibold text-ink-primary">
            Compile &amp; Verify Pages
          </h1>
          <p className="text-sm text-ink-secondary mt-1 max-w-2xl">
            Run deterministic quotation harvesting or constrained offset-only extraction over
            selected sources. Every quotation on a compiled page opens directly to its exact
            character range in the immutable vault file.
          </p>
        </div>
        <div className="text-xs font-mono-num text-ink-muted shrink-0">
          {state.sources.filter((s) => s.status === 'compiled').length} of {state.sources.length}{' '}
          sources compiled
        </div>
      </div>

      {/* Inline Real-Time Pipeline Progress Card (Sole Notice while on Compile) */}
      {trackedJob && progressBadge && (
        <section
          data-testid="compile-progress-card"
          aria-live="polite"
          className={`rounded-xl border p-5 space-y-4 shadow-md bg-[#0E121A]/94 text-slate-100 ${
            trackedJob.state === 'COMPLETED'
              ? 'border-[#34D399]/45'
              : trackedJob.state === 'FAILED'
                ? 'border-[#FB7185]/50'
                : trackedJob.state === 'PARTIAL_FAILURE' || trackedJob.state === 'CANCELLED'
                  ? 'border-[#F5B041]/50'
                  : 'border-[#38E8FF]/45'
          }`}
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0 flex-1">
              {isTrackedActive ? (
                <Loader2 className="w-4 h-4 mt-0.5 text-[#38E8FF] animate-spin shrink-0" />
              ) : trackedJob.state === 'COMPLETED' ? (
                <CheckCircle2 className="w-4 h-4 mt-0.5 text-[#34D399] shrink-0" />
              ) : trackedJob.state === 'FAILED' ? (
                <XCircle className="w-4 h-4 mt-0.5 text-[#FB7185] shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 mt-0.5 text-[#F5B041] shrink-0" />
              )}
              <div className="min-w-0 space-y-1">
                <div className="text-sm font-semibold text-slate-100">{trackedJob.title}</div>
                <div
                  data-testid="compile-progress-summary"
                  className="text-xs text-slate-200 leading-relaxed"
                >
                  {trackedStalled
                    ? `Still working on large file (${trackedJob.activeItemLabel ?? 'source'}) — waiting for server response…`
                    : trackedJob.summary ??
                      (trackedJob.activeItemLabel
                        ? `${trackedJob.activeItemLabel} · ${trackedJob.stage}`
                        : trackedJob.stage)}
                </div>
                {!isTrackedActive && trackedJob.guidance && (
                  <p
                    data-testid="compile-progress-guidance"
                    className="text-xs text-slate-400 leading-relaxed"
                  >
                    {trackedJob.guidance}
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <span
                data-testid="compile-progress-percent"
                className={`font-mono-num text-sm font-semibold ${progressBadge.toneClass}`}
              >
                {progressBadge.text}
              </span>
              <button
                type="button"
                onClick={() => setDetailsExpanded((v) => !v)}
                aria-expanded={detailsExpanded}
                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-600/50 text-[11px] text-slate-300 hover:text-slate-100 hover:bg-slate-800/70 transition-colors"
              >
                {detailsExpanded ? (
                  <>
                    Hide files <ChevronUp className="w-3 h-3" />
                  </>
                ) : (
                  <>
                    Show files ({trackedJob.items.length}) <ChevronDown className="w-3 h-3" />
                  </>
                )}
              </button>
              {!isTrackedActive && (
                <button
                  type="button"
                  data-testid="compile-dismiss-card-btn"
                  onClick={() => {
                    dismissJob(trackedJob.id);
                    setActiveJobId(null);
                  }}
                  aria-label="Dismiss compile status"
                  className="p-1 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800/70 transition-colors"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Truthful Monotonic 0%–100% Bar */}
          <div
            role="progressbar"
            aria-label="Compilation progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={trackedJob.percent}
            className="h-2 w-full rounded-full bg-slate-800 overflow-hidden"
          >
            <div
              className={`h-full rounded-full transition-all duration-200 ${
                trackedJob.state === 'COMPLETED'
                  ? 'bg-[#34D399]'
                  : trackedJob.state === 'FAILED'
                    ? 'bg-[#FB7185]'
                    : trackedJob.state === 'PARTIAL_FAILURE' || trackedJob.state === 'CANCELLED'
                      ? 'bg-[#F5B041]'
                      : 'bg-[#38E8FF]'
              }`}
              style={{ width: `${trackedJob.percent}%` }}
            />
          </div>

          {/* Metrics & Recovery Action Footer */}
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="font-mono-num text-slate-300 flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>
                Files: <strong className="text-slate-100">{trackedJob.completedCount}</strong>/
                {trackedJob.totalCount} done
                {trackedJob.failedCount > 0 ? ` · ${trackedJob.failedCount} failed` : ''}
              </span>
              <span>
                Verified quotes:{' '}
                <strong className="text-[#34D399]">{trackedJob.quotesVerifiedTotal}</strong>
                {trackedJob.quotesWithheldTotal > 0
                  ? ` · ${trackedJob.quotesWithheldTotal} withheld`
                  : ''}
              </span>
              <span>
                Elapsed: {formatDurationCompact(trackedElapsedMs / 1000)}
                {trackedEtaSec !== null ? ` · ETA ~${formatDurationCompact(trackedEtaSec)}` : ''}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {isTrackedActive && trackedJob.state !== 'CANCELLING' && (
                <button
                  type="button"
                  data-testid="compile-cancel-btn"
                  onClick={handleCancelCompile}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#FB7185]/50 bg-[#FB7185]/14 text-[#FB7185] hover:bg-[#FB7185]/24 text-xs font-medium active:scale-[0.98] transition-all"
                >
                  <Square className="w-3 h-3" />
                  Cancel
                </button>
              )}

              {!isTrackedActive && failedItemIds.length > 0 && (
                <button
                  type="button"
                  data-testid="compile-retry-failed-btn"
                  onClick={() => void runCompileBatch(failedItemIds, trackedJob.modeUsed ?? mode)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#F5B041]/55 bg-[#F5B041]/18 text-[#FDE68A] hover:bg-[#F5B041]/28 text-xs font-medium active:scale-[0.98] transition-all"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Retry Failed Only ({failedItemIds.length})
                </button>
              )}

              {showDeterministicFallback && (
                <button
                  type="button"
                  data-testid="compile-deterministic-fallback-btn"
                  onClick={() => void runCompileBatch(failedItemIds, 'deterministic')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#38E8FF]/50 bg-[#38E8FF]/14 text-[#E0F9FF] hover:bg-[#38E8FF]/24 text-xs font-medium active:scale-[0.98] transition-all"
                >
                  <Cpu className="w-3.5 h-3.5" />
                  Run Deterministic Instead (0 spend)
                </button>
              )}

              {!isTrackedActive && trackedJob.completedCount > 0 && (
                <button
                  type="button"
                  data-testid="compile-open-graph-btn"
                  onClick={async () => {
                    await onRefresh();
                    onOpenGraph();
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#34D399]/55 bg-[#34D399]/18 text-[#ECFDF5] hover:bg-[#34D399]/28 text-xs font-medium active:scale-[0.98] transition-all"
                >
                  Open Updated Graph
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Collapsed Technical Diagnostics (never raw JSON in primary UI) */}
          {!isTrackedActive && trackedJob.technicalDetail && (
            <details
              data-testid="compile-technical-details"
              className="rounded-lg border border-slate-700/60 bg-[#090C12] px-3.5 py-2 text-xs text-slate-400"
            >
              <summary className="cursor-pointer select-none font-medium text-slate-300 hover:text-slate-100">
                Show technical details
              </summary>
              <pre className="mt-2 whitespace-pre-wrap break-all font-mono-num text-[11px] text-slate-400 max-h-36 overflow-y-auto">
                {trackedJob.technicalDetail}
              </pre>
            </details>
          )}

          {/* Per-File Breakdown Rows */}
          {detailsExpanded && trackedJob.items.length > 0 && (
            <ul
              data-testid="compile-item-rows"
              className="divide-y divide-slate-800 rounded-lg border border-slate-700/60 bg-[#0A0D14] text-xs"
            >
              {trackedJob.items.map((item) => {
                const badge = renderItemBadge(item.status);
                return (
                  <li
                    key={item.id}
                    className="px-3.5 py-2 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-slate-100 truncate">{item.label}</div>
                      <div className="text-[11px] text-slate-400 truncate">
                        {item.error ?? item.detail ?? item.stage}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0 font-mono-num text-[11px]">
                      {item.status === 'running' && (
                        <Loader2 className="w-3 h-3 text-[#38E8FF] animate-spin" />
                      )}
                      <span className={badge.cls}>
                        {item.status === 'running'
                          ? `${item.percent}%`
                          : item.status === 'failed' && item.percent > 0
                            ? `Stopped at ${item.percent}%`
                            : badge.text}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {validationMessage && (
        <div
          role="status"
          className="p-3.5 rounded-md border border-warning/40 bg-warning/10 text-warning text-xs"
        >
          {validationMessage}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left: Batch Selector & Controls */}
        <section className="lg:col-span-5 space-y-4">
          <div className="border border-border-subtle rounded-md bg-surface p-5 space-y-4">
            <div className="space-y-2">
              <div className="text-xs font-medium text-ink-secondary">Extraction Mode</div>
              <div className="grid grid-cols-2 gap-1 p-1 rounded-md bg-surface-hover border border-border-subtle">
                <button
                  type="button"
                  onClick={() => setMode('deterministic')}
                  className={`px-3 py-1.5 text-xs font-medium rounded active:scale-[0.98] transition-all whitespace-nowrap ${
                    mode === 'deterministic'
                      ? 'bg-surface text-ink-primary shadow-xs'
                      : 'text-ink-secondary hover:text-ink-primary'
                  }`}
                >
                  Deterministic (0 spend)
                </button>
                <button
                  type="button"
                  onClick={() => setMode('gemini')}
                  className={`px-3 py-1.5 text-xs font-medium rounded active:scale-[0.98] transition-all whitespace-nowrap ${
                    mode === 'gemini'
                      ? 'bg-surface text-ink-primary shadow-xs'
                      : 'text-ink-secondary hover:text-ink-primary'
                  }`}
                >
                  Gemini Extract
                </button>
              </div>
              <p className="text-xs text-ink-secondary">
                {mode === 'gemini'
                  ? `Model: ${state.config.extractorModel} · offset-only constrained extraction with automatic transient retry & span verification.`
                  : 'Harvests blockquotes, quoted sentences, and deterministic attribution edges without calling an external model.'}
              </p>
            </div>

            <div className="pt-3 border-t border-border-subtle space-y-2">
              <div className="flex items-center justify-between text-xs text-ink-secondary">
                <span>Select sources ({selectedIds.length} selected)</span>
                <div className="flex items-center gap-2">
                  {compilableSources.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setValidationMessage(null);
                        const allSelected = selectedIds.length === compilableSources.length;
                        const next = allSelected ? [] : compilableSources.map((s) => s.id);
                        setSelectedIds(next);
                      }}
                      className="text-accent-ink hover:underline font-medium"
                    >
                      {selectedIds.length === compilableSources.length ? 'Clear all' : 'Select all'}
                    </button>
                  )}
                  <span className="font-mono-num text-ink-muted">
                    {mode === 'gemini'
                      ? `~${estTokens.toLocaleString()} input tokens`
                      : '0 model tokens'}
                  </span>
                </div>
              </div>

              {compilableSources.length === 0 ? (
                <p className="text-xs text-ink-secondary py-4">
                  No compilable sources registered yet. Register a source on the Ingest surface first.
                </p>
              ) : (
                <ul className="divide-y divide-border-subtle max-h-80 overflow-y-auto">
                  {compilableSources.map((src) => {
                    const checked = selectedIds.includes(src.id);
                    const isViewing = inspectedSource?.id === src.id;
                    return (
                      <li key={src.id} className="py-2.5 flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => toggleSelect(src.id)}
                          aria-label={`Select ${src.title}`}
                          className="flex items-start gap-2.5 text-left min-w-0 flex-1 active:scale-[0.99] transition-transform"
                        >
                          {checked ? (
                            <CheckSquare className="w-4 h-4 mt-0.5 shrink-0 text-accent-ink" />
                          ) : (
                            <Square className="w-4 h-4 mt-0.5 shrink-0 text-ink-muted" />
                          )}
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-ink-primary truncate">
                              {src.title}
                            </div>
                            <div className="text-xs font-mono-num text-ink-muted">
                              {src.status} · {src.bytes.toLocaleString()} B
                            </div>
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => setActivePageSourceId(src.id)}
                          className={`text-xs px-2 py-1 rounded shrink-0 whitespace-nowrap active:scale-[0.97] transition-all ${
                            isViewing
                              ? 'text-accent-ink font-medium'
                              : 'text-ink-secondary hover:text-ink-primary'
                          }`}
                        >
                          Inspect
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="compile-submit-btn"
                disabled={running || selectedIds.length === 0}
                onClick={() => void runCompileBatch(selectedIds)}
                className="flex-1 inline-flex items-center justify-center gap-2 py-2.5 px-4 text-xs font-medium rounded-md bg-accent text-accent-on hover:opacity-90 disabled:opacity-50 active:scale-[0.98] transition-all"
              >
                {running ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                    <span>
                      Compiling {runningIdx} of {trackedJob?.totalCount ?? selectedIds.length} ·{' '}
                      {trackedJob?.percent ?? 0}%
                    </span>
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5 shrink-0" />
                    <span>Compile {selectedIds.length} selected source(s)</span>
                  </>
                )}
              </button>

              {running && (
                <button
                  type="button"
                  onClick={handleCancelCompile}
                  className="inline-flex items-center gap-1.5 py-2.5 px-3 text-xs font-medium rounded-md border border-danger/45 bg-danger/10 text-danger hover:bg-danger/20 active:scale-[0.98] transition-all shrink-0"
                >
                  <Square className="w-3 h-3" />
                  Cancel
                </button>
              )}
            </div>
          </div>
        </section>

        {/* Right: Compiled Source Page */}
        <section className="lg:col-span-7 space-y-6">
          {!inspectedSource ? (
            <div className="p-8 border border-border-subtle rounded-md text-sm text-ink-secondary">
              Select a source on the left to read its compiled page, verified quotations, and
              version supersession trail.
            </div>
          ) : (
            <div className="border border-border-subtle rounded-md bg-surface p-6 space-y-6">
              <div className="flex items-start justify-between gap-4 pb-4 border-b border-border-subtle">
                <div>
                  <div className="text-xs font-mono-num text-ink-muted">
                    {inspectedSource.path} · {inspectedSource.status}
                    {authoritativePage ? ` · page v${authoritativePage.version}` : ''}
                  </div>
                  <h2 className="font-serif-display text-lg font-semibold mt-1 text-ink-primary">
                    {inspectedSource.title}
                  </h2>
                  {authoritativePage && (
                    <p className="text-sm text-ink-secondary mt-1">
                      {authoritativePage.summary_note}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => onOpenSource({ sourceId: inspectedSource.id })}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-border-subtle rounded-md text-ink-primary hover:bg-surface-hover active:scale-[0.98] transition-all whitespace-nowrap shrink-0"
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  Open raw file
                </button>
              </div>

              {authoritativePage?.sampled && authoritativePage.sampled_note && (
                <div className="p-3 border border-border-subtle bg-surface-hover rounded text-xs text-ink-secondary">
                  {authoritativePage.sampled_note}
                </div>
              )}

              {/* Verified Quotations (every quote opens exact source offset!) */}
              <div className="space-y-3">
                <h3 className="text-sm font-semibold text-ink-primary">
                  Verified Quotations ({sourceQuotes.length})
                </h3>
                {sourceQuotes.length === 0 ? (
                  <p className="text-xs text-ink-secondary">
                    No verified quotations recorded for this source yet.
                  </p>
                ) : (
                  <ul className="divide-y divide-border-subtle">
                    {sourceQuotes.map((q) => {
                      const start = Number(q.data?.start ?? 0);
                      const end = Number(q.data?.end ?? 0);
                      const qText = String(q.data?.text ?? q.label);
                      return (
                        <li key={q.id} className="py-3 space-y-1.5">
                          <blockquote className="text-sm text-ink-primary leading-relaxed">
                            “{qText}”
                          </blockquote>
                          <div className="flex items-center justify-between text-xs text-ink-muted font-mono-num">
                            <span>
                              {q.id} · chars {start}–{end} · verified
                              {q.data?.translator ? ` · tr. ${String(q.data.translator)}` : ''}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                onOpenSource({ sourceId: inspectedSource.id, start, end })
                              }
                              className="text-accent-ink hover:underline font-sans font-medium"
                            >
                              Locate in source
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              {/* Extracted Layer A Assertions from this source */}
              <div className="space-y-3 pt-4 border-t border-border-subtle">
                <h3 className="text-sm font-semibold text-ink-primary">
                  Asserted Relations ({sourceEdges.length})
                </h3>
                {sourceEdges.length === 0 ? (
                  <p className="text-xs text-ink-secondary">
                    No Layer A edges recorded for this source yet. Run Compile to extract verified
                    relations.
                  </p>
                ) : (
                  <ul className="divide-y divide-border-subtle text-xs">
                    {sourceEdges.map((edge) => {
                      const firstEv = edge.evidence_resolved[0];
                      return (
                        <li key={edge.id} className="py-2.5 flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <span className="font-medium text-ink-primary">
                              {nodeLabelMap.get(edge.from) ?? edge.from}
                            </span>{' '}
                            <span className="font-mono-num text-ink-secondary">
                              —[{edge.type}]→
                            </span>{' '}
                            <span className="font-medium text-ink-primary">
                              {nodeLabelMap.get(edge.to) ?? edge.to}
                            </span>
                            <div className="font-mono-num text-ink-muted mt-0.5">
                              {edge.status} · conf {edge.confidence.toFixed(2)} · {edge.extractor.model}
                            </div>
                          </div>
                          {firstEv && (
                            <button
                              type="button"
                              onClick={() =>
                                onOpenSource({
                                  sourceId: firstEv.source_id,
                                  start: firstEv.start,
                                  end: firstEv.end,
                                })
                              }
                              className="text-accent-ink hover:underline shrink-0 whitespace-nowrap"
                            >
                              chars {firstEv.start}–{firstEv.end}
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              {/* Superseded page trail (§II.6) */}
              {supersededPages.length > 0 && (
                <div className="pt-4 border-t border-border-subtle space-y-2">
                  <h3 className="text-xs font-medium text-ink-secondary">
                    Superseded Page History (preserved, never deleted)
                  </h3>
                  <ul className="space-y-1 text-xs font-mono-num text-ink-muted">
                    {supersededPages.map((sp) => (
                      <li key={sp.id}>
                        v{sp.version} ({sp.id}) → superseded by {sp.superseded_by} · {sp.summary_note}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
