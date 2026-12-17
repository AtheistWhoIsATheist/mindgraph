import { NextRequest, NextResponse } from 'next/server';
import { findShortestPath } from '@/lib/analytics/graph';
import type { EdgeStatus, EdgeType } from '@/lib/schema';
import { listEdges, listNodes } from '@/lib/store/db';
import { annotateEdge, contestEdge, retireEntity, supersedeEdge } from '@/lib/store/write';

export const dynamic = 'force-dynamic';

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const edgeId = decodeURIComponent(id);
    const body = (await req.json()) as {
      action: 'contest' | 'annotate' | 'supersede' | 'retire' | 'trace';
      note?: string;
      type?: EdgeType;
      status?: EdgeStatus;
      warrant?: string;
      scope_note?: string;
    };

    switch (body.action) {
      case 'contest': {
        const updated = contestEdge(edgeId, String(body.note ?? ''));
        return NextResponse.json({ ok: true, edge: updated });
      }
      case 'annotate': {
        const updated = annotateEdge(edgeId, String(body.note ?? ''));
        return NextResponse.json({ ok: true, edge: updated });
      }
      case 'supersede': {
        const created = supersedeEdge(edgeId, {
          type: body.type,
          status: body.status,
          warrant: body.warrant,
          scope_note: body.scope_note,
        });
        return NextResponse.json({ ok: true, edge: created });
      }
      case 'retire': {
        retireEntity('edge', edgeId, String(body.note ?? ''));
        return NextResponse.json({ ok: true, retiredId: edgeId });
      }
      case 'trace': {
        const edges = listEdges(false);
        const nodes = listNodes(false);
        const targetEdge = edges.find((e) => e.id === edgeId);
        if (!targetEdge) {
          return NextResponse.json({ error: `Edge ${edgeId} not found.` }, { status: 404 });
        }
        // Find the farthest node in the component from targetEdge.from to illustrate the component's longest backbone
        const conceptualEdges = edges.filter((e) => {
          const fn = nodes.find((n) => n.id === e.from);
          const tn = nodes.find((n) => n.id === e.to);
          return fn && tn && fn.type !== 'quote' && tn.type !== 'quote';
        });

        let longestPath: { nodeIds: string[]; edgeIds: string[] } = {
          nodeIds: [targetEdge.from, targetEdge.to],
          edgeIds: [targetEdge.id],
        };

        for (const n of nodes) {
          if (n.type === 'quote' || n.type === 'source' || n.id === targetEdge.from) continue;
          const p = findShortestPath(targetEdge.from, n.id, conceptualEdges);
          if (p && p.edgeIds.length > longestPath.edgeIds.length) {
            longestPath = p;
          }
        }
        return NextResponse.json({ ok: true, trace: longestPath });
      }
      default:
        return NextResponse.json({ error: 'Unsupported edge action.' }, { status: 400 });
    }
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Edge operation failed.' },
      { status: 400 },
    );
  }
}
