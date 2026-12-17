import fs from 'node:fs';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { APP_CONFIG } from '@/lib/config';
import {
  EDGE_TYPES,
  NODE_TYPES,
  SCHEMA_VERSION,
  isValidEdgeType,
  isValidNodeType,
} from '@/lib/schema';
import { listEdges, listNodes } from '@/lib/store/db';
import { ensureInitialized } from '@/lib/store/write';

export const dynamic = 'force-dynamic';

function readProjectDoc(relPath: string): string {
  const full = path.join(process.cwd(), relPath);
  if (!fs.existsSync(full)) return `File not found: ${relPath}`;
  return fs.readFileSync(full, 'utf8');
}

export async function GET() {
  try {
    ensureInitialized();
    const nodes = listNodes(true);
    const edges = listEdges(true);

    const nodeTypeCounts: Record<string, number> = {};
    const invalidNodeTypes: string[] = [];
    for (const n of nodes) {
      nodeTypeCounts[n.type] = (nodeTypeCounts[n.type] ?? 0) + 1;
      if (!isValidNodeType(n.type)) invalidNodeTypes.push(n.type);
    }

    const edgeTypeCounts: Record<string, number> = {};
    const invalidEdgeTypes: string[] = [];
    for (const e of edges) {
      edgeTypeCounts[e.type] = (edgeTypeCounts[e.type] ?? 0) + 1;
      if (!isValidEdgeType(e.type)) invalidEdgeTypes.push(e.type);
    }

    return NextResponse.json({
      schemaVersion: SCHEMA_VERSION,
      directiveVersion: APP_CONFIG.DIRECTIVE_VERSION,
      invariantCount: 10,
      documents: [
        { id: 'agents', filename: 'AGENTS.md', content: readProjectDoc('AGENTS.md') },
        { id: 'schema', filename: 'docs/SCHEMA.md', content: readProjectDoc('docs/SCHEMA.md') },
        { id: 'readme', filename: 'README.md', content: readProjectDoc('README.md') },
        { id: 'changelog', filename: 'docs/CHANGELOG.md', content: readProjectDoc('docs/CHANGELOG.md') },
      ],
      enumerationDump: {
        allowedNodeTypes: NODE_TYPES,
        allowedEdgeTypes: EDGE_TYPES,
        nodeTypeCounts,
        edgeTypeCounts,
        invalidNodeTypes,
        invalidEdgeTypes,
        conformant: invalidNodeTypes.length === 0 && invalidEdgeTypes.length === 0,
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to load docs.' },
      { status: 500 },
    );
  }
}
