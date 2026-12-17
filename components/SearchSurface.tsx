'use client';

import { useState } from 'react';
import { Check, Copy, Loader2, Search } from 'lucide-react';
import type { AnswerContractResult, LocateHit, TraverseEdgeGroup } from '@/lib/retrieval';
import { useActionFeedback } from '@/lib/ui/action-feedback';
import type { SourceReaderTarget, WorkspaceState } from './types';

interface SearchSurfaceProps {
  state: WorkspaceState;
  initialMode?: 'locate' | 'traverse' | 'answer';
  initialQuery?: string;
  onOpenSource: (target: SourceReaderTarget) => void;
}

export default function SearchSurface({
  state,
  initialMode,
  initialQuery,
  onOpenSource,
}: SearchSurfaceProps) {
  const { notify } = useActionFeedback();
  const [mode, setMode] = useState<'locate' | 'traverse' | 'answer'>(initialMode ?? 'locate');
  const [query, setQuery] = useState(initialMode === 'traverse' ? '' : (initialQuery ?? ''));
  const [selectedNodeId, setSelectedNodeId] = useState(() =>
    initialMode === 'traverse' && initialQuery
      ? initialQuery
      : state.nodes.find((n) => n.type === 'aporia' || n.type === 'thinker')?.id ??
        state.nodes[0]?.id ??
        '',
  );
  const [depth, setDepth] = useState<1 | 2 | 3>(2);
  const [gate, setGate] = useState<'auto' | 'fast' | 'deep'>('auto');
  const [historicalNeutral, setHistoricalNeutral] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [locateResult, setLocateResult] = useState<{
    query: string;
    hits: LocateHit[];
    searchedSources: number;
    unsearchableSources: number;
  } | null>(null);

  const [traverseResult, setTraverseResult] = useState<{
    rootNode: { id: string; label: string; type: string } | null;
    depth: 1 | 2 | 3;
    bounded: boolean;
    boundedNote: string | null;
    groups: TraverseEdgeGroup[];
    totalEdgesReached: number;
  } | null>(null);

  const [answerResult, setAnswerResult] = useState<AnswerContractResult | null>(null);

  const conceptualNodes = state.nodes.filter(
    (n) => n.type !== 'quote' && n.type !== 'source' && n.type !== 'decision',
  );

  const runSearch = async (e?: React.FormEvent, overrideQuery?: string) => {
    if (e) e.preventDefault();
    if (loading) return;
    setLoading(true);
    setError(null);
    const activeQuery = overrideQuery ?? query;
    const t0 = performance.now();

    try {
      const body =
        mode === 'traverse'
          ? { mode, nodeId: selectedNodeId, depth }
          : mode === 'answer'
            ? { mode, query: activeQuery, gate, historicalNeutral }
            : { mode, query: activeQuery };

      const res = await fetch('/api/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Search request failed.');

      const elapsedMs = Math.max(1, Math.round(performance.now() - t0));

      if (mode === 'locate') {
        setLocateResult(json.result);
        const count = Array.isArray(json.result?.hits) ? json.result.hits.length : 0;
        notify({
          severity: count > 0 ? 'success' : 'info',
          title: `Found ${count} verified span${count === 1 ? '' : 's'} in ${elapsedMs}ms`,
          dedupeKey: 'search-run',
        });
      }
      if (mode === 'traverse') {
        setTraverseResult(json.result);
        const total = Number(json.result?.totalEdgesReached ?? 0);
        notify({
          severity: 'success',
          title: `Traversed ${total} edge${total === 1 ? '' : 's'} in ${elapsedMs}ms`,
          dedupeKey: 'search-run',
        });
      }
      if (mode === 'answer') {
        setAnswerResult(json.result);
        const status = String(json.result?.status ?? 'answered');
        notify({
          severity: status === 'refused' ? 'warning' : 'success',
          title:
            status === 'refused'
              ? `Refusal returned (${elapsedMs}ms)`
              : `Grounded answer ready in ${elapsedMs}ms`,
          detail:
            status === 'refused'
              ? 'No verified span in the corpus supported this question.'
              : `${json.result?.evidence?.length ?? 0} verified evidence span(s) attached.`,
          dedupeKey: 'search-run',
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Search failed.';
      setError(msg);
      notify({
        severity: 'error',
        title: 'Search failed',
        detail: msg,
        dedupeKey: 'search-run',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleCopyQuote = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(key);
      setTimeout(() => setCopiedId(null), 1600);
      notify({
        severity: 'success',
        title: 'Copied verified quote',
        dedupeKey: 'clipboard',
      });
    } catch {
      notify({
        severity: 'warning',
        title: 'Clipboard access blocked by browser',
        dedupeKey: 'clipboard',
      });
    }
  };

  return (
    <div className="max-w-5xl mx-auto px-6 py-8 space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-6 border-b border-border-subtle">
        <div>
          <h1 className="font-serif-display text-2xl font-semibold text-ink-primary">
            Search &amp; Retrieval
          </h1>
          <p className="text-sm text-ink-secondary mt-1 max-w-2xl">
            Retrieval returns what is written; synthesis is strictly separated and labelled.
            Questions unsupported by registered sources return an explicit refusal.
          </p>
        </div>

        <div
          className="inline-flex items-center p-1 rounded-md bg-surface-hover border border-border-subtle shrink-0"
          role="tablist"
          aria-label="Search modes"
        >
          {(
            [
              ['locate', 'Locate'],
              ['traverse', 'Traverse'],
              ['answer', 'Answer'],
            ] as const
          ).map(([m, label]) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={mode === m}
              onClick={() => {
                setMode(m);
                setError(null);
              }}
              className={`px-3.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                mode === m
                  ? 'bg-surface text-accent-ink shadow-xs'
                  : 'text-ink-secondary hover:text-ink-primary'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Mode-specific query bar */}
      <form
        onSubmit={runSearch}
        className="border border-border-subtle rounded-md bg-surface p-5 space-y-4"
      >
        {mode === 'traverse' ? (
          <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
            <div className="md:col-span-7">
              <label
                htmlFor="traverse-node-select"
                className="block text-xs font-medium text-ink-secondary mb-1"
              >
                Starting node
              </label>
              <select
                id="traverse-node-select"
                value={selectedNodeId}
                onChange={(e) => setSelectedNodeId(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-md border border-border-subtle bg-canvas text-ink-primary focus:outline-none focus:border-accent"
              >
                {conceptualNodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.label} ({n.type})
                  </option>
                ))}
              </select>
            </div>
            <div className="md:col-span-3">
              <label
                htmlFor="traverse-depth-select"
                className="block text-xs font-medium text-ink-secondary mb-1"
              >
                Hop depth
              </label>
              <select
                id="traverse-depth-select"
                value={depth}
                onChange={(e) => setDepth(Number(e.target.value) as 1 | 2 | 3)}
                className="w-full px-3 py-2 text-sm rounded-md border border-border-subtle bg-canvas text-ink-primary focus:outline-none focus:border-accent"
              >
                <option value={1}>1-hop</option>
                <option value={2}>2-hop</option>
                <option value={3}>3-hop (bounded)</option>
              </select>
            </div>
            <div className="md:col-span-2">
              <button
                type="submit"
                disabled={loading || !selectedNodeId}
                className="w-full py-2 px-4 text-xs font-medium rounded-md bg-accent text-accent-on hover:opacity-90 disabled:opacity-50 whitespace-nowrap"
              >
                {loading ? 'Traversing…' : 'Traverse'}
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-col sm:flex-row gap-3">
              <div className="flex-1">
                <label htmlFor="search-query-input" className="sr-only">
                  {mode === 'locate' ? 'Exact phrase or terms to locate' : 'Question for the corpus'}
                </label>
                <input
                  id="search-query-input"
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={
                    mode === 'locate'
                      ? 'Locate verbatim spans (e.g. "horizon that withdraws" or "dependent origination")'
                      : 'Ask a question (e.g. "How does Nishitani critique Heidegger?" or test refusal with "quantum computing")'
                  }
                  className="w-full px-3.5 py-2 text-sm rounded-md border border-border-subtle bg-canvas text-ink-primary placeholder:text-ink-muted focus:outline-none focus:border-accent"
                />
              </div>
              <button
                type="submit"
                disabled={loading}
                className="inline-flex items-center justify-center gap-1.5 px-5 py-2 text-xs font-medium rounded-md bg-accent text-accent-on hover:opacity-90 disabled:opacity-50 active:scale-[0.98] transition-all whitespace-nowrap"
              >
                {loading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Search className="w-3.5 h-3.5" />
                )}
                {loading ? 'Searching…' : mode === 'locate' ? 'Locate spans' : 'Answer with evidence'}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-secondary">
              <span>Examples:</span>
              {mode === 'locate' ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('nihilism');
                      runSearch(undefined, 'nihilism');
                    }}
                    className="hover:text-accent-ink underline underline-offset-2"
                  >
                    nihilism
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('free of God');
                      runSearch(undefined, 'free of God');
                    }}
                    className="hover:text-accent-ink underline underline-offset-2"
                  >
                    free of God
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('dependent origination');
                      runSearch(undefined, 'dependent origination');
                    }}
                    className="hover:text-accent-ink underline underline-offset-2"
                  >
                    dependent origination
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      const q = 'How does Nishitani critique Heidegger on nothingness?';
                      setQuery(q);
                      runSearch(undefined, q);
                    }}
                    className="hover:text-accent-ink underline underline-offset-2"
                  >
                    Contested: Nishitani &amp; Heidegger
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const q = 'Can we resolve the paradox of emptiness enabling concrete being?';
                      setQuery(q);
                      runSearch(undefined, q);
                    }}
                    className="hover:text-accent-ink underline underline-offset-2"
                  >
                    Paradox: Emptiness &amp; Being
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const q = 'Does the corpus address quantum computing error correction?';
                      setQuery(q);
                      runSearch(undefined, q);
                    }}
                    className="hover:text-accent-ink underline underline-offset-2"
                  >
                    Test refusal: quantum computing
                  </button>
                </>
              )}
            </div>

            {mode === 'answer' && (
              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-border-subtle text-xs text-ink-secondary">
                <label className="inline-flex items-center gap-2">
                  <span>Routing gate:</span>
                  <select
                    aria-label="Synthesis routing gate"
                    value={gate}
                    onChange={(e) => setGate(e.target.value as 'auto' | 'fast' | 'deep')}
                    className="px-2 py-1 rounded border border-border-subtle bg-canvas text-ink-primary font-mono-num focus:outline-none focus:border-accent"
                  >
                    <option value="auto">auto (fast / deep)</option>
                    <option value="fast">fast (retrieval-only)</option>
                    <option value="deep">deep (guardrails + synthesis)</option>
                  </select>
                </label>

                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={historicalNeutral}
                    onChange={(e) => setHistoricalNeutral(e.target.checked)}
                    className="accent-accent"
                  />
                  <span>Historical-neutral ranking (disable S_rec recency decay)</span>
                </label>
              </div>
            )}
          </div>
        )}
      </form>

      {error && (
        <div className="p-4 rounded-md border border-danger/35 bg-danger/10 text-sm text-danger">
          {error}
        </div>
      )}

      {/* MODE 1: LOCATE RESULTS */}
      {mode === 'locate' && locateResult && (
        <section className="space-y-4">
          <div className="flex items-center justify-between text-xs text-ink-muted font-mono-num">
            <span>
              {locateResult.hits.length} verified span(s) for “{locateResult.query}” · no synthesis
            </span>
            <span>
              searched {locateResult.searchedSources} of{' '}
              {locateResult.searchedSources + locateResult.unsearchableSources} sources
            </span>
          </div>

          {locateResult.hits.length === 0 ? (
            <div className="p-6 border border-border-subtle rounded-md text-sm text-ink-secondary">
              No verbatim spans matched “{locateResult.query}” across {locateResult.searchedSources}{' '}
              searchable source(s). Try a shorter root term or ingest additional sources.
            </div>
          ) : (
            <ul className="space-y-4">
              {locateResult.hits.map((hit, idx) => {
                const key = `${hit.source_id}-${hit.start}-${idx}`;
                return (
                  <li
                    key={key}
                    className="border border-border-subtle rounded-md bg-surface p-5 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-secondary">
                      <span>
                        <strong className="text-ink-primary">
                          {hit.source_title}
                        </strong>{' '}
                        · {hit.thinker} · {hit.tradition} · {hit.heading_path}
                      </span>
                      <span className="font-mono-num text-ink-muted">
                        {hit.source_path} · chars {hit.start}–{hit.end}
                      </span>
                    </div>

                    <p className="text-sm leading-relaxed text-ink-secondary">
                      <span>{hit.context_before ? `…${hit.context_before}` : ''}</span>
                      <span className="text-ink-primary font-medium">
                        {hit.quote_text}
                      </span>
                      <span>{hit.context_after ? `${hit.context_after}…` : ''}</span>
                    </p>

                    <div className="flex items-center justify-end gap-4 pt-2 border-t border-border-subtle text-xs">
                      <button
                        type="button"
                        onClick={() => handleCopyQuote(key, hit.quote_text)}
                        className="inline-flex items-center gap-1 text-ink-secondary hover:text-ink-primary transition-colors"
                      >
                        {copiedId === key ? (
                          <Check className="w-3.5 h-3.5" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        {copiedId === key ? 'Copied ✓' : 'Copy verified quote'}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onOpenSource({
                            sourceId: hit.source_id,
                            start: hit.start,
                            end: hit.end,
                          })
                        }
                        className="font-medium text-accent-ink hover:underline"
                      >
                        Open in source reader
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {/* MODE 2: TRAVERSE RESULTS */}
      {mode === 'traverse' && traverseResult && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-secondary">
            <span>
              Neighborhood of{' '}
              <strong className="text-ink-primary">
                {traverseResult.rootNode?.label}
              </strong>{' '}
              ({traverseResult.depth}-hop, sorted by betweenness contribution)
            </span>
            <span className="font-mono-num text-ink-muted">
              {traverseResult.totalEdgesReached} edge(s) across {traverseResult.groups.length} group(s)
            </span>
          </div>

          {traverseResult.boundedNote && (
            <div className="p-3 rounded border border-border-subtle bg-surface-hover text-xs text-ink-secondary">
              {traverseResult.boundedNote}
            </div>
          )}

          {traverseResult.groups.map((grp) => (
            <div
              key={`${grp.type}-${grp.status}`}
              className="border border-border-subtle rounded-md bg-surface p-5 space-y-3"
            >
              <div className="flex items-center justify-between text-xs pb-2 border-b border-border-subtle">
                <span className="font-mono-num font-semibold text-ink-primary">
                  {grp.type} · {grp.status}
                </span>
                <span className="font-mono-num text-ink-muted">
                  {grp.edges.length} edge(s)
                </span>
              </div>

              <ul className="divide-y divide-border-subtle">
                {grp.edges.map((item) => (
                  <li key={item.edge.id} className="py-3 space-y-1.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm text-ink-primary">
                        <strong>{item.fromNode.label}</strong> → <strong>{item.toNode.label}</strong>
                      </span>
                      <span className="font-mono-num text-ink-muted">
                        hop {item.hop} · bw {item.betweennessContribution.toFixed(4)}
                      </span>
                    </div>
                    {item.spans.map((sp, i) => (
                      <div key={i} className="space-y-1">
                        <p className="text-ink-secondary">“{sp.quote_text}”</p>
                        <button
                          type="button"
                          onClick={() =>
                            onOpenSource({
                              sourceId: sp.source_id,
                              start: sp.start,
                              end: sp.end,
                            })
                          }
                          className="font-mono-num text-accent-ink hover:underline"
                        >
                          {sp.source_path} · chars {sp.start}–{sp.end}
                        </button>
                      </div>
                    ))}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      )}

      {/* MODE 3: 7-FIELD GROUNDED ANSWER CONTRACT (apex-v2) */}
      {mode === 'answer' && answerResult && (
        <section
          className="border border-border-subtle rounded-md bg-surface divide-y divide-border-subtle"
          data-testid="answer-contract"
        >
          {/* Adaptive Routing Gate & 5-Signal Header */}
          <div className="px-5 py-3 bg-canvas flex flex-wrap items-center justify-between gap-2 text-xs font-mono-num text-ink-muted">
            <span>
              ROUTE:{' '}
              <strong className="text-accent-ink uppercase">
                {answerResult.route.path} PATH
              </strong>{' '}
              ({answerResult.route.gate}) · {answerResult.route.reasons[0]}
            </span>
            <span>
              {answerResult.historical_neutral ? 'historical_neutral (S_rec=0)' : '5-signal hybrid'}
            </span>
          </div>

          <div className="p-5 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono-num text-ink-muted">
              <span>CLAIM</span>
              <span>
                STATUS:{' '}
                <strong className="text-ink-primary">
                  {answerResult.status}
                </strong>{' '}
                · {answerResult.synthesis_attribution}
              </span>
            </div>
            <p className="text-base font-medium text-ink-primary leading-relaxed">
              {answerResult.claim}
            </p>
          </div>

          {/* PARADOX PRESERVED (EC-33) */}
          {answerResult.paradox_preserved && (
            <div className="p-5 space-y-3 bg-warning/10">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono-num">
                <span className="font-semibold text-warning">
                  PARADOX PRESERVED · RESOLUTION BLOCKED ({answerResult.paradox_preserved.paradox_id})
                </span>
                <span className="text-ink-muted">
                  axis: {answerResult.paradox_preserved.tension_axis}
                </span>
              </div>
              <p className="text-xs text-ink-primary leading-relaxed">
                <strong>Collapse risk:</strong> {answerResult.paradox_preserved.collapse_mode}
              </p>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {answerResult.paradox_preserved.poles.map((pole, idx) => (
                  <div
                    key={pole.pole_id}
                    className="min-w-0 p-3 rounded border border-border-subtle bg-surface text-xs space-y-1"
                  >
                    <div className="font-mono-num text-ink-muted">
                      POLE {idx + 1} · {pole.pole_type}
                    </div>
                    <div className="font-semibold text-ink-primary">
                      {pole.pole_label}
                    </div>
                    <p className="text-ink-secondary">“{pole.quote_text}”</p>
                    <div className="font-mono-num text-[11px] text-ink-muted break-all">
                      {pole.source_path} · NFC [{pole.range})
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* APOPHATIC & PHENOMENOLOGY-ONTOLOGY GUARDS (EC-32) */}
          {(answerResult.apophatic_guard_note || answerResult.phenomenology_ontology_split) && (
            <div className="p-5 space-y-2.5 bg-teal/10 text-xs">
              <div className="font-mono-num font-semibold text-teal">
                PHILOSOPHICAL GUARDRAILS ACTIVE
              </div>
              {answerResult.apophatic_guard_note && (
                <p className="text-ink-primary">
                  {answerResult.apophatic_guard_note}
                </p>
              )}
              {answerResult.phenomenology_ontology_split && (
                <div className="space-y-1 text-ink-primary">
                  <p>{answerResult.phenomenology_ontology_split.guard_note}</p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-ink-secondary">
                    <div>
                      <strong className="text-ink-primary">Experiential:</strong>{' '}
                      {answerResult.phenomenology_ontology_split.experiential_pole}
                    </div>
                    <div>
                      <strong className="text-ink-primary">Ontological:</strong>{' '}
                      {answerResult.phenomenology_ontology_split.ontological_pole}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {answerResult.contested_sides && answerResult.contested_sides.length > 0 && (
            <div className="p-5 space-y-2 bg-danger/10">
              <div className="text-xs font-mono-num text-danger font-semibold">
                CONTESTED READINGS (PRESERVED WITHOUT AVERAGING)
              </div>
              <ul className="space-y-2 text-xs text-ink-primary">
                {answerResult.contested_sides.map((c, i) => (
                  <li key={i} className="space-y-0.5">
                    <div className="font-medium">{c.side}</div>
                    <div className="font-mono-num text-ink-muted">
                      {c.source_path} · NFC [{c.range})
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="p-5 space-y-3">
            <div className="text-xs font-mono-num text-ink-muted">
              EVIDENCE ({answerResult.evidence.length} verified span(s) · unicode_codepoint_nfc)
            </div>
            {answerResult.evidence.length === 0 ? (
              <p className="text-xs text-ink-secondary">
                None — no verified span supports an answer.
              </p>
            ) : (
              <ul className="divide-y divide-border-subtle">
                {answerResult.evidence.map((ev, i) => (
                  <li key={`${ev.source_id}-${ev.start}-${i}`} className="py-2.5 space-y-1 text-xs">
                    <p className="text-sm text-ink-primary">“{ev.quote_text}”</p>
                    <div className="flex items-center justify-between gap-3 font-mono-num text-ink-muted">
                      <span className="min-w-0">
                        {ev.source_title} · {ev.source_path} · NFC [{ev.start}, {ev.end}) · verified
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          onOpenSource({
                            sourceId: ev.source_id,
                            start: ev.start,
                            end: ev.end,
                          })
                        }
                        className="font-sans font-medium text-accent-ink hover:underline whitespace-nowrap shrink-0"
                      >
                        Inspect span
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="p-5 grid grid-cols-1 md:grid-cols-3 gap-6 text-xs">
            <div className="space-y-1">
              <div className="font-mono-num text-ink-muted">WARRANT</div>
              <p className="text-ink-primary leading-relaxed">
                {answerResult.warrant}
              </p>
            </div>
            <div className="space-y-1">
              <div className="font-mono-num text-ink-muted">COVERAGE</div>
              <p className="text-ink-primary font-mono-num">
                {answerResult.coverage.searched_sources} of {answerResult.coverage.total_sources}{' '}
                sources searched ({answerResult.coverage.unsearchable_sources} unsearchable)
              </p>
              {answerResult.coverage.reason_unsearchable && (
                <p className="text-ink-secondary">
                  Unsearchable: {answerResult.coverage.reason_unsearchable}
                </p>
              )}
            </div>
            <div className="space-y-1">
              <div className="font-mono-num text-ink-muted">NOT FOUND</div>
              <p className="text-ink-primary leading-relaxed">
                {answerResult.not_found}
              </p>
            </div>
          </div>

          {/* 5-Signal Hybrid Ranking Audit Breakdown */}
          {answerResult.ranking_breakdown.length > 0 && (
            <div className="p-5 space-y-2 bg-canvas">
              <div className="text-xs font-mono-num text-ink-muted">
                5-SIGNAL HYBRID RANKING AUDIT (S_vec 0.35 · S_lex 0.20 · S_graph 0.15 · S_rec{' '}
                {answerResult.historical_neutral ? '0.00' : '0.10'} · S_ep 0.20)
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs font-mono-num">
                  <thead>
                    <tr className="border-b border-border-subtle text-ink-secondary">
                      <th className="py-1.5 pr-3 font-medium">Candidate</th>
                      <th className="py-1.5 px-2 text-right font-medium">S_vec</th>
                      <th className="py-1.5 px-2 text-right font-medium">S_lex</th>
                      <th className="py-1.5 px-2 text-right font-medium">S_graph</th>
                      <th className="py-1.5 px-2 text-right font-medium">S_rec</th>
                      <th className="py-1.5 px-2 text-right font-medium">S_ep</th>
                      <th className="py-1.5 pl-2 text-right font-medium">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-subtle text-ink-secondary">
                    {answerResult.ranking_breakdown.slice(0, 5).map((rb) => (
                      <tr key={rb.candidate_id}>
                        <td className="py-1.5 pr-3 font-sans text-ink-primary truncate max-w-xs">
                          {rb.label}
                        </td>
                        <td className="py-1.5 px-2 text-right">{rb.s_vec.toFixed(2)}</td>
                        <td className="py-1.5 px-2 text-right">{rb.s_lex.toFixed(2)}</td>
                        <td className="py-1.5 px-2 text-right">{rb.s_graph.toFixed(2)}</td>
                        <td className="py-1.5 px-2 text-right">{rb.s_rec.toFixed(2)}</td>
                        <td className="py-1.5 px-2 text-right">{rb.s_ep.toFixed(2)}</td>
                        <td className="py-1.5 pl-2 text-right font-semibold text-accent-ink">
                          {rb.total.toFixed(3)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {answerResult.ungrounded_candidates && answerResult.ungrounded_candidates.length > 0 && (
            <div className="p-5 space-y-2 bg-canvas">
              <div className="text-xs font-mono-num font-semibold text-warning">
                UNGROUNDED CANDIDATES — NOT EVIDENCE
              </div>
              <ul className="text-xs space-y-1 text-ink-secondary">
                {answerResult.ungrounded_candidates.map((c, idx) => (
                  <li key={idx}>
                    <span className="text-ink-primary font-medium">
                      {c.label}
                    </span>{' '}
                    ({c.type}) — {c.note}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
