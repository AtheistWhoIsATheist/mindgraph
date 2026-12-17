import { NextRequest, NextResponse } from 'next/server';
import { compileSource, type CompileSourceOutcome } from '@/lib/pipeline/compile';
import { formatPipelineError } from '@/lib/pipeline/error-format';
import { getSourceById } from '@/lib/store/db';
import type { CompileStreamEvent } from '@/lib/ui/action-feedback-types';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    let body: {
      sourceIds?: string[];
      mode?: 'gemini' | 'deterministic';
      maxBatchSize?: number;
    };
    try {
      body = (await req.json()) as typeof body;
    } catch {
      return NextResponse.json(
        { error: 'Invalid compile request payload. Select one or more sources and try again.' },
        { status: 400 },
      );
    }

    const sourceIds = Array.isArray(body.sourceIds)
      ? body.sourceIds.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      : [];

    if (sourceIds.length === 0) {
      return NextResponse.json(
        { error: 'Select at least one registered source before compiling.' },
        { status: 400 },
      );
    }

    const batchCap = Math.max(1, Math.min(20, Number(body.maxBatchSize) || 10));
    const toProcess = sourceIds.slice(0, batchCap);
    const remaining = sourceIds.length - toProcess.length;
    const mode = body.mode === 'gemini' ? 'gemini' : 'deterministic';
    const batchCapNote =
      remaining > 0
        ? `Stopped at batch limit (${batchCap}). ${remaining} source(s) remain uncompiled.`
        : null;

    const wantsNdjson = (req.headers.get('accept') ?? '').includes('application/x-ndjson');

    // Backward-compatible JSON response for callers not requesting NDJSON streaming
    if (!wantsNdjson) {
      const outcomes: CompileSourceOutcome[] = [];
      for (const sourceId of toProcess) {
        if (req.signal.aborted) break;
        const outcome = await compileSource({ sourceId, mode, signal: req.signal });
        outcomes.push(outcome);
      }

      return NextResponse.json({
        ok: outcomes.every((o) => o.ok),
        processed: outcomes.length,
        remaining,
        batchCapNote,
        outcomes,
      });
    }

    // Real-time NDJSON streaming response with genuine milestone telemetry & 4s heartbeats
    const itemsMeta = toProcess.map((id) => {
      const src = getSourceById(id);
      return { id, label: src?.title ?? id };
    });

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let closed = false;
        let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
        let activeId = itemsMeta[0]?.id ?? '';
        let activeLabel = itemsMeta[0]?.label ?? '';
        let activeStage = 'Starting pipeline';
        let activeStartMs = Date.now();

        const emit = (event: CompileStreamEvent) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
          } catch {
            closed = true;
          }
        };

        const cleanup = () => {
          if (heartbeatTimer) {
            clearInterval(heartbeatTimer);
            heartbeatTimer = null;
          }
        };

        req.signal.addEventListener('abort', () => {
          cleanup();
        });

        try {
          emit({
            type: 'start',
            total: itemsMeta.length,
            mode,
            batchCapNote,
            items: itemsMeta,
            timestamp: Date.now(),
          });

          heartbeatTimer = setInterval(() => {
            if (closed || req.signal.aborted) return;
            emit({
              type: 'heartbeat',
              sourceId: activeId,
              label: activeLabel,
              stage: activeStage,
              elapsedMs: Date.now() - activeStartMs,
              timestamp: Date.now(),
            });
          }, 4000);

          const outcomes: CompileSourceOutcome[] = [];
          let cancelled = false;

          for (let i = 0; i < itemsMeta.length; i++) {
            if (req.signal.aborted) {
              cancelled = true;
              break;
            }

            const item = itemsMeta[i];
            activeId = item.id;
            activeLabel = item.label;
            activeStage = 'Reading source from vault';
            activeStartMs = Date.now();

            // Yield to event loop so each chunk flushes cleanly over HTTP streaming
            await new Promise((resolve) => setTimeout(resolve, 15));

            const outcome = await compileSource({
              sourceId: item.id,
              mode,
              signal: req.signal,
              onProgress: (upd) => {
                activeStage = upd.stage;
                emit({
                  type: 'item_stage',
                  index: i,
                  total: itemsMeta.length,
                  sourceId: item.id,
                  label: item.label,
                  stage: upd.stage,
                  percent: upd.percent,
                  quotesVerified: upd.quotesVerified,
                  quotesWithheld: upd.quotesWithheld,
                  timestamp: Date.now(),
                });
              },
            });

            if (outcome.cancelled) {
              cancelled = true;
              break;
            }

            outcomes.push(outcome);

            if (outcome.ok) {
              emit({
                type: 'item_done',
                index: i,
                total: itemsMeta.length,
                sourceId: item.id,
                label: item.label,
                quotesVerified: outcome.quotesVerified,
                quotesWithheld: outcome.quotesWithheld,
                edgesCommitted: outcome.commit?.edgesWritten ?? 0,
                elapsedMs: outcome.elapsedMs,
                timestamp: Date.now(),
              });
            } else {
              emit({
                type: 'item_error',
                index: i,
                total: itemsMeta.length,
                sourceId: item.id,
                label: item.label,
                error: outcome.error ?? 'Compilation failed.',
                guidance: outcome.guidance,
                technicalDetail: outcome.technicalDetail,
                retryable: outcome.retryable ?? true,
                elapsedMs: outcome.elapsedMs,
                timestamp: Date.now(),
              });
            }
          }

          const quotesVerifiedTotal = outcomes.reduce((acc, o) => acc + o.quotesVerified, 0);
          const quotesWithheldTotal = outcomes.reduce((acc, o) => acc + o.quotesWithheld, 0);
          const failedCount = outcomes.filter((o) => !o.ok).length;

          emit({
            type: 'complete',
            ok: !cancelled && failedCount === 0,
            cancelled,
            processed: outcomes.length,
            remaining: remaining + Math.max(0, itemsMeta.length - outcomes.length),
            batchCapNote,
            quotesVerifiedTotal,
            quotesWithheldTotal,
            failedCount,
            outcomes: outcomes.map((o) => ({
              ok: o.ok,
              sourceId: o.sourceId,
              error: o.error,
              guidance: o.guidance,
              technicalDetail: o.technicalDetail,
              retryable: o.retryable,
              quotesVerified: o.quotesVerified,
              quotesWithheld: o.quotesWithheld,
            })),
            timestamp: Date.now(),
          });
        } catch (err) {
          const formatted = formatPipelineError(err, { contextLabel: activeLabel || 'Compile pipeline' });
          emit({
            type: 'item_error',
            index: 0,
            total: itemsMeta.length,
            sourceId: activeId || 'pipeline',
            label: activeLabel || 'Compile pipeline',
            error: formatted.headline,
            guidance: formatted.guidance,
            technicalDetail: formatted.technicalDetail,
            retryable: formatted.retryable,
            elapsedMs: Date.now() - activeStartMs,
            timestamp: Date.now(),
          });
        } finally {
          cleanup();
          if (!closed) {
            closed = true;
            try {
              controller.close();
            } catch {
              // Stream already closed
            }
          }
        }
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (err) {
    const formatted = formatPipelineError(err);
    return NextResponse.json(
      { error: formatted.headline, guidance: formatted.guidance },
      { status: 500 },
    );
  }
}
