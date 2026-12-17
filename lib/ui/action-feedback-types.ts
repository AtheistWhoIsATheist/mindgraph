export type FeedbackSeverity = 'info' | 'active' | 'success' | 'warning' | 'error';

export type WorkspaceSurfaceId = 'graph' | 'ingest' | 'compile' | 'search' | 'audit' | 'docs';

export type JobLifecycleState =
  | 'IDLE'
  | 'QUEUED'
  | 'RUNNING'
  | 'CANCELLING'
  | 'CANCELLED'
  | 'COMPLETED'
  | 'PARTIAL_FAILURE'
  | 'FAILED';

export type JobItemStatus = 'queued' | 'running' | 'done' | 'skipped' | 'failed' | 'cancelled';

export interface JobItemTelemetry {
  id: string;
  label: string;
  status: JobItemStatus;
  percent: number;
  stage: string;
  quotesVerified?: number;
  quotesWithheld?: number;
  edgesCommitted?: number;
  duplicate?: boolean;
  detail?: string;
  error?: string;
  technicalDetail?: string;
  retryable?: boolean;
  elapsedMs?: number;
}

export interface JobCompletionAction {
  label: string;
  kind: 'open_graph' | 'refresh_graph' | 'open_compile' | 'retry_failed';
}

export interface TrackedJob {
  id: string;
  kind: 'compile' | 'ingest' | 'audit' | 'export';
  title: string;
  modeUsed?: 'gemini' | 'deterministic';
  state: JobLifecycleState;
  startedAt: number;
  updatedAt: number;
  lastHeartbeatAt: number;
  finishedAt: number | null;
  percent: number;
  stage: string;
  activeItemId: string | null;
  activeItemLabel: string | null;
  items: JobItemTelemetry[];
  completedCount: number;
  skippedCount: number;
  failedCount: number;
  totalCount: number;
  quotesVerifiedTotal: number;
  quotesWithheldTotal: number;
  edgesCommittedTotal: number;
  summary: string | null;
  guidance: string | null;
  error: string | null;
  technicalDetail: string | null;
  cancellable: boolean;
  retryable: boolean;
  dismissed: boolean;
  completionAction?: JobCompletionAction | null;
}

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastRecord {
  id: string;
  dedupeKey?: string;
  severity: FeedbackSeverity;
  title: string;
  detail?: string;
  createdAt: number;
  updatedAt: number;
  durationMs: number | null; // null = stays until next action / retry / dismiss
  count: number;
  action?: ToastAction;
}

export interface NotifyOptions {
  severity?: FeedbackSeverity;
  title: string;
  detail?: string;
  dedupeKey?: string;
  durationMs?: number | null;
  action?: ToastAction;
}

export type CompileStreamEvent =
  | {
      type: 'start';
      total: number;
      mode: 'gemini' | 'deterministic';
      batchCapNote?: string | null;
      items: Array<{ id: string; label: string }>;
      timestamp: number;
    }
  | {
      type: 'item_stage';
      index: number;
      total: number;
      sourceId: string;
      label: string;
      stage: string;
      percent: number;
      quotesVerified?: number;
      quotesWithheld?: number;
      timestamp: number;
    }
  | {
      type: 'heartbeat';
      sourceId: string;
      label: string;
      stage: string;
      elapsedMs: number;
      timestamp: number;
    }
  | {
      type: 'item_done';
      index: number;
      total: number;
      sourceId: string;
      label: string;
      quotesVerified: number;
      quotesWithheld: number;
      edgesCommitted: number;
      elapsedMs: number;
      timestamp: number;
    }
  | {
      type: 'item_error';
      index: number;
      total: number;
      sourceId: string;
      label: string;
      error: string;
      guidance?: string;
      technicalDetail?: string;
      retryable?: boolean;
      elapsedMs: number;
      timestamp: number;
    }
  | {
      type: 'complete';
      ok: boolean;
      cancelled?: boolean;
      processed: number;
      remaining: number;
      batchCapNote?: string | null;
      quotesVerifiedTotal: number;
      quotesWithheldTotal: number;
      failedCount: number;
      outcomes: Array<{
        ok: boolean;
        sourceId: string;
        error?: string;
        guidance?: string;
        technicalDetail?: string;
        retryable?: boolean;
        quotesVerified: number;
        quotesWithheld: number;
      }>;
      timestamp: number;
    };

export type IngestStreamEvent =
  | {
      type: 'start';
      total: number;
      items: Array<{ id: string; label: string }>;
      timestamp: number;
    }
  | {
      type: 'item_stage';
      index: number;
      total: number;
      itemId: string;
      label: string;
      stage: string;
      percent: number;
      timestamp: number;
    }
  | {
      type: 'heartbeat';
      itemId: string;
      label: string;
      stage: string;
      elapsedMs: number;
      timestamp: number;
    }
  | {
      type: 'item_done';
      index: number;
      total: number;
      itemId: string;
      label: string;
      sourceId: string;
      status: string;
      duplicate: boolean;
      refusalReason: string | null;
      harvestedQuoteCount: number;
      timestamp: number;
    }
  | {
      type: 'item_error';
      index: number;
      total: number;
      itemId: string;
      label: string;
      error: string;
      guidance?: string;
      technicalDetail?: string;
      timestamp: number;
    }
  | {
      type: 'complete';
      ok: boolean;
      cancelled?: boolean;
      registeredCount: number;
      duplicateCount: number;
      refusedCount: number;
      errorCount?: number;
      quotesHarvestedTotal: number;
      ingestedSourceIds: string[];
      results: Array<{
        sourceId: string;
        status: string;
        duplicate: boolean;
        refusalReason: string | null;
        harvestedQuoteCount: number;
      }>;
      timestamp: number;
    };
