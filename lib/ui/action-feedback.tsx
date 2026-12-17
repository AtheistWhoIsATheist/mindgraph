'use client';

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Loader2 } from 'lucide-react';
import type {
  JobCompletionAction,
  JobItemTelemetry,
  JobLifecycleState,
  NotifyOptions,
  ToastRecord,
  TrackedJob,
  WorkspaceSurfaceId,
} from './action-feedback-types';
import {
  computeAggregatePercent,
  isJobActiveState,
  transitionJobState,
  upsertToastQueue,
} from './progress-math';

export interface StartJobInput {
  id?: string;
  kind: TrackedJob['kind'];
  title: string;
  modeUsed?: 'gemini' | 'deterministic';
  stage?: string;
  items: Array<{ id: string; label: string }>;
  cancellable?: boolean;
  onCancel?: () => void;
  onRetryFailed?: (failedItemIds: string[]) => void;
}

export interface JobUpdatePatch {
  state?: JobLifecycleState;
  stage?: string;
  activeItemId?: string | null;
  activeItemLabel?: string | null;
  percent?: number;
  items?: JobItemTelemetry[];
  itemUpdate?: {
    id: string;
    patch: Partial<JobItemTelemetry>;
  };
  quotesVerifiedTotal?: number;
  quotesWithheldTotal?: number;
  edgesCommittedTotal?: number;
  summary?: string | null;
  guidance?: string | null;
  error?: string | null;
  technicalDetail?: string | null;
  retryable?: boolean;
  cancellable?: boolean;
  completionAction?: JobCompletionAction | null;
  heartbeat?: boolean;
}

export interface CrossTabBridgeHandlers {
  onOpenGraph?: () => void;
  onRefreshGraph?: () => Promise<void> | void;
  onOpenCompile?: () => void;
}

interface ActionFeedbackContextValue {
  activeSurface: WorkspaceSurfaceId;
  setActiveSurface: (surface: WorkspaceSurfaceId) => void;
  toasts: ToastRecord[];
  activeNotice: ToastRecord | null;
  jobs: TrackedJob[];
  activeOrRecentJob: TrackedJob | null;
  notify: (options: NotifyOptions) => string;
  dismissToast: (id: string) => void;
  clearNotices: () => void;
  pauseToastTimers: (paused: boolean) => void;
  startJob: (input: StartJobInput) => string;
  updateJob: (jobId: string, patch: JobUpdatePatch) => void;
  cancelJob: (jobId: string) => void;
  retryFailedJob: (jobId: string) => void;
  dismissJob: (jobId: string) => void;
  registerCrossTabHandlers: (handlers: CrossTabBridgeHandlers) => () => void;
  triggerJobCompletionAction: (job: TrackedJob) => void;
}

const ActionFeedbackContext = createContext<ActionFeedbackContextValue | null>(null);

