/**
 * R3 — Hallucination, Provenance & Security Filter.
 * Centralized XSS/HTML stripping, URL scheme validation, numeric metric guards,
 * human-readable display label cleanup, and provenance span verification.
 */

const BLOCKED_TAG_BLOCKS = /<(script|style|iframe|object|embed|svg|math)[^>]*>[\s\S]*?<\/\1>/gi;
const ANY_HTML_TAG = /<\/?[a-z][^>]*>/gi;
const INLINE_EVENT_ATTR = /\bon[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/**
 * Cryptic internal alphanumeric IDs banned from user-facing display labels
 * (e.g., `L-54`, `L1Report`, `l2Phenom`, `l5Onto`).
 */
const CRYPTIC_PREFIX_PATTERN = /^(?:[Ll]-?\d+[A-Za-z]*|[Ll]\d+[A-Z][A-Za-z0-9_-]*)(?:\s*[:\-–—]\s*|\s+)/;
const STANDALONE_CRYPTIC_CODE = /^(?:[Ll]-?\d+|[Ll]\d+[A-Z][a-zA-Z0-9]*)$/;

const SAFE_URL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

export function sanitizeText(raw: unknown, fallback = ''): string {
  if (typeof raw !== 'string') {
    if (raw == null) return fallback;
    raw = String(raw);
  }
  const str = (raw as string)
    .normalize('NFC')
    .replace(CONTROL_CHARS, '')
    .replace(BLOCKED_TAG_BLOCKS, ' ')
    .replace(INLINE_EVENT_ATTR, ' ')
    .replace(ANY_HTML_TAG, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return str.length > 0 ? str : fallback;
}

export function formatDisplayLabel(raw: unknown, fallback = 'Untitled Concept'): string {
  const cleaned = sanitizeText(raw, '');
  if (!cleaned) return fallback;

  const stripped = cleaned.replace(CRYPTIC_PREFIX_PATTERN, '').trim();
  if (stripped.length > 0 && !STANDALONE_CRYPTIC_CODE.test(stripped)) {
    return stripped;
  }
  if (STANDALONE_CRYPTIC_CODE.test(cleaned)) {
    return fallback;
  }
  return cleaned;
}

export function sanitizeUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.replace(CONTROL_CHARS, '').trim();
  if (!trimmed) return null;

  // Decode obfuscated whitespace/tabs before scheme inspection
  const compact = trimmed.replace(/\s+/g, '');
  const lower = compact.toLowerCase();

  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('vbscript:') ||
    lower.startsWith('data:') ||
    lower.startsWith('file:')
  ) {
    return null;
  }

  // Allow safe relative paths and fragment anchors (reject protocol-relative `//evil.com`)
  if (
    (trimmed.startsWith('/') && !trimmed.startsWith('//')) ||
    trimmed.startsWith('#') ||
    trimmed.startsWith('./') ||
    trimmed.startsWith('../')
  ) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    if (!SAFE_URL_PROTOCOLS.has(parsed.protocol)) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function sanitizeMetric(
  value: unknown,
  fallback = 0,
  min = -Number.MAX_SAFE_INTEGER,
  max = Number.MAX_SAFE_INTEGER,
): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || Number.isNaN(num)) {
    return fallback;
  }
  if (num < min) return min;
  if (num > max) return max;
  return num;
}

export function escapeXml(raw: unknown): string {
  return sanitizeText(raw, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export interface ProvenanceSpanCheck {
  verified: boolean;
  quarantinedReason: string | null;
  sourcePath: string;
  start: number;
  end: number;
  excerpt: string;
}

/**
 * Validates that a quote/citation carries a real sourcePath and finite [start, end)
 * bounds; optionally verifies exact substring match against immutable vault text.
 */
export function verifyProvenanceSpan(input: {
  sourcePath?: string | null;
  start?: number | null;
  end?: number | null;
  quoteText?: string | null;
  vaultText?: string | null;
}): ProvenanceSpanCheck {
  const sourcePath = sanitizeText(input.sourcePath, '');
  const start = sanitizeMetric(input.start, -1);
  const end = sanitizeMetric(input.end, -1);
  const excerpt = sanitizeText(input.quoteText, '');

  if (!sourcePath) {
    return {
      verified: false,
      quarantinedReason: 'Missing source path',
      sourcePath: '',
      start: 0,
      end: 0,
      excerpt,
    };
  }

  if (start < 0 || end <= start || !Number.isInteger(start) || !Number.isInteger(end)) {
    return {
      verified: false,
      quarantinedReason: 'Invalid or non-integer span bounds',
      sourcePath,
      start: Math.max(0, Math.floor(start)),
      end: Math.max(0, Math.floor(end)),
      excerpt,
    };
  }

  if (typeof input.vaultText === 'string') {
    const codepoints = Array.from(input.vaultText.normalize('NFC'));
    if (end > codepoints.length) {
      return {
        verified: false,
        quarantinedReason: 'Span exceeds source codepoint length',
        sourcePath,
        start,
        end,
        excerpt,
      };
    }
    const sliced = sanitizeText(codepoints.slice(start, end).join(''), '');
    if (excerpt && sliced !== excerpt) {
      return {
        verified: false,
        quarantinedReason: 'Quoted text diverges from immutable source slice',
        sourcePath,
        start,
        end,
        excerpt: sliced,
      };
    }
    return {
      verified: true,
      quarantinedReason: null,
      sourcePath,
      start,
      end,
      excerpt: sliced || excerpt,
    };
  }

  return {
    verified: Boolean(excerpt),
    quarantinedReason: excerpt ? null : 'Empty citation excerpt',
    sourcePath,
    start,
    end,
    excerpt,
  };
}
