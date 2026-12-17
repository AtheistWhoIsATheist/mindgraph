import type {
  FeedbackSeverity,
  JobItemTelemetry,
  JobLifecycleState,
  NotifyOptions,
  ToastRecord,
  TrackedJob,
  WorkspaceSurfaceId,
} from './action-feedback-types';

export const STALL_WATCHDOG_MS = 15_000;
export const MAX_VISIBLE_TOASTS = 1;
export const DEFAULT_TOAST_DURATION_MS = 3_000;

const ALLOWED_TRANSITIONS: Record<JobLifecycleState, readonly JobLifecycleState[]> = {
  IDLE: ['QUEUED', 'RUNNING'],
  QUEUED: ['RUNNING', 'CANCELLING', 'CANCELLED', 'FAILED'],
  RUNNING: ['RUNNING', 'CANCELLING', 'CANCELLED', 'COMPLETED', 'PARTIAL_FAILURE', 'FAILED'],
  CANCELLING: ['CANCELLED', 'COMPLETED', 'PARTIAL_FAILURE', 'FAILED'],
  CANCELLED: ['QUEUED', 'RUNNING'],
  COMPLETED: ['QUEUED', 'RUNNING'],
  PARTIAL_FAILURE: ['QUEUED', 'RUNNING'],
  FAILED: ['QUEUED', 'RUNNING'],
};

export function canTransitionJobState(
  from: JobLifecycleState,
  to: JobLifecycleState,
): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function transitionJobState(
  current: JobLifecycleState,
  next: JobLifecycleState,
): JobLifecycleState {
  if (current === next) return current;
  return canTransitionJobState(current, next) ? next : current;
}

export function isJobActiveState(state: JobLifecycleState): boolean {
  return state === 'QUEUED' || state === 'RUNNING' || state === 'CANCELLING';
}

export function isJobTerminalState(state: JobLifecycleState): boolean {
  return (
    state === 'COMPLETED' ||
    state === 'PARTIAL_FAILURE' ||
    state === 'FAILED' ||
    state === 'CANCELLED'
  );
}

export function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

/**
 * Computes truthful, monotonic aggregate progress across multi-item jobs:
 * - `COMPLETED` -> 100%.
 * - Active states (`QUEUED`/`RUNNING`/`CANCELLING`) -> monotonically increasing, capped at 99%.
 * - Failure / partial-failure / cancelled states -> NEVER jump to 100%; failed & cancelled items
 *   contribute ONLY their last achieved progress (capped at 99% overall), never 100%.
 */
export function computeAggregatePercent(
  items: readonly JobItemTelemetry[],
  state: JobLifecycleState,
  previousPercent = 0,
): number {
  if (state === 'COMPLETED') return 100;
  if (state === 'IDLE') return 0;

  const cap = 99;
  const safePrev = Math.min(cap, clampPercent(previousPercent));

  if (items.length === 0) {
    return safePrev;
  }

  let sum = 0;
  for (const item of items) {
    if (item.status === 'done' || item.status === 'skipped') {
      sum += 100;
    } else if (item.status === 'running' || item.status === 'failed' || item.status === 'cancelled') {
      // Failed/cancelled items keep only their honest last achieved progress (< 100)
      sum += Math.min(cap, clampPercent(item.percent));
    } else {
      sum += 0;
    }
  }

  const raw = Math.min(cap, clampPercent(sum / Math.max(1, items.length)));
  if (state === 'FAILED' || state === 'PARTIAL_FAILURE' || state === 'CANCELLED') {
    // Freeze honestly at actual achieved progress without ever reporting 100%
    return Math.min(cap, Math.max(raw, safePrev));
  }
  return Math.max(safePrev, raw);
}

/**
 * Enforces the strict 1-Process = 1-Notice rule:
 * Suppresses global status-rail mirroring whenever the active surface already owns
 * and displays the inline card for that job (Compile on Compile, Ingest on Ingest).
 */
export function isJobOwnedBySurface(
  job: Pick<TrackedJob, 'kind'> | null | undefined,
  activeSurface: WorkspaceSurfaceId,
): boolean {
  if (!job) return false;
  return (
    (job.kind === 'compile' && activeSurface === 'compile') ||
    (job.kind === 'ingest' && activeSurface === 'ingest')
  );
}

export function shouldShowJobInGlobalRail(
  job: Pick<TrackedJob, 'kind' | 'dismissed'> | null | undefined,
  activeSurface: WorkspaceSurfaceId,
): boolean {
  if (!job || job.dismissed) return false;
  return !isJobOwnedBySurface(job, activeSurface);
}

/**
 * Human-readable truthful progress label so a failed or cancelled job
 * never displays a misleading "100%".
 */
export function formatJobProgressBadge(
  job: Pick<TrackedJob, 'state' | 'percent'>,
): { text: string; toneClass: string } {
  if (job.state === 'COMPLETED') {
    return { text: '100%', toneClass: 'text-[#34D399]' };
  }
  if (job.state === 'FAILED') {
    return {
      text: job.percent > 0 ? `Stopped at ${Math.min(99, job.percent)}%` : 'Failed',
      toneClass: 'text-[#FB7185]',
    };
  }
  if (job.state === 'PARTIAL_FAILURE') {
    return {
      text: `Partial · ${Math.min(99, job.percent)}%`,
      toneClass: 'text-[#F5B041]',
    };
  }
  if (job.state === 'CANCELLED') {
    return {
      text: job.percent > 0 ? `Cancelled at ${Math.min(99, job.percent)}%` : 'Cancelled',
      toneClass: 'text-[#F5B041]',
    };
  }
  return { text: `${Math.min(99, job.percent)}%`, toneClass: 'text-[#38E8FF]' };
}

