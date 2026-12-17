'use client';

import { useEffect, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { useActionFeedback } from '@/lib/ui/action-feedback';

interface DocsPayload {
  schemaVersion: string;
  directiveVersion?: string;
  invariantCount?: number;
  documents: Array<{ id: string; filename: string; content: string }>;
  enumerationDump: {
    allowedNodeTypes: string[];
    allowedEdgeTypes: string[];
    nodeTypeCounts: Record<string, number>;
    edgeTypeCounts: Record<string, number>;
    invalidNodeTypes: string[];
    invalidEdgeTypes: string[];
    conformant: boolean;
  };
}

export default function DocsSurface() {
  const { notify } = useActionFeedback();
  const [payload, setPayload] = useState<DocsPayload | null>(null);
  const [activeDocId, setActiveDocId] = useState('agents');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/docs')
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || 'Could not load project notes.');
        return json as DocsPayload;
      })
      .then((data) => {
        if (!cancelled) setPayload(data);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load docs.');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const activeDoc = payload?.documents.find((d) => d.id === activeDocId) ?? payload?.documents[0];

  const handleCopyDoc = async () => {
    if (!activeDoc) return;
    try {
      await navigator.clipboard.writeText(activeDoc.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
      notify({
        severity: 'success',
        title: `Copied ${activeDoc.filename}`,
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
    <div className="max-w-6xl mx-auto px-6 py-8 space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-6 border-b border-border-subtle">
        <div>
          <h1 className="font-serif-display text-2xl font-semibold text-ink-primary">
            Project Notes &amp; Schema Conformance
          </h1>
          <p className="text-sm text-ink-secondary mt-1 max-w-2xl">
            Read directly from the repository documentation files and verified live against the
            running SQLite store so documentation reflects the system that exists.
          </p>
        </div>
        {payload && (
          <div className="text-xs font-mono-num text-ink-muted shrink-0">
            schema {payload.schemaVersion} · {payload.invariantCount ?? 10} invariants · live dump{' '}
            <strong
              className={
                payload.enumerationDump.conformant
                  ? 'text-success'
                  : 'text-danger'
              }
            >
              {payload.enumerationDump.conformant ? 'CONFORMANT' : 'DRIFT DETECTED'}
            </strong>
          </div>
        )}
      </div>

      {error && (
        <div className="p-4 rounded-md border border-danger/35 bg-danger/10 text-sm text-danger">
          {error}
        </div>
      )}

      {!payload && !error && (
        <p className="text-sm text-ink-secondary">
          Loading repository documentation and live enumeration dump…
        </p>
      )}

      {payload && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Left 8 cols: Live Repo Docs */}
          <section className="lg:col-span-8 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-md bg-surface-hover border border-border-subtle">
                {payload.documents.map((doc) => (
                  <button
                    key={doc.id}
                    type="button"
                    onClick={() => {
                      setActiveDocId(doc.id);
                      notify({
                        severity: 'info',
                        title: `Viewing ${doc.filename}`,
                        dedupeKey: 'docs-switch',
                      });
                    }}
                    className={`px-3 py-1.5 text-xs font-mono-num rounded active:scale-[0.98] transition-all whitespace-nowrap ${
                      activeDoc?.id === doc.id
                        ? 'bg-surface text-accent-ink font-medium shadow-xs'
                        : 'text-ink-secondary hover:text-ink-primary'
                    }`}
                  >
                    {doc.filename}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href="/api/export/sft?format=jsonl"
                  download="mindgraph-sft-archive.jsonl"
                  onClick={() =>
                    notify({
                      severity: 'success',
                      title: 'Downloading verified SFT archive (.jsonl)',
                      dedupeKey: 'sft-export',
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-border-subtle rounded-md bg-surface text-ink-primary hover:bg-surface-hover active:scale-[0.98] transition-all whitespace-nowrap"
                >
                  Export SFT (.jsonl)
                </a>
                <a
                  href="/api/export/sft?format=md"
                  download="mindgraph-dialectical-archive.md"
                  onClick={() =>
                    notify({
                      severity: 'success',
                      title: 'Downloading dialectical archive (.md)',
                      dedupeKey: 'md-export',
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-border-subtle rounded-md bg-surface text-ink-primary hover:bg-surface-hover active:scale-[0.98] transition-all whitespace-nowrap"
                >
                  Archive (.md)
                </a>
                {activeDoc && (
                  <button
                    type="button"
                    onClick={handleCopyDoc}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-border-subtle rounded-md bg-surface text-ink-primary hover:bg-surface-hover active:scale-[0.98] transition-all whitespace-nowrap"
                  >
                    {copied ? (
                      <Check className="w-3.5 h-3.5 text-teal" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    {copied ? 'Copied ✓' : 'Copy doc'}
                  </button>
                )}
              </div>
            </div>

            {activeDoc && (
              <div className="border border-border-subtle rounded-md bg-surface p-6">
                <pre className="whitespace-pre-wrap font-sans text-sm leading-7 text-ink-primary max-w-prose">
                  {activeDoc.content}
                </pre>
              </div>
            )}
          </section>

          {/* Right 4 cols: Live Store Enumeration Dump */}
          <aside className="lg:col-span-4 border border-border-subtle rounded-md bg-surface p-5 space-y-5 text-xs">
            <div>
              <h2 className="text-sm font-semibold text-ink-primary">
                Live Enumeration Dump
              </h2>
              <p className="text-ink-secondary mt-1">
                Counts queried directly from SQLite against closed v{payload.schemaVersion}{' '}
                enumerations.
              </p>
            </div>

            <div className="space-y-1.5">
              <div className="font-medium text-ink-secondary">
                Node Types ({payload.enumerationDump.allowedNodeTypes.length} allowed)
              </div>
              <ul className="divide-y divide-border-subtle font-mono-num">
                {payload.enumerationDump.allowedNodeTypes.map((nt) => (
                  <li key={nt} className="py-1 flex justify-between">
                    <span className="text-ink-primary">{nt}</span>
                    <span className="text-ink-muted">
                      {payload.enumerationDump.nodeTypeCounts[nt] ?? 0}
                    </span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="space-y-1.5 pt-3 border-t border-border-subtle">
              <div className="font-medium text-ink-secondary">
                Edge Types ({payload.enumerationDump.allowedEdgeTypes.length} allowed)
              </div>
              <ul className="divide-y divide-border-subtle font-mono-num">
                {payload.enumerationDump.allowedEdgeTypes.map((et) => (
                  <li key={et} className="py-1 flex justify-between">
                    <span className="text-ink-primary">{et}</span>
                    <span className="text-ink-muted">
                      {payload.enumerationDump.edgeTypeCounts[et] ?? 0}
                    </span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="space-y-2 pt-3 border-t border-border-subtle">
              <div className="font-medium text-ink-secondary">
                Verified Dialectical Exports
              </div>
              <p className="text-ink-muted leading-relaxed">
                Download evidence-anchored assertions sliced directly from immutable vault sources.
              </p>
              <div className="flex flex-wrap gap-2 pt-1">
                <a
                  href="/api/export/sft?format=jsonl"
                  download="mindgraph-sft-archive.jsonl"
                  onClick={() =>
                    notify({
                      severity: 'success',
                      title: 'Downloading verified SFT archive (.jsonl)',
                      dedupeKey: 'sft-export',
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-border-subtle bg-surface-hover text-ink-primary hover:border-border-strong active:scale-[0.98] transition-all font-medium whitespace-nowrap"
                >
                  Export SFT (.jsonl)
                </a>
                <a
                  href="/api/export/sft?format=md"
                  download="mindgraph-dialectical-archive.md"
                  onClick={() =>
                    notify({
                      severity: 'success',
                      title: 'Downloading dialectical archive (.md)',
                      dedupeKey: 'md-export',
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-border-subtle bg-surface-hover text-ink-primary hover:border-border-strong active:scale-[0.98] transition-all font-medium whitespace-nowrap"
                >
                  Archive (.md)
                </a>
              </div>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
