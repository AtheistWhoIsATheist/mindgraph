import { NextResponse } from 'next/server';
import { forgeSynthesisNode } from '@/lib/store/write';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const parentIds = Array.isArray(body.parentIds)
      ? body.parentIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      : [];
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const summary = typeof body.summary === 'string' ? body.summary.trim() : '';
    const content = typeof body.content === 'string' ? body.content : undefined;
    const eraYear =
      typeof body.eraYear === 'number' && Number.isFinite(body.eraYear)
        ? body.eraYear
        : body.eraYear === null || body.eraYear === undefined || body.eraYear === ''
          ? null
          : Number.isFinite(Number(body.eraYear))
            ? Number(body.eraYear)
            : null;

    if (parentIds.length < 2) {
      return NextResponse.json(
        { error: 'Select at least two parent nodes to forge a Constructive Synthesis.' },
        { status: 400 },
      );
    }
    if (!title) {
      return NextResponse.json({ error: 'Synthesis title is required.' }, { status: 400 });
    }
    if (!summary) {
      return NextResponse.json(
        { error: 'Synthesis thesis summary is required.' },
        { status: 400 },
      );
    }

    const result = forgeSynthesisNode({
      parentIds,
      title,
      summary,
      content,
      eraYear,
    });

    return NextResponse.json({ ok: true, ...result }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to forge synthesis node.';
    const status = message.includes('required') || message.includes('at least two') ? 400 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
