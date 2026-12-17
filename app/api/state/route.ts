import { NextRequest, NextResponse } from 'next/server';
import { computeFixedSeedLayout, computeGraphAnalytics } from '@/lib/analytics/graph';
import { APP_CONFIG } from '@/lib/config';
import { hasGeminiKey } from '@/lib/gemini';
import { extractSurroundingContext, verifySpan } from '@/lib/pipeline/verify';
import {
  listAdjudications,
  listAliases,
  listAuditEvents,
  listCompiledPages,
  listDiscourseEdges,
  listEdges,
  listJobs,
  listNodes,
  listRetrievalRuns,
  listSchemaRequests,
  listSources,
  listWithheldQuotes,
  listWritebackProposals,
} from '@/lib/store/db';
import { readVaultText } from '@/lib/store/vault';
import { ensureInitialized } from '@/lib/store/write';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const { isSampleMode } = ensureInitialized();
    const resParam = req.nextUrl.searchParams.get('resolution');
    const resolution = resParam ? Math.max(0.2, Math.min(3.0, Number(resParam) || 1.0)) : APP_CONFIG.RESOLUTION;

    const sources = listSources();
    const nodes = listNodes(false);
    const edges = listEdges(false);
    const discourseEdges = listDiscourseEdges();
    const jobs = listJobs();
    const compiledPages = listCompiledPages();
    const aliases = listAliases();
    const adjudications = listAdjudications();
    const withheldQuotes = listWithheldQuotes();
    const schemaRequests = listSchemaRequests();
    const auditEvents = listAuditEvents(60);
    const writebackProposals = listWritebackProposals();
    const retrievalRuns = listRetrievalRuns(25);

    // Load source texts in memory for live span preview & structural hole shared-passage checks
    const sourceMap = new Map(sources.map((s) => [s.id, s]));
    const sourceTextsById = new Map<string, string>();
    for (const s of sources) {
      if (s.status === 'compiled' || s.status === 'excerpted' || s.status === 'registered') {
        try {
          sourceTextsById.set(s.id, readVaultText(s.path));
        } catch {
          // Vault file unavailable
        }
      }
    }

    const analytics = computeGraphAnalytics(nodes, edges, resolution, sourceTextsById);

    // Conceptual graph layout (includes paradox nodes, excludes raw quote/source/decision audit rows)
    const visualNodes = nodes.filter(
      (n) => n.type !== 'quote' && n.type !== 'source' && n.type !== 'decision',
    );
    const visualNodeIds = new Set(visualNodes.map((n) => n.id));
    const visualEdges = edges.filter((e) => visualNodeIds.has(e.from) && visualNodeIds.has(e.to));
    const positions = computeFixedSeedLayout(
      visualNodes.map((n) => n.id),
      visualEdges.map((e) => ({ from: e.from, to: e.to })),
      1000,
      640,
    );

    // Enrich edges with verified quote snippets & 400-char context for 1-click inspector
    const enrichedEdges = edges.map((e) => ({
      ...e,
      evidence_resolved: e.evidence.map((ev) => {
        const src = sourceMap.get(ev.source_id);
        const text = sourceTextsById.get(ev.source_id) ?? '';
        const check = text ? verifySpan(text, ev.start, ev.end) : { ok: false, slice: '' };
        const ctx = text ? extractSurroundingContext(text, ev.start, ev.end, 200) : { before: '', quote: '', after: '' };
        return {
          ...ev,
          source_path: src?.path ?? ev.source_id,
          source_title: src?.title ?? ev.source_id,
          quote_text: check.ok ? check.slice : '',
          context_before: ctx.before,
          context_after: ctx.after,
          live_verified: check.ok,
        };
      }),
    }));

    return NextResponse.json({
      isSampleMode,
      geminiConfigured: hasGeminiKey(),
      config: {
        schemaVersion: APP_CONFIG.SCHEMA_VERSION,
        directiveVersion: APP_CONFIG.DIRECTIVE_VERSION,
        offsetUnit: APP_CONFIG.OFFSET_UNIT,
        writebackMode: APP_CONFIG.WRITEBACK_MODE,
        synthesisGate: APP_CONFIG.SYNTHESIS_GATE,
        rankWeights: APP_CONFIG.RANK_WEIGHTS,
        maxFileMb: APP_CONFIG.MAX_FILE_MB,
        chunkChars: APP_CONFIG.CHUNK_CHARS,
        windowSize: APP_CONFIG.WINDOW_SIZE,
        nodeBudget: APP_CONFIG.NODE_BUDGET,
        resolution,
        extractorModel: APP_CONFIG.EXTRACTOR_MODEL,
      },
      sources,
      nodes,
      edges: enrichedEdges,
      discourseEdges,
      positions,
      analytics,
      jobs,
      compiledPages,
      aliases,
      adjudications,
      withheldQuotes,
      schemaRequests,
      auditEvents,
      writebackProposals,
      retrievalRuns,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to load workspace state.' },
      { status: 500 },
    );
  }
}
