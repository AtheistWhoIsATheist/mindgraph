import { NextRequest, NextResponse } from 'next/server';
import { getDb, getSourceById, listCompiledPages, listNodes } from '@/lib/store/db';
import { readVaultText } from '@/lib/store/vault';
import { removeSourceTwoStep } from '@/lib/store/write';

export const dynamic = 'force-dynamic';

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const sourceId = decodeURIComponent(id);
    const source = getSourceById(sourceId);
    if (!source) {
      return NextResponse.json({ error: `Source ${sourceId} not found.` }, { status: 404 });
    }

    let rawText = '';
    if (source.path && !source.path.startsWith('refused/') && source.status !== 'ocr_required') {
      try {
        rawText = readVaultText(source.path);
      } catch {
        rawText = '';
      }
    }

    const db = getDb();
    const segments = db
      .prepare(`SELECT * FROM segments WHERE source_id = ? ORDER BY seg_index ASC`)
      .all(sourceId)
      .map((r) => ({
        id: String(r.id),
        index: Number(r.seg_index),
        start: Number(r.start_offset),
        end: Number(r.end_offset),
        heading_path: String(r.heading_path),
      }));

    const quotes = listNodes(false)
      .filter((n) => n.type === 'quote' && String(n.data?.source_id ?? '') === sourceId)
      .map((n) => ({
        id: n.id,
        start: Number(n.data?.start ?? 0),
        end: Number(n.data?.end ?? 0),
        text: String(n.data?.text ?? n.label),
        verified: Boolean(n.data?.verified),
      }))
      .sort((a, b) => a.start - b.start);

    const pages = listCompiledPages().filter((p) => p.source_id === sourceId);

    return NextResponse.json({
      source,
      rawText,
      segments,
      quotes,
      pages,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to load source.' },
      { status: 500 },
    );
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const sourceId = decodeURIComponent(id);
    const body = (await req.json()) as { confirmationPhrase?: string };
    const result = removeSourceTwoStep(sourceId, String(body.confirmationPhrase ?? ''));
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Source removal failed.' },
      { status: 400 },
    );
  }
}
