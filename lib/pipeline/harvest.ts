import {
  computeQuoteId,
  normalizeNFC,
  utf16ToCodepointIndex,
  verifySpan,
} from './verify';

export interface HarvestedQuote {
  id: string;
  source_id: string;
  start: number;
  end: number;
  text: string;
  verified: boolean;
  kind: 'blockquote' | 'quoted_sentence' | 'marked_passage';
}

/**
 * Stage 3 — Deterministic quote harvesting (Canonical Offset Law: unicode_codepoint_nfc).
 * Runs before any model call so every corpus source yields verified evidence
 * even when generative extraction is offline.
 */
export function harvestQuotes(sourceId: string, sourceText: string): HarvestedQuote[] {
  const nfcText = normalizeNFC(sourceText);
  const candidates: Array<{
    start: number;
    end: number;
    kind: HarvestedQuote['kind'];
  }> = [];

  // 1. Markdown block quotations (lines starting with "> ")
  const blockquoteRegex = /(?:^|\n)((?:>[ \t]?[^\n]*(?:\n|$))+)/g;
  let m: RegExpExecArray | null;
  while ((m = blockquoteRegex.exec(nfcText)) !== null) {
    const fullStartU16 = m.index + (m[0].startsWith('\n') ? 1 : 0);
    const raw = m[1].replace(/\n+$/, '');
    let startU16 = fullStartU16;
    const endU16 = fullStartU16 + raw.length;
    const leadingMarker = /^>[ \t]*/.exec(raw);
    if (leadingMarker && !raw.includes('\n>')) {
      startU16 += leadingMarker[0].length;
    }
    const start = utf16ToCodepointIndex(nfcText, startU16);
    const end = utf16ToCodepointIndex(nfcText, endU16);
    if (end - start >= 24) {
      candidates.push({ start, end, kind: 'blockquote' });
    }
  }

  // 2. Owner-marked passages: [[...]]
  const markedRegex = /\[\[([\s\S]{15,1200}?)\]\]/g;
  while ((m = markedRegex.exec(nfcText)) !== null) {
    const startU16 = m.index + 2;
    const endU16 = startU16 + m[1].length;
    candidates.push({
      start: utf16ToCodepointIndex(nfcText, startU16),
      end: utf16ToCodepointIndex(nfcText, endU16),
      kind: 'marked_passage',
    });
  }

  // 3. Explicit quotation marks: "..." or “...” or «...» (24..800 chars)
  const quotedRegex = /(?:"([^"\n]{24,800})"|“([^”\n]{24,800})”|«([^»\n]{24,800})»)/g;
  while ((m = quotedRegex.exec(nfcText)) !== null) {
    const inner = m[1] ?? m[2] ?? m[3] ?? '';
    const startU16 = m.index + 1;
    const endU16 = startU16 + inner.length;
    candidates.push({
      start: utf16ToCodepointIndex(nfcText, startU16),
      end: utf16ToCodepointIndex(nfcText, endU16),
      kind: 'quoted_sentence',
    });
  }

  // Sort by start offset and deduplicate overlapping spans
  candidates.sort((a, b) => a.start - b.start || b.end - a.end);

  const results: HarvestedQuote[] = [];
  const seenKeys = new Set<string>();

  for (const cand of candidates) {
    const overlapsExisting = results.some(
      (existing) => cand.start >= existing.start && cand.end <= existing.end,
    );
    if (overlapsExisting) continue;

    const check = verifySpan(nfcText, cand.start, cand.end);
    if (!check.ok) continue;

    const id = computeQuoteId(sourceId, check.start, check.end);
    if (seenKeys.has(id)) continue;
    seenKeys.add(id);

    results.push({
      id,
      source_id: sourceId,
      start: check.start,
      end: check.end,
      text: check.slice,
      verified: true,
      kind: cand.kind,
    });
  }

  return results;
}
