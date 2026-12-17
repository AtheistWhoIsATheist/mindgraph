/**
 * Deterministic Adversarial Markdown & Structured-Text Hierarchy Parser.
 *
 * Handles:
 * - # H1..###### H6 hierarchies (including deep nesting 5..20+ via mixed lists)
 * - Fenced code blocks (``` and ~~~): `#` inside code fences NEVER creates headings
 * - Nested ordered & unordered lists (-, *, +, 1.)
 * - Attributed blockquotes (`> quote — Thinker` or trailing `— Thinker`)
 * - Inline code, emphasis, [[wiki-links]], standard [label](url) links (XSS/URL filtered)
 * - Unicode (Greek, Sanskrit IAST, CJK), emoji, math symbols
 * - Duplicate headings (deterministic disambiguated IDs), empty headings, headingless files
 */

import { formatDisplayLabel, sanitizeText, sanitizeUrl } from './sanitize';

export interface ParsedMarkdownQuote {
  id: string;
  text: string;
  attribution: string | null;
  sourcePath: string;
  sourceRange: { startLine: number; endLine: number; startOffset: number; endOffset: number };
}

export interface ParsedMarkdownLink {
  label: string;
  target: string;
  kind: 'wiki_link' | 'explicit_citation';
  safe: boolean;
}

export interface ParsedMarkdownNode {
  id: string;
  slug: string;
  label: string;
  nodeType: 'source' | 'heading' | 'concept' | 'quote';
  depth: number;
  parentId: string | null;
  childrenIds: string[];
  sourcePath: string;
  sourceRange: { startLine: number; endLine: number; startOffset: number; endOffset: number };
  body: string;
  quotes: ParsedMarkdownQuote[];
  links: ParsedMarkdownLink[];
  codeBlocksCount: number;
}

export interface ParsedMarkdownEdge {
  id: string;
  source: string;
  target: string;
  kind: 'hierarchy' | 'wiki_link' | 'explicit_citation';
  label: string;
}

export interface ParsedMarkdownDocument {
  rootId: string;
  sourcePath: string;
  title: string;
  nodes: ParsedMarkdownNode[];
  edges: ParsedMarkdownEdge[];
  quotes: ParsedMarkdownQuote[];
  stats: {
    headingCount: number;
    listItemCount: number;
    quoteCount: number;
    wikiLinkCount: number;
    codeBlockCount: number;
    maxDepth: number;
  };
}

function fnv1a32(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function slugify(text: string): string {
  const base = text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 48);
  return base || 'section';
}

function stripInlineMarkdownFormatting(raw: string): string {
  return raw
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/~~(.*?)~~/g, '$1');
}

function extractInlineLinks(line: string): ParsedMarkdownLink[] {
  const links: ParsedMarkdownLink[] = [];

  // Wiki-links: [[Target]] or [[Target|Alias]]
  const wikiRe = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = wikiRe.exec(line)) !== null) {
    const target = sanitizeText(m[1], '');
    const label = sanitizeText(m[2] || m[1], target);
    if (target) {
      links.push({ label, target, kind: 'wiki_link', safe: true });
    }
  }

  // Standard markdown links: [Label](url)
  const mdLinkRe = /\[([^\]]+)\]\(([^)]+)\)/g;
  while ((m = mdLinkRe.exec(line)) !== null) {
    const label = sanitizeText(m[1], '');
    const safeUrl = sanitizeUrl(m[2]);
    if (label && safeUrl) {
      links.push({ label, target: safeUrl, kind: 'explicit_citation', safe: true });
    }
  }

  return links;
}

