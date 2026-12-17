import { NextRequest, NextResponse } from 'next/server';
import { answerQuestion, locateSpans, traverseNode } from '@/lib/retrieval';
import { ensureInitialized } from '@/lib/store/write';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    ensureInitialized();
    const body = (await req.json()) as {
      mode: 'locate' | 'traverse' | 'answer';
      query?: string;
      nodeId?: string;
      depth?: 1 | 2 | 3;
      gate?: 'auto' | 'fast' | 'deep';
      historicalNeutral?: boolean;
    };

    if (body.mode === 'locate') {
      const result = locateSpans(String(body.query ?? ''), 25);
      return NextResponse.json({ ok: true, mode: 'locate', result });
    }

    if (body.mode === 'traverse') {
      const nodeId = String(body.nodeId ?? '').trim();
      if (!nodeId) {
        return NextResponse.json({ error: 'Select a node to traverse.' }, { status: 400 });
      }
      const rawDepth = Number(body.depth) || 2;
      const depth: 1 | 2 | 3 = rawDepth === 1 ? 1 : rawDepth === 3 ? 3 : 2;
      const result = traverseNode(nodeId, depth);
      return NextResponse.json({ ok: true, mode: 'traverse', result });
    }

    if (body.mode === 'answer') {
      const query = String(body.query ?? '').trim();
      if (!query) {
        return NextResponse.json({ error: 'Enter a question to answer.' }, { status: 400 });
      }
      const gate = body.gate === 'fast' || body.gate === 'deep' ? body.gate : 'auto';
      const result = await answerQuestion(query, {
        gate,
        historicalNeutral: Boolean(body.historicalNeutral),
      });
      return NextResponse.json({ ok: true, mode: 'answer', result });
    }

    return NextResponse.json({ error: 'Invalid search mode.' }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Search failed.' },
      { status: 500 },
    );
  }
}
