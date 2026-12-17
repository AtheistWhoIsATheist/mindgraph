'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Compass,
  Flame,
  GitBranch,
  Layers,
  PlusCircle,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import type { CanonicalNode } from '@/lib/graph/model';
import type { GraphLayoutPreset, HeatMapMetric } from '@/lib/graph/analytics-workbench';

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  nodes: ReadonlyArray<CanonicalNode>;
  layoutPreset: GraphLayoutPreset;
  heatMapMetric: HeatMapMetric;
  pathfindingMode: boolean;
  viewMode: '3d' | '2d';
  onJumpToNode: (nodeId: string) => void;
  onSelectLayout: (preset: GraphLayoutPreset) => void;
  onSelectHeatMap: (metric: HeatMapMetric) => void;
  onTogglePathfinder: () => void;
  onToggleViewMode: () => void;
  onCreateNode: (title: string) => Promise<void> | void;
}

interface PaletteEntry {
  id: string;
  group: 'Node' | 'Layout' | 'Heat-Map' | 'Action';
  title: string;
  subtitle: string;
  badge?: string;
  active?: boolean;
  keywords: string;
  run: () => void | Promise<void>;
}

function fuzzyMatchScore(query: string, target: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  const t = target.toLowerCase();
  if (t === q) return 100;
  if (t.startsWith(q)) return 85;
  const idx = t.indexOf(q);
  if (idx >= 0) return 65 - Math.min(idx, 30);

  // Ordered subsequence match
  let qi = 0;
  let consecutive = 0;
  let score = 0;
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) {
      qi++;
      consecutive++;
      score += 4 + consecutive * 2;
    } else {
      consecutive = 0;
    }
  }
  return qi === q.length ? Math.min(55, score) : 0;
}

export function CommandPalette(props: CommandPaletteProps) {
  if (!props.open) return null;
  return <CommandPaletteModal {...props} />;
}

