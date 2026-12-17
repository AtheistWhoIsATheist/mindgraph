import type { EdgeType } from '../schema';

export const WIKILINK_RELATIONS = [
  'grounds',
  'synthesizes',
  'derives_from',
  'parallels',
  'exemplifies',
  'critiques',
  'negates',
] as const;

export type WikiLinkRelation = (typeof WIKILINK_RELATIONS)[number];

export interface WikiLinkSchemaMapping {
  relation: WikiLinkRelation;
  edgeType: EdgeType;
  displayLabel: string;
  requiresScopeNote: boolean;
}

/**
 * Maps philosophical [[relation::Title]] WikiLink semantics cleanly onto closed
 * Schema 2.0.0 EdgeTypes (20-type enumeration) while preserving editorial status
 * and mandatory scope notes for RESONATES_WITH.
 */
export const WIKILINK_TO_SCHEMA_EDGE: Record<WikiLinkRelation, WikiLinkSchemaMapping> = {
  grounds: {
    relation: 'grounds',
    edgeType: 'SUPPORTS',
    displayLabel: 'GROUNDS',
    requiresScopeNote: false,
  },
  synthesizes: {
    relation: 'synthesizes',
    edgeType: 'DEVELOPS',
    displayLabel: 'SYNTHESIZES',
    requiresScopeNote: false,
  },
  derives_from: {
    relation: 'derives_from',
    edgeType: 'DEVELOPS',
    displayLabel: 'DERIVES_FROM',
    requiresScopeNote: false,
  },
  parallels: {
    relation: 'parallels',
    edgeType: 'RESONATES_WITH',
    displayLabel: 'PARALLELS',
    requiresScopeNote: true,
  },
  exemplifies: {
    relation: 'exemplifies',
    edgeType: 'EXPRESSES',
    displayLabel: 'EXEMPLIFIES',
    requiresScopeNote: false,
  },
  critiques: {
    relation: 'critiques',
    edgeType: 'CRITIQUES',
    displayLabel: 'CRITIQUES',
    requiresScopeNote: false,
  },
  negates: {
    relation: 'negates',
    edgeType: 'UNDERMINES',
    displayLabel: 'NEGATES',
    requiresScopeNote: false,
  },
};

export interface ParsedWikiLink {
  raw: string;
  relation: WikiLinkRelation;
  targetTitle: string;
  normalizedTitle: string;
  schemaEdgeType: EdgeType;
  explicitRelation: boolean;
}

const VALID_RELATION_SET = new Set<string>(WIKILINK_RELATIONS);

