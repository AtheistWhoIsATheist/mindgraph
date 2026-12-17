import { APP_CONFIG } from '../config';
import { codepointLength, normalizeNFC, sha256Hex, utf16ToCodepointIndex } from './verify';

export interface TextSegment {
  index: number;
  start: number;
  end: number;
  heading_path: string;
  text: string;
  seg_hash: string;
}

export type SegmentDeficiency = 'ocr_required' | 'too_short' | 'multilingual' | null;

export interface SegmentationResult {
  segments: TextSegment[];
  deficiency: SegmentDeficiency;
  deficiencyReason: string | null;
  detectedScripts: string[];
  totalChars: number;
}

/**
 * Detects whether a raw buffer appears to be a scanned PDF lacking a text layer
 * or binary media that cannot be read cleanly as UTF-8 text.
 */
export function detectBinaryOrScannedPdf(buffer: Buffer, mediaType: string): {
  refuse: boolean;
  status?: 'ocr_required' | 'refused';
  reason?: string;
} {
  const head = buffer.subarray(0, 1024).toString('latin1');
  const isPdf = mediaType === 'application/pdf' || head.startsWith('%PDF-');
  if (isPdf) {
    // Check if PDF contains readable text operators (BT ... ET with Tj/TJ)
    const sample = buffer.subarray(0, Math.min(buffer.length, 250_000)).toString('latin1');
    const hasTextLayer = /\bBT\b[\s\S]{1,4000}?\b(Tj|TJ)\b/.test(sample);
    if (!hasTextLayer) {
      return {
        refuse: true,
        status: 'ocr_required',
        reason: `PDF (${buffer.length.toLocaleString()} bytes) has no detectable text layer; OCR required before extraction.`,
      };
    }
    // Even if a text layer marker exists, we do not run unverified PDF OCR/decoding here unless plain text is extracted cleanly
    return {
      refuse: true,
      status: 'ocr_required',
      reason: `PDF (${buffer.length.toLocaleString()} bytes) requires plain-text export or verified OCR layer to guarantee exact byte offsets.`,
    };
  }

  // Check for NUL bytes indicating unsupported binary file
  const probeLen = Math.min(buffer.length, 4096);
  let nulCount = 0;
  for (let i = 0; i < probeLen; i++) {
    if (buffer[i] === 0) nulCount++;
  }
  if (nulCount > 0) {
    return {
      refuse: true,
      status: 'refused',
      reason: `Unsupported binary payload (${mediaType || 'application/octet-stream'}, ${buffer.length.toLocaleString()} bytes).`,
    };
  }

  return { refuse: false };
}

function detectScripts(text: string): string[] {
  const scripts: string[] = [];
  if (/[A-Za-z]/.test(text)) scripts.push('Latin');
  if (/[\u0370-\u03FF]/.test(text)) scripts.push('Greek');
  if (/[\u3040-\u30FF\u4E00-\u9FFF]/.test(text)) scripts.push('CJK');
  if (/[\u0900-\u097F]/.test(text)) scripts.push('Devanagari');
  if (/[\u0600-\u06FF]/.test(text)) scripts.push('Arabic');
  if (/[\u0400-\u04FF]/.test(text)) scripts.push('Cyrillic');
  return scripts;
}

/**
 * Deterministic Stage 2 segmentation preserving canonical UTF-8 Unicode NFC codepoint offsets
 * [start, end) and Markdown/section heading paths (§2.2).
 */
export function segmentText(sourceText: string): SegmentationResult {
  const nfcText = normalizeNFC(sourceText);
  const totalChars = codepointLength(nfcText);
  const trimmedLen = codepointLength(nfcText.trim());
  const detectedScripts = detectScripts(nfcText);

  if (trimmedLen < APP_CONFIG.MIN_SOURCE_CHARS) {
    return {
      segments: [],
      deficiency: 'too_short',
      deficiencyReason: `Source contains ${trimmedLen} extractable codepoints (minimum ${APP_CONFIG.MIN_SOURCE_CHARS} required).`,
      detectedScripts,
      totalChars,
    };
  }

  const segments: TextSegment[] = [];
  const headingStack: Array<{ level: number; title: string }> = [];

  // Split into blocks separated by one or more blank lines, converting matches to NFC codepoint offsets
  const blockRegex = /[^\n]+(?:\n(?!\s*\n)[^\n]+)*/g;
  let match: RegExpExecArray | null;
  let segIndex = 0;

  while ((match = blockRegex.exec(nfcText)) !== null) {
    const rawBlock = match[0];
    const start = utf16ToCodepointIndex(nfcText, match.index);
    const end = utf16ToCodepointIndex(nfcText, match.index + rawBlock.length);
    const firstLine = rawBlock.split('\n')[0].trim();

    // Update heading path if this block is a Markdown heading
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(firstLine);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const title = headingMatch[2].trim();
      while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) {
        headingStack.pop();
      }
      headingStack.push({ level, title });

      if (!rawBlock.includes('\n')) {
        continue;
      }
    }

    const headingPath =
      headingStack.length > 0 ? headingStack.map((h) => h.title).join(' / ') : 'Document Root';

    segments.push({
      index: segIndex++,
      start,
      end,
      heading_path: headingPath,
      text: rawBlock,
      seg_hash: sha256Hex(rawBlock).slice(0, 16),
    });
  }

  const isMultilingual = detectedScripts.length >= 3;

  return {
    segments,
    deficiency: isMultilingual ? 'multilingual' : null,
    deficiencyReason: isMultilingual
      ? `Interleaved scripts detected (${detectedScripts.join(', ')}); language-specific quote fidelity preserved verbatim.`
      : null,
    detectedScripts,
    totalChars,
  };
}
