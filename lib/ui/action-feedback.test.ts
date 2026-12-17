import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canTransitionJobState,
  computeAggregatePercent,
  computeRollingEtaSeconds,
  consumeNdjsonStream,
  formatDurationCompact,
  formatJobProgressBadge,
  getRetryableFailedItemIds,
  isJobOwnedBySurface,
  isJobStalled,
  MAX_VISIBLE_TOASTS,
  shouldShowJobInGlobalRail,
  STALL_WATCHDOG_MS,
  transitionJobState,
  upsertToastQueue,
} from './progress-math';
import {
  formatPipelineError,
  isTransientUpstreamError,
  runSegmentWithRetry,
} from '../pipeline/error-format';
import type { JobItemTelemetry, ToastRecord } from './action-feedback-types';

function makeStreamFromChunks(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(encoder.encode(chunks[index]));
        index += 1;
      } else {
        controller.close();
      }
    },
  });
}

test('job lifecycle state machine validates allowed and rejected transitions', () => {
  assert.equal(canTransitionJobState('IDLE', 'RUNNING'), true);
  assert.equal(canTransitionJobState('IDLE', 'COMPLETED'), false);
  assert.equal(canTransitionJobState('RUNNING', 'CANCELLING'), true);
  assert.equal(canTransitionJobState('CANCELLING', 'CANCELLED'), true);
  assert.equal(canTransitionJobState('RUNNING', 'PARTIAL_FAILURE'), true);
  assert.equal(canTransitionJobState('COMPLETED', 'CANCELLING'), false);

  assert.equal(transitionJobState('IDLE', 'RUNNING'), 'RUNNING');
  assert.equal(transitionJobState('IDLE', 'COMPLETED'), 'IDLE');
  assert.equal(transitionJobState('RUNNING', 'CANCELLING'), 'CANCELLING');
  assert.equal(transitionJobState('CANCELLING', 'CANCELLED'), 'CANCELLED');
});

test('computeAggregatePercent is monotonic, caps at 99% while active, and reaches 100% strictly on COMPLETED', () => {
  const items: JobItemTelemetry[] = [
    { id: 's1', label: 'Source 1', status: 'running', percent: 50, stage: 'Extracting' },
    { id: 's2', label: 'Source 2', status: 'queued', percent: 0, stage: 'Queued' },
  ];

  const p1 = computeAggregatePercent(items, 'RUNNING', 0);
  assert.equal(p1, 25);

  // Never regresses even if a reported percent temporarily dips
  const dipItems: JobItemTelemetry[] = [
    { id: 's1', label: 'Source 1', status: 'running', percent: 10, stage: 'Extracting' },
    { id: 's2', label: 'Source 2', status: 'queued', percent: 0, stage: 'Queued' },
  ];
  const p2 = computeAggregatePercent(dipItems, 'RUNNING', p1);
  assert.equal(p2, 25);

  // Caps at 99% while RUNNING even if all items report 100%
  const almostDone: JobItemTelemetry[] = [
    { id: 's1', label: 'Source 1', status: 'done', percent: 100, stage: 'Done' },
    { id: 's2', label: 'Source 2', status: 'done', percent: 100, stage: 'Done' },
  ];
  assert.equal(computeAggregatePercent(almostDone, 'RUNNING', 80), 99);

  // Reaches 100% strictly upon terminal COMPLETED
  assert.equal(computeAggregatePercent(almostDone, 'COMPLETED', 99), 100);
});

test('truthful failure progress math: FAILED, PARTIAL_FAILURE, and CANCELLED never jump to 100%', () => {
  // Single file fails on segment 5 at 68% -> must stay 68%, NEVER 100%
  const singleFailed: JobItemTelemetry[] = [
    { id: 's1', label: 'Large Corpus', status: 'failed', percent: 68, stage: 'Stopped with error' },
  ];
  assert.equal(computeAggregatePercent(singleFailed, 'FAILED', 68), 68);
  assert.equal(computeAggregatePercent(singleFailed, 'FAILED', 100), 99);

  // Partial failure: 1 done (100%) + 1 failed at 40% -> 70%, NEVER 100%
  const partialFailed: JobItemTelemetry[] = [
    { id: 's1', label: 'A', status: 'done', percent: 100, stage: 'Done' },
    { id: 's2', label: 'B', status: 'failed', percent: 40, stage: 'Stopped with error' },
  ];
  assert.equal(computeAggregatePercent(partialFailed, 'PARTIAL_FAILURE', 70), 70);

  // Cancelled midway -> stays at 35%
  const cancelled: JobItemTelemetry[] = [
    { id: 's1', label: 'A', status: 'cancelled', percent: 35, stage: 'Cancelled' },
  ];
  assert.equal(computeAggregatePercent(cancelled, 'CANCELLED', 35), 35);

  // Badges match truthful semantics
  assert.deepEqual(formatJobProgressBadge({ state: 'COMPLETED', percent: 100 }), {
    text: '100%',
    toneClass: 'text-[#34D399]',
  });
  assert.deepEqual(formatJobProgressBadge({ state: 'FAILED', percent: 68 }), {
    text: 'Stopped at 68%',
    toneClass: 'text-[#FB7185]',
  });
  assert.deepEqual(formatJobProgressBadge({ state: 'PARTIAL_FAILURE', percent: 70 }), {
    text: 'Partial · 70%',
    toneClass: 'text-[#F5B041]',
  });
  assert.deepEqual(formatJobProgressBadge({ state: 'CANCELLED', percent: 35 }), {
    text: 'Cancelled at 35%',
    toneClass: 'text-[#F5B041]',
  });
});

