import crypto from 'node:crypto';
import { NODE_TYPE_PREFIX, type EdgeType, type NodeType } from '../schema';

export interface SpanVerificationResult {
  ok: boolean;
  slice: string;
  start: number;
  end: number;
  offset_unit: 'unicode_codepoint_nfc';
  reason?: string;
}

/**
 * Canonical Offset Law (§2.2):
 * Normalize text to UTF-8 Unicode NFC before any offset computation or slicing.
 */
export function normalizeNFC(input: string): string {
  return input.normalize('NFC');
}

export function normalizeWhitespace(input: string): string {
  return normalizeNFC(input).replace(/\s+/g, ' ').trim();
}

/**
 * Splits an NFC string into Unicode scalar codepoints (handling surrogate pairs cleanly).
 */
export function toCodepoints(input: string): string[] {
  return Array.from(normalizeNFC(input));
}

export function codepointLength(input: string): number {
  return toCodepoints(input).length;
}

export function sliceByCodepoints(sourceText: string, start: number, end: number): string {
  const cps = toCodepoints(sourceText);
  return cps.slice(start, end).join('');
}

/**
 * Converts a zero-indexed Unicode NFC codepoint offset to a JS UTF-16 code-unit index
 * so browser React/DOM highlighters match multi-byte Greek, Sanskrit IAST, CJK, and supplementary scripts.
 */
export function codepointToUtf16Index(nfcText: string, cpIndex: number): number {
  let cp = 0;
  let u16 = 0;
  while (u16 < nfcText.length && cp < cpIndex) {
    const code = nfcText.codePointAt(u16)!;
    u16 += code > 0xffff ? 2 : 1;
    cp++;
  }
  return u16;
}

/**
 * Converts a JS UTF-16 code-unit index (e.g., from String.prototype.indexOf on NFC text)
 * into a canonical zero-indexed Unicode NFC codepoint offset.
 */
export function utf16ToCodepointIndex(nfcText: string, utf16Index: number): number {
  const bounded = Math.max(0, Math.min(utf16Index, nfcText.length));
  let cp = 0;
  let u16 = 0;
  while (u16 < bounded) {
    const code = nfcText.codePointAt(u16)!;
    u16 += code > 0xffff ? 2 : 1;
    cp++;
  }
  return cp;
}

/**
 * Finds a substring inside sourceText (normalized to NFC) and returns its canonical
 * half-open Unicode NFC codepoint range [start, end), or null if absent.
 */
export function findCodepointRange(
  sourceText: string,
  needle: string,
  fromCodepoint = 0,
): { start: number; end: number } | null {
  const nfcSource = normalizeNFC(sourceText);
  const nfcNeedle = normalizeNFC(needle);
  if (!nfcNeedle) return null;
  const fromU16 = codepointToUtf16Index(nfcSource, fromCodepoint);
  const idx = nfcSource.indexOf(nfcNeedle, fromU16);
  if (idx === -1) return null;
  const start = utf16ToCodepointIndex(nfcSource, idx);
  const end = start + codepointLength(nfcNeedle);
  return { start, end };
}

/**
 * Verifies that [start, end) is a valid, non-empty literal slice of NFC-normalized sourceText
 * in canonical unicode_codepoint_nfc index space (§2.2).
 * Never edits or repairs a quotation.
 */
export function verifySpan(
  sourceText: string,
  start: number,
  end: number,
  expectedText?: string,
): SpanVerificationResult {
  if (!Number.isInteger(start) || !Number.isInteger(end)) {
    return {
      ok: false,
      slice: '',
      start,
      end,
      offset_unit: 'unicode_codepoint_nfc',
      reason: 'Offsets must be integers',
    };
  }

  const cps = toCodepoints(sourceText);
  if (start < 0 || end <= start || end > cps.length) {
    return {
      ok: false,
      slice: '',
      start,
      end,
      offset_unit: 'unicode_codepoint_nfc',
      reason: `Codepoint offsets [${start}, ${end}) out of range for NFC length ${cps.length}`,
    };
  }

  const slice = cps.slice(start, end).join('');
  if (slice.trim().length === 0) {
    return {
      ok: false,
      slice: '',
      start,
      end,
      offset_unit: 'unicode_codepoint_nfc',
      reason: `Codepoint slice [${start}, ${end}) is empty after trimming`,
    };
  }

  if (expectedText !== undefined) {
    const normSlice = normalizeWhitespace(slice);
    const normExpected = normalizeWhitespace(expectedText);
    if (normSlice !== normExpected) {
      return {
        ok: false,
        slice,
        start,
        end,
        offset_unit: 'unicode_codepoint_nfc',
        reason: `Span mismatch at [${start}, ${end}) (${normExpected.length} expected, ${normSlice.length} sliced)`,
      };
    }
  }

  return {
    ok: true,
    slice,
    start,
    end,
    offset_unit: 'unicode_codepoint_nfc',
  };
}

