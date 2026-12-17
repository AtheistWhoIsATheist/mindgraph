'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Moon, Sparkles, Sun, X } from 'lucide-react';
import type { GraphLensFilter, HighlightStyle } from '@/lib/companion/types';
import { useActionFeedback } from '@/lib/ui/action-feedback';
import EmbeddedStatusRail from './ActionFeedbackHUD';
import AuditSurface from './AuditSurface';
import CompileSurface from './CompileSurface';
import DialecticalCompanionDrawer, {
  type CompanionCanvasBridge,
} from './DialecticalCompanionDrawer';
import DocsSurface from './DocsSurface';
import GraphSurface from './GraphSurface';
import IngestSurface from './IngestSurface';
import SearchSurface from './SearchSurface';
import SourceReaderModal from './SourceReaderModal';
import { useTheme } from './ThemeProvider';
import type { SourceReaderTarget, SurfaceId, WorkspaceState } from './types';

const NAV_SURFACES: Array<{ id: SurfaceId; label: string }> = [
  { id: 'graph', label: 'Graph' },
  { id: 'ingest', label: 'Ingest' },
  { id: 'compile', label: 'Compile' },
  { id: 'search', label: 'Search' },
  { id: 'audit', label: 'Audit' },
  { id: 'docs', label: 'Docs' },
];

