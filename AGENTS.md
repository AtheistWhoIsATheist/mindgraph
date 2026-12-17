# AGENTS.md — MINDGRAPH (Nihiltheos Ω)

**Standing directive:** `mindgraph-omega-v5-exhaustive-masterwork`
**Schema version:** `2.0.0` (closed enumeration: 14 node types, 20 edge types across 5 families; see `docs/SCHEMA.md`)

## Architecture & Conventions

- **Stack (`{{STACK}}`)**: Next.js 15 App Router, React 19, TypeScript (strict), Tailwind CSS v4.
- **Relational Store (`{{STORE}}`)**: Local SQLite (`data/nihiltheos.sqlite`) via Node.js `node:sqlite` (`DatabaseSync`) with foreign keys enforced, WAL mode, FTS5 virtual tables (`sources_fts`, `quotes_fts`), `writeback_proposals`, and `retrieval_runs`.
- **Three-Class Ontological Firewall & Vault Sovereignty**:
  1. **Class 1 — Immutable Source Vault (`{{CORPUS_ROOT}}`)**: `data/vault/` stores every ingested source file addressed by SHA-256 hash (`0o444` read-only). Vault files are never modified in place.
  2. **Class 2 — Evidentiary Graph Store**: SQLite (`nodes`, `edges`, `quotes`, `sources`, `aliases`, `adjudications`) governed by closed Schema `2.0.0` and deterministic `rebuildDerivedFromVault()` (`identicalEdgeIds === true`).
  3. **Class 3 — Subordinate Analytics & Curator Write-Backs**: `discourse_edges` (Layer B), `retrieval_runs`, `writeback_proposals`, and curated syntheses/WikiLinks. Under `WRITEBACK_MODE = 'proposal_only'`, automated runs never mutate curator notes; explicit human approval rejects traversal (`EC-22`), writes only inside confined `data/vault-notes/`, and records a first-class `decision` node.
- **Canonical Offset Law (`OFFSET_SYSTEM = 'unicode_codepoint_nfc'`)**: Every span `[start, end)` is a zero-indexed, half-open Unicode NFC codepoint range (`Array.from(text.normalize('NFC'))`) with triple-coordinate verification (`sliceAndVerifySpan`), never raw UTF-16 `.slice()` indices.
- **Single Write Module**: `lib/store/write.ts`. Every mutation to SQLite passes through this module inside a `BEGIN IMMEDIATE` transaction and runs all **10 Stage-5 Write Invariants** in `lib/pipeline/invariants.ts` (including Paradox non-resolution, Distinction exact cardinality-2 `CONTRASTS`, and recursive arbitrary-depth EC-35 metadata escape hatch prevention).
- **Two-Layer Separation**: Layer A assertions live in `edges`. Layer B discourse co-occurrence lives in `discourse_edges`. They are never blended in queries or aggregate counts.
- **SFT Archive Exporter (`GET/POST /api/export/sft`)**: Exports verified verbatim corpus assertions or curated Companion dialogues as Vertex AI `.jsonl` or Markdown archives.
- **Extractor (`{{EXTRACTOR}}`)**: Server-side Gemini (`gemini-4-hydrogen`) via `@google/genai` in `lib/gemini.ts`. Extraction returns NFC codepoint offsets only; `lib/pipeline/verify.ts` slices and verifies every quotation against the immutable vault file.

## Standing Parameters (Apex v2)

| Parameter | Value |
| --- | --- |
| `DIRECTIVE_VERSION` | `philosophical-kg-builder-apex-v2` |
| `SCHEMA_VERSION` | `2.0.0` |
| `OFFSET_SYSTEM` | `unicode_codepoint_nfc` |
| `WRITEBACK_MODE` | `proposal_only` |
| `MAX_FILE_MB` | `200` |
| `CHUNK_CHARS` | `60000` |
| `WINDOW_SIZE` | `6` tokens |
| `NODE_BUDGET` | `1500` rendered nodes |
| `RESOLUTION` | `1.0` |
| `MODULARITY_WARN_FLOOR` | `0.3` |
| `RECALL_THRESHOLD` | `textual: 0.6`, `inferential: 0.4`, `editorial: 0.3` |
| `ROUTING_GATE_DEFAULT` | `auto` (`fast` vs `deep`) |
| `HISTORICAL_NEUTRAL_DEFAULT` | `true` |
| `SIGNAL_WEIGHTS` | `vec: 0.35`, `lex: 0.20`, `graph: 0.15`, `rec: 0.10`, `ep: 0.20` |
| `EMBEDDING` | Deterministic token-TF-IDF local vector index (`local-tfidf-v1`) |

## Five-Rung Verification Ladder

1. **V1 Type and build**: `npm run build` and `npm run lint`.
2. **V2 Unit and invariant**: `npx --yes tsx --test lib/pipeline/core.test.ts lib/analytics/graph.test.ts`.
3. **V3 Integration**: Ingest/verify sources, 10 write invariants, write-back proposal approval (`decision` node + `data/vault-notes/`), and 5-signal retrieval logging.
4. **V4 Live rendering**: Headless Chromium walkthrough of `http://localhost:3000` across all 6 surfaces (`Graph`, `Ingest`, `Compile`, `Search`, `Audit`, `Docs`).
5. **V5 Claim audit**: Live store enumeration conformance (`14` node types / `20` edge types), span-vs-vault slice verification, and deterministic `rebuildDerivedFromVault()` check (`identicalEdgeIds === true`).