/**
 * Computes rolling ETA in seconds once real progress reaches >= 5% and < 100%.
 */
export function computeRollingEtaSeconds(
  elapsedMs: number,
  percent: number,
): number | null {
  if (!Number.isFinite(elapsedMs) || !Number.isFinite(percent)) return null;
  if (percent < 5 || percent >= 100) return null;
  const elapsedSec = Math.max(0.25, elapsedMs / 1000);
  const remainingSec = (elapsedSec * (100 - percent)) / percent;
  if (!Number.isFinite(remainingSec)) return null;
  return Math.max(1, Math.round(remainingSec));
}

export function formatDurationCompact(totalSeconds: number): string {
  const safe = Math.max(0, Math.round(totalSeconds));
  if (safe < 60) return `${safe}s`;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  if (mins < 60) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
}

/**
 * Watchdog stall detector: returns true when an active job has not received a real server
 * event or heartbeat for longer than STALL_WATCHDOG_MS (15 seconds).
 */
export function isJobStalled(
  job: Pick<TrackedJob, 'state' | 'lastHeartbeatAt'>,
  nowMs: number,
  thresholdMs = STALL_WATCHDOG_MS,
): boolean {
  if (job.state !== 'RUNNING' && job.state !== 'CANCELLING') return false;
  return nowMs - job.lastHeartbeatAt > thresholdMs;
}

export function getRetryableFailedItemIds(job: Pick<TrackedJob, 'items'>): string[] {
  return job.items.filter((it) => it.status === 'failed').map((it) => it.id);
}

export function resolveToastDuration(
  severity: FeedbackSeverity,
  explicitDurationMs?: number | null,
): number | null {
  if (explicitDurationMs !== undefined) return explicitDurationMs;
  if (severity === 'error' || severity === 'warning') return null; // clears on next action or dismiss
  return DEFAULT_TOAST_DURATION_MS;
}

/**
 * Single-slot deduplicating notice reducer (Zero-Stack Embedded Rail):
 * - Always keeps at most MAX_VISIBLE_TOASTS (1) active notice so notices never stack.
 * - Increments `count` only on exact same-title, same-severity repeats with matching dedupeKey.
 */
export function upsertToastQueue(
  current: readonly ToastRecord[],
  options: NotifyOptions,
  nowMs: number,
  idFactory: () => string,
): ToastRecord[] {
  const severity: FeedbackSeverity = options.severity ?? 'info';
  const durationMs = resolveToastDuration(severity, options.durationMs);

  if (options.dedupeKey) {
    const existingIdx = current.findIndex((t) => t.dedupeKey === options.dedupeKey);
    if (existingIdx >= 0) {
      const existing = current[existingIdx];
      const isExactRepeat = existing.title === options.title && existing.severity === severity;
      const updated: ToastRecord = {
        ...existing,
        severity,
        title: options.title,
        detail: options.detail,
        updatedAt: nowMs,
        durationMs,
        count: isExactRepeat ? existing.count + 1 : 1,
        action: options.action ?? (isExactRepeat ? existing.action : undefined),
      };
      return [updated];
    }
  }

  const nextToast: ToastRecord = {
    id: idFactory(),
    dedupeKey: options.dedupeKey,
    severity,
    title: options.title,
    detail: options.detail,
    createdAt: nowMs,
    updatedAt: nowMs,
    durationMs,
    count: 1,
    action: options.action,
  };

  return [nextToast];
}

/**
 * Chunk-safe NDJSON stream consumer.
 * Handles arbitrary TCP chunk splits, blank keepalive lines, malformed lines without crashing,
 * and AbortSignal cancellation cleanly.
 */
export async function consumeNdjsonStream<T>(
  stream: ReadableStream<Uint8Array>,
  onFrame: (frame: T) => void,
  signal?: AbortSignal,
): Promise<{ framesRead: number; malformedLines: number; aborted: boolean }> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let framesRead = 0;
  let malformedLines = 0;
  let aborted = false;

  const parseLine = (rawLine: string) => {
    const trimmed = rawLine.trim();
    if (!trimmed) return;
    try {
      const parsed = JSON.parse(trimmed) as T;
      framesRead += 1;
      onFrame(parsed);
    } catch {
      malformedLines += 1;
    }
  };

  try {
    while (true) {
      if (signal?.aborted) {
        aborted = true;
        await reader.cancel().catch(() => {});
        break;
      }

      const { done, value } = await reader.read();
      if (done) break;
      if (signal?.aborted) {
        aborted = true;
        await reader.cancel().catch(() => {});
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      let newlineIdx = buffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        parseLine(line);
        newlineIdx = buffer.indexOf('\n');
      }
    }

    if (!aborted) {
      buffer += decoder.decode();
      if (buffer.trim().length > 0) {
        parseLine(buffer);
      }
    }
  } catch (err) {
    if ((err as Error)?.name === 'AbortError' || signal?.aborted) {
      aborted = true;
    } else {
      throw err;
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Reader already released
    }
  }

  return { framesRead, malformedLines, aborted };
}