test('1-Process = 1-Notice context-aware suppression hides global rail on owning surface', () => {
  assert.equal(isJobOwnedBySurface({ kind: 'compile' }, 'compile'), true);
  assert.equal(isJobOwnedBySurface({ kind: 'compile' }, 'graph'), false);
  assert.equal(isJobOwnedBySurface({ kind: 'ingest' }, 'ingest'), true);
  assert.equal(isJobOwnedBySurface({ kind: 'ingest' }, 'compile'), false);

  // Suppressed on owning tab, visible on other tabs unless dismissed
  assert.equal(shouldShowJobInGlobalRail({ kind: 'compile', dismissed: false }, 'compile'), false);
  assert.equal(shouldShowJobInGlobalRail({ kind: 'compile', dismissed: false }, 'graph'), true);
  assert.equal(shouldShowJobInGlobalRail({ kind: 'compile', dismissed: true }, 'graph'), false);
  assert.equal(shouldShowJobInGlobalRail({ kind: 'ingest', dismissed: false }, 'ingest'), false);
  assert.equal(shouldShowJobInGlobalRail({ kind: 'ingest', dismissed: false }, 'search'), true);
});

test('computeRollingEtaSeconds and formatDurationCompact calculate clean ETAs', () => {
  assert.equal(computeRollingEtaSeconds(2_000, 4), null);
  assert.equal(computeRollingEtaSeconds(10_000, 100), null);
  assert.equal(computeRollingEtaSeconds(10_000, 25), 30);
  assert.equal(computeRollingEtaSeconds(12_000, 50), 12);

  assert.equal(formatDurationCompact(0), '0s');
  assert.equal(formatDurationCompact(45), '45s');
  assert.equal(formatDurationCompact(60), '1m');
  assert.equal(formatDurationCompact(95), '1m 35s');
  assert.equal(formatDurationCompact(3660), '1h 1m');
});

test('isJobStalled enforces 15s heartbeat watchdog strictly on active states', () => {
  const t0 = 100_000;
  assert.equal(
    isJobStalled({ state: 'RUNNING', lastHeartbeatAt: t0 }, t0 + STALL_WATCHDOG_MS - 1),
    false,
  );
  assert.equal(
    isJobStalled({ state: 'RUNNING', lastHeartbeatAt: t0 }, t0 + STALL_WATCHDOG_MS + 1),
    true,
  );
  assert.equal(
    isJobStalled({ state: 'COMPLETED', lastHeartbeatAt: t0 }, t0 + STALL_WATCHDOG_MS + 10_000),
    false,
  );
  assert.equal(
    isJobStalled({ state: 'CANCELLED', lastHeartbeatAt: t0 }, t0 + STALL_WATCHDOG_MS + 10_000),
    false,
  );
});

test('getRetryableFailedItemIds extracts only failed items', () => {
  const failed = getRetryableFailedItemIds({
    items: [
      { id: 'a', label: 'A', status: 'done', percent: 100, stage: 'Done' },
      { id: 'b', label: 'B', status: 'failed', percent: 45, stage: 'Failed', error: 'Boom' },
      { id: 'c', label: 'C', status: 'skipped', percent: 100, stage: 'Duplicate' },
      { id: 'd', label: 'D', status: 'failed', percent: 10, stage: 'Failed', error: 'Timeout' },
    ],
  });
  assert.deepEqual(failed, ['b', 'd']);
});

test('upsertToastQueue enforces single-slot cap (MAX_VISIBLE_TOASTS === 1) and deduplicates repeats', () => {
  assert.equal(MAX_VISIBLE_TOASTS, 1);

  let seq = 0;
  const nextId = () => `notice-${++seq}`;
  let queue: ToastRecord[] = [];

  queue = upsertToastQueue(
    queue,
    { severity: 'info', title: 'Re-centered camera', dedupeKey: 'cam' },
    100,
    nextId,
  );
  assert.equal(queue.length, 1);
  assert.equal(queue[0].count, 1);

  // Exact repeat increments count in place without adding a second slot
  queue = upsertToastQueue(
    queue,
    { severity: 'info', title: 'Re-centered camera', dedupeKey: 'cam' },
    150,
    nextId,
  );
  assert.equal(queue.length, 1);
  assert.equal(queue[0].count, 2);

  // New action replaces the single slot cleanly (zero stacking)
  queue = upsertToastQueue(
    queue,
    { severity: 'success', title: 'Graph refreshed', dedupeKey: 'refresh' },
    200,
    nextId,
  );
  assert.equal(queue.length, 1);
  assert.equal(queue[0].title, 'Graph refreshed');
  assert.equal(queue[0].count, 1);
});