function splitQuoteAttribution(rawQuote: string): { text: string; attribution: string | null } {
  const cleaned = sanitizeText(stripInlineMarkdownFormatting(rawQuote), '');
  if (!cleaned) return { text: '', attribution: null };

  // Match trailing em-dash / en-dash / double-hyphen attribution (`... — Meister Eckhart`)
  const attrMatch = cleaned.match(/^(.*?)\s+(?:—|–|--)\s+([^—–]{2,80})$/);
  if (attrMatch && attrMatch[1].trim().length >= 8) {
    return {
      text: attrMatch[1].trim().replace(/^["“]|["”]$/g, '').trim(),
      attribution: attrMatch[2].trim(),
    };
  }
  return {
    text: cleaned.replace(/^["“]|["”]$/g, '').trim(),
    attribution: null,
  };
}

export function parseMarkdownHierarchy(
  markdown: string,
  options: { sourcePath?: string; fallbackTitle?: string } = {},
): ParsedMarkdownDocument {
  const sourcePath = sanitizeText(options.sourcePath, 'document.md');
  const fallbackTitle = formatDisplayLabel(options.fallbackTitle || sourcePath.replace(/\.[^.]+$/, ''), 'Document Root');
  const normalized = (markdown ?? '').normalize('NFC').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');

  // Precompute codepoint start offset of each line for canonical offset grounding
  const lineStartOffsets: number[] = [];
  let runningCp = 0;
  for (let i = 0; i < lines.length; i++) {
    lineStartOffsets.push(runningCp);
    runningCp += Array.from(lines[i]).length + 1; // +1 for '\n'
  }
  const totalCodepoints = Math.max(0, runningCp - 1);

  const rootId = `md:root:${fnv1a32(sourcePath)}`;
  const rootNode: ParsedMarkdownNode = {
    id: rootId,
    slug: slugify(fallbackTitle),
    label: fallbackTitle,
    nodeType: 'source',
    depth: 0,
    parentId: null,
    childrenIds: [],
    sourcePath,
    sourceRange: { startLine: 1, endLine: Math.max(1, lines.length), startOffset: 0, endOffset: totalCodepoints },
    body: '',
    quotes: [],
    links: [],
    codeBlocksCount: 0,
  };

  const nodes: ParsedMarkdownNode[] = [rootNode];
  const nodeById = new Map<string, ParsedMarkdownNode>([[rootId, rootNode]]);
  const edges: ParsedMarkdownEdge[] = [];
  const allQuotes: ParsedMarkdownQuote[] = [];
  const idOccurrence = new Map<string, number>();

  const makeUniqueId = (prefix: string, seed: string): string => {
    const base = `${prefix}:${fnv1a32(`${sourcePath}|${seed}`)}`;
    const count = idOccurrence.get(base) ?? 0;
    idOccurrence.set(base, count + 1);
    return count === 0 ? base : `${base}:${count}`;
  };

  const addChild = (parent: ParsedMarkdownNode, child: ParsedMarkdownNode) => {
    parent.childrenIds.push(child.id);
    nodes.push(child);
    nodeById.set(child.id, child);
    edges.push({
      id: `edge:hier:${parent.id}->${child.id}`,
      source: parent.id,
      target: child.id,
      kind: 'hierarchy',
      label: 'CONTAINS',
    });
  };

  // Heading stack tracks active heading levels; listStack tracks nested list depth under current heading
  const headingStack: Array<{ level: number; node: ParsedMarkdownNode }> = [
    { level: 0, node: rootNode },
  ];
  let listStack: Array<{ indent: number; node: ParsedMarkdownNode }> = [];

  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  let quoteBuffer: string[] = [];
  let quoteStartLine = -1;
  let quoteOwner: ParsedMarkdownNode = rootNode;

  let headingCount = 0;
  let listItemCount = 0;
  let codeBlockCount = 0;
  let maxDepth = 0;
  let firstH1Captured = false;

  const flushQuote = (endLineIndex: number) => {
    if (quoteBuffer.length === 0) return;
    const rawJoined = quoteBuffer.join(' ');
    const { text, attribution } = splitQuoteAttribution(rawJoined);
    const startLine = quoteStartLine + 1;
    const endLine = Math.max(startLine, endLineIndex);
    const startOffset = lineStartOffsets[quoteStartLine] ?? 0;
    const endLineIdx = Math.min(lines.length - 1, Math.max(quoteStartLine, endLineIndex - 1));
    const endOffset = (lineStartOffsets[endLineIdx] ?? startOffset) + Array.from(lines[endLineIdx] ?? '').length;

    if (text.length > 0) {
      const qId = makeUniqueId('md:quote', `${quoteOwner.id}|${startLine}|${text.slice(0, 40)}`);
      const quote: ParsedMarkdownQuote = {
        id: qId,
        text,
        attribution,
        sourcePath,
        sourceRange: { startLine, endLine, startOffset, endOffset },
      };
      quoteOwner.quotes.push(quote);
      allQuotes.push(quote);
    }

    quoteBuffer = [];
    quoteStartLine = -1;
  };

  const currentOwner = (): ParsedMarkdownNode => {
    if (listStack.length > 0) return listStack[listStack.length - 1].node;
    return headingStack[headingStack.length - 1].node;
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    // 1. Fenced code block state machine (``` or ~~~) — `#` inside fences MUST NOT create headings
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        flushQuote(i);
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
        codeBlockCount++;
        currentOwner().codeBlocksCount += 1;
        continue;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && trimmed === marker) {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
        continue;
      }
    }
    if (inFence) {
      continue;
    }

    // 2. Blockquotes (`> ...`)
    const bqMatch = rawLine.match(/^\s*>\s?(.*)$/);
    if (bqMatch) {
      if (quoteBuffer.length === 0) {
        quoteStartLine = i;
        quoteOwner = currentOwner();
      }
      const qContent = bqMatch[1].trim();
      if (qContent.length > 0) {
        quoteBuffer.push(qContent);
        const inlineLinks = extractInlineLinks(qContent);
        if (inlineLinks.length > 0) quoteOwner.links.push(...inlineLinks);
      }
      continue;
    } else if (quoteBuffer.length > 0) {
      flushQuote(i);
    }

    // Blank line ends pending quote buffer (already flushed above)
    if (!trimmed) {
      continue;
    }

    // 3. ATX Headings (`# H1` through `###### H6`)
    const headingMatch = rawLine.match(/^\s{0,3}(#{1,6})(?:\s+(.*))?$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const rawTitle = (headingMatch[2] ?? '').replace(/\s+#+\s*$/, '').trim();
      const inlineLinks = extractInlineLinks(rawTitle);
      const label = formatDisplayLabel(
        stripInlineMarkdownFormatting(rawTitle),
        `Untitled Section ${headingCount + 1}`,
      );

      // Promote first H1 to document title while keeping root clear
      if (level === 1 && !firstH1Captured) {
        firstH1Captured = true;
        rootNode.label = label;
        rootNode.slug = slugify(label);
        if (inlineLinks.length > 0) rootNode.links.push(...inlineLinks);
        headingStack.length = 1;
        listStack = [];
        headingCount++;
        continue;
      }

      while (headingStack.length > 1 && headingStack[headingStack.length - 1].level >= level) {
        headingStack.pop();
      }
      const parent = headingStack[headingStack.length - 1].node;
      const depth = parent.depth + 1;
      if (depth > maxDepth) maxDepth = depth;

      const startOffset = lineStartOffsets[i] ?? 0;
      const endOffset = startOffset + Array.from(rawLine).length;
      const id = makeUniqueId('md:h', `${parent.id}|L${level}|${label}`);
      const hNode: ParsedMarkdownNode = {
        id,
        slug: slugify(label),
        label,
        nodeType: 'heading',
        depth,
        parentId: parent.id,
        childrenIds: [],
        sourcePath,
        sourceRange: { startLine: i + 1, endLine: i + 1, startOffset, endOffset },
        body: '',
        quotes: [],
        links: inlineLinks,
        codeBlocksCount: 0,
      };
      addChild(parent, hNode);
      headingStack.push({ level, node: hNode });
      listStack = [];
      headingCount++;
      continue;
    }

    // 4. Nested unordered / ordered list items (-, *, +, 1.)
    const listMatch = rawLine.match(/^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/);
    if (listMatch) {
      const indent = listMatch[1].replace(/\t/g, '  ').length;
      const rawContent = listMatch[2].trim();
      const inlineLinks = extractInlineLinks(rawContent);
      const label = formatDisplayLabel(
        stripInlineMarkdownFormatting(rawContent),
        `Item ${listItemCount + 1}`,
      );

      while (listStack.length > 0 && listStack[listStack.length - 1].indent >= indent) {
        listStack.pop();
      }
      const parent =
        listStack.length > 0
          ? listStack[listStack.length - 1].node
          : headingStack[headingStack.length - 1].node;

      const depth = parent.depth + 1;
      if (depth > maxDepth) maxDepth = depth;

      const startOffset = lineStartOffsets[i] ?? 0;
      const endOffset = startOffset + Array.from(rawLine).length;
      const id = makeUniqueId('md:li', `${parent.id}|${i}|${label.slice(0, 40)}`);
      const liNode: ParsedMarkdownNode = {
        id,
        slug: slugify(label),
        label: label.length > 96 ? `${label.slice(0, 93)}…` : label,
        nodeType: 'concept',
        depth,
        parentId: parent.id,
        childrenIds: [],
        sourcePath,
        sourceRange: { startLine: i + 1, endLine: i + 1, startOffset, endOffset },
        body: label,
        quotes: [],
        links: inlineLinks,
        codeBlocksCount: 0,
      };
      addChild(parent, liNode);
      listStack.push({ indent, node: liNode });
      listItemCount++;
      continue;
    }

    // 5. Regular prose line attaches to current heading/list owner
    const owner = currentOwner();
    const inlineLinks = extractInlineLinks(rawLine);
    if (inlineLinks.length > 0) owner.links.push(...inlineLinks);
    const cleanedLine = sanitizeText(stripInlineMarkdownFormatting(rawLine), '');
    if (cleanedLine) {
      owner.body = owner.body ? `${owner.body} ${cleanedLine}` : cleanedLine;
      owner.sourceRange.endLine = i + 1;
      owner.sourceRange.endOffset = (lineStartOffsets[i] ?? 0) + Array.from(rawLine).length;
    }
  }

  flushQuote(lines.length);

  // Resolve wiki-link edges between parsed headings/concepts when target matches another node label/slug
  const bySlugOrLabel = new Map<string, ParsedMarkdownNode>();
  for (const n of nodes) {
    bySlugOrLabel.set(n.slug.toLowerCase(), n);
    bySlugOrLabel.set(n.label.toLowerCase(), n);
  }
  const seenWikiEdges = new Set<string>();
  let wikiLinkCount = 0;

  for (const n of nodes) {
    for (const link of n.links) {
      if (link.kind !== 'wiki_link') continue;
      wikiLinkCount++;
      const targetNode =
        bySlugOrLabel.get(link.target.toLowerCase()) ??
        bySlugOrLabel.get(slugify(link.target).toLowerCase());
      if (targetNode && targetNode.id !== n.id) {
        const edgeKey = `${n.id}->${targetNode.id}`;
        if (!seenWikiEdges.has(edgeKey)) {
          seenWikiEdges.add(edgeKey);
          edges.push({
            id: `edge:wiki:${fnv1a32(edgeKey)}`,
            source: n.id,
            target: targetNode.id,
            kind: 'wiki_link',
            label: link.label,
          });
        }
      }
    }
  }

  return {
    rootId,
    sourcePath,
    title: rootNode.label,
    nodes,
    edges,
    quotes: allQuotes,
    stats: {
      headingCount,
      listItemCount,
      quoteCount: allQuotes.length,
      wikiLinkCount,
      codeBlockCount,
      maxDepth,
    },
  };
}
