'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  FileUp,
  Loader2,
  Play,
  Plus,
  RotateCcw,
  Square,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { formatPipelineError } from '@/lib/pipeline/error-format';
import { useActionFeedback } from '@/lib/ui/action-feedback';
import type {
  IngestStreamEvent,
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

interface IngestSurfaceProps {
  state: WorkspaceState;
  onRefresh: () => Promise<void>;
  onOpenSource: (target: SourceReaderTarget) => void;
  onJumpToCompile: (sourceIds?: string[]) => void;
}

function renderIngestBadge(status: JobItemStatus) {
  switch (status) {
    case 'done':
      return { text: 'Done ✓', cls: 'text-[#34D399]' };
    case 'running':
      return { text: 'Running', cls: 'text-[#38E8FF]' };
    case 'skipped':
      return { text: 'Skipped', cls: 'text-[#F5B041]' };
    case 'failed':
      return { text: 'Failed', cls: 'text-[#FB7185]' };
    case 'cancelled':
      return { text: 'Cancelled', cls: 'text-[#F5B041]' };
    default:
      return { text: 'Queued', cls: 'text-slate-400' };
  }
}

export default function IngestSurface({
  state,
  onRefresh,
  onOpenSource,
  onJumpToCompile,
}: IngestSurfaceProps) {
  const { startJob, updateJob, cancelJob, dismissJob, jobs } = useActionFeedback();

  const [title, setTitle] = useState('');
  const [thinker, setThinker] = useState('');
  const [tradition, setTradition] = useState('');
  const [language, setLanguage] = useState('en');
  const [text, setText] = useState('');
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [newlyIngestedIds, setNewlyIngestedIds] = useState<string[]>([]);
  const [lastFailedFiles, setLastFailedFiles] = useState<File[]>([]);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [validationMessage, setValidationMessage] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const lockRef = useRef(false);

  const maxFileBytes = state.config.maxFileMb * 1024 * 1024;
  const totalPendingBytes = pendingFiles.reduce((acc, f) => acc + f.size, 0);

  const trackedJob = useMemo(() => {
    if (activeJobId) {
      const found = jobs.find((j) => j.id === activeJobId && !j.dismissed);
      if (found) return found;
    }
    const latestIngest = [...jobs]
      .reverse()
      .find((j) => j.kind === 'ingest' && !j.dismissed);
    return latestIngest ?? null;
  }, [activeJobId, jobs]);

  const isTrackedActive = Boolean(trackedJob && isJobActiveState(trackedJob.state));

  useEffect(() => {
    if (!isTrackedActive) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isTrackedActive]);

  const handleFilePick = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setPendingFiles(Array.from(files));
    setValidationMessage(null);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      setPendingFiles(Array.from(e.dataTransfer.files));
      setValidationMessage(null);
    }
  };

  const runStreamedIngest = useCallback(
    async (
      requestInit: RequestInit,
      initialItems: Array<{ id: string; label: string }>,
      sourceFiles?: File[],
      onClearForm?: () => void,
    ) => {
      if (lockRef.current) return;
      lockRef.current = true;
      setSubmitting(true);
      setValidationMessage(null);
      setNewlyIngestedIds([]);
      setLastFailedFiles([]);

      const controller = new AbortController();
      abortRef.current = controller;

      let localItems: JobItemTelemetry[] = initialItems.map((it) => ({
        id: it.id,
        label: it.label,
        status: 'queued',
        percent: 0,
        stage: 'Queued',
      }));
      let localPercent = 0;

      // Single-surface rule: this inline card is the SOLE notice while on Ingest.
      const jobId = startJob({
        kind: 'ingest',
        title: `Ingesting ${initialItems.length} source${initialItems.length === 1 ? '' : 's'}`,
        stage: 'Uploading & reading text…',
        items: initialItems,
        cancellable: true,
        onCancel: () => {
          controller.abort();
        },
      });
      setActiveJobId(jobId);

      let terminalReceived = false;

      try {
        const res = await fetch('/api/ingest', {
          ...requestInit,
          headers: {
            ...(requestInit.headers ?? {}),
            Accept: 'application/x-ndjson',
          },
          signal: controller.signal,
        });

        if (!res.ok) {
          const errJson = (await res.json().catch(() => ({}))) as {
            error?: string;
            guidance?: string;
            technicalDetail?: string;
          };
          const formatted = formatPipelineError(
            errJson.error || `Ingest request failed (${res.status}).`,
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
          throw new Error('Server did not return an ingest progress stream.');
        }

        const streamOutcome = await consumeNdjsonStream<IngestStreamEvent>(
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
                items: localItems,
                stage: `Queued ${ev.total} item(s)…`,
                heartbeat: true,
              });
            } else if (ev.type === 'item_stage') {
              localItems = localItems.map((it) =>
                it.id === ev.itemId
                  ? {
                      ...it,
                      status: 'running',
                      percent: Math.min(99, Math.max(it.percent, ev.percent)),
                      stage: ev.stage,
                    }
                  : it,
              );
              localPercent = computeAggregatePercent(localItems, 'RUNNING', localPercent);
              updateJob(jobId, {
                state: 'RUNNING',
                activeItemId: ev.itemId,
                activeItemLabel: ev.label,
                stage: ev.stage,
                percent: localPercent,
                items: localItems,
                heartbeat: true,
              });
            } else if (ev.type === 'heartbeat') {
              updateJob(jobId, {
                activeItemId: ev.itemId,
                activeItemLabel: ev.label,
                stage: ev.stage,
                heartbeat: true,
              });
            } else if (ev.type === 'item_done') {
              const isRefused =
                ev.status === 'refused' ||
                ev.status === 'ocr_required' ||
                ev.status === 'too_short';
              const nextStatus: JobItemStatus = isRefused
                ? 'failed'
                : ev.duplicate
                  ? 'skipped'
                  : 'done';
              const detail = isRefused
                ? ev.refusalReason ?? `Recorded as ${ev.status}`
                : ev.duplicate
                  ? `Already in vault (${ev.sourceId}) — duplicate aliased without rewriting.`
                  : `Saved to vault (${ev.sourceId}) · ${ev.harvestedQuoteCount} verified quote(s)`;

              localItems = localItems.map((it) =>
                it.id === ev.itemId
                  ? {
                      ...it,
                      status: nextStatus,
                      // Never jump refused items to 100%
                      percent: isRefused ? Math.min(99, it.percent) : 100,
                      stage: isRefused
                        ? ev.status
                        : ev.duplicate
                          ? 'Skipped (duplicate)'
                          : 'Indexed',
                      duplicate: ev.duplicate,
                      quotesVerified: ev.harvestedQuoteCount,
                      detail,
                      error: isRefused ? detail : undefined,
                    }
                  : it,
              );
              localPercent = computeAggregatePercent(localItems, 'RUNNING', localPercent);
              updateJob(jobId, {
                items: localItems,
                percent: localPercent,
                stage: detail,
                heartbeat: true,
              });
            } else if (ev.type === 'item_error') {
              localItems = localItems.map((it) =>
                it.id === ev.itemId
                  ? {
                      ...it,
                      status: 'failed',
                      percent: Math.min(99, it.percent),
                      stage: 'Stopped with error',
                      error: ev.error,
                      technicalDetail: ev.technicalDetail,
                    }
                  : it,
              );
              localPercent = computeAggregatePercent(localItems, 'RUNNING', localPercent);
              updateJob(jobId, {
                items: localItems,
                percent: localPercent,
                stage: ev.error,
                guidance: ev.guidance ?? null,
                technicalDetail: ev.technicalDetail ?? null,
                heartbeat: true,
              });
            } else if (ev.type === 'complete') {
              terminalReceived = true;
              setNewlyIngestedIds(ev.ingestedSourceIds);

              const totalFailures = ev.refusedCount + (ev.errorCount ?? 0);
              if (sourceFiles && totalFailures > 0) {
                const failedIndices = new Set(
                  localItems
                    .map((it, idx) => (it.status === 'failed' ? idx : -1))
                    .filter((i) => i >= 0),
                );
                setLastFailedFiles(sourceFiles.filter((_, idx) => failedIndices.has(idx)));
              }

              if (ev.cancelled) {
                const msg = `Ingest cancelled safely after ${ev.registeredCount} file(s). Vault entries preserved.`;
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
              } else if (totalFailures > 0) {
                const firstFailedItem = localItems.find((it) => it.status === 'failed');
                const firstReason =
                  ev.results.find((r) => r.refusalReason)?.refusalReason ??
                  firstFailedItem?.error ??
                  'One or more files did not meet ingestion requirements.';
                const succeeded = Math.max(0, ev.registeredCount - ev.refusedCount);
                const nextState = succeeded > 0 ? 'PARTIAL_FAILURE' : 'FAILED';
                const finalPct = computeAggregatePercent(localItems, nextState, localPercent);
                const msg =
                  succeeded > 0
                    ? `${succeeded} file(s) registered, ${totalFailures} could not be indexed — ${firstReason}`
                    : `${totalFailures} file(s) could not be indexed — ${firstReason}`;

                updateJob(jobId, {
                  state: nextState,
                  items: localItems,
                  percent: finalPct,
                  stage: succeeded > 0 ? 'Partial completion' : 'Stopped with error',
                  summary: msg,
                  error: firstReason,
                  technicalDetail: firstFailedItem?.technicalDetail ?? null,
                  quotesVerifiedTotal: ev.quotesHarvestedTotal,
                  completionAction:
                    ev.ingestedSourceIds.length > 0
                      ? { label: 'Compile Ingested', kind: 'open_compile' }
                      : null,
                });
              } else if (ev.duplicateCount > 0 && ev.duplicateCount === ev.registeredCount) {
                const msg = `Already in vault: ${ev.duplicateCount} byte-identical duplicate(s) aliased without duplicating files.`;
                updateJob(jobId, {
                  state: 'COMPLETED',
                  items: localItems,
                  percent: 100,
                  stage: 'Duplicate aliased',
                  summary: msg,
                  guidance: null,
                  error: null,
                  technicalDetail: null,
                  quotesVerifiedTotal: ev.quotesHarvestedTotal,
                  completionAction:
                    ev.ingestedSourceIds.length > 0
                      ? { label: 'Compile Files', kind: 'open_compile' }
                      : null,
                });
              } else {
                onClearForm?.();
                const msg =
                  ev.duplicateCount > 0
                    ? `Registered ${ev.registeredCount} source(s) (${ev.duplicateCount} duplicate aliased) and harvested ${ev.quotesHarvestedTotal} verified quote(s).`
                    : `Registered ${ev.registeredCount} source(s) to immutable vault and harvested ${ev.quotesHarvestedTotal} verified quote(s).`;
                updateJob(jobId, {
                  state: 'COMPLETED',
                  items: localItems,
                  percent: 100,
                  stage: 'Complete',
                  summary: msg,
                  guidance: null,
                  error: null,
                  technicalDetail: null,
                  quotesVerifiedTotal: ev.quotesHarvestedTotal,
                  completionAction:
                    ev.ingestedSourceIds.length > 0
                      ? { label: 'Compile Files', kind: 'open_compile' }
                      : null,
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
          const finalPct = computeAggregatePercent(localItems, 'CANCELLED', localPercent);
          const msg = 'Ingest cancelled safely. Already-registered vault entries preserved.';
          updateJob(jobId, {
            state: 'CANCELLED',
            items: localItems,
            percent: finalPct,
            stage: 'Cancelled',
            summary: msg,
          });
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError' || controller.signal.aborted) {
          const msg = 'Ingest cancelled safely.';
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
          });
        }
      } finally {
        abortRef.current = null;
        lockRef.current = false;
        setSubmitting(false);
      }
    },
    [onRefresh, startJob, updateJob],
  );

  const handleFileUpload = async (filesOverride?: File[]) => {
    const filesToSend = filesOverride ?? pendingFiles;
    if (filesToSend.length === 0) {
      setValidationMessage('Select one or more files before ingesting.');
      return;
    }

    const form = new FormData();
    for (const f of filesToSend) form.append('files', f);
    if (thinker.trim()) form.append('thinker', thinker.trim());
    if (tradition.trim()) form.append('tradition', tradition.trim());
    form.append('language', language);

    const initialItems = filesToSend.map((f, idx) => ({
      id: `upload-${idx}-${f.name || `untitled-${idx + 1}.txt`}`,
      label: f.name.replace(/\.[^.]+$/, '') || f.name,
    }));

    await runStreamedIngest(
      { method: 'POST', body: form },
      initialItems,
      filesToSend,
      () => {
        setPendingFiles([]);
        if (fileInputRef.current) fileInputRef.current.value = '';
      },
    );
  };

  const handlePasteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) {
      setValidationMessage('Paste source text first. Nothing was written to the vault.');
      return;
    }

    const cleanTitle = title.trim() || 'Pasted source';
    const safeFilename = `${cleanTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48) || 'pasted-source'}.md`;

    await runStreamedIngest(
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: title.trim() || undefined,
          filename: safeFilename,
          thinker: thinker.trim(),
          tradition: tradition.trim(),
          language,
          text,
        }),
      },
      [{ id: `paste-0-${safeFilename}`, label: cleanTitle }],
      undefined,
      () => {
        setTitle('');
        setText('');
      },
    );
  };

  const handleCancelIngest = () => {
    if (trackedJob) cancelJob(trackedJob.id);
    abortRef.current?.abort();
  };

  const trackedElapsedMs = trackedJob
    ? (trackedJob.finishedAt ?? nowMs) - trackedJob.startedAt
    : 0;
  const trackedEtaSec =
    trackedJob && isTrackedActive
      ? computeRollingEtaSeconds(trackedElapsedMs, trackedJob.percent)
      : null;
  const trackedStalled = Boolean(trackedJob && isJobStalled(trackedJob, nowMs));
  const progressBadge = trackedJob ? formatJobProgressBadge(trackedJob) : null;

  return (
    <div className="max-w-6xl mx-auto px-6 py-8 space-y-10">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-6 border-b border-border-subtle">
        <div>
          <h1 className="font-serif-display text-2xl font-semibold text-ink-primary">
            Ingest Sources
          </h1>
          <p className="text-sm text-ink-secondary mt-1 max-w-2xl">
            Register plain-text or Markdown works into the hash-addressed immutable vault. Every
            upload is hashed, segmented with heading paths, and harvested for verbatim quotations
            before any model call.
          </p>
        </div>
        <div className="text-xs text-ink-muted font-mono-num shrink-0">
          Ceiling {state.config.maxFileMb} MB/file · Model budget{' '}
          {state.config.chunkChars.toLocaleString()} chars/call
        </div>
      </div>

      {/* Inline Real-Time Ingest Progress Card (Sole Notice while on Ingest) */}
      {trackedJob && progressBadge && (
        <section
          data-testid="ingest-progress-card"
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
                <div className="text-xs text-slate-200 leading-relaxed">
                  {trackedStalled
                    ? `Still processing large file (${trackedJob.activeItemLabel ?? 'upload'}) — waiting for server response…`
                    : trackedJob.summary ??
                      (trackedJob.activeItemLabel
                        ? `${trackedJob.activeItemLabel} · ${trackedJob.stage}`
                        : trackedJob.stage)}
                </div>
                {!isTrackedActive && trackedJob.guidance && (
                  <p className="text-xs text-slate-400 leading-relaxed">{trackedJob.guidance}</p>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <span
                data-testid="ingest-progress-percent"
                className={`font-mono-num text-sm font-semibold ${progressBadge.toneClass}`}
              >
                {progressBadge.text}
              </span>
              {!isTrackedActive && (
                <button
                  type="button"
                  data-testid="ingest-dismiss-card-btn"
                  onClick={() => {
                    dismissJob(trackedJob.id);
                    setActiveJobId(null);
                  }}
                  aria-label="Dismiss ingest status"
                  className="p-1 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800/70 transition-colors"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          <div
            role="progressbar"
            aria-label="Ingest progress"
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

          <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="font-mono-num text-slate-300 flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>
                Processed:{' '}
                <strong className="text-slate-100">
                  {trackedJob.completedCount + trackedJob.skippedCount}
                </strong>
                /{trackedJob.totalCount}
                {trackedJob.skippedCount > 0 ? ` · ${trackedJob.skippedCount} duplicate` : ''}
                {trackedJob.failedCount > 0 ? ` · ${trackedJob.failedCount} failed` : ''}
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
                  data-testid="ingest-cancel-btn"
                  onClick={handleCancelIngest}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#FB7185]/50 bg-[#FB7185]/14 text-[#FB7185] hover:bg-[#FB7185]/24 text-xs font-medium active:scale-[0.98] transition-all"
                >
                  <Square className="w-3 h-3" />
                  Cancel
                </button>
              )}

              {!isTrackedActive && lastFailedFiles.length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleFileUpload(lastFailedFiles)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#F5B041]/55 bg-[#F5B041]/18 text-[#FDE68A] hover:bg-[#F5B041]/28 text-xs font-medium active:scale-[0.98] transition-all"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Retry Failed Only ({lastFailedFiles.length})
                </button>
              )}

              {!isTrackedActive && newlyIngestedIds.length > 0 && (
                <button
                  type="button"
                  data-testid="ingest-compile-handoff-btn"
                  onClick={() => onJumpToCompile(newlyIngestedIds)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#34D399]/55 bg-[#34D399]/18 text-[#ECFDF5] hover:bg-[#34D399]/28 text-xs font-medium active:scale-[0.98] transition-all"
                >
                  Compile Newly Ingested Files ({newlyIngestedIds.length})
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {!isTrackedActive && trackedJob.technicalDetail && (
            <details
              data-testid="ingest-technical-details"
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

          {trackedJob.items.length > 0 && (
            <ul
              data-testid="ingest-item-rows"
              className="divide-y divide-slate-800 rounded-lg border border-slate-700/60 bg-[#0A0D14] text-xs"
            >
              {trackedJob.items.map((item) => {
                const badge = renderIngestBadge(item.status);
                return (
                  <li key={item.id} className="px-3.5 py-2 flex items-center justify-between gap-3">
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
        {/* Left: File dropzone */}
        <section className="lg:col-span-5 space-y-4">
          <h2 className="text-base font-semibold text-ink-primary">Drop Files</h2>
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={handleDrop}
            className="border border-dashed border-border-strong bg-surface rounded-md p-6 text-center space-y-3"
          >
            <FileUp className="w-6 h-6 mx-auto text-ink-muted" />
            <div className="space-y-1">
              <p className="text-sm text-ink-primary">Drop Markdown or plain-text files here</p>
              <p className="text-xs text-ink-secondary">
                Scanned PDFs without a text layer are refused as{' '}
                <span className="font-mono-num">ocr_required</span>. Files under 120 characters are
                marked <span className="font-mono-num">too_short</span>.
              </p>
            </div>
            <div>
              <input
                ref={fileInputRef}
                id="source-file-input"
                type="file"
                multiple
                accept=".md,.txt,.text,.pdf"
                onChange={(e) => handleFilePick(e.target.files)}
                className="sr-only"
              />
              <label
                htmlFor="source-file-input"
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium border border-border-subtle rounded-md bg-canvas text-ink-primary hover:bg-surface-hover active:scale-[0.98] cursor-pointer transition-all"
              >
                <Upload className="w-3.5 h-3.5" />
                Choose files
              </label>
            </div>
          </div>

          {pendingFiles.length > 0 && (
            <div className="border border-border-subtle rounded-md bg-surface p-4 space-y-3">
              <div className="flex items-center justify-between text-xs text-ink-secondary">
                <span>{pendingFiles.length} file(s) staged</span>
                <span className="font-mono-num">{totalPendingBytes.toLocaleString()} bytes</span>
              </div>
              <ul className="divide-y divide-border-subtle text-xs">
                {pendingFiles.map((f) => {
                  const oversize = f.size > maxFileBytes;
                  return (
                    <li key={f.name} className="py-2 flex items-center justify-between gap-2">
                      <span className="truncate text-ink-primary">{f.name}</span>
                      <span
                        className={`font-mono-num shrink-0 ${
                          oversize ? 'text-danger' : 'text-ink-muted'
                        }`}
                      >
                        {f.size.toLocaleString()} B {oversize ? '(exceeds 200 MB ceiling)' : ''}
                      </span>
                    </li>
                  );
                })}
              </ul>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleFileUpload()}
                  className="flex-1 inline-flex items-center justify-center gap-2 py-2 px-4 text-xs font-medium rounded-md bg-accent text-accent-on hover:opacity-90 disabled:opacity-50 active:scale-[0.98] transition-all"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Ingesting… {trackedJob?.percent ?? 0}%</span>
                    </>
                  ) : (
                    <span>Ingest staged files</span>
                  )}
                </button>
                {submitting && (
                  <button
                    type="button"
                    onClick={handleCancelIngest}
                    className="px-3 py-2 text-xs font-medium rounded-md border border-danger/45 bg-danger/10 text-danger hover:bg-danger/20"
                  >
                    Cancel
                  </button>
                )}
              </div>
            </div>
          )}
        </section>

        {/* Right: Plain-text paste form (zero JSON required per §I.4 #7) */}
        <section className="lg:col-span-7 space-y-4">
          <h2 className="text-base font-semibold text-ink-primary">Paste Text Directly</h2>
          <form
            onSubmit={handlePasteSubmit}
            className="border border-border-subtle rounded-md bg-surface p-5 space-y-4"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="ingest-title"
                  className="block text-xs font-medium text-ink-secondary mb-1"
                >
                  Work title
                </label>
                <input
                  id="ingest-title"
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Being and Time — Section 40"
                  className="w-full px-3 py-2 text-sm rounded-md border border-border-subtle bg-canvas text-ink-primary placeholder:text-ink-muted focus:outline-none focus:border-accent"
                />
              </div>
              <div>
                <label
                  htmlFor="ingest-thinker"
                  className="block text-xs font-medium text-ink-secondary mb-1"
                >
                  Thinker (optional hint)
                </label>
                <input
                  id="ingest-thinker"
                  type="text"
                  value={thinker}
                  onChange={(e) => setThinker(e.target.value)}
                  placeholder="e.g. Tanabe Hajime"
                  className="w-full px-3 py-2 text-sm rounded-md border border-border-subtle bg-canvas text-ink-primary placeholder:text-ink-muted focus:outline-none focus:border-accent"
                />
              </div>
              <div>
                <label
                  htmlFor="ingest-tradition"
                  className="block text-xs font-medium text-ink-secondary mb-1"
                >
                  Tradition (optional hint)
                </label>
                <input
                  id="ingest-tradition"
                  type="text"
                  value={tradition}
                  onChange={(e) => setTradition(e.target.value)}
                  placeholder="e.g. Kyoto School"
                  className="w-full px-3 py-2 text-sm rounded-md border border-border-subtle bg-canvas text-ink-primary placeholder:text-ink-muted focus:outline-none focus:border-accent"
                />
              </div>
              <div>
                <label
                  htmlFor="ingest-language"
                  className="block text-xs font-medium text-ink-secondary mb-1"
                >
                  Language code
                </label>
                <select
                  id="ingest-language"
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-md border border-border-subtle bg-canvas text-ink-primary focus:outline-none focus:border-accent"
                >
                  <option value="en">en — English</option>
                  <option value="de">de — German</option>
                  <option value="ja">ja — Japanese</option>
                  <option value="sa">sa — Sanskrit</option>
                  <option value="grc">grc — Ancient Greek</option>
                  <option value="la">la — Latin</option>
                  <option value="fr">fr — French</option>
                </select>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label htmlFor="ingest-text" className="text-xs font-medium text-ink-secondary">
                  Source passage (use &gt; for blockquotes or [[...]] for marked quotes)
                </label>
                <span className="text-xs font-mono-num text-ink-muted">
                  {text.length.toLocaleString()} chars
                  {text.length > state.config.chunkChars ? ' · will be sampled above 60,000' : ''}
                </span>
              </div>
              <textarea
                id="ingest-text"
                rows={6}
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                  if (validationMessage) setValidationMessage(null);
                }}
                placeholder="Paste at least 120 characters of philosophical text with headings and quotations..."
                className="w-full px-3 py-2 text-sm rounded-md border border-border-subtle bg-canvas text-ink-primary placeholder:text-ink-muted focus:outline-none focus:border-accent"
              />
            </div>

            <div className="flex items-center justify-between gap-4">
              <span className="text-xs text-ink-muted">
                Immutable UTF-8 bytes written under <span className="font-mono-num">data/vault/</span>
              </span>
              <button
                type="submit"
                data-testid="ingest-paste-submit-btn"
                disabled={submitting}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-md bg-accent text-accent-on hover:opacity-90 disabled:opacity-50 active:scale-[0.98] transition-all whitespace-nowrap"
              >
                {submitting ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Registering… {trackedJob?.percent ?? 0}%</span>
                  </>
                ) : (
                  <>
                    <Plus className="w-3.5 h-3.5" />
                    <span>Ingest source</span>
                  </>
                )}
              </button>
            </div>
          </form>
        </section>
      </div>

      {/* Persisted Queue & Registered Sources Table */}
      <section className="space-y-4 pt-4 border-t border-border-subtle">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-ink-primary">
              Registered Sources &amp; Job Queue
            </h2>
            <p className="text-xs text-ink-muted mt-0.5 font-mono-num">
              {state.sources.length} registered · {state.jobs.length} recorded jobs
            </p>
          </div>
          <button
            type="button"
            onClick={() => onJumpToCompile(newlyIngestedIds.length > 0 ? newlyIngestedIds : undefined)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-border-subtle rounded-md bg-surface text-ink-primary hover:bg-surface-hover active:scale-[0.98] transition-all whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5" />
            Proceed to Compile
          </button>
        </div>

        {state.sources.length === 0 ? (
          <div className="p-8 border border-border-subtle rounded-md text-center text-sm text-ink-secondary">
            No sources registered in this workspace. Drop a file or paste a philosophical passage
            above to create the first immutable vault entry.
          </div>
        ) : (
          <div className="overflow-x-auto border border-border-subtle rounded-md bg-surface">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-border-subtle text-xs text-ink-secondary">
                  <th className="py-2.5 px-4 font-medium">Source</th>
                  <th className="py-2.5 px-3 font-medium">Status</th>
                  <th className="py-2.5 px-3 font-medium">SHA-256</th>
                  <th className="py-2.5 px-3 font-medium text-right">Bytes</th>
                  <th className="py-2.5 px-3 font-medium">Aliases / Notes</th>
                  <th className="py-2.5 px-4 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {state.sources.map((src) => (
                  <tr key={src.id} className="hover:bg-surface-hover/60 transition-colors">
                    <td className="py-3 px-4">
                      <div className="font-medium text-ink-primary">{src.title}</div>
                      <div className="text-xs text-ink-muted font-mono-num">
                        {src.original_filename} · {src.language}
                        {src.thinker_hint ? ` · ${src.thinker_hint}` : ''}
                      </div>
                    </td>
                    <td className="py-3 px-3 text-xs font-mono-num">
                      <span
                        className={
                          src.status === 'refused' ||
                          src.status === 'ocr_required' ||
                          src.status === 'too_short' ||
                          src.status === 'failed_with_reason'
                            ? 'text-danger'
                            : src.status === 'compiled'
                              ? 'text-success'
                              : 'text-ink-secondary'
                        }
                      >
                        {src.status}
                      </span>
                    </td>
                    <td className="py-3 px-3 text-xs font-mono-num text-ink-muted">
                      {src.sha256.slice(0, 12)}
                    </td>
                    <td className="py-3 px-3 text-xs font-mono-num text-right text-ink-primary">
                      {src.bytes.toLocaleString()}
                    </td>
                    <td className="py-3 px-3 text-xs text-ink-secondary max-w-xs">
                      {src.refusal_reason ? (
                        <span className="text-danger">{src.refusal_reason}</span>
                      ) : src.aliases.length > 0 ? (
                        <span className="font-mono-num">
                          +{src.aliases.length} aliased duplicate path(s)
                        </span>
                      ) : src.sampled ? (
                        <span>Sampled above {state.config.chunkChars.toLocaleString()} chars</span>
                      ) : (
                        <span>Immutable</span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => onOpenSource({ sourceId: src.id })}
                        className="text-xs font-medium text-accent-ink hover:underline whitespace-nowrap"
                      >
                        Read raw
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