export function normalizeWikiTitle(title: string): string {
  return title
    .normalize('NFC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/**
 * Parses `[[Target]]` and `[[relation::Target]]` WikiLinks from scholarly Markdown.
 * Deduplicates by `(relation, normalizedTitle)` and strips fenced code blocks.
 */
export function extractWikiLinks(markdown: string): ParsedWikiLink[] {
  if (!markdown || !markdown.includes('[[')) return [];

  // Strip fenced code blocks so code examples never spawn phantom nodes
  const stripped = markdown.replace(/```[\s\S]*?```/g, '');
  const regex = /\[\[([^[\]\n]+?)\]\]/g;
  const seen = new Set<string>();
  const results: ParsedWikiLink[] = [];

  let match: RegExpExecArray | null;
  while ((match = regex.exec(stripped)) !== null) {
    const inner = match[1].trim();
    if (!inner) continue;

    let relation: WikiLinkRelation = 'parallels';
    let explicitRelation = false;
    let targetTitle = inner;

    const sepIdx = inner.indexOf('::');
    if (sepIdx > 0) {
      const rawRel = inner.slice(0, sepIdx).trim().toLowerCase().replace(/[\s-]+/g, '_');
      const rawTarget = inner.slice(sepIdx + 2).trim();
      if (!rawTarget) continue;
      targetTitle = rawTarget;
      if (VALID_RELATION_SET.has(rawRel)) {
        relation = rawRel as WikiLinkRelation;
        explicitRelation = true;
      }
    }

    // Strip Obsidian display alias syntax `Target|Alias` if present
    const pipeIdx = targetTitle.indexOf('|');
    if (pipeIdx > 0) {
      targetTitle = targetTitle.slice(0, pipeIdx).trim();
    }
    if (!targetTitle) continue;

    const normalizedTitle = normalizeWikiTitle(targetTitle);
    const dedupeKey = `${relation}::${normalizedTitle}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const mapping = WIKILINK_TO_SCHEMA_EDGE[relation];
    results.push({
      raw: match[0],
      relation,
      targetTitle,
      normalizedTitle,
      schemaEdgeType: mapping.edgeType,
      explicitRelation,
    });
  }

  return results;
}

export interface WikiLinkDiffNodeRef {
  id: string;
  label: string;
  canonicalKey?: string;
}

export interface WikiLinkDiffEdgeRef {
  from: string;
  to: string;
  type: EdgeType;
  retired?: boolean;
}

export interface WikiLinkSyncDiff {
  parsedLinks: ParsedWikiLink[];
  missingTargets: string[];
  newLinks: Array<{
    link: ParsedWikiLink;
    targetNodeId: string | null;
    willCreateNode: boolean;
  }>;
  alreadySyncedCount: number;
}

/**
 * Pure, idempotent diff comparing parsed `[[relation::Title]]` links against current graph state.
 * Prevents duplicate nodes and duplicate edges on repeated clicks of `Sync [[WikiLinks]]`.
 */
export function computeWikiLinkGraphDiff(
  sourceNode: WikiLinkDiffNodeRef,
  markdown: string,
  existingNodes: ReadonlyArray<WikiLinkDiffNodeRef>,
  existingEdges: ReadonlyArray<WikiLinkDiffEdgeRef>,
): WikiLinkSyncDiff {
  const parsedLinks = extractWikiLinks(markdown);
  const byNormLabel = new Map<string, WikiLinkDiffNodeRef>();
  for (const n of existingNodes) {
    byNormLabel.set(normalizeWikiTitle(n.label), n);
    if (n.canonicalKey) {
      byNormLabel.set(normalizeWikiTitle(n.canonicalKey.replace(/-/g, ' ')), n);
    }
  }

  const existingEdgeKeys = new Set<string>();
  for (const e of existingEdges) {
    if (e.retired) continue;
    existingEdgeKeys.add(`${e.from}|${e.to}|${e.type}`);
  }

  const sourceNorm = normalizeWikiTitle(sourceNode.label);
  const missingTargets: string[] = [];
  const missingTargetSet = new Set<string>();
  const newLinks: WikiLinkSyncDiff['newLinks'] = [];
  let alreadySyncedCount = 0;

  for (const link of parsedLinks) {
    if (link.normalizedTitle === sourceNorm) continue; // ignore self-link

    const matched = byNormLabel.get(link.normalizedTitle) ?? null;
    if (!matched) {
      if (!missingTargetSet.has(link.normalizedTitle)) {
        missingTargetSet.add(link.normalizedTitle);
        missingTargets.push(link.targetTitle);
      }
      newLinks.push({
        link,
        targetNodeId: null,
        willCreateNode: true,
      });
      continue;
    }

    if (matched.id === sourceNode.id) continue;

    const edgeKey = `${sourceNode.id}|${matched.id}|${link.schemaEdgeType}`;
    if (existingEdgeKeys.has(edgeKey)) {
      alreadySyncedCount++;
    } else {
      existingEdgeKeys.add(edgeKey);
      newLinks.push({
        link,
        targetNodeId: matched.id,
        willCreateNode: false,
      });
    }
  }

  return {
    parsedLinks,
    missingTargets,
    newLinks,
    alreadySyncedCount,
  };
}
