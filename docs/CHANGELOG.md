# Changelog — Nihiltheos Ω

## `2.0.0` — `philosophical-kg-builder-apex-v2`

### Schema & Ontological Hardening
- Upgraded closed schema from `1.0.0` to **`2.0.0`**:
  - Added 2 closed node types (`12 -> 14`): **`paradox`** (`prx`) and **`decision`** (`dec`).
  - Added 4 closed edge types (`16 -> 20`, 5 families): **`SLICED_FROM`**, **`EDITION_OF`**, **`HAS_POLE`**, and **`CONTRASTS`**.
  - Expanded `ExtractorMeta` to 6 provenance fields (`model`, `version`, `prompt_sha`, `run_id`, `chunk_sha`, `offset_system`).
- Enforced **Canonical Offset Law (`unicode_codepoint_nfc`)** across ingestion, segmentation, extraction, verification (`lib/pipeline/verify.ts`), span lookup, and UI `SourceReaderModal` highlighting (EC-29 safe for Greek, Sanskrit IAST, CJK, and surrogate pairs).
- Upgraded Stage-5 Write Invariants from 7/8 to **10 enforceable invariants** (`lib/pipeline/invariants.ts`):
  - **Invariant 8**: `paradox` nodes require `resolution_blocked === true` and `>= 2 HAS_POLE` edges.
  - **Invariant 9**: Active `distinction` nodes require exact cardinality `2 CONTRASTS` edges.
  - **Invariant 10 (EC-35)**: Rejects untyped relation escape hatches inside `data` / metadata blobs.

### Vault Sovereignty & Governance
- Implemented **Three-Class Ontological Firewall** with `WRITEBACK_MODE = 'proposal_only'`.
- Added SQLite `writeback_proposals` table and Audit UI review workflow (`Approve` writes strictly inside confined `data/vault-notes/` via trailing `path.sep` guard; `Reject` logs refusal; neither mutates `data/vault/`).
- Wired first-class **`decision`** nodes into dispute contestation, alias adjudication, two-step source removal, and write-back proposal review; preserved user `decision` nodes across `rebuildDerivedFromVault()`.

### Adaptive Retrieval, Guardrails & Analytics
- Implemented **Adaptive Query Routing Gate** (`auto | fast | deep`) and **Auditable 5-Signal Hybrid Retrieval** (`S_vec`, `S_lex`, `S_graph`, `S_rec` toggleable via `historical_neutral`, `S_ep`) with persistent execution logging in `retrieval_runs`.
- Upgraded Search Answer to the **7-field Grounded Contract** (`CLAIM`, `EVIDENCE`, `WARRANT`, `STATUS`, `COVERAGE`, `NOT FOUND`) with philosophical guardrails:
  - `paradox_preserved` (EC-33) showing both poles with `RESOLUTION BLOCKED`,
  - `apophatic_guard` preventing via negativa terms from being affirmed as positive entities,
  - `phenomenology_ontology_split` (EC-32) warning against conflating experiential and ontological claims,
  - `unaddressed` refusal with `"The corpus does not address this."` and explicit `UNGROUNDED CANDIDATES — NOT EVIDENCE` banner.
- Added **Low-Modularity Warning** (`Q < 0.3`) and **Max-Disparity Invariance Stress Test** (`structural_resonance`, `false_cognate_risk`, `incommensurable_preserved`) to `lib/analytics/graph.ts` and the Graph `Bias` panel.

---

## `1.0.0` — `full-stack-engineer-godtier-v1`

- Initial release of **Nihiltheos Ω** with 12 node types, 16 edge types across 4 families, immutable SHA-256 vault, SQLite store with FTS5, two-layer graph separation (`edges` vs `discourse_edges`), Gemini offset-only extraction, deterministic rebuild from vault, and all 6 surfaces (`Graph`, `Ingest`, `Compile`, `Search`, `Audit`, `Docs`).