export default function WorkbenchShell() {
  const [surface, setSurface] = useState<SurfaceId>('graph');
  const [state, setState] = useState<WorkspaceState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { isDark, mounted, toggleTheme } = useTheme();
  const { notify, registerCrossTabHandlers, setActiveSurface } = useActionFeedback();
  const [readerTarget, setReaderTarget] = useState<SourceReaderTarget | null>(null);
  const [searchSeed, setSearchSeed] = useState<{
    mode: 'locate' | 'traverse' | 'answer';
    query: string;
  } | null>(null);
  const [compileSeedIds, setCompileSeedIds] = useState<string[] | null>(null);

  // Bidirectional 3D/2D Force Graph <-> Dialectical Companion state
  const [sampleNoticeDismissed, setSampleNoticeDismissed] = useState(false);
  const [companionOpen, setCompanionOpen] = useState(false);
  const [activeNodeId, setActiveNodeId] = useState<string | null>(null);
  const [activeEdgeId, setActiveEdgeId] = useState<string | null>(null);
  const [currentZoom, setCurrentZoom] = useState<number>(1);
  const [companionHighlightedNodeIds, setCompanionHighlightedNodeIds] = useState<Set<string>>(
    new Set(),
  );
  const [companionHighlightedEdgeIds, setCompanionHighlightedEdgeIds] = useState<Set<string>>(
    new Set(),
  );
  const [companionHighlightStyle, setCompanionHighlightStyle] =
    useState<HighlightStyle>('synthesis');
  const [activeLens, setActiveLens] = useState<GraphLensFilter | null>(null);
  const [focusCommand, setFocusCommand] = useState<{ nodeId: string; seq: number } | null>(null);

  const loadState = useCallback(async (resolution?: number) => {
    try {
      const qs = resolution ? `?resolution=${encodeURIComponent(String(resolution))}` : '';
      const res = await fetch(`/api/state${qs}`, { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Could not load workspace state.');
      setState(json as WorkspaceState);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to connect to local store.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/state', { cache: 'no-store' })
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || 'Could not load workspace state.');
        return json as WorkspaceState;
      })
      .then((payload) => {
        if (!cancelled) {
          setState(payload);
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to connect to local store.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Sync active surface so EmbeddedStatusRail suppresses duplicate banners on Compile / Ingest
  useEffect(() => {
    setActiveSurface(surface);
  }, [surface, setActiveSurface]);

  // Wire cross-tab Embedded Status Rail handoffs
  useEffect(() => {
    return registerCrossTabHandlers({
      onOpenGraph: () => setSurface('graph'),
      onRefreshGraph: async () => {
        await loadState();
      },
      onOpenCompile: () => setSurface('compile'),
    });
  }, [loadState, registerCrossTabHandlers]);

  const handleJumpToSearch = (mode: 'locate' | 'traverse' | 'answer', payload: string) => {
    setSearchSeed({ mode, query: payload });
    setSurface('search');
    notify({
      severity: 'info',
      title: `Opened Search (${mode})`,
      dedupeKey: 'nav-jump',
    });
  };

  const handleJumpToCompile = useCallback(
    (sourceIds?: string[]) => {
      if (sourceIds && sourceIds.length > 0) {
        setCompileSeedIds(sourceIds);
      }
      setSurface('compile');
      notify({
        severity: 'info',
        title:
          sourceIds && sourceIds.length > 0
            ? `Queued ${sourceIds.length} newly ingested source(s) in Compile`
            : 'Switched to Compile',
        dedupeKey: 'nav-jump',
      });
    },
    [notify],
  );

  const handleOpenSource = useCallback(
    (target: SourceReaderTarget) => {
      setReaderTarget(target);
      if (typeof target.start === 'number' && typeof target.end === 'number') {
        notify({
          severity: 'info',
          title: `Scrolled to span ${target.start}–${target.end}`,
          detail: 'Opened immutable vault file.',
          dedupeKey: 'source-reader',
        });
      }
    },
    [notify],
  );

  const canvasBridge = useMemo<CompanionCanvasBridge>(
    () => ({
      focusNode(nodeId: string, syncContext = true) {
        setSurface('graph');
        if (syncContext) {
          setActiveNodeId(nodeId);
        }
        setFocusCommand((prev) => ({ nodeId, seq: (prev?.seq ?? 0) + 1 }));
      },
      highlightPath(
        nodeIds: string[],
        edgeIds: string[],
        style: HighlightStyle,
        clearPrevious: boolean,
      ) {
        setSurface('graph');
        setCompanionHighlightStyle(style);
        setCompanionHighlightedNodeIds((prev) =>
          clearPrevious ? new Set(nodeIds) : new Set([...prev, ...nodeIds]),
        );
        setCompanionHighlightedEdgeIds((prev) =>
          clearPrevious ? new Set(edgeIds) : new Set([...prev, ...edgeIds]),
        );
      },
      applyLens(filter: GraphLensFilter | null) {
        setSurface('graph');
        setActiveLens(filter);
      },
    }),
    [],
  );

  const handleGraphMutatedFromCompanion = useCallback(
    async (newFocusNodeId?: string | null) => {
      await loadState();
      if (newFocusNodeId) {
        setSurface('graph');
        setActiveNodeId(newFocusNodeId);
        setFocusCommand((prev) => ({ nodeId: newFocusNodeId, seq: (prev?.seq ?? 0) + 1 }));
      }
    },
    [loadState],
  );

  return (
    <div className="min-h-screen flex flex-col bg-canvas text-ink-primary transition-colors duration-150">
      {/* Strict 3-Zone Top Bar */}
      <header className="sticky top-0 z-30 bg-canvas/95 border-b border-border-subtle">
        <div className="max-w-[1680px] mx-auto px-4 sm:px-6 min-h-14 py-2 md:py-0 flex flex-wrap md:flex-nowrap items-center justify-between gap-x-4 gap-y-2 sm:gap-x-6">
          {/* Zone 1: Single wordmark */}
          <button
            type="button"
            onClick={() => setSurface('graph')}
            className="font-serif-display text-lg font-semibold tracking-tight text-ink-primary hover:text-accent-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-canvas rounded-sm whitespace-nowrap shrink-0 active:scale-[0.98] transition-all"
          >
            MINDGRAPH
          </button>

          {/* Zone 2: Clean single-line surface navigation (dedicated full-width row on mobile so labels never clip) */}
          <nav
            aria-label="Primary surfaces"
            className="order-last md:order-none w-full md:w-auto flex items-center justify-between md:justify-center gap-3 sm:gap-6 overflow-x-auto border-t md:border-t-0 border-border-subtle pt-1.5 md:pt-0 text-xs sm:text-sm font-medium"
          >
            {NAV_SURFACES.map((item) => {
              const active = surface === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSurface(item.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`py-1 border-b-2 active:scale-[0.98] transition-all whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-t-sm ${
                    active
                      ? 'border-accent text-accent-ink'
                      : 'border-transparent text-ink-secondary hover:text-ink-primary'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Companion drawer toggle + Single unified Theme switcher */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                const next = !companionOpen;
                setCompanionOpen(next);
                notify({
                  severity: 'info',
                  title: next ? 'Companion opened' : 'Companion closed',
                  dedupeKey: 'companion-toggle',
                });
              }}
              aria-expanded={companionOpen}
              aria-label={companionOpen ? 'Close Dialectical Companion' : 'Open Dialectical Companion'}
              className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 text-xs font-medium border rounded-md active:scale-[0.98] transition-all whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-canvas ${
                companionOpen
                  ? 'border-accent bg-accent text-accent-on'
                  : 'border-border-subtle bg-surface text-ink-primary hover:border-border-strong hover:bg-surface-hover'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden xs:inline sm:inline">Companion</span>
            </button>
            <button
              type="button"
              data-testid="theme-toggle-btn"
              onClick={() => {
                const nextThemeLabel = isDark ? 'Light' : 'Dark';
                toggleTheme();
                notify({
                  severity: 'info',
                  title: `Switched to ${nextThemeLabel} theme`,
                  dedupeKey: 'theme-toggle',
                });
              }}
              aria-pressed={mounted ? isDark : false}
              aria-label={
                mounted
                  ? isDark
                    ? 'Switch to light theme'
                    : 'Switch to dark theme'
                  : 'Toggle color theme'
              }
              title={
                mounted
                  ? isDark
                    ? 'Dark theme active — switch to archival Light theme'
                    : 'Light theme active — switch to gunmetal Dark theme'
                  : 'Toggle color theme'
              }
              className="inline-flex items-center justify-center gap-1.5 min-h-[32px] px-2.5 sm:px-3 py-1.5 text-xs font-medium border border-border-subtle rounded-md bg-surface text-ink-primary hover:bg-surface-hover hover:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-canvas active:scale-[0.98] transition-all whitespace-nowrap shrink-0"
            >
              {mounted && isDark ? (
                <Sun className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />
              ) : (
                <Moon className="w-3.5 h-3.5 text-accent-ink shrink-0" aria-hidden="true" />
              )}
              <span className="hidden sm:inline">
                {mounted ? (isDark ? 'Light' : 'Dark') : 'Theme'}
              </span>
            </button>
          </div>
        </div>
      </header>

      {/* Embedded Single-Surface Workspace Status Rail (0px when idle; zero floating overlays) */}
      <EmbeddedStatusRail />

      {/* Viewport-Reflowing Split Layout: Main Workspace + Collapsible Dialectical Companion Drawer */}
      <div className="flex-1 flex min-w-0 items-stretch">
        <div className="flex-1 min-w-0 flex flex-col">
          {/* Compact single-line dismissible Sample Corpus Mode strip */}
          {state?.isSampleMode && !sampleNoticeDismissed && (
            <div
              data-testid="sample-corpus-chip"
              className="border-b border-border-subtle/80 bg-surface-hover/50"
            >
              <div className="max-w-[1680px] mx-auto px-3 sm:px-5 py-1 flex items-center justify-between gap-2 text-[11px] text-ink-secondary">
                <span className="truncate">
                  <strong className="text-ink-primary">Sample Corpus</strong> · 4 slice-verified
                  archival texts · {state.sources.filter((s) => s.status === 'compiled').length}/
                  {state.sources.length} compiled · schema {state.config.schemaVersion}
                </span>
                <button
                  type="button"
                  data-testid="dismiss-sample-chip-btn"
                  onClick={() => {
                    setSampleNoticeDismissed(true);
                    notify({
                      severity: 'info',
                      title: 'Sample corpus banner hidden',
                      dedupeKey: 'sample-banner',
                    });
                  }}
                  aria-label="Dismiss sample corpus notice"
                  className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-ink-muted hover:text-ink-primary hover:bg-surface active:scale-[0.96] transition-all"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            </div>
          )}

          <main className="flex-1 min-w-0">
            {loading && !state ? (
              <div className="max-w-[1440px] mx-auto px-6 py-12 space-y-4">
                <div className="h-7 w-56 bg-surface-hover rounded" />
                <div className="h-[520px] w-full bg-surface border border-border-subtle rounded-md" />
              </div>
            ) : error && !state ? (
              <div className="max-w-3xl mx-auto px-6 py-12">
                <div className="p-6 border border-danger/35 bg-danger/8 rounded-md space-y-2">
                  <h1 className="text-base font-semibold text-danger">
                    Workspace store unavailable
                  </h1>
                  <p className="text-sm text-ink-primary">{error}</p>
                  <button
                    type="button"
                    onClick={async () => {
                      notify({
                        severity: 'active',
                        title: 'Reconnecting to workspace store…',
                        dedupeKey: 'store-reconnect',
                      });
                      await loadState();
                    }}
                    className="mt-2 px-4 py-2 text-xs font-medium rounded-md bg-accent text-accent-on hover:opacity-95 active:scale-[0.98] transition-all"
                  >
                    Retry connection
                  </button>
                </div>
              </div>
            ) : state ? (
              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={surface}
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.14 }}
                >
                  {surface === 'graph' && (
                    <GraphSurface
                      state={state}
                      isDark={isDark}
                      onRefresh={loadState}
                      onOpenSource={handleOpenSource}
                      onJumpToSearch={handleJumpToSearch}
                      activeNodeId={activeNodeId}
                      onActiveNodeChange={setActiveNodeId}
                      onActiveEdgeChange={setActiveEdgeId}
                      companionHighlightedNodeIds={companionHighlightedNodeIds}
                      companionHighlightedEdgeIds={companionHighlightedEdgeIds}
                      companionHighlightStyle={companionHighlightStyle}
                      activeLens={activeLens}
                      onClearLens={() => setActiveLens(null)}
                      onClearCompanionHighlights={() => {
                        setCompanionHighlightedNodeIds(new Set());
                        setCompanionHighlightedEdgeIds(new Set());
                      }}
                      focusCommand={focusCommand}
                      onZoomChange={setCurrentZoom}
                    />
                  )}
                  {surface === 'ingest' && (
                    <IngestSurface
                      state={state}
                      onRefresh={loadState}
                      onOpenSource={handleOpenSource}
                      onJumpToCompile={handleJumpToCompile}
                    />
                  )}
                  {surface === 'compile' && (
                    <CompileSurface
                      state={state}
                      initialSelectedIds={compileSeedIds}
                      onConsumeInitialSelection={() => setCompileSeedIds(null)}
                      onRefresh={loadState}
                      onOpenSource={handleOpenSource}
                      onOpenGraph={() => setSurface('graph')}
                    />
                  )}
                  {surface === 'search' && (
                    <SearchSurface
                      key={`${searchSeed?.mode ?? 'locate'}-${searchSeed?.query ?? ''}`}
                      state={state}
                      initialMode={searchSeed?.mode}
                      initialQuery={searchSeed?.query}
                      onOpenSource={handleOpenSource}
                    />
                  )}
                  {surface === 'audit' && (
                    <AuditSurface
                      state={state}
                      onRefresh={loadState}
                      onOpenSource={handleOpenSource}
                    />
                  )}
                  {surface === 'docs' && <DocsSurface />}
                </motion.div>
              </AnimatePresence>
            ) : null}
          </main>
        </div>

        {state && (
          <DialecticalCompanionDrawer
            open={companionOpen}
            onClose={() => setCompanionOpen(false)}
            state={state}
            activeNodeId={activeNodeId}
            selectedEdgeId={activeEdgeId}
            currentZoom={currentZoom}
            activeLens={activeLens}
            canvasBridge={canvasBridge}
            onGraphMutated={handleGraphMutatedFromCompanion}
          />
        )}
      </div>

      <SourceReaderModal target={readerTarget} onClose={() => setReaderTarget(null)} />
    </div>
  );
}
