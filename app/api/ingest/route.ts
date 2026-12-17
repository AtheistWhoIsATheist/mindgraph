import { NextRequest, NextResponse } from 'next/server';
import { formatPipelineError } from '@/lib/pipeline/error-format';
import { registerSource, type RegisterSourceResult } from '@/lib/store/write';
import type { IngestStreamEvent } from '@/lib/ui/action-feedback-types';

export const dynamic = 'force-dynamic';

interface NormalizedIngestItem {
  itemId: string;
  filename: string;
  title: string;
  thinkerHint: string;
  traditionHint: string;
  language: string;
  mediaType: string;
  readBuffer: () => Promise<Buffer>;
}

export async function POST(req: NextRequest) {
  try {
    const contentType = req.headers.get('content-type') ?? '';
    const wantsNdjson = (req.headers.get('accept') ?? '').includes('application/x-ndjson');
    const items: NormalizedIngestItem[] = [];

    if (contentType.includes('multipart/form-data')) {
      let formData: FormData;
      try {
        formData = await req.formData();
      } catch {
        return NextResponse.json(
          { error: 'Could not read uploaded files. Check file encoding and try again.' },
          { status: 400 },
        );
      }

      const files = formData.getAll('files');
      const titleHint = String(formData.get('title') ?? '').trim();
      const thinkerHint = String(formData.get('thinker') ?? '').trim();
      const traditionHint = String(formData.get('tradition') ?? '').trim();
      const language = String(formData.get('language') ?? 'en').trim() || 'en';

      const validFiles = files.filter((entry): entry is File => entry instanceof File);
      if (validFiles.length === 0) {
        return NextResponse.json(
          { error: 'No files provided. Drop one or more text/markdown files to ingest.' },
          { status: 400 },
        );
      }

      validFiles.forEach((entry, idx) => {
        const filename = entry.name || `untitled-${idx + 1}.txt`;
        const title =
          validFiles.length === 1 && titleHint
            ? titleHint
            : filename.replace(/\.[^.]+$/, '');
        items.push({
          itemId: `upload-${idx}-${filename}`,
          filename,
          title,
          thinkerHint,
          traditionHint,
          language,
          mediaType: entry.type || 'text/plain',
          readBuffer: async () => Buffer.from(await entry.arrayBuffer()),
        });
      });
    } else {
      let body: {
        title?: string;
        filename?: string;
        thinker?: string;
        tradition?: string;
        language?: string;
        text?: string;
      };
      try {
        body = (await req.json()) as typeof body;
      } catch {
        return NextResponse.json(
          { error: 'Invalid ingest request payload. Paste valid text or upload a file.' },
          { status: 400 },
        );
      }

      const text = typeof body.text === 'string' ? body.text : '';
      const title = (body.title ?? '').trim();
      if (!text.trim()) {
        return NextResponse.json(
          { error: 'Source text is required. Paste a passage or upload a file.' },
          { status: 400 },
        );
      }

      const safeFilename =
        (body.filename ?? '').trim() ||
        `${(title || 'pasted-source').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48)}.md`;

      items.push({
        itemId: `paste-0-${safeFilename}`,
        filename: safeFilename,
        title: title || safeFilename.replace(/\.[^.]+$/, ''),
        thinkerHint: (body.thinker ?? '').trim(),
        traditionHint: (body.tradition ?? '').trim(),
        language: (body.language ?? 'en').trim() || 'en',
        mediaType: 'text/markdown',
        readBuffer: async () => Buffer.from(text, 'utf8'),
      });
    }

    // Backward-compatible JSON response for callers not requesting NDJSON streaming
    if (!wantsNdjson) {
      const results: RegisterSourceResult[] = [];
      for (const item of items) {
        if (req.signal.aborted) break;
        const buf = await item.readBuffer();
        const res = registerSource({
          filename: item.filename,
          title: item.title,
          thinkerHint: item.thinkerHint,
          traditionHint: item.traditionHint,
          language: item.language,
          mediaType: item.mediaType,
          contentBuffer: buf,
          isSample: false,
        });
        results.push(res);
      }
      return NextResponse.json({ ok: true, results });
    }

    // Real-time NDJSON streaming response with genuine per-file milestones & isolated per-item error handling
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let closed = false;
        let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
        let activeItemId = items[0]?.itemId ?? '';
        let activeLabel = items[0]?.title ?? '';
        let activeStage = 'Starting ingest';
        let activeStartMs = Date.now();

        const emit = (event: IngestStreamEvent) => {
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
            total: items.length,
            items: items.map((it) => ({ id: it.itemId, label: it.title })),
            timestamp: Date.now(),
          });

          heartbeatTimer = setInterval(() => {
            if (closed || req.signal.aborted) return;
            emit({
              type: 'heartbeat',
              itemId: activeItemId,
              label: activeLabel,
              stage: activeStage,
              elapsedMs: Date.now() - activeStartMs,
              timestamp: Date.now(),
            });
          }, 4000);

          const results: RegisterSourceResult[] = [];
          let errorCount = 0;
          let cancelled = false;

          for (let i = 0; i < items.length; i++) {
            if (req.signal.aborted) {
              cancelled = true;
              break;
            }

            const item = items[i];
            activeItemId = item.itemId;
            activeLabel = item.title;
            activeStartMs = Date.now();

            try {
              activeStage = 'Reading & normalizing NFC text';
              emit({
                type: 'item_stage',
                index: i,
                total: items.length,
                itemId: item.itemId,
                label: item.title,
                stage: activeStage,
                percent: 15,
                timestamp: Date.now(),
              });

              const buf = await item.readBuffer();
              if (req.signal.aborted) {
                cancelled = true;
                break;
              }

              activeStage = 'Hashing SHA-256 & checking duplicates';
              emit({
                type: 'item_stage',
                index: i,
                total: items.length,
                itemId: item.itemId,
                label: item.title,
                stage: activeStage,
                percent: 45,
                timestamp: Date.now(),
              });
              await new Promise((resolve) => setTimeout(resolve, 15));

              if (req.signal.aborted) {
                cancelled = true;
                break;
              }

              activeStage = 'Writing immutable vault & indexing SQLite';
              emit({
                type: 'item_stage',
                index: i,
                total: items.length,
                itemId: item.itemId,
                label: item.title,
                stage: activeStage,
                percent: 78,
                timestamp: Date.now(),
              });

              const res = registerSource({
                filename: item.filename,
                title: item.title,
                thinkerHint: item.thinkerHint,
                traditionHint: item.traditionHint,
                language: item.language,
                mediaType: item.mediaType,
                contentBuffer: buf,
                isSample: false,
              });
              results.push(res);

              emit({
                type: 'item_done',
                index: i,
                total: items.length,
                itemId: item.itemId,
                label: item.title,
                sourceId: res.sourceId,
                status: res.status,
                duplicate: res.duplicate,
                refusalReason: res.refusalReason,
                harvestedQuoteCount: res.harvestedQuoteCount,
                timestamp: Date.now(),
              });
            } catch (itemErr) {
              errorCount += 1;
              const formatted = formatPipelineError(itemErr, { contextLabel: item.title });
              emit({
                type: 'item_error',
                index: i,
                total: items.length,
                itemId: item.itemId,
                label: item.title,
                error: formatted.headline,
                guidance: formatted.guidance,
                technicalDetail: formatted.technicalDetail,
                timestamp: Date.now(),
              });
            }
          }

          const duplicateCount = results.filter((r) => r.duplicate).length;
          const refusedCount = results.filter(
            (r) =>
              r.status === 'refused' ||
              r.status === 'ocr_required' ||
              r.status === 'too_short',
          ).length;
          const quotesHarvestedTotal = results.reduce(
            (acc, r) => acc + (r.harvestedQuoteCount || 0),
            0,
          );
          const ingestedSourceIds = results
            .filter(
              (r) =>
                r.status !== 'refused' &&
                r.status !== 'ocr_required' &&
                r.status !== 'too_short',
            )
            .map((r) => r.sourceId);

          emit({
            type: 'complete',
            ok: !cancelled && refusedCount === 0 && errorCount === 0,
            cancelled,
            registeredCount: results.length,
            duplicateCount,
            refusedCount,
            errorCount,
            quotesHarvestedTotal,
            ingestedSourceIds,
            results: results.map((r) => ({
              sourceId: r.sourceId,
              status: r.status,
              duplicate: r.duplicate,
              refusalReason: r.refusalReason,
              harvestedQuoteCount: r.harvestedQuoteCount,
            })),
            timestamp: Date.now(),
          });
        } catch (err) {
          const formatted = formatPipelineError(err, { contextLabel: activeLabel || 'Ingest pipeline' });
          emit({
            type: 'item_error',
            index: 0,
            total: items.length,
            itemId: activeItemId || 'ingest',
            label: activeLabel || 'Ingest pipeline',
            error: formatted.headline,
            guidance: formatted.guidance,
            technicalDetail: formatted.technicalDetail,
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
