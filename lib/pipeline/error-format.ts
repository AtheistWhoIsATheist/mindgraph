export interface TransientErrorCheck {
  retryable: boolean;
  code?: number;
  status?: string;
  retryAfterMs?: number;
}

export interface FormattedPipelineError {
  headline: string;
  guidance: string;
  retryable: boolean;
  code?: number;
  technicalDetail: string;
}

function extractRawErrorText(err: unknown): string {
  if (err instanceof Error) return err.message || err.name || 'Unknown error';
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

function extractRetryAfterMs(err: unknown, text: string): number | undefined {
  if (err && typeof err === 'object') {
    const maybeHeaders = (err as { headers?: Record<string, unknown> }).headers;
    const rawHeader = maybeHeaders?.['retry-after'] ?? maybeHeaders?.['Retry-After'];
    if (typeof rawHeader === 'string' || typeof rawHeader === 'number') {
      const secs = Number(rawHeader);
      if (Number.isFinite(secs) && secs > 0) {
        return Math.min(20_000, Math.round(secs * 1000));
      }
    }
  }
  const match = text.match(/retry[- ]after[:=\s]+(\d+(?:\.\d+)?)\s*s?/i);
  if (match) {
    const secs = Number(match[1]);
    if (Number.isFinite(secs) && secs > 0) {
      return Math.min(20_000, Math.round(secs * 1000));
    }
  }
  return undefined;
}

/**
 * Classifies transient upstream Gemini / network faults that benefit from
 * bounded exponential backoff with jitter.
 */
export function isTransientUpstreamError(err: unknown): TransientErrorCheck {
  const text = extractRawErrorText(err);
  const statusCodeFromObj =
    err && typeof err === 'object' && 'status' in err && typeof (err as { status?: unknown }).status === 'number'
      ? (err as { status: number }).status
      : undefined;

  const codeMatch = text.match(/\b(429|500|502|503|504)\b/);
  const code = statusCodeFromObj ?? (codeMatch ? Number(codeMatch[1]) : undefined);

  const statusMatch = text.match(/\b(UNAVAILABLE|RESOURCE_EXHAUSTED|DEADLINE_EXCEEDED|INTERNAL)\b/i);
  const status = statusMatch ? statusMatch[1].toUpperCase() : undefined;

  const retryable =
    (code !== undefined && [429, 500, 502, 503, 504].includes(code)) ||
    status !== undefined ||
    /high demand|temporarily|overloaded|try again later|rate limit|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|socket hang up|network/i.test(
      text,
    );

  return {
    retryable,
    code,
    status,
    retryAfterMs: extractRetryAfterMs(err, text),
  };
}

/**
 * AbortSignal-aware sleep utility for retry backoff waits.
 * Immediately cancels timer and rejects with AbortError if cancelled mid-wait.
 */
export async function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  const safeMs = Math.max(0, Math.round(ms));
  if (safeMs === 0) return;

  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, safeMs);

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface RunSegmentWithRetryOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  jitterRatio?: number;
  signal?: AbortSignal;
  onRetry?: (info: {
    segmentIndex: number;
    totalSegments: number;
    nextAttempt: number;
    maxAttempts: number;
    delayMs: number;
    code?: number;
    status?: string;
  }) => void;
}

/**
 * Executes a single extraction segment with bounded exponential backoff + jitter
 * on transient upstream errors (429/500/502/503/504/UNAVAILABLE/network resets).
 */
export async function runSegmentWithRetry<T>(
  segmentIndex: number,
  totalSegments: number,
  fn: (attempt: number) => Promise<T>,
  options: RunSegmentWithRetryOptions = {},
): Promise<{ value: T; attemptsUsed: number }> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? 4);
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? 1500);
  const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? 15_000);
  const jitterRatio = options.jitterRatio ?? 0.2;

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (options.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    try {
      const value = await fn(attempt);
      return { value, attemptsUsed: attempt };
    } catch (err) {
      if (options.signal?.aborted || (err as Error)?.name === 'AbortError') {
        throw err;
      }

      lastError = err;
      const check = isTransientUpstreamError(err);
      if (!check.retryable || attempt >= maxAttempts) {
        break;
      }

      const expDelay = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt - 1));
      const jitterMultiplier = 1 - jitterRatio + Math.random() * jitterRatio * 2;
      const computedDelay = Math.round(expDelay * jitterMultiplier);
      const delayMs = check.retryAfterMs
        ? Math.min(maxDelayMs, Math.max(computedDelay, check.retryAfterMs))
        : computedDelay;

      options.onRetry?.({
        segmentIndex,
        totalSegments,
        nextAttempt: attempt + 1,
        maxAttempts,
        delayMs,
        code: check.code,
        status: check.status,
      });

      await sleepWithAbort(delayMs, options.signal);
    }
  }

  throw lastError;
}

