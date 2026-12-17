'use client';

import React, { useMemo } from 'react';
import katex from 'katex';
import {
  WIKILINK_RELATIONS,
  normalizeWikiTitle,
  type WikiLinkRelation,
} from '@/lib/graph/wikilink-sync';

export interface MarkdownNodeLookup {
  id: string;
  label: string;
  canonicalKey?: string;
}

export interface ScholarlyMarkdownViewProps {
  markdown: string;
  existingNodes?: ReadonlyArray<MarkdownNodeLookup>;
  onJumpToNode?: (nodeId: string) => void;
  className?: string;
}

const VALID_RELATIONS = new Set<string>(WIKILINK_RELATIONS);

function renderKaTeXHtml(expression: string, displayMode: boolean): string {
  try {
    return katex.renderToString(expression.trim(), {
      displayMode,
      throwOnError: false,
      strict: false,
      trust: false,
      maxExpand: 1000,
    });
  } catch {
    return katex.renderToString(expression.replace(/[\\{}]/g, ''), {
      displayMode,
      throwOnError: false,
      strict: false,
      trust: false,
      maxExpand: 100,
    });
  }
}

interface ParsedInlineWiki {
  relation: WikiLinkRelation | null;
  targetTitle: string;
  displayText: string;
  normalized: string;
}

function parseInlineWikiToken(inner: string): ParsedInlineWiki | null {
  const trimmed = inner.trim();
  if (!trimmed) return null;

  let relation: WikiLinkRelation | null = null;
  let rest = trimmed;
  const sepIdx = trimmed.indexOf('::');
  if (sepIdx > 0) {
    const rawRel = trimmed.slice(0, sepIdx).trim().toLowerCase().replace(/[\s-]+/g, '_');
    const after = trimmed.slice(sepIdx + 2).trim();
    if (after) {
      rest = after;
      if (VALID_RELATIONS.has(rawRel)) {
        relation = rawRel as WikiLinkRelation;
      }
    }
  }

  let targetTitle = rest;
  let displayText = rest;
  const pipeIdx = rest.indexOf('|');
  if (pipeIdx > 0) {
    targetTitle = rest.slice(0, pipeIdx).trim();
    displayText = rest.slice(pipeIdx + 1).trim() || targetTitle;
  }
  if (!targetTitle) return null;

  return {
    relation,
    targetTitle,
    displayText,
    normalized: normalizeWikiTitle(targetTitle),
  };
}

/**
 * Renders inline Markdown tokens (`$latex$`, `[[relation::Title]]`, `` `code` ``,
 * `**bold**`, `*italic*`) using pure React elements; only KaTeX (with `trust: false`)
 * emits HTML.
 */
