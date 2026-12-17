'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, Copy, FileText, Link2, X } from 'lucide-react';
import { useActionFeedback } from '@/lib/ui/action-feedback';
import type { SourceReaderTarget } from './types';

interface SourceDetailPayload {
  source: {
    id: string;
    title: string;
    path: string;
    sha256: string;
    bytes: number;
    status: string;
    thinker_hint: string;
    tradition_hint: string;
    language: string;
    sampled: boolean;
    sampled_chars: number | null;
    total_chars: number | null;
  };
  rawText: string;
  quotes: Array<{
    id: string;
    start: number;
    end: number;
    text: string;
    verified: boolean;
  }>;
}

interface SourceReaderModalProps {
  target: SourceReaderTarget | null;
  onClose: () => void;
}

export default function SourceReaderModal({ target, onClose }: SourceReaderModalProps) {
  const { notify } = useActionFeedback();
  const [fetched, setFetched] = useState<{
    sourceId: string | null;
    payload: SourceDetailPayload | null;
    error: string | null;
  }>({ sourceId: null, payload: null, error: null });
  const [copied, setCopied] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);
  const highlightRef = useRef<HTMLElement | null>(null);

  const sourceId = target?.sourceId ?? null;
  const startOffset = target?.start;
  const endOffset = target?.end;

  useEffect(() => {
    if (!sourceId) return;
    let cancelled = false;

    fetch(`/api/source/${encodeURIComponent(sourceId)}`)
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || 'Could not read source from vault.');
        return json as SourceDetailPayload;
      })
      .then((payload) => {
        if (!cancelled) setFetched({ sourceId, payload, error: null });
      })
      .catch((err) => {
        if (!cancelled) {
          setFetched({
            sourceId,
            payload: null,
            error: err instanceof Error ? err.message : 'Failed to load source.',
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [sourceId]);

  const loading = Boolean(sourceId && fetched.sourceId !== sourceId);
  const data = sourceId && fetched.sourceId === sourceId ? fetched.payload : null;
  const error = sourceId && fetched.sourceId === sourceId ? fetched.error : null;

  useEffect(() => {
    if (data && highlightRef.current) {
      highlightRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [data, startOffset, endOffset]);

  if (!target) return null;

  const nfcText = data?.rawText ? data.rawText.normalize('NFC') : '';
  const codepoints = nfcText ? Array.from(nfcText) : [];
  const totalCodepoints = codepoints.length;

  const hasSpan =
    data != null &&
    typeof startOffset === 'number' &&
    typeof endOffset === 'number' &&
    startOffset >= 0 &&
    endOffset > startOffset &&
    endOffset <= totalCodepoints;

  let beforeSlice = '';
  let highlightedSlice = '';
  let afterSlice = '';
  if (hasSpan) {
    beforeSlice = codepoints.slice(0, startOffset!).join('');
    highlightedSlice = codepoints.slice(startOffset!, endOffset!).join('');
    afterSlice = codepoints.slice(endOffset!).join('');
  }

  const handleCopy = async () => {
    const toCopy = highlightedSlice || nfcText || '';
    if (!toCopy) return;
    try {
      await navigator.clipboard.writeText(toCopy);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
      notify({
        severity: 'success',
        title: hasSpan ? `Copied verified span (${startOffset}–${endOffset})` : 'Copied source text',
        dedupeKey: 'clipboard',
      });
    } catch {
      notify({
        severity: 'warning',
        title: 'Clipboard access blocked',
        dedupeKey: 'clipboard',
      });
    }
  };

  const handleCopyPath = async () => {
    const refStr = hasSpan
      ? `${data?.source.path ?? target.sourceId} [${startOffset}, ${endOffset})`
      : data?.source.path ?? target.sourceId;
    try {
      await navigator.clipboard.writeText(refStr);
      setCopiedPath(true);
      setTimeout(() => setCopiedPath(false), 1600);
      notify({
        severity: 'success',
        title: 'Copied source citation path',
        detail: refStr,
        dedupeKey: 'clipboard',
      });
    } catch {
      notify({
        severity: 'warning',
        title: 'Clipboard access blocked',
        dedupeKey: 'clipboard',
      });
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end nt-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Immutable Source Reader"
    >
      <div className="w-full max-w-2xl h-full nt-drawer-glass border-l border-border-strong flex flex-col shadow-xl">
        <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-border-subtle">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs text-ink-secondary">
              <FileText className="w-3.5 h-3.5 shrink-0" />
              <span className="font-mono-num truncate">
                {data?.source.path ?? target.sourceId}
              </span>
              {hasSpan && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-num text-accent-ink">
                    NFC codepoints [{startOffset}, {endOffset})
                  </span>
                </>
              )}
            </div>
            <h2 className="font-serif-display text-base font-semibold mt-1 text-ink-primary truncate">
              {data?.source.title ?? 'Loading immutable source…'}
            </h2>
            {data && (
              <p className="text-xs text-ink-muted mt-0.5 font-mono-num">
                sha256 {data.source.sha256.slice(0, 16)} · {data.source.bytes.toLocaleString()} bytes ·{' '}
                {data.source.status}
              </p>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {data && (
              <button
                type="button"
                onClick={handleCopyPath}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium border border-border-subtle rounded-md bg-surface text-ink-primary hover:bg-surface-hover hover:border-border-strong active:scale-[0.98] transition-all whitespace-nowrap"
              >
                {copiedPath ? (
                  <Check className="w-3.5 h-3.5 text-teal" />
                ) : (
                  <Link2 className="w-3.5 h-3.5" />
                )}
                {copiedPath ? 'Copied ✓' : 'Copy path'}
              </button>
            )}
            {data && nfcText && (
              <button
                type="button"
                data-testid="source-reader-copy-btn"
                onClick={handleCopy}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-border-subtle rounded-md bg-surface text-ink-primary hover:bg-surface-hover hover:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent active:scale-[0.98] transition-all whitespace-nowrap"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-teal" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? 'Copied ✓' : hasSpan ? 'Copy span' : 'Copy text'}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close source reader"
              className="p-2 rounded-md text-ink-secondary hover:text-ink-primary hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent active:scale-[0.96] transition-all"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5">
          {loading && (
            <p className="text-sm text-ink-secondary">
              Reading immutable source from vault…
            </p>
          )}
          {error && (
            <div className="p-4 border border-danger/35 bg-danger/8 rounded-md text-sm text-danger">
              {error}
            </div>
          )}
          {data && !loading && (
            <>
              {data.source.sampled && (
                <div className="mb-4 p-3 border border-border-subtle bg-surface-hover rounded-md text-xs text-ink-secondary">
                  Sampled extraction notice: model read the first{' '}
                  <span className="font-mono-num text-ink-primary">
                    {data.source.sampled_chars?.toLocaleString()}
                  </span>{' '}
                  of{' '}
                  <span className="font-mono-num text-ink-primary">
                    {data.source.total_chars?.toLocaleString()}
                  </span>{' '}
                  Unicode NFC codepoints. Full immutable text is shown below.
                </div>
              )}

              {nfcText ? (
                <pre className="whitespace-pre-wrap font-sans text-sm leading-7 text-ink-primary max-w-prose">
                  {hasSpan ? (
                    <>
                      <span>{beforeSlice}</span>
                      <mark
                        ref={highlightRef}
                        className="nt-highlight-mark px-0.5 rounded-sm"
                      >
                        {highlightedSlice}
                      </mark>
                      <span>{afterSlice}</span>
                    </>
                  ) : (
                    nfcText
                  )}
                </pre>
              ) : (
                <p className="text-sm text-ink-secondary">
                  No plain-text layer is available for this source ({data.source.status}).
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