export function sha256Hex(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

export function slugifyKey(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export function computeSourceId(sha256: string): string {
  return `src:${sha256.slice(0, 16)}`;
}

export function computeQuoteId(sourceId: string, start: number, end: number): string {
  const hash = sha256Hex(`${sourceId}|${start}|${end}`).slice(0, 16);
  return `qte:${hash}`;
}

export function computeNodeId(type: NodeType, canonicalKey: string): string {
  const prefix = NODE_TYPE_PREFIX[type];
  const slug = slugifyKey(canonicalKey);
  if (slug.length >= 3 && /^[a-z0-9-]+$/.test(slug)) {
    const disambig = sha256Hex(`${type}|${canonicalKey}`).slice(0, 6);
    return `${prefix}:${slug}-${disambig}`;
  }
  return `${prefix}:${sha256Hex(`${type}|${canonicalKey}`).slice(0, 16)}`;
}

/**
 * Unified Deterministic Edge Identity (§2.2 & EC-28):
 * One hash formula governs both storage IDs and pipeline idempotency keys.
 * SHA-256(source_sha | span_start | span_end | type | from | to)[0:16]
 */
export function computeEdgeId(
  sourceSha: string,
  spanStart: number,
  spanEnd: number,
  type: EdgeType,
  fromId: string,
  toId: string,
): string {
  const digest = sha256Hex(`${sourceSha}|${spanStart}|${spanEnd}|${type}|${fromId}|${toId}`);
  return `e:${digest.slice(0, 16)}`;
}

export function extractSurroundingContext(
  sourceText: string,
  start: number,
  end: number,
  radius = 200,
): { before: string; quote: string; after: string } {
  const cps = toCodepoints(sourceText);
  const safeStart = Math.max(0, Math.min(start, cps.length));
  const safeEnd = Math.max(safeStart, Math.min(end, cps.length));
  const ctxStart = Math.max(0, safeStart - radius);
  const ctxEnd = Math.min(cps.length, safeEnd + radius);
  return {
    before: cps.slice(ctxStart, safeStart).join(''),
    quote: cps.slice(safeStart, safeEnd).join(''),
    after: cps.slice(safeEnd, ctxEnd).join(''),
  };
}

export interface VerifiedSpanResult {
  readonly verified: true;
  readonly sourceId: string;
  readonly vaultSha256: string;
  readonly offsetUnit: 'unicode_codepoint_nfc';
  readonly cpStart: number;
  readonly cpEnd: number;
  readonly utf16Start: number;
  readonly utf16End: number;
  readonly utf8ByteStart: number;
  readonly utf8ByteEnd: number;
  readonly verbatimText: string;
}

export interface UnverifiedSpanResult {
  readonly verified: false;
  readonly reason:
    | 'vault_hash_mismatch'
    | 'invalid_bounds'
    | 'empty_or_whitespace_span'
    | 'anchor_mismatch';
  readonly detail: string;
}

/**
 * S02 Authoritative Triple-Coordinate Vault Span Verifier:
 * Verifies raw SHA-256 against the immutable Class 1 vault file, strips leading UTF-8 BOM,
 * projects to Unicode NFC codepoints [cpStart, cpEnd), and emits exact codepoint, UTF-16,
 * and UTF-8 byte coordinates (immune to surrogate-pair drift — EC-05, EC-14, EC-29).
 */
export async function sliceAndVerifySpan(params: {
  sourceId: string;
  vaultFilePath: string;
  expectedSha256: string;
  cpStart: number;
  cpEnd: number;
  expectedAnchorPrefix?: string;
}): Promise<VerifiedSpanResult | UnverifiedSpanResult> {
  const { readFile } = await import('node:fs/promises');
  const rawBuffer = await readFile(params.vaultFilePath);
  const actualSha256 = sha256Hex(rawBuffer);
  if (actualSha256 !== params.expectedSha256) {
    return {
      verified: false,
      reason: 'vault_hash_mismatch',
      detail: `Expected ${params.expectedSha256}, got ${actualSha256}`,
    };
  }

  const rawText = rawBuffer.toString('utf8').replace(/^\uFEFF/, '');
  const nfcText = normalizeNFC(rawText);
  const codepoints = Array.from(nfcText);

  if (
    !Number.isInteger(params.cpStart) ||
    !Number.isInteger(params.cpEnd) ||
    params.cpStart < 0 ||
    params.cpEnd > codepoints.length ||
    params.cpEnd <= params.cpStart
  ) {
    return {
      verified: false,
      reason: 'invalid_bounds',
      detail: `[${params.cpStart}, ${params.cpEnd}) outside [0, ${codepoints.length})`,
    };
  }

  const prefixText = codepoints.slice(0, params.cpStart).join('');
  const verbatimText = codepoints.slice(params.cpStart, params.cpEnd).join('');
  if (verbatimText.trim().length === 0) {
    return {
      verified: false,
      reason: 'empty_or_whitespace_span',
      detail: 'Span contains only whitespace',
    };
  }

  if (params.expectedAnchorPrefix) {
    const anchor = normalizeNFC(params.expectedAnchorPrefix).trim();
    if (anchor.length > 0 && !verbatimText.trim().startsWith(anchor)) {
      return {
        verified: false,
        reason: 'anchor_mismatch',
        detail: `Slice does not start with "${anchor.slice(0, 48)}"`,
      };
    }
  }

  const utf16Start = prefixText.length;
  const utf16End = utf16Start + verbatimText.length;
  const utf8ByteStart = Buffer.byteLength(prefixText, 'utf8');
  const utf8ByteEnd = utf8ByteStart + Buffer.byteLength(verbatimText, 'utf8');

  return {
    verified: true,
    sourceId: params.sourceId,
    vaultSha256: actualSha256,
    offsetUnit: 'unicode_codepoint_nfc',
    cpStart: params.cpStart,
    cpEnd: params.cpEnd,
    utf16Start,
    utf16End,
    utf8ByteStart,
    utf8ByteEnd,
    verbatimText,
  };
}