function renderInlineTokens(
  text: string,
  nodeLookup: Map<string, MarkdownNodeLookup>,
  onJumpToNode?: (nodeId: string) => void,
  keyPrefix = 'in',
): React.ReactNode[] {
  const tokenRegex =
    /(\$\$[^$]+?\$\$|\$(?!\s)([^$\n]+?)(?<!\s)\$|\[\[([^[\]\n]+?)\]\]|`([^`\n]+?)`|\*\*([^*\n]+?)\*\*|\*([^*\n]+?)\*)/g;

  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let idx = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const full = match[0];
    const key = `${keyPrefix}-${idx++}`;

    if (full.startsWith('$$') && full.endsWith('$$')) {
      const expr = full.slice(2, -2);
      const html = renderKaTeXHtml(expr, false);
      nodes.push(
        <span
          key={key}
          className="inline-block align-middle px-1 text-ink-primary"
          dangerouslySetInnerHTML={{ __html: html }}
        />,
      );
    } else if (match[2] !== undefined) {
      const html = renderKaTeXHtml(match[2], false);
      nodes.push(
        <span
          key={key}
          className="inline-block align-middle px-0.5 text-ink-primary"
          dangerouslySetInnerHTML={{ __html: html }}
        />,
      );
    } else if (match[3] !== undefined) {
      const parsed = parseInlineWikiToken(match[3]);
      if (!parsed) {
        nodes.push(full);
      } else {
        const matched = nodeLookup.get(parsed.normalized) ?? null;
        if (matched) {
          nodes.push(
            <button
              key={key}
              type="button"
              onClick={() => onJumpToNode?.(matched.id)}
              title={`Jump to "${matched.label}"${parsed.relation ? ` (${parsed.relation})` : ''}`}
              className="mx-0.5 inline-flex items-center gap-1 rounded border border-[#38E8FF]/40 bg-[#38E8FF]/10 px-1.5 py-0.5 align-baseline font-mono text-[10.5px] font-medium text-[#117A91] transition hover:bg-[#38E8FF]/20 dark:text-[#6EE7FF]"
            >
              {parsed.relation && (
                <span className="rounded bg-[#38E8FF]/20 px-1 py-0 text-[9px] uppercase tracking-wider opacity-85">
                  {parsed.relation}
                </span>
              )}
              <span>{parsed.displayText}</span>
            </button>,
          );
        } else {
          nodes.push(
            <span
              key={key}
              title="Unsynced WikiLink — click Sync [[WikiLinks]] to create node & edge"
              className="mx-0.5 inline-flex items-center gap-1 rounded border border-dashed border-[#F5B041]/60 bg-[#F5B041]/10 px-1.5 py-0.5 align-baseline font-mono text-[10.5px] text-[#9A5B06] dark:text-[#F5B041]"
            >
              {parsed.relation && (
                <span className="text-[9px] uppercase tracking-wider opacity-80">
                  {parsed.relation}::
                </span>
              )}
              <span>{parsed.displayText}</span>
            </span>,
          );
        }
      }
    } else if (match[4] !== undefined) {
      nodes.push(
        <code
          key={key}
          className="rounded border border-border bg-surface-muted px-1 py-0.5 font-mono text-[11px] text-ink-primary"
        >
          {match[4]}
        </code>,
      );
    } else if (match[5] !== undefined) {
      nodes.push(
        <strong key={key} className="font-semibold text-ink-primary">
          {match[5]}
        </strong>,
      );
    } else if (match[6] !== undefined) {
      nodes.push(
        <em key={key} className="italic text-ink-secondary">
          {match[6]}
        </em>,
      );
    }

    lastIndex = match.index + full.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

type BlockNode =
  | { kind: 'math'; content: string }
  | { kind: 'code'; lang: string; content: string }
  | { kind: 'heading'; level: 1 | 2 | 3; content: string }
  | { kind: 'quote'; lines: string[] }
  | { kind: 'list'; items: string[] }
  | { kind: 'paragraph'; content: string };

function parseMarkdownBlocks(markdown: string): BlockNode[] {
  const blocks: BlockNode[] = [];
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ kind: 'code', lang, content: codeLines.join('\n') });
      continue;
    }

    // Display math block `$$ ... $$` (single-line or multi-line)
    if (trimmed.startsWith('$$')) {
      if (trimmed.length > 4 && trimmed.endsWith('$$')) {
        blocks.push({ kind: 'math', content: trimmed.slice(2, -2).trim() });
        i++;
        continue;
      }
      const mathLines: string[] = [];
      const firstRest = trimmed.slice(2).trim();
      if (firstRest) mathLines.push(firstRest);
      i++;
      while (i < lines.length) {
        const cur = lines[i].trim();
        if (cur.endsWith('$$')) {
          const before = cur.slice(0, -2).trim();
          if (before) mathLines.push(before);
          i++;
          break;
        }
        mathLines.push(lines[i]);
        i++;
      }
      blocks.push({ kind: 'math', content: mathLines.join('\n') });
      continue;
    }

    // Headings
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = Math.min(3, headingMatch[1].length) as 1 | 2 | 3;
      blocks.push({ kind: 'heading', level, content: headingMatch[2].trim() });
      i++;
      continue;
    }

    // Blockquotes
    if (trimmed.startsWith('>')) {
      const qLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      blocks.push({ kind: 'quote', lines: qLines });
      continue;
    }

    // Unordered lists
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*+]\s+/, ''));
        i++;
      }
      blocks.push({ kind: 'list', items });
      continue;
    }

    // Paragraph
    const paraLines: string[] = [trimmed];
    i++;
    while (i < lines.length) {
      const next = lines[i].trim();
      if (
        !next ||
        next.startsWith('```') ||
        next.startsWith('$$') ||
        /^#{1,3}\s+/.test(next) ||
        next.startsWith('>') ||
        /^[-*+]\s+/.test(next)
      ) {
        break;
      }
      paraLines.push(next);
      i++;
    }
    blocks.push({ kind: 'paragraph', content: paraLines.join(' ') });
  }

  return blocks;
}