/**
 * Parses raw Google SDK / JSON / HTTP / pipeline exceptions into concise plain English
 * with zero raw JSON braces in `headline` or `guidance`. Raw diagnostics are isolated
 * in `technicalDetail` for an optional collapsed disclosure.
 */
export function formatPipelineError(
  raw: unknown,
  opts?: {
    contextLabel?: string;
    segmentIndex?: number;
    totalSegments?: number;
    attemptsUsed?: number;
    cachedPriorSegments?: number;
  },
): FormattedPipelineError {
  const technicalDetail = extractRawErrorText(raw).trim();
  const segMatch = technicalDetail.match(/segment\s+(\d+)(?:\s*(?:of|\/)\s*(\d+))?/i);
  const segNum = opts?.segmentIndex ?? (segMatch ? Number(segMatch[1]) : undefined);
  const totalSegs = opts?.totalSegments ?? (segMatch?.[2] ? Number(segMatch[2]) : undefined);
  const segPhrase =
    segNum !== undefined
      ? totalSegs !== undefined
        ? ` on segment ${segNum} of ${totalSegs}`
        : ` on segment ${segNum}`
      : '';
  const prefix = opts?.contextLabel ? `${opts.contextLabel}: ` : '';
  const retryNote =
    opts?.attemptsUsed && opts.attemptsUsed > 1
      ? `Automatic retries (${opts.attemptsUsed}/${opts.attemptsUsed}) could not clear the spike.`
      : 'This is usually a brief upstream spike.';
  const cacheNote =
    opts?.cachedPriorSegments && opts.cachedPriorSegments > 0
      ? ` Earlier completed segments (${opts.cachedPriorSegments}) are cached locally so retrying resumes faster.`
      : '';

  if (/503|UNAVAILABLE|high demand|overloaded/i.test(technicalDetail)) {
    return {
      headline: `${prefix}Gemini model temporarily overloaded${segPhrase}`,
      guidance: `${retryNote} No partial data was saved.${cacheNote} Retry shortly or run Deterministic (0 spend) mode.`,
      retryable: true,
      code: 503,
      technicalDetail,
    };
  }

  if (/429|RESOURCE_EXHAUSTED|rate limit|quota/i.test(technicalDetail)) {
    return {
      headline: `${prefix}Gemini API rate limit reached${segPhrase}`,
      guidance: `Wait a few seconds and retry, compile fewer sources at once, or switch to Deterministic (0 spend) mode.${cacheNote}`,
      retryable: true,
      code: 429,
      technicalDetail,
    };
  }

  if (/GEMINI_API_KEY|API key|401|403|PERMISSION_DENIED|UNAUTHENTICATED/i.test(technicalDetail)) {
    return {
      headline: `${prefix}Gemini API key is missing or unauthorized`,
      guidance:
        'Configure GEMINI_API_KEY in Settings > Secrets, or run Deterministic (0 spend) mode to harvest verified quotations without model calls.',
      retryable: false,
      code: 401,
      technicalDetail,
    };
  }

  if (/500|502|504|DEADLINE_EXCEEDED|ETIMEDOUT|ECONNRESET|fetch failed|network/i.test(technicalDetail)) {
    return {
      headline: `${prefix}Temporary upstream connection interruption${segPhrase}`,
      guidance: `${retryNote} No partial data was saved.${cacheNote} Retry this source or run Deterministic (0 spend) mode.`,
      retryable: true,
      code: 504,
      technicalDetail,
    };
  }

  if (/too_short|under 120|at least 120/i.test(technicalDetail)) {
    return {
      headline: `${prefix}Source text is too short to index`,
      guidance: 'Provide at least 120 characters of philosophical text before ingesting.',
      retryable: false,
      technicalDetail,
    };
  }

  if (/ocr_required|scanned pdf|text layer/i.test(technicalDetail)) {
    return {
      headline: `${prefix}PDF has no extractable text layer`,
      guidance: 'Run OCR on this PDF first or upload plain-text / Markdown.',
      retryable: false,
      technicalDetail,
    };
  }

  if (/200 MB|per-file ceiling|MAX_FILE/i.test(technicalDetail)) {
    return {
      headline: `${prefix}File exceeds the 200 MB size limit`,
      guidance: 'Split the document into smaller chapters and ingest them separately.',
      retryable: false,
      technicalDetail,
    };
  }

  // Strip any raw JSON object fragments so primary UI never shows raw `{...}` dumps
  const cleanedSummary = technicalDetail
    .replace(/\{[\s\S]*\}/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/[:.\s]+$/, '')
    .trim();

  return {
    headline:
      cleanedSummary.length > 0 && cleanedSummary.length <= 120
        ? `${prefix}${cleanedSummary}`
        : `${prefix}Processing interrupted${segPhrase}`,
    guidance: `No partial data was stored.${cacheNote} Retry this item or expand technical details below.`,
    retryable: true,
    technicalDetail,
  };
}
