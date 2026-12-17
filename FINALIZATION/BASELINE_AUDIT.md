# Baseline Audit — Nihiltheos Ω (Pass 0)

## 1. Ground-Truth Workspace Discovery

- **Container Workspace Root**: `/app/applet` (Next.js `15.4.9` App Router, React `19.2.1`, TypeScript `5.9.3`, Tailwind CSS `v4.1.11`, D3 `v7.9.2`, SQLite via `node:sqlite`, Schema `2.0.0`).
- **Host Boundary Clarification**: The prompt references a remote Zo Computer host (`https://wiki-vault-nihilist.zo.computer/`) and `wiki/` + `raw/` corpus directories. Those remote Zo Computer services and directories do not exist inside this local container. Per **Repository & Corpus Ground Truth First** and **Rank 4 (Brownfield Preservation & Adapter Isolation)**, all upgrades are engineered directly against this live **Nihiltheos Ω** repository using clean adapter interfaces while preserving 100% of existing SQLite Schema `2.0.0` invariants, backend API routes, Light/Dark theme persistence, `SourceReaderModal`, and `DialecticalCompanionDrawer`.
- **Detected Verification Commands**:
  - Build: `npm run build` (`next build`)
  - Lint: `npm run lint` (`eslint .`)
  - Unit Tests: `npx --yes tsx --test lib/theme.test.ts lib/companion/companion.test.ts lib/pipeline/core.test.ts lib/analytics/graph.test.ts` (Baseline: `20/20` PASS)
  - Live Local Endpoint: `http://localhost:3000` (API routes under `/api/state`, `/api/ingest`, `/api/compile`, `/api/search`, `/api/audit`, `/api/docs`, `/api/edges/[id]`, `/api/source/[id]`, `/api/companion/chat`)
- **Live Baseline Corpus Snapshot (`/api/state`)**:
  - Workspace Mode: `Sample Corpus Mode` (`4` immutable vault sources compiled)
  - Nodes: `57` (`aporia: 1`, `argument: 1`, `concept: 5`, `decision: 1`, `distinction: 2`, `edition: 3`, `paradox: 1`, `position: 2`, `quote: 22`, `source: 4`, `term: 3`, `text: 4`, `thinker: 4`, `tradition: 4`)
  - Layer A Assertions: `68` (`textual: 59`, `editorial: 6`, `inferential: 2`, `disputed: 1`)
  - Layer B Co-occurrence Edges: `210`
  - Isolated/Peripheral Conceptual Nodes: `9`
  - Modularity `Q`: `0.537`

## 2. Subsystem & Capability Matrix

| Subsystem / Capability | Exists | Works | Production Quality | Accessibility | Required Action |
| --- | --- | --- | --- | --- | --- |
| Graph Workstation (`GraphSurface` + `ForceGraphCanvas`) | Yes | Yes | Partial (SVG bottlenecks >500 nodes) | Partial (no arrow/search/collapse keys) | Upgrade to 60fps HTML5 Canvas 2D Abyssal Cosmic engine with offscreen halo sprites, `d3.quadtree`, cubic-bezier cyan-to-violet filaments, latent vs. explicit toggling, focus/breadcrumbs, non-mutating search, collapse/expand, and publication exports |
| Markdown Hierarchy Drill-Down | No | No | Missing | Missing | Build adversarial deterministic Markdown parser (`lib/graph/markdown-parser.ts`) + Document Outline mode inside Graph workstation |
| Provenance & XSS Sanitization Gate | Partial | Yes | Partial | Yes | Add centralized `lib/graph/sanitize.ts` (XSS/HTML/URL scheme filter, `NaN`/`Infinity` metric guards, human-readable label sanitizer) |
| Corpus / Extensible Schema Adapter (R2) | Partial | Yes | Partial | Yes | Add `NODE_TYPE_REGISTRY`, `EDGE_KIND_REGISTRY`, `MODALITY_ADAPTERS`, and strict 3-layer state separation (`CanonicalCorpusModel` / `DeterministicLayoutState` / `TransientInteractionState`) |
| Publication Graph Exports (SVG/PNG/MD/JSON) | CSV only | Yes | Partial | Yes | Add unclipped SVG (cosmic/transparent), 2× PNG, Markdown, and JSON graph exporters |
| Ingest / Compile / Search / Audit / Docs | Yes | Yes | Yes | Yes | Preserve 100% compatibility and verify via live smoke checks |
| Dialectical Companion Drawer & SFT Export | Yes | Yes | Yes | Yes | Preserve 100% compatibility (`focusNode`, highlights, lenses, streaming, tools, citations, proposals) |

## 3. Defect Ledger

- **[MAJOR] SVG DOM Bottleneck at Scale (1,500–5,000 nodes)**: Current `ForceGraphCanvas.tsx` mounts per-node/per-edge SVG `<g>`, `<circle>`, `<line>`, and `<text>` elements and runs unseeded `d3.forceSimulation` ticks, degrading frame rate past ~500 nodes.
- **[MAJOR] Missing Cosmic Visual Spec (R1)**: Current graph renders flat SVG circles and straight lines without abyssal cosmic void gradients, starfield parallax, radial mandala depth rings, offscreen halo orb sprites, cubic-bezier cyan-to-violet filaments, or gunmetal-cyan glassmorphic HUD/inspector cards.
- **[MAJOR] Missing Hierarchy Navigation, Non-Mutating Search & Keyboard Contract (R4)**: No inline graph search with temporary collapsed-branch revelation, no collapse/expand subtree controls with descendant pills, no interactive ancestry breadcrumbs, no directional arrow-key traversal, and no `prefers-reduced-motion` / Reduced FX control.
- **[MAJOR] Missing Explicit vs. Latent Filament Separation in Unified Graph View**: Layer A mixes `textual`/`disputed` (explicit) and `inferential`/`editorial` (inferred/latent) without explicit latent-filament toggle and rationale transparency; Layer B is isolated behind a tab without optional latent overlay metadata.
- **[MINOR] Missing Adversarial Markdown Parser & Sanitization Utility**: No standalone Markdown hierarchy parser for document-level drill-down and no unified XSS/unsafe-URL/`NaN`-metric sanitizer across graph labels and previews.
- **[MINOR] Export Limited to Table CSV**: No SVG, PNG, Markdown outline, or canonical JSON graph export.

## 4. Visual & Scale Gap Analysis

- **Visual Gap vs. R1**: Transition from flat SVG nodes + straight links to a multi-layered HTML5 Canvas 2D Abyssal Cosmic Observatory (`#030612 -> #070D21 -> #02040A`), 3-depth parallax starfield, faint orbital mandala rings, sprite-cached glowing orbs with 4-point hub diffraction flares, sweeping cubic-bezier cyan-to-violet filaments, and translucent gunmetal glass cards (`rgba(9, 14, 28, 0.78)`, `blur(14px)`, `1px solid rgba(34, 211, 238, 0.42)`).
- **Scale Gap (1,500–5,000 nodes)**: Replace `O(N^2)` browser-side DOM updates with deterministic `d3.randomLcg(0.31415926535)` clustered layout + `d3.quadtree` hit-testing + offscreen halo sprite cache + viewport frustum culling + screen-space Smart-LoD label collision grid, benchmarked across 500, 1,500, 3,000, and 5,000 nodes.