export function ScholarlyMarkdownView({
  markdown,
  existingNodes = [],
  onJumpToNode,
  className = '',
}: ScholarlyMarkdownViewProps) {
  const nodeLookup = useMemo(() => {
    const map = new Map<string, MarkdownNodeLookup>();
    for (const n of existingNodes) {
      map.set(normalizeWikiTitle(n.label), n);
      if (n.canonicalKey) {
        map.set(normalizeWikiTitle(n.canonicalKey.replace(/-/g, ' ')), n);
      }
    }
    return map;
  }, [existingNodes]);

  const blocks = useMemo(() => parseMarkdownBlocks(markdown || ''), [markdown]);

  if (!markdown.trim()) {
    return (
      <p className="text-[11.5px] italic text-ink-muted">
        No scholarly notes yet. Add Markdown, KaTeX (<code className="font-mono">$...$</code> /{' '}
        <code className="font-mono">$$...$$</code>), or typed links like{' '}
        <code className="font-mono">[[grounds::Absolute Emptiness]]</code>.
      </p>
    );
  }

  return (
    <div className={`space-y-2.5 text-[12px] leading-relaxed text-ink-secondary ${className}`}>
      {blocks.map((block, bIdx) => {
        if (block.kind === 'math') {
          const html = renderKaTeXHtml(block.content, true);
          return (
            <div
              key={`b-${bIdx}`}
              className="overflow-x-auto rounded-lg border border-border bg-surface-muted/70 px-3 py-2 text-center text-ink-primary"
              dangerouslySetInnerHTML={{ __html: html }}
            />
          );
        }

        if (block.kind === 'code') {
          return (
            <pre
              key={`b-${bIdx}`}
              className="overflow-x-auto rounded-lg border border-border bg-surface-muted px-3 py-2 font-mono text-[11px] text-ink-primary"
            >
              <code>{block.content}</code>
            </pre>
          );
        }

        if (block.kind === 'heading') {
          if (block.level === 1) {
            return (
              <h4
                key={`b-${bIdx}`}
                className="font-serif text-[15px] font-semibold text-ink-primary"
              >
                {renderInlineTokens(block.content, nodeLookup, onJumpToNode, `h1-${bIdx}`)}
              </h4>
            );
          }
          if (block.level === 2) {
            return (
              <h5
                key={`b-${bIdx}`}
                className="font-serif text-[13.5px] font-semibold text-ink-primary"
              >
                {renderInlineTokens(block.content, nodeLookup, onJumpToNode, `h2-${bIdx}`)}
              </h5>
            );
          }
          return (
            <h6
              key={`b-${bIdx}`}
              className="font-mono text-[11px] font-semibold uppercase tracking-wider text-ink-primary"
            >
              {renderInlineTokens(block.content, nodeLookup, onJumpToNode, `h3-${bIdx}`)}
            </h6>
          );
        }

        if (block.kind === 'quote') {
          return (
            <blockquote
              key={`b-${bIdx}`}
              className="border-l-2 border-[#38E8FF]/60 pl-3 font-serif italic text-ink-secondary"
            >
              {block.lines.map((line, lIdx) => (
                <p key={`q-${bIdx}-${lIdx}`}>
                  {renderInlineTokens(line, nodeLookup, onJumpToNode, `q-${bIdx}-${lIdx}`)}
                </p>
              ))}
            </blockquote>
          );
        }

        if (block.kind === 'list') {
          return (
            <ul key={`b-${bIdx}`} className="list-disc space-y-1 pl-4">
              {block.items.map((item, iIdx) => (
                <li key={`li-${bIdx}-${iIdx}`}>
                  {renderInlineTokens(item, nodeLookup, onJumpToNode, `li-${bIdx}-${iIdx}`)}
                </li>
              ))}
            </ul>
          );
        }

        return (
          <p key={`b-${bIdx}`}>
            {renderInlineTokens(block.content, nodeLookup, onJumpToNode, `p-${bIdx}`)}
          </p>
        );
      })}
    </div>
  );
}
