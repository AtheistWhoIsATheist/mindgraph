import { NextRequest, NextResponse } from 'next/server';
import { runWriteInvariants } from '@/lib/pipeline/invariants';
import { verifySpan } from '@/lib/pipeline/verify';
import { listEdges, listNodes, listSources } from '@/lib/store/db';
import { readVaultText } from '@/lib/store/vault';
import {
  adjudicatePair,
  clearDerivedStoreForEmptyWorkspace,
  createWritebackProposal,
  loadSampleCorpus,
  previewSourceRemoval,
  rebuildDerivedFromVault,
  reviewWritebackProposal,
} from '@/lib/store/write';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      action:
        | 'adjudicate'
        | 'rebuild'
        | 'load_sample'
        | 'clear_sample'
        | 'verify_sample_50'
        | 'create_writeback'
        | 'review_writeback'
        | 'preview_source_removal';
      adjudicationId?: string;
      decision?: 'merged' | 'declined' | 'approved' | 'rejected';
      reason?: string;
      proposalId?: string;
      sourceId?: string | null;
      proposalType?: 'append_note' | 'aporia_memo' | 'cross_tradition_note' | 'glossary_entry';
      targetFilename?: string;
      proposedMarkdown?: string;
      rationale?: string;
    };

    switch (body.action) {
      case 'adjudicate': {
        const res = adjudicatePair(
          String(body.adjudicationId ?? ''),
          body.decision === 'merged' ? 'merged' : 'declined',
          String(body.reason ?? ''),
        );
        return NextResponse.json(res);
      }
      case 'preview_source_removal': {
        const preview = previewSourceRemoval(String(body.sourceId ?? ''));
        return NextResponse.json({ ok: true, preview });
      }
      case 'create_writeback': {
        const proposal = createWritebackProposal({
          sourceId: body.sourceId ?? null,
          proposalType: body.proposalType ?? 'append_note',
          targetFilename: String(body.targetFilename ?? ''),
          proposedMarkdown: String(body.proposedMarkdown ?? ''),
          rationale: String(body.rationale ?? ''),
        });
        return NextResponse.json({ ok: true, proposal });
      }
      case 'review_writeback': {
        const res = reviewWritebackProposal(
          String(body.proposalId ?? ''),
          body.decision === 'approved' ? 'approved' : 'rejected',
          String(body.rationale ?? body.reason ?? ''),
        );
        return NextResponse.json({ ok: true, ...res });
      }
      case 'rebuild': {
        const res = rebuildDerivedFromVault();
        return NextResponse.json({ ok: true, rebuild: res });
      }
      case 'load_sample': {
        const res = loadSampleCorpus();
        return NextResponse.json({ ok: true, ...res });
      }
      case 'clear_sample': {
        clearDerivedStoreForEmptyWorkspace();
        return NextResponse.json({ ok: true });
      }
      case 'verify_sample_50': {
        const sources = listSources();
        const sourceMap = new Map(sources.map((s) => [s.id, s]));
        const nodes = listNodes(false);
        const edges = listEdges(false);
        const sample = edges.slice(0, 50);

        let spansChecked = 0;
        let spansPassed = 0;
        const failures: Array<{ edgeId: string; reason: string }> = [];

        for (const edge of sample) {
          for (const ev of edge.evidence) {
            spansChecked++;
            const src = sourceMap.get(ev.source_id);
            if (!src) {
              failures.push({ edgeId: edge.id, reason: `Source ${ev.source_id} not registered` });
              continue;
            }
            try {
              const txt = readVaultText(src.path);
              const check = verifySpan(txt, ev.start, ev.end);
              if (check.ok) {
                spansPassed++;
              } else {
                failures.push({ edgeId: edge.id, reason: check.reason ?? 'Span mismatch' });
              }
            } catch (e) {
              failures.push({
                edgeId: edge.id,
                reason: e instanceof Error ? e.message : 'Vault read failed',
              });
            }
          }
        }

        const invariants = runWriteInvariants({
          nodes,
          edges,
          sourceIds: new Set(sources.map((s) => s.id)),
        });

        return NextResponse.json({
          ok: failures.length === 0 && invariants.passed,
          edgesSampled: sample.length,
          spansChecked,
          spansPassed,
          failures,
          invariantCount: 10,
          invariantsPassed: invariants.passed,
          invariantViolations: invariants.violations,
        });
      }
      default:
        return NextResponse.json({ error: 'Unknown audit action.' }, { status: 400 });
    }
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Audit operation failed.' },
      { status: 400 },
    );
  }
}
