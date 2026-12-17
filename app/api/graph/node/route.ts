import { NextResponse } from 'next/server';
import { createWorkstationNode } from '@/lib/store/write';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const nodeType = typeof body.nodeType === 'string' ? body.nodeType.trim() : undefined;
    const gloss = typeof body.gloss === 'string' ? body.gloss : undefined;
    const content = typeof body.content === 'string' ? body.content : undefined;
    const eraYear =
      typeof body.eraYear === 'number' && Number.isFinite(body.eraYear) ? body.eraYear : null;

    if (!title) {
      return NextResponse.json({ error: 'Node title is required.' }, { status: 400 });
    }

    const result = createWorkstationNode({
      title,
      nodeType,
      gloss,
      content,
      eraYear,
    });

    return NextResponse.json({ ok: true, ...result }, { status: result.created ? 201 : 200 });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to create node.';
    const status = message.includes('required') ? 400 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
