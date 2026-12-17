import { NextRequest, NextResponse } from 'next/server';
import { serializeVertexSftJsonl } from '@/lib/companion/sft-export';
import {
  NIHILTHEISTIC_SYSTEM_INSTRUCTION,
  SFT_TOOL_DECLARATIONS,
  type CompanionMessage,
} from '@/lib/companion/types';
import { sliceByCodepoints } from '@/lib/pipeline/verify';
import { listEdges, listNodes, listSources } from '@/lib/store/db';
import { readVaultText } from '@/lib/store/vault';
import { ensureInitialized } from '@/lib/store/write';

export const dynamic = 'force-dynamic';

interface CorpusSftEntry {
  edgeId: string;
  edgeType: string;
  status: string;
  fromLabel: string;
  toLabel: string;
  warrant: string | null;
  scopeNote: string | null;
  verbatimQuotes: Array<{ sourceTitle: string; range: string; text: string }>;
}

function collectVerifiedCorpusEntries(): CorpusSftEntry[] {
  ensureInitialized();
  const nodes = listNodes(false);
  const edges = listEdges(false);
  const sources = listSources();
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const sourceMap = new Map(sources.map((s) => [s.id, s]));
  const textCache = new Map<string, string>();

  const entries: CorpusSftEntry[] = [];
  for (const edge of edges) {
    const fromNode = nodeMap.get(edge.from);
    const toNode = nodeMap.get(edge.to);
    if (!fromNode || !toNode) continue;

    const verbatimQuotes: Array<{ sourceTitle: string; range: string; text: string }> = [];
    for (const ev of edge.evidence ?? []) {
      if (!ev.verified) continue;
      const src = sourceMap.get(ev.source_id);
      if (!src || src.status === 'removed') continue;
      try {
        let fullText = textCache.get(src.id);
        if (fullText === undefined) {
          fullText = readVaultText(src.path);
          textCache.set(src.id, fullText);
        }
        const slice = sliceByCodepoints(fullText, ev.start, ev.end).trim();
        if (slice.length > 0) {
          verbatimQuotes.push({
            sourceTitle: src.title,
            range: `[${ev.start}, ${ev.end})`,
            text: slice,
          });
        }
      } catch {
        // Skip unreadable vault items rather than fabricating quotes
      }
    }

    if (verbatimQuotes.length === 0 && !edge.warrant?.trim()) continue;
    entries.push({
      edgeId: edge.id,
      edgeType: edge.type,
      status: edge.status,
      fromLabel: fromNode.label,
      toLabel: toNode.label,
      warrant: edge.warrant,
      scopeNote: edge.scope_note,
      verbatimQuotes,
    });
  }

  return entries;
}

/**
 * S14 SFT Archive Exporter:
 * - GET /api/export/sft?format=jsonl|md exports verified Layer A dialectical records grounded in verbatim vault slices.
 * - POST /api/export/sft serializes curated Companion dialogue turns via serializeVertexSftJsonl().
 */
export async function GET(req: NextRequest) {
  try {
    const format = req.nextUrl.searchParams.get('format') === 'md' ? 'md' : 'jsonl';
    const entries = collectVerifiedCorpusEntries();

    if (format === 'md') {
      const lines = [
        '# MINDGRAPH Verified Dialectical Archive',
        '',
        `Exported ${entries.length} evidence-anchored Schema 2.0.0 assertions.`,
        '',
      ];
      for (const item of entries) {
        lines.push(`## ${item.fromLabel} —[${item.edgeType} · ${item.status}]→ ${item.toLabel}`);
        if (item.warrant) lines.push(`- **Warrant:** ${item.warrant}`);
        if (item.scopeNote) lines.push(`- **Scope Guard:** ${item.scopeNote}`);
        for (const q of item.verbatimQuotes) {
          lines.push(`> "${q.text}" — *${q.sourceTitle}* \`${q.range}\``);
        }
        lines.push('');
      }
      return new NextResponse(lines.join('\n'), {
        status: 200,
        headers: {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Disposition': 'attachment; filename="mindgraph-dialectical-archive.md"',
        },
      });
    }

    const jsonlLines = entries.map((item) => {
      const citationBlock = item.verbatimQuotes
        .map((q) => `"${q.text}" (${q.sourceTitle} ${q.range})`)
        .join('\n');
      const answerParts = [
        `${item.fromLabel} stands in a ${item.status} ${item.edgeType} relation to ${item.toLabel}.`,
        item.warrant ? `Warrant: ${item.warrant}` : null,
        item.scopeNote ? `Scope Note: ${item.scopeNote}` : null,
        citationBlock ? `Verified Verbatim Evidence:\n${citationBlock}` : null,
      ].filter(Boolean);

      return JSON.stringify({
        systemInstruction: {
          role: 'system',
          parts: [{ text: NIHILTHEISTIC_SYSTEM_INSTRUCTION }],
        },
        tools: [{ functionDeclarations: SFT_TOOL_DECLARATIONS }],
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: `Analyze the verified philosophical relation (${item.edgeType}) between "${item.fromLabel}" and "${item.toLabel}" using only verbatim corpus evidence.`,
              },
            ],
          },
          {
            role: 'model',
            parts: [{ text: answerParts.join('\n\n') }],
          },
        ],
      });
    });

    return new NextResponse(jsonlLines.join('\n'), {
      status: 200,
      headers: {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Content-Disposition': 'attachment; filename="mindgraph-sft-archive.jsonl"',
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to export SFT archive.' },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as { messages?: CompanionMessage[] };
    if (!Array.isArray(body.messages)) {
      return NextResponse.json({ error: 'Expected messages array.' }, { status: 400 });
    }
    const jsonl = serializeVertexSftJsonl(body.messages);
    return new NextResponse(jsonl, {
      status: 200,
      headers: {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Content-Disposition': 'attachment; filename="mindgraph-companion-sft.jsonl"',
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to serialize SFT JSONL.' },
      { status: 400 },
    );
  }
}
