import { NextRequest, NextResponse } from 'next/server';
import { commitApprovedCompanionProposal } from '@/lib/store/write';

export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const proposalType = body?.proposal_type === 'hyperedge' ? 'hyperedge' : 'node';
    const title = typeof body?.title === 'string' ? body.title.trim() : '';
    const philosophicalNotes =
      typeof body?.philosophical_notes === 'string' ? body.philosophical_notes.trim() : '';
    const rationale = typeof body?.rationale === 'string' ? body.rationale.trim() : '';

    if (!title || !philosophicalNotes || !rationale) {
      return NextResponse.json(
        { error: 'title, philosophical_notes, and rationale are required to approve a proposal.' },
        { status: 400 },
      );
    }

    const result = commitApprovedCompanionProposal({
      proposalId: typeof body?.proposal_id === 'string' ? body.proposal_id : undefined,
      proposalType,
      title,
      nodeType: typeof body?.node_type === 'string' ? body.node_type : undefined,
      parentNodeId: typeof body?.parent_node_id === 'string' ? body.parent_node_id.trim() : undefined,
      memberNodeIds: Array.isArray(body?.member_node_ids)
        ? body.member_node_ids.filter((id: unknown): id is string => typeof id === 'string')
        : undefined,
      relationType: typeof body?.relation_type === 'string' ? body.relation_type.trim() : undefined,
      philosophicalNotes,
      rationale,
      externalReferences: Array.isArray(body?.external_references)
        ? body.external_references.filter((r: unknown): r is string => typeof r === 'string')
        : undefined,
    });

    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to commit approved proposal.';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