export function ActionFeedbackProvider({ children }: { children: React.ReactNode }) {
  const [activeSurface, setActiveSurface] = useState<WorkspaceSurfaceId>('graph');
  const [toasts, setToasts] = useState<ToastRecord[]>([]);
  const [jobs, setJobs] = useState<TrackedJob[]>([]);
  const [timersPaused, setTimersPaused] = useState(false);

  const toastSeqRef = useRef(0);
  const jobSeqRef = useRef(0);
  const cancelCallbacksRef = useRef<Map<string, () => void>>(new Map());
  const retryCallbacksRef = useRef<Map<string, (failedIds: string[]) => void>>(new Map());
  const crossTabHandlersRef = useRef<CrossTabBridgeHandlers>({});

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const clearNotices = useCallback(() => {
    setToasts([]);
  }, []);

  const notify = useCallback((options: NotifyOptions): string => {
    let createdId = '';
    const now = Date.now();
    setToasts((prev) => {
      const next = upsertToastQueue(prev, options, now, () => {
        toastSeqRef.current += 1;
        createdId = `notice-${toastSeqRef.current}`;
        return createdId;
      });
      if (!createdId && options.dedupeKey) {
        const matched = next.find((t) => t.dedupeKey === options.dedupeKey);
        createdId = matched?.id ?? '';
      }
      return next;
    });
    return createdId;
  }, []);

  // Auto-clear ephemeral notices cleanly after 3s (hover-pauses when inspecting)
  useEffect(() => {
    if (timersPaused) return;
    const expiring = toasts.filter((t) => typeof t.durationMs === 'number' && t.durationMs > 0);
    if (expiring.length === 0) return;

    const timer = window.setInterval(() => {
      const now = Date.now();
      setToasts((prev) =>
        prev.filter((t) => {
          if (t.durationMs === null || t.durationMs <= 0) return true;
          return now - t.updatedAt < t.durationMs;
        }),
      );
    }, 250);

    return () => window.clearInterval(timer);
  }, [toasts, timersPaused]);

  const startJob = useCallback((input: StartJobInput): string => {
    jobSeqRef.current += 1;
    const id = input.id ?? `job-${input.kind}-${jobSeqRef.current}`;
    const now = Date.now();

    if (input.onCancel) {
      cancelCallbacksRef.current.set(id, input.onCancel);
    }
    if (input.onRetryFailed) {
      retryCallbacksRef.current.set(id, input.onRetryFailed);
    }

    // Starting a new job automatically clears any stale status notice so there is zero leftover clutter
    setToasts([]);

    const items: JobItemTelemetry[] = input.items.map((it) => ({
      id: it.id,
      label: it.label,
      status: 'queued',
      percent: 0,
      stage: 'Queued',
    }));

    const record: TrackedJob = {
      id,
      kind: input.kind,
      title: input.title,
      modeUsed: input.modeUsed,
      state: 'RUNNING',
      startedAt: now,
      updatedAt: now,
      lastHeartbeatAt: now,
      finishedAt: null,
      percent: 0,
      stage: input.stage ?? 'Starting…',
      activeItemId: items[0]?.id ?? null,
      activeItemLabel: items[0]?.label ?? null,
      items,
      completedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      totalCount: items.length,
      quotesVerifiedTotal: 0,
      quotesWithheldTotal: 0,
      edgesCommittedTotal: 0,
      summary: null,
      guidance: null,
      error: null,
      technicalDetail: null,
      cancellable: Boolean(input.cancellable ?? input.onCancel),
      retryable: Boolean(input.onRetryFailed),
      dismissed: false,
      completionAction: null,
    };

    setJobs((prev) => {
      const filtered = prev.filter((j) => j.id !== id).slice(-3);
      return [...filtered, record];
    });
    return id;
  }, []);

  const updateJob = useCallback((jobId: string, patch: JobUpdatePatch) => {
    const now = Date.now();
    setJobs((prev) =>
      prev.map((job) => {
        if (job.id !== jobId) return job;

        let nextItems = patch.items ?? job.items;
        if (patch.itemUpdate) {
          const { id: targetId, patch: itemPatch } = patch.itemUpdate;
          const exists = nextItems.some((it) => it.id === targetId);
          if (exists) {
            nextItems = nextItems.map((it) =>
              it.id === targetId ? { ...it, ...itemPatch } : it,
            );
          } else {
            nextItems = [
              ...nextItems,
              {
                id: targetId,
                label: itemPatch.label ?? targetId,
                status: itemPatch.status ?? 'running',
                percent: itemPatch.percent ?? 0,
                stage: itemPatch.stage ?? 'Processing…',
                ...itemPatch,
              },
            ];
          }
        }

        const nextState = patch.state
          ? transitionJobState(job.state, patch.state)
          : job.state;

        const completedCount = nextItems.filter((it) => it.status === 'done').length;
        const skippedCount = nextItems.filter((it) => it.status === 'skipped').length;
        const failedCount = nextItems.filter((it) => it.status === 'failed').length;

        // Truthful progress math: ONLY `COMPLETED` may reach 100%.
        // Failed, partial-failure, cancelled, and active states cap strictly at <= 99%.
        const computedPct =
          nextState === 'COMPLETED'
            ? 100
            : typeof patch.percent === 'number'
              ? Math.min(99, Math.max(Math.min(99, job.percent), Math.round(patch.percent)))
              : computeAggregatePercent(nextItems, nextState, job.percent);

        const isTerminal = !isJobActiveState(nextState);
        const quotesVerifiedTotal =
          patch.quotesVerifiedTotal ??
          nextItems.reduce((acc, it) => acc + (it.quotesVerified ?? 0), 0);
        const quotesWithheldTotal =
          patch.quotesWithheldTotal ??
          nextItems.reduce((acc, it) => acc + (it.quotesWithheld ?? 0), 0);
        const edgesCommittedTotal =
          patch.edgesCommittedTotal ??
          nextItems.reduce((acc, it) => acc + (it.edgesCommitted ?? 0), 0);

        return {
          ...job,
          state: nextState,
          updatedAt: now,
          lastHeartbeatAt: now,
          finishedAt: isTerminal ? job.finishedAt ?? now : null,
          percent: computedPct,
          stage: patch.stage ?? job.stage,
          activeItemId:
            patch.activeItemId !== undefined ? patch.activeItemId : job.activeItemId,
          activeItemLabel:
            patch.activeItemLabel !== undefined ? patch.activeItemLabel : job.activeItemLabel,
          items: nextItems,
          completedCount,
          skippedCount,
          failedCount,
          totalCount: Math.max(job.totalCount, nextItems.length),
          quotesVerifiedTotal,
          quotesWithheldTotal,
          edgesCommittedTotal,
          summary: patch.summary !== undefined ? patch.summary : job.summary,
          guidance: patch.guidance !== undefined ? patch.guidance : job.guidance,
          error: patch.error !== undefined ? patch.error : job.error,
          technicalDetail:
            patch.technicalDetail !== undefined ? patch.technicalDetail : job.technicalDetail,
          cancellable:
            patch.cancellable !== undefined
              ? patch.cancellable
              : isTerminal
                ? false
                : job.cancellable,
          retryable:
            patch.retryable !== undefined ? patch.retryable : job.retryable,
          completionAction:
            patch.completionAction !== undefined
              ? patch.completionAction
              : job.completionAction,
        };
      }),
    );
  }, []);

  const cancelJob = useCallback((jobId: string) => {
    const cb = cancelCallbacksRef.current.get(jobId);
    setJobs((prev) =>
      prev.map((j) =>
        j.id === jobId && isJobActiveState(j.state)
          ? {
              ...j,
              state: 'CANCELLING',
              stage: 'Cancelling safely after current step…',
              updatedAt: Date.now(),
            }
          : j,
      ),
    );
    cb?.();
  }, []);

  const retryFailedJob = useCallback(
    (jobId: string) => {
      const job = jobs.find((j) => j.id === jobId);
      if (!job) return;
      const failedIds = job.items.filter((it) => it.status === 'failed').map((it) => it.id);
      const cb = retryCallbacksRef.current.get(jobId);
      setToasts([]);
      if (cb && failedIds.length > 0) {
        cb(failedIds);
      }
    },
    [jobs],
  );

  const dismissJob = useCallback((jobId: string) => {
    setJobs((prev) =>
      prev.map((j) => (j.id === jobId ? { ...j, dismissed: true } : j)),
    );
    cancelCallbacksRef.current.delete(jobId);
    retryCallbacksRef.current.delete(jobId);
  }, []);

  const registerCrossTabHandlers = useCallback((handlers: CrossTabBridgeHandlers) => {
    crossTabHandlersRef.current = { ...crossTabHandlersRef.current, ...handlers };
    return () => {
      crossTabHandlersRef.current = {};
    };
  }, []);

  const triggerJobCompletionAction = useCallback(
    (job: TrackedJob) => {
      const action = job.completionAction;
      if (!action) return;
      if (action.kind === 'open_graph' || action.kind === 'refresh_graph') {
        void crossTabHandlersRef.current.onRefreshGraph?.();
        crossTabHandlersRef.current.onOpenGraph?.();
        dismissJob(job.id);
        notify({
          severity: 'success',
          title: 'Graph refreshed',
          detail: 'Showing latest compiled assertions and nodes.',
          dedupeKey: 'graph-refresh',
        });
      } else if (action.kind === 'open_compile') {
        crossTabHandlersRef.current.onOpenCompile?.();
        dismissJob(job.id);
      } else if (action.kind === 'retry_failed') {
        retryFailedJob(job.id);
      }
    },
    [dismissJob, notify, retryFailedJob],
  );

  const activeOrRecentJob = useMemo(() => {
    const visible = jobs.filter((j) => !j.dismissed);
    if (visible.length === 0) return null;
    const active = [...visible].reverse().find((j) => isJobActiveState(j.state));
    return active ?? visible[visible.length - 1];
  }, [jobs]);

  const activeNotice = toasts[0] ?? null;

  const value = useMemo<ActionFeedbackContextValue>(
    () => ({
      activeSurface,
      setActiveSurface,
      toasts,
      activeNotice,
      jobs,
      activeOrRecentJob,
      notify,
      dismissToast,
      clearNotices,
      pauseToastTimers: setTimersPaused,
      startJob,
      updateJob,
      cancelJob,
      retryFailedJob,
      dismissJob,
      registerCrossTabHandlers,
      triggerJobCompletionAction,
    }),
    [
      activeSurface,
      toasts,
      activeNotice,
      jobs,
      activeOrRecentJob,
      notify,
      dismissToast,
      clearNotices,
      startJob,
      updateJob,
      cancelJob,
      retryFailedJob,
      dismissJob,
      registerCrossTabHandlers,
      triggerJobCompletionAction,
    ],
  );

  return (
    <ActionFeedbackContext.Provider value={value}>
      {children}
    </ActionFeedbackContext.Provider>
  );
}

