'use client';

import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Info,
  Loader2,
  RotateCcw,
  Square,
  X,
  XCircle,
} from 'lucide-react';
import { useActionFeedback } from '@/lib/ui/action-feedback';
import type { FeedbackSeverity, TrackedJob } from '@/lib/ui/action-feedback-types';
import {
  computeRollingEtaSeconds,
  formatDurationCompact,
  formatJobProgressBadge,
  isJobActiveState,
  isJobStalled,
  shouldShowJobInGlobalRail,
} from '@/lib/ui/progress-math';

function severityChrome(severity: FeedbackSeverity): {
  border: string;
  accentText: string;
  Icon: typeof Info;
} {
  switch (severity) {
    case 'success':
      return {
        border: 'border-success/40',
        accentText: 'text-success',
        Icon: CheckCircle2,
      };
    case 'warning':
      return {
        border: 'border-warning/45',
        accentText: 'text-warning',
        Icon: AlertTriangle,
      };
    case 'error':
      return {
        border: 'border-danger/45',
        accentText: 'text-danger',
        Icon: XCircle,
      };
    case 'active':
      return {
        border: 'border-teal/40',
        accentText: 'text-teal',
        Icon: Loader2,
      };
    default:
      return {
        border: 'border-border-subtle',
        accentText: 'text-accent-ink',
        Icon: Info,
      };
  }
}