function CommandPaletteModal({
  onClose,
  nodes,
  layoutPreset,
  heatMapMetric,
  pathfindingMode,
  viewMode,
  onJumpToNode,
  onSelectLayout,
  onSelectHeatMap,
  onTogglePathfinder,
  onToggleViewMode,
  onCreateNode,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [creating, setCreating] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const id = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 10);
    return () => window.clearTimeout(id);
  }, []);

  const allEntries = useMemo<PaletteEntry[]>(() => {
    const layoutEntries: PaletteEntry[] = [
      {
        id: 'layout:force',
        group: 'Layout',
        title: 'Layout: Force-Directed Orbital',
        subtitle: 'Continuous multi-force equilibrium physics',
        badge: layoutPreset === 'force' ? 'ACTIVE' : undefined,
        active: layoutPreset === 'force',
        keywords: 'layout force orbital physics default',
        run: () => {
          onSelectLayout('force');
          onClose();
        },
      },
      {
        id: 'layout:radial',
        group: 'Layout',
        title: 'Layout: Radial Synthesis Rings',
        subtitle: 'Concentric shells by epistemic tier & synthesis core',
        badge: layoutPreset === 'radial' ? 'ACTIVE' : undefined,
        active: layoutPreset === 'radial',
        keywords: 'layout radial rings concentric synthesis',
        run: () => {
          onSelectLayout('radial');
          onClose();
        },
      },
      {
        id: 'layout:dialectical',
        group: 'Layout',
        title: 'Layout: Dialectical Hierarchy',
        subtitle: 'Vertical progression from primary texts to synthesis zenith',
        badge: layoutPreset === 'dialectical' ? 'ACTIVE' : undefined,
        active: layoutPreset === 'dialectical',
        keywords: 'layout dialectical hierarchy vertical tiers',
        run: () => {
          onSelectLayout('dialectical');
          onClose();
        },
      },
      {
        id: 'layout:temporal',
        group: 'Layout',
        title: 'Layout: Temporal Lineage',
        subtitle: 'Historical X-axis by year with timeless conceptual band',
        badge: layoutPreset === 'temporal' ? 'ACTIVE' : undefined,
        active: layoutPreset === 'temporal',
        keywords: 'layout temporal timeline chronology history year',
        run: () => {
          onSelectLayout('temporal');
          onClose();
        },
      },
    ];

    const heatEntries: PaletteEntry[] = [
      {
        id: 'heat:none',
        group: 'Heat-Map',
        title: 'Heat-Map: Off (Categorical)',
        subtitle: 'Restore semantic philosophical category palette',
        badge: heatMapMetric === 'none' ? 'ACTIVE' : undefined,
        active: heatMapMetric === 'none',
        keywords: 'heatmap off reset categorical',
        run: () => {
          onSelectHeatMap('none');
          onClose();
        },
      },
      {
        id: 'heat:pagerank',
        group: 'Heat-Map',
        title: 'Heat-Map: Influence (PageRank)',
        subtitle: 'Scale & illuminate nodes by recursive epistemic influence',
        badge: heatMapMetric === 'pagerank' ? 'ACTIVE' : undefined,
        active: heatMapMetric === 'pagerank',
        keywords: 'heatmap influence pagerank central importance',
        run: () => {
          onSelectHeatMap('pagerank');
          onClose();
        },
      },
      {
        id: 'heat:betweenness',
        group: 'Heat-Map',
        title: 'Heat-Map: Bridge Score (Betweenness)',
        subtitle: 'Highlight dialectical brokers bridging disparate clusters',
        badge: heatMapMetric === 'betweenness' ? 'ACTIVE' : undefined,
        active: heatMapMetric === 'betweenness',
        keywords: 'heatmap bridge betweenness broker shortest path',
        run: () => {
          onSelectHeatMap('betweenness');
          onClose();
        },
      },
      {
        id: 'heat:degree',
        group: 'Heat-Map',
        title: 'Heat-Map: Connections (Degree)',
        subtitle: 'Scale & color nodes by total incident relation count',
        badge: heatMapMetric === 'degree' ? 'ACTIVE' : undefined,
        active: heatMapMetric === 'degree',
        keywords: 'heatmap degree connections hubs count',
        run: () => {
          onSelectHeatMap('degree');
          onClose();
        },
      },
    ];

    const actionEntries: PaletteEntry[] = [
      {
        id: 'action:pathfinder',
        group: 'Action',
        title: pathfindingMode ? 'Exit Dialectical Pathfinder' : 'Activate Dialectical Pathfinder',
        subtitle: 'Click two nodes to trace shortest path & parallel chains',
        badge: pathfindingMode ? 'ON' : undefined,
        active: pathfindingMode,
        keywords: 'pathfinder dialectical shortest path chains trace route',
        run: () => {
          onTogglePathfinder();
          onClose();
        },
      },
      {
        id: 'action:projection',
        group: 'Action',
        title: viewMode === '3d' ? 'Switch to 2D Canvas Projection' : 'Switch to 3D WebGL2 Orbital View',
        subtitle: 'Toggle live graph rendering engine while preserving topology',
        badge: viewMode.toUpperCase(),
        keywords: '3d 2d projection webgl canvas switch view mode',
        run: () => {
          onToggleViewMode();
          onClose();
        },
      },
    ];

    const nodeEntries: PaletteEntry[] = nodes.map((n) => ({
      id: `node:${n.id}`,
      group: 'Node',
      title: n.label,
      subtitle: `${n.nodeType.toUpperCase()} · ${n.degree} links${n.gloss ? ` · ${n.gloss.slice(0, 72)}` : ''}`,
      badge: n.nodeType === 'synthesis' ? 'SYNTHESIS' : n.nodeType.toUpperCase(),
      keywords: `${n.label} ${n.nodeType} ${n.gloss ?? ''}`,
      run: () => {
        onJumpToNode(n.id);
        onClose();
      },
    }));

    return [...actionEntries, ...layoutEntries, ...heatEntries, ...nodeEntries];
  }, [
    heatMapMetric,
    layoutPreset,
    nodes,
    onClose,
    onJumpToNode,
    onSelectHeatMap,
    onSelectLayout,
    onTogglePathfinder,
    onToggleViewMode,
    pathfindingMode,
    viewMode,
  ]);

  const filteredEntries = useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      // Show actions + layouts + heatmaps + top 12 highest-degree nodes
      const nonNodes = allEntries.filter((e) => e.group !== 'Node');
      const topNodes = [...nodes]
        .sort((a, b) => b.degree - a.degree)
        .slice(0, 12)
        .map((n) => allEntries.find((e) => e.id === `node:${n.id}`)!)
        .filter(Boolean);
      return [...topNodes, ...nonNodes];
    }

    const scored = allEntries
      .map((entry) => ({
        entry,
        score: Math.max(
          fuzzyMatchScore(trimmed, entry.title) * 1.25,
          fuzzyMatchScore(trimmed, entry.keywords),
        ),
      }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 24)
      .map((item) => item.entry);

    const exactNodeMatch = nodes.some(
      (n) => n.label.trim().toLowerCase() === trimmed.toLowerCase(),
    );
    if (!exactNodeMatch && trimmed.length >= 2) {
      scored.push({
        id: `create:${trimmed}`,
        group: 'Action',
        title: `Create Concept Node "${trimmed}"`,
        subtitle: 'Persist new Schema 2.0.0 concept node into SQLite & focus it',
        badge: 'CREATE',
        keywords: trimmed,
        run: async () => {
          setCreating(true);
          try {
            await onCreateNode(trimmed);
            onClose();
          } finally {
            setCreating(false);
          }
        },
      });
    }

    return scored;
  }, [allEntries, nodes, onClose, onCreateNode, query]);

  const safeSelectedIndex =
    filteredEntries.length === 0 ? 0 : Math.min(selectedIndex, filteredEntries.length - 1);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setSelectedIndex((prev) =>
          filteredEntries.length === 0 ? 0 : (prev + 1) % filteredEntries.length,
        );
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setSelectedIndex((prev) =>
          filteredEntries.length === 0
            ? 0
            : (prev - 1 + filteredEntries.length) % filteredEntries.length,
        );
        return;
      }
      if (event.key === 'Enter' && !creating) {
        const chosen = filteredEntries[safeSelectedIndex];
        if (chosen) {
          event.preventDefault();
          void chosen.run();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [creating, filteredEntries, onClose, safeSelectedIndex]);

  return (
    <div
      data-testid="command-palette"
      role="dialog"
      aria-modal="true"
      aria-label="Philosophical Workstation Command Palette"
      className="fixed inset-0 z-50 flex items-start justify-center bg-[#090C12]/72 px-4 pt-[11vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-xl overflow-hidden rounded-xl border border-slate-500/40 bg-surface shadow-2xl dark:bg-[#111622]">
        <div className="flex items-center gap-2.5 border-b border-border px-4 py-3 dark:border-slate-700/60">
          <Search className="h-4 w-4 shrink-0 text-[#38E8FF]" />
          <input
            ref={inputRef}
            data-testid="command-palette-input"
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            placeholder="Jump to node, switch layout/heat-map, toggle Pathfinder, or create a concept..."
            className="w-full bg-transparent text-[13px] text-ink-primary placeholder:text-ink-muted focus:outline-none"
          />
          <kbd className="hidden rounded border border-border px-1.5 py-0.5 font-mono text-[10px] text-ink-muted sm:inline-block">
            ESC
          </kbd>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Command Palette"
            className="rounded p-1 text-ink-muted transition hover:bg-surface-muted hover:text-ink-primary"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[54vh] overflow-y-auto p-2">
          {filteredEntries.length === 0 ? (
            <div className="px-3 py-8 text-center text-[12px] text-ink-muted">
              No matching nodes or commands. Type at least 2 characters to create a new concept node.
            </div>
          ) : (
            <ul className="space-y-0.5" role="listbox">
              {filteredEntries.map((entry, idx) => {
                const isSelected = idx === safeSelectedIndex;
                return (
                  <li key={entry.id}>
                    <button
                      type="button"
                      disabled={creating}
                      onMouseEnter={() => setSelectedIndex(idx)}
                      onClick={() => void entry.run()}
                      className={`flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left transition ${
                        isSelected
                          ? 'bg-[#38E8FF]/14 text-ink-primary ring-1 ring-[#38E8FF]/45'
                          : 'text-ink-secondary hover:bg-surface-muted/70'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="shrink-0 text-ink-muted">
                          {entry.group === 'Node' ? (
                            <Sparkles className="h-3.5 w-3.5 text-[#38E8FF]" />
                          ) : entry.group === 'Layout' ? (
                            <Layers className="h-3.5 w-3.5 text-[#60A5FA]" />
                          ) : entry.group === 'Heat-Map' ? (
                            <Flame className="h-3.5 w-3.5 text-[#F5B041]" />
                          ) : entry.id.startsWith('create:') ? (
                            <PlusCircle className="h-3.5 w-3.5 text-[#34D399]" />
                          ) : entry.id === 'action:pathfinder' ? (
                            <GitBranch className="h-3.5 w-3.5 text-[#F5B041]" />
                          ) : (
                            <Compass className="h-3.5 w-3.5 text-[#34D399]" />
                          )}
                        </span>
                        <div className="min-w-0">
                          <div className="truncate text-[12.5px] font-medium text-ink-primary">
                            {entry.title}
                          </div>
                          <div className="truncate text-[11px] text-ink-muted">
                            {entry.subtitle}
                          </div>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {entry.badge && (
                          <span
                            className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] font-semibold uppercase tracking-wider ${
                              entry.active
                                ? 'border-[#34D399]/50 bg-[#34D399]/15 text-[#147A59] dark:text-[#34D399]'
                                : entry.badge === 'CREATE'
                                  ? 'border-[#34D399]/40 bg-[#34D399]/12 text-[#147A59] dark:text-[#34D399]'
                                  : entry.badge === 'SYNTHESIS'
                                    ? 'border-[#F5B041]/50 bg-[#F5B041]/15 text-[#9A5B06] dark:text-[#F5B041]'
                                    : 'border-border bg-surface-muted text-ink-muted'
                            }`}
                          >
                            {entry.badge}
                          </span>
                        )}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-border bg-surface-muted/50 px-4 py-2 font-mono text-[10px] text-ink-muted dark:border-slate-700/60 dark:bg-[#0B0F18]">
          <span>↑↓ Navigate · ↵ Run · Esc Close</span>
          <span>{nodes.length} indexed nodes</span>
        </div>
      </div>
    </div>
  );
}