export function useActionFeedback(): ActionFeedbackContextValue {
  const ctx = useContext(ActionFeedbackContext);
  if (!ctx) {
    throw new Error('useActionFeedback must be used within an ActionFeedbackProvider');
  }
  return ctx;
}

export interface TrackedActionOptions<TResult> {
  dedupeKey?: string;
  successTitle?: string | ((result: TResult) => string);
  successDetail?: string | ((result: TResult) => string | undefined);
  errorTitle?: string;
  allowRetry?: boolean;
}

/**
 * Tier 2 short async action guard:
 * - Immediate double-click lock (< 16ms)
 * - Guaranteed `try / finally` unlock
 * - Reports via the single embedded status rail
 */
export function useTrackedAction<TArgs extends unknown[], TResult>(
  fn: (...args: TArgs) => Promise<TResult>,
  options: TrackedActionOptions<TResult> = {},
) {
  const { notify } = useActionFeedback();
  const [pending, setPending] = useState(false);
  const lockRef = useRef(false);
  const runRef = useRef<((...args: TArgs) => Promise<TResult | undefined>) | null>(null);

  const run = useCallback(
    async (...args: TArgs): Promise<TResult | undefined> => {
      if (lockRef.current) return undefined;
      lockRef.current = true;
      setPending(true);
      try {
        const result = await fn(...args);
        if (options.successTitle) {
          const title =
            typeof options.successTitle === 'function'
              ? options.successTitle(result)
              : options.successTitle;
          const detail =
            typeof options.successDetail === 'function'
              ? options.successDetail(result)
              : options.successDetail;
          notify({
            severity: 'success',
            title,
            detail,
            dedupeKey: options.dedupeKey,
          });
        }
        return result;
      } catch (err) {
        const detail = err instanceof Error ? err.message : 'Operation failed.';
        notify({
          severity: 'error',
          title: options.errorTitle ?? 'Action failed',
          detail,
          dedupeKey: options.dedupeKey ? `${options.dedupeKey}:err` : undefined,
          action: options.allowRetry
            ? {
                label: 'Retry',
                onClick: () => {
                  void runRef.current?.(...args);
                },
              }
            : undefined,
        });
        return undefined;
      } finally {
        lockRef.current = false;
        setPending(false);
      }
    },
    [fn, notify, options],
  );

  useEffect(() => {
    runRef.current = run;
  }, [run]);

  return { run, pending };
}

interface ActionButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  pending?: boolean;
  pendingLabel?: string;
}

export function ActionButton({
  pending = false,
  pendingLabel,
  disabled,
  className = '',
  children,
  ...rest
}: ActionButtonProps) {
  return (
    <button
      type="button"
      disabled={disabled || pending}
      aria-busy={pending || undefined}
      className={`active:scale-[0.98] transition-transform ${className}`}
      {...rest}
    >
      {pending ? (
        <span className="inline-flex items-center gap-1.5">
          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
          <span>{pendingLabel ?? 'Working…'}</span>
        </span>
      ) : (
        children
      )}
    </button>
  );
}
