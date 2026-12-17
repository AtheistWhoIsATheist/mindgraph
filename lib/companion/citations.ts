export type CitationSegment =
  | { kind: 'text'; text: string }
  | { kind: 'verified_pill'; nodeId: string; label: string }
  | { kind: 'unmapped_pill'; nodeId: string; label: string }
  | { kind: 'external_lineage' };

export interface BufferedCitationParseResult {
  segments: CitationSegment[];
  pendingBuffer: string;
}

const TOKEN_RE = /\[\[([^|\]]+)\|([^\]]+)\]\]|\[External Lineage\]/g;

/**
 * Buffered XSS-safe streaming citation parser:
 * - While streaming (isComplete === false), holds any trailing partial `[[...` or `[External...`
 *   token in `pendingBuffer` so chunk boundaries never flicker raw markup.
 * - Resolves every `[[node_id|Node Label]]` strictly against `validNodeIds`.
 * - Verified IDs become interactive `verified_pill` segments; unverified IDs become inert `unmapped_pill` segments.
 * - `[External Lineage]` becomes a provenance badge segment.
 * - Returns purely structured tokens for safe React rendering (zero raw HTML injection).
 */
export function parseBufferedCitations(
  rawText: string,
  isComplete: boolean,
  validNodeIds: ReadonlySet<string>,
): BufferedCitationParseResult {
  let processable = rawText;
  let pendingBuffer = '';

  if (!isComplete) {
    // Check for trailing incomplete `[[...` without closing `]]`
    const lastOpenPill = rawText.lastIndexOf('[[');
    if (lastOpenPill !== -1) {
      const closingAfter = rawText.indexOf(']]', lastOpenPill + 2);
      if (closingAfter === -1 && rawText.length - lastOpenPill <= 140) {
        processable = rawText.slice(0, lastOpenPill);
        pendingBuffer = rawText.slice(lastOpenPill);
      }
    }
    // Also buffer trailing lone `[` or partial `[External Lineage`
    if (!pendingBuffer) {
      const lastBracket = processable.lastIndexOf('[');
      if (lastBracket !== -1) {
        const tail = processable.slice(lastBracket);
        if (
          tail === '[' ||
          ('[External Lineage]'.startsWith(tail) && tail.length < '[External Lineage]'.length)
        ) {
          processable = processable.slice(0, lastBracket);
          pendingBuffer = tail;
        }
      }
    }
  }

  const segments: CitationSegment[] = [];
  let cursor = 0;
  TOKEN_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = TOKEN_RE.exec(processable)) !== null) {
    if (match.index > cursor) {
      segments.push({ kind: 'text', text: processable.slice(cursor, match.index) });
    }
    if (match[0] === '[External Lineage]') {
      segments.push({ kind: 'external_lineage' });
    } else {
      const nodeId = match[1].trim();
      const label = match[2].trim();
      if (validNodeIds.has(nodeId)) {
        segments.push({ kind: 'verified_pill', nodeId, label });
      } else {
        segments.push({ kind: 'unmapped_pill', nodeId, label });
      }
    }
    cursor = match.index + match[0].length;
  }

  if (cursor < processable.length) {
    segments.push({ kind: 'text', text: processable.slice(cursor) });
  }

  return { segments, pendingBuffer };
}