function EmbeddedJobStrip({
  job,
  nowMs,
  onCancel,
  onRetryFailed,
  onDismiss,
  onTriggerCompletion,
}: {
  job: TrackedJob;
  nowMs: number;
  onCancel: () => void;
  onRetryFailed: () => void;
  onDismiss: () => void;
  onTriggerCompletion: () => void;
}) {
  const active = isJobActiveState(job.state);
  const stalled = isJobStalled(job, nowMs);
  const elapsedMs = (job.finishedAt ?? nowMs) - job.startedAt;
  const elapsedSec = Math.max(0, Math.round(elapsedMs / 1000));
  const etaSec = active ? computeRollingEtaSeconds(elapsedMs, job.percent) : null;
  const badge = formatJobProgressBadge(job);

  const barFill =
    job.state === 'COMPLETED'
      ? 'bg-success'
      : job.state === 'FAILED'
        ? 'bg-danger'
        : job.state === 'PARTIAL_FAILURE' || job.state === 'CANCELLED'
          ? 'bg-warning'
          : 'bg-teal';

  const borderTone =
    job.state === 'COMPLETED'
      ? 'border-success/40'
      : job.state === 'FAILED'
        ? 'border-danger/45'
        : job.state === 'PARTIAL_FAILURE' || job.state === 'CANCELLED'
          ? 'border-warning/45'
          : 'border-teal/40';

  const statusText = stalled
    ? `Waiting for server response on ${job.activeItemLabel ?? 'source'}…`
    : job.summary ??
      (job.activeItemLabel ? `${job.activeItemLabel} · ${job.stage}` : job.stage);

  return (
    <div
      data-testid="embedded-status-rail"
      data-rail-mode="job"
      role={job.state === 'FAILED' ? 'alert' : 'status'}
      aria-live="polite"
      className={`w-full border-b ${borderTone} bg-surface text-ink-primary transition-colors`}
    >
      <div className="max-w-[1680px] mx-auto px-3 sm:px-5 py-1.5 flex items-center justify-between gap-2 sm:gap-3 text-xs">
        <div className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden">
          {active ? (
            <Loader2 className="w-3.5 h-3.5 text-teal animate-spin shrink-0" aria-hidden="true" />
          ) : job.state === 'COMPLETED' ? (
            <CheckCircle2 className="w-3.5 h-3.5 text-success shrink-0" aria-hidden="true" />
          ) : job.state === 'FAILED' ? (
            <XCircle className="w-3.5 h-3.5 text-danger shrink-0" aria-hidden="true" />
          ) : (
            <AlertTriangle className="w-3.5 h-3.5 text-warning shrink-0" aria-hidden="true" />
          )}

          <span className="font-semibold text-ink-primary truncate">{job.title}</span>
          <span className={`font-mono-num text-[11px] font-semibold shrink-0 ${badge.toneClass}`}>
            {badge.text}
          </span>

          {/* Slim inline progress bar */}
          <div
            role="progressbar"
            aria-label={job.title}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={job.percent}
            className="hidden sm:block w-24 h-1.5 rounded-full bg-surface-hover border border-border-subtle overflow-hidden shrink-0"
          >
            <div
              className={`h-full rounded-full transition-all duration-200 ${barFill}`}
              style={{ width: `${job.percent}%` }}
            />
          </div>

          <span className="hidden sm:inline text-[11px] text-ink-secondary truncate min-w-0">
            {statusText}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="hidden md:inline font-mono-num text-[11px] text-ink-muted">
            {job.completedCount + job.skippedCount}/{job.totalCount} done
            {job.quotesVerifiedTotal > 0 ? ` · ${job.quotesVerifiedTotal} quotes` : ''}
            {' · '}
            {formatDurationCompact(elapsedSec)}
            {etaSec !== null ? ` · ~${formatDurationCompact(etaSec)} left` : ''}
          </span>

          {active && job.cancellable && job.state !== 'CANCELLING' && (
            <button
              type="button"
              data-testid="rail-cancel-btn"
              onClick={onCancel}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-danger/45 bg-danger/10 text-danger hover:bg-danger/20 text-[11px] font-medium active:scale-[0.98] transition-all"
            >
              <Square className="w-2.5 h-2.5" />
              Cancel
            </button>
          )}

          {!active && job.failedCount > 0 && job.retryable && (
            <button
              type="button"
              data-testid="rail-retry-btn"
              onClick={onRetryFailed}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-warning/50 bg-warning/12 text-warning hover:bg-warning/20 text-[11px] font-medium active:scale-[0.98] transition-all"
            >
              <RotateCcw className="w-2.5 h-2.5" />
              Retry Failed ({job.failedCount})
            </button>
          )}

          {!active && job.completionAction && (
            <button
              type="button"
              data-testid="rail-handoff-btn"
              onClick={onTriggerCompletion}
              className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded border border-success/50 bg-success/12 text-success hover:bg-success/20 text-[11px] font-medium active:scale-[0.98] transition-all"
            >
              <span>{job.completionAction.label}</span>
              <ArrowRight className="w-3 h-3" />
            </button>
          )}

          {!active && (
            <button
              type="button"
              data-testid="rail-dismiss-btn"
              onClick={onDismiss}
              aria-label="Clear status bar"
              className="p-0.5 rounded text-ink-muted hover:text-ink-primary hover:bg-surface-hover transition-colors"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Embedded Single-Surface Workspace Status Rail (Zero Floating Pop-Ups):
 * - Mounted statically inside WorkbenchShell directly below the navigation header (0px when idle).
 * - Never floats (`position: fixed` eliminated) and never overlaps page buttons or the 3D graph.
 * - Strict 1-Process = 1-Notice: suppresses job mirroring whenever the active tab already displays
 *   that job's inline card (`Compile` on `compile`, `Ingest` on `ingest`).
 */
export default function EmbeddedStatusRail() {
  const {
    activeSurface,
    activeNotice,
    activeOrRecentJob,
    dismissToast,
    pauseToastTimers,
    cancelJob,
    retryFailedJob,
    dismissJob,
    triggerJobCompletionAction,
  } = useActionFeedback();

  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const showJob = shouldShowJobInGlobalRail(activeOrRecentJob, activeSurface);
  const hasActiveJob = Boolean(showJob && activeOrRecentJob && isJobActiveState(activeOrRecentJob.state));

  useEffect(() => {
    if (!hasActiveJob) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasActiveJob]);

  if (showJob && activeOrRecentJob) {
    return (
      <EmbeddedJobStrip
        job={activeOrRecentJob}
        nowMs={nowMs}
        onCancel={() => cancelJob(activeOrRecentJob.id)}
        onRetryFailed={() => retryFailedJob(activeOrRecentJob.id)}
        onDismiss={() => dismissJob(activeOrRecentJob.id)}
        onTriggerCompletion={() => triggerJobCompletionAction(activeOrRecentJob)}
      />
    );
  }

  if (!activeNotice) {
    return null;
  }

  const { border, accentText, Icon } = severityChrome(activeNotice.severity);

  return (
    <div
      data-testid="embedded-status-rail"
      data-rail-mode="notice"
      data-severity={activeNotice.severity}
      role={activeNotice.severity === 'error' ? 'alert' : 'status'}
      aria-live="polite"
      onMouseEnter={() => pauseToastTimers(true)}
      onMouseLeave={() => pauseToastTimers(false)}
      className={`w-full border-b ${border} bg-surface text-ink-primary transition-colors`}
    >
      <div className="max-w-[1680px] mx-auto px-3 sm:px-5 py-1.5 flex items-center justify-between gap-2 sm:gap-3 text-xs">
        <div className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden">
          <Icon
            className={`w-3.5 h-3.5 shrink-0 ${accentText} ${
              activeNotice.severity === 'active' ? 'animate-spin' : ''
            }`}
            aria-hidden="true"
          />
          <span className="font-medium text-ink-primary truncate">{activeNotice.title}</span>
          {activeNotice.count > 1 && (
            <span className="px-1.5 py-0.5 rounded bg-surface-hover border border-border-subtle text-[10px] font-mono-num text-ink-secondary shrink-0">
              ×{activeNotice.count}
            </span>
          )}
          {activeNotice.detail && (
            <span className="hidden sm:inline text-[11px] text-ink-secondary truncate min-w-0">
              {activeNotice.detail}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {activeNotice.action && (
            <button
              type="button"
              onClick={() => {
                activeNotice.action?.onClick();
                dismissToast(activeNotice.id);
              }}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-accent/45 bg-accent/12 text-accent-ink hover:bg-accent/20 text-[11px] font-medium active:scale-[0.98] transition-all"
            >
              {activeNotice.action.label}
            </button>
          )}
          <button
            type="button"
            data-testid="rail-dismiss-btn"
            onClick={() => dismissToast(activeNotice.id)}
            aria-label="Clear status message"
            className="p-0.5 rounded text-ink-muted hover:text-ink-primary hover:bg-surface-hover transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
