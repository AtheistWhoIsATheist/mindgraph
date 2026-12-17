import { NextResponse } from 'next/server';
import { syncWikiLinksToGraph, updateNodeNotes } from '@/lib/store/write';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const sourceNodeId = typeof body.sourceNodeId === 'string' ? body.sourceNodeId.trim() : '';
    const markdown = typeof body.markdown === 'string' ? body.markdown : null;
    const saveOnly = body.saveOnly === true;

    if (!sourceNodeId) {
      return NextResponse.json({ error: 'sourceNodeId is required.' }, { status: 400 });
    }
    if (markdown === null) {
      return NextResponse.json({ error: 'markdown string is required.' }, { status: 400 });
    }

    if (saveOnly) {
      const saved = updateNodeNotes({ nodeId: sourceNodeId, markdown });
      return NextResponse.json({ ok: true, mode: 'save_only', ...saved }, { status: 200 });
    }

    const result = syncWikiLinksToGraph({ sourceNodeId, markdown });
    return NextResponse.json({ ok: true, mode: 'sync_wikilinks', ...result }, { status: 200 });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to sync WikiLinks.';
    const status = message.includes('not found')
      ? 404
      : message.includes('required') || message.includes('must be')
        ? 400
        : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
