# Nihiltheos Ω — Philosophical Knowledge Graph Builder

An evidence-first philosophical knowledge graph workstation implementing **`philosophical-kg-builder-apex-v2`** (**Schema `2.0.0`**). Combines structural discourse analysis (communities, betweenness brokerage, structural holes, low-modularity diagnostics, and max-disparity cross-tradition invariance) with an immutable, rebuildable document-to-memory pipeline disciplined by closed ontological types and Unicode NFC codepoint span verification.

## Core Architecture (Apex v2)

1. **Three-Class Ontological Firewall & Vault Sovereignty**:
   - **Immutable Source Vault (`data/vault/`)**: Content-addressed by SHA-256 hash. Sources are never modified in place.
   - **Evidentiary Graph Store (`data/nihiltheos.sqlite`)**: Local SQLite (`node:sqlite`, WAL mode, foreign keys enforced, FTS5 full-text search) enforcing **14 closed node types** and **20 closed edge types** across 5 families.
   - **Subordinate Analytics & Proposal-Only Write-Back (`data/vault-notes/`)**: `WRITEBACK_MODE = 'proposal_only'`. Proposed curator notes queue in `writeback_proposals`; only explicit human approval writes safely inside `data/vault-notes/` and records a first-class `decision` node.
2. **Canonical Offset Law (`unicode_codepoint_nfc`)**:
   - All character spans `[start, end)` are zero-indexed, half-open Unicode NFC codepoint ranges. Extraction selects offsets; deterministic code slices and verifies every quotation against the immutable vault source (safe across Greek, Sanskrit IAST, CJK, and supplementary-plane scripts).
3. **10 Stage-5 Write Invariants**:
   - Enforced atomically inside `lib/store/write.ts`: closed node/edge types, required verified spans for `textual` assertions, mandatory `scope_note` on `RESONATES_WITH` (reification guard), acyclic `INFLUENCED_BY`, `paradox` non-resolution (`resolution_blocked === true` + `>= 2 HAS_POLE`), active `distinction` exact cardinality (`2 CONTRASTS`), and EC-35 rejection of untyped relation escape hatches inside metadata blobs.
4. **Adaptive Query Routing & 5-Signal Hybrid Retrieval**:
   - Routes queries to `fast` or `deep` paths and ranks evidence with an auditable 5-signal formula (`S_vec` 0.35, `S_lex` 0.20, `S_graph` 0.15, `S_rec` 0.10 toggleable via `historical_neutral`, `S_ep` 0.20), logging every run to `retrieval_runs`.
   - Enforces the **7-field Grounded Answer Contract** (`CLAIM`, `EVIDENCE`, `WARRANT`, `STATUS`, `COVERAGE`, `NOT FOUND`) with philosophical guardrails (`paradox_preserved`, `apophatic_guard`, `phenomenology_ontology_split`, `contested`, and `unaddressed` refusal with `"The corpus does not address this."` and `UNGROUNDED CANDIDATES — NOT EVIDENCE`).
5. **Two-Layer Graph & Structural Analytics**:
   - Layer A (`edges`) stores span-anchored assertions; Layer B (`discourse_edges`) stores moving-window co-occurrence (`WINDOW_SIZE = 6`). They are never mixed.
   - Surfaces Louvain-style communities (with low-modularity warning when `Q < 0.3`), betweenness brokerage, structural holes (*questions, not claims*), and **Max-Disparity Invariance** cross-tradition stress checks.

## Six Operational Surfaces

- **Graph**: Interactive Layer A / Layer B canvas (`paradox` nodes rendered with amber dashed ring; `decision` nodes excluded from conceptual canvas), Inspector with one-click NFC Source Reader, Community/Gap/Brokerage/Bias & Max-Disparity tabs.
- **Ingest**: Drag-and-drop file upload or text entry into the immutable SHA-256 vault with job status ledger.
- **Compile**: Deterministic segmentation, Gemini offset-only extraction, NFC codepoint span verification, and compiled source view.
- **Search**: Adaptive Fast/Deep routing gate, Historical-Neutral toggle, 7-field Grounded Answer with Paradox/Apophatic/Phenomenology-Ontology guardrails, 5-Signal Ranking Audit table, and Span Locator.
- **Audit**: 10-invariant verification check, deterministic Vault Rebuild, Write-Back Proposal Queue (`proposal_only`), First-Class `decision` Nodes ledger, Contested Edge & Alias Adjudication, and Retrieval Runs audit log.
- **Docs**: Live Schema `2.0.0` conformance matrix verifying the running SQLite store against `AGENTS.md`, `docs/SCHEMA.md`, and `docs/CHANGELOG.md`.

## Commands

- Development server: `npm run dev` (port `3000`)
- Typecheck & production build: `npm run build`
- Lint: `npm run lint`
- Unit & invariant tests: `npx --yes tsx --test lib/pipeline/core.test.ts lib/analytics/graph.test.ts`