test('formatPipelineError translates raw Google 503 UNAVAILABLE JSON into plain English with zero braces', () => {
  const rawSdkError = new Error(
    '{"error":{"code":503,"message":"This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.","status":"UNAVAILABLE"}}',
  );
  const formatted = formatPipelineError(rawSdkError, {
    segmentIndex: 5,
    totalSegments: 8,
    attemptsUsed: 4,
    cachedPriorSegments: 4,
  });

  assert.equal(formatted.retryable, true);
  assert.equal(formatted.code, 503);
  assert.equal(formatted.headline.includes('{'), false);
  assert.equal(formatted.headline.includes('}'), false);
  assert.equal(formatted.guidance.includes('{'), false);
  assert.equal(formatted.guidance.includes('}'), false);
  assert.match(formatted.headline, /temporarily overloaded on segment 5 of 8/i);
  assert.match(formatted.guidance, /4\/4/);
  assert.match(formatted.guidance, /cached locally/i);
  assert.match(formatted.guidance, /Deterministic \(0 spend\)/i);
  assert.match(formatted.technicalDetail, /"status":"UNAVAILABLE"/);
});

test('runSegmentWithRetry recovers from transient 503 errors, aborts mid-backoff, and fails fast on 401', async () => {
  assert.equal(isTransientUpstreamError(new Error('503 UNAVAILABLE')).retryable, true);
  assert.equal(isTransientUpstreamError(new Error('401 UNAUTHENTICATED')).retryable, false);

  // Transient 503 on attempts 1 & 2, succeeds on attempt 3
  let calls = 0;
  const retryLog: number[] = [];
  const res = await runSegmentWithRetry(
    5,
    8,
    async (attempt) => {
      calls = attempt;
      if (attempt < 3) {
        throw new Error('{"error":{"code":503,"status":"UNAVAILABLE","message":"high demand"}}');
      }
      return 'extracted-ok';
    },
    {
      maxAttempts: 4,
      baseDelayMs: 5,
      maxDelayMs: 25,
      jitterRatio: 0,
      onRetry: (info) => retryLog.push(info.nextAttempt),
    },
  );
  assert.equal(res.value, 'extracted-ok');
  assert.equal(res.attemptsUsed, 3);
  assert.equal(calls, 3);
  assert.deepEqual(retryLog, [2, 3]);

  // Permanent 401 fails immediately without retrying
  let authCalls = 0;
  await assert.rejects(
    runSegmentWithRetry(
      1,
      1,
      async () => {
        authCalls += 1;
        throw new Error('401 PERMISSION_DENIED: invalid GEMINI_API_KEY');
      },
      { maxAttempts: 4, baseDelayMs: 5 },
    ),
    /PERMISSION_DENIED/,
  );
  assert.equal(authCalls, 1);

  // AbortSignal cancels mid-backoff immediately
  const controller = new AbortController();
  const abortPromise = runSegmentWithRetry(
    2,
    5,
    async () => {
      throw new Error('503 UNAVAILABLE');
    },
    {
      maxAttempts: 4,
      baseDelayMs: 5_000,
      signal: controller.signal,
      onRetry: () => {
        controller.abort();
      },
    },
  );
  await assert.rejects(abortPromise, (err: Error) => err.name === 'AbortError');
});

test('consumeNdjsonStream handles arbitrary chunk splits, UTF-8 multibyte chars, blank/malformed lines, and AbortSignal', async () => {
  const frames: Array<{ type: string; label?: string }> = [];
  const stream = makeStreamFromChunks([
    '{"type":"start","label":"Nihil',
    'theos Ω"}\n\nnot-valid-json\n{"type":"item_',
    'done","label":"Cioran"}\n{"type":"complete"}',
  ]);

  const result = await consumeNdjsonStream<{ type: string; label?: string }>(stream, (frame) => {
    frames.push(frame);
  });

  assert.equal(result.aborted, false);
  assert.equal(result.framesRead, 3);
  assert.equal(result.malformedLines, 1);
  assert.deepEqual(frames, [
    { type: 'start', label: 'Nihiltheos Ω' },
    { type: 'item_done', label: 'Cioran' },
    { type: 'complete' },
  ]);

  // Verify AbortSignal cleanly halts consumption mid-stream
  const controller = new AbortController();
  const abortedFrames: Array<{ n: number }> = [];
  const slowStream = makeStreamFromChunks([
    '{"n":1}\n',
    '{"n":2}\n',
    '{"n":3}\n',
  ]);
  const abortResult = await consumeNdjsonStream<{ n: number }>(
    slowStream,
    (frame) => {
      abortedFrames.push(frame);
      if (frame.n === 1) controller.abort();
    },
    controller.signal,
  );

  assert.equal(abortResult.aborted, true);
  assert.equal(abortedFrames.length, 1);
});
