# Schema Specification — MINDGRAPH (Nihiltheos Ω)

**Schema Version:** `2.0.0`
**Directive:** `mindgraph-omega-v5-exhaustive-masterwork`
**Offset Law:** `unicode_codepoint_nfc` (zero-indexed, half-open Unicode NFC codepoint intervals `[cpStart, cpEnd)` with paired UTF-16 and UTF-8 byte coordinates verified via `sliceAndVerifySpan()`)
**Write-Back Mode:** `proposal_only`

---

## 1. Closed Node Types (14)

Every node belongs to this closed enumeration. Minting an unlisted type or smuggling untyped relation keys inside `data` (`metadata_json`) is rejected at write time.

| # | Type | Prefix | Purpose & Key Constraints |
| --- | --- | --- | --- |
| 1 | `thinker` | `thn` | Author or philosophical figure (`canonical_name`, `aliases[]`, `dates`, `tradition_ids[]`) |
| 2 | `text` | `txt` | Work abstracted from printings (`title`, `author_id`, `year`, `language`, `genre`) |
| 3 | `edition` | `edn` | Specific translation/printing read from (`text_id`, `translator`, `publisher`, `year`, `is_original`) |
| 4 | `source` | `src` | Immutable SHA-256 file in `data/vault/` (`path`, `sha256`, `bytes`, `media_type`) |
| 5 | `quote` | `qte` | Verbatim NFC codepoint slice `[start, end)` from a registered source (`verified: true`) |
| 6 | `concept` | `cpt` | Philosophical concept (`label`, `tradition_ids[]`, `gloss`, optional `apophatic_guard: true`) |
| 7 | `term` | `trm` | Original-language technical term (`original`, `transliteration`, `language`, `gloss`, `concept_ids[]`, optional `apophatic_guard: true`) |
| 8 | `position` | `pos` | Claimed doctrine or thesis (`label`, `holder_ids[]`, `thesis`) |
| 9 | `argument` | `arg` | Structured reasoning (`conclusion`, `premise_ids[]`, `form`, `target_id`) |
| 10 | `aporia` | `apo` | Unresolved philosophical problem (`question`, `tradition_ids[]`, `status`) |
| 11 | `paradox` | `prx` | Irreducible dialectical tension; **Invariant 8** requires `resolution_blocked === true` and `>= 2 HAS_POLE` edges |
| 12 | `tradition` | `trd` | Historical lineage (`label`, `period`, `region`, `parent_id`) |
| 13 | `distinction` | `dst` | Drawn conceptual boundary (`a`, `b`, `author_id`, `statement`); **Invariant 9** requires exact cardinality `2 CONTRASTS` edges when active |
| 14 | `decision` | `dec` | First-class provenance record for curator rulings (dispute contestation, alias adjudication, source removal, write-back approval/rejection); excluded from conceptual canvas metrics |

---

## 2. Closed Edge Types (20 across 5 Families)

Generic edges (`related_to`, `connected_to`, `associated_with`) are prohibited.

### Family 1 — Attribution & Location (6)
| Edge Type | Direction | Status Floor | Meaning |
| --- | --- | --- | --- |
| `APPEARS_IN` | `quote -> text` | `textual` | Quote belongs to work |
| `ATTRIBUTED_TO` | `quote -> thinker` | `textual` | Quote attributed to author |
| `EXPRESSES` | `quote -> concept \| paradox` | `textual` | Span articulates concept or paradox |
| `DEFINES` | `quote \| text -> term` | `textual` | Span introduces or fixes term sense |
| `SLICED_FROM` | `quote -> source` | `textual` | Exact NFC codepoint provenance binding quote to immutable vault source |
| `EDITION_OF` | `edition -> text` | `textual` | Specific edition or translation instantiating an abstract work |

### Family 2 — Historical (4)
| Edge Type | Direction | Status Floor | Meaning |
| --- | --- | --- | --- |
| `INFLUENCED_BY` | `thinker -> thinker` | `inferential` | Historical influence (must remain acyclic) |
| `ANTICIPATES` | `thinker -> thinker` | `editorial` | Retroactive reading (never `textual`) |
| `TRANSLATED_BY` | `text \| edition -> edition \| thinker` | `textual` | Translation linkage |
| `DEVELOPS` | `thinker \| text -> position \| argument` | `textual` | Extends line of thought |

### Family 3 — Argumentative (5)
| Edge Type | Direction | Status Floor | Meaning |
| --- | --- | --- | --- |
| `CRITIQUES` | `thinker \| text \| argument -> position \| argument \| thinker` | `textual` | Named critique |
| `INVERTS` | `thinker \| argument -> position` | `textual` | Reverses claim while keeping vocabulary |
| `SUPPORTS` | `argument \| quote -> argument \| position` | `textual` | Supplies premise or textual support |
| `CONTRADICTS` | `any -> any` | `textual` | Direct incompatibility (requires spans on both sides) |
| `UNDERMINES` | `argument -> argument` | `inferential` | Removes premise warrant without direct contradiction |

### Family 4 — Comparative (3, Interpretive by Construction)
| Edge Type | Direction | Status Floor | Meaning |
| --- | --- | --- | --- |
| `RESONATES_WITH` | `concept \| position -> concept \| position` | `editorial` | Structural resemblance (mandatory `scope_note`; never identity) |
| `INCOMMENSURABLE_WITH` | `position \| concept -> position \| concept` | `editorial` | Shared vocabulary, incompatible criteria |
| `RECASTS` | `thinker -> position \| aporia` | `editorial` | Restates earlier problem in a new register |

### Family 5 — Dialectical & Structural (2, Apex v2)
| Edge Type | Direction | Status Floor | Meaning |
| --- | --- | --- | --- |
| `HAS_POLE` | `paradox -> concept \| position \| term \| quote` | `textual` | Anchors one irreducible pole of a `paradox` node (minimum 2 per paradox) |
| `CONTRASTS` | `distinction -> concept \| term \| position` | `textual` | Anchors one side of an active `distinction` node (exact cardinality 2) |

---

## 3. Edge Epistemic Status & Evidence Model

Allowed statuses: `textual`, `inferential`, `editorial`, `disputed`.

- `textual` requires `>= 1` verified span in `evidence[]` with NFC codepoint `[start, end)` verified against the vault file.
- `inferential` and `editorial` require a non-empty `warrant`.
- `disputed` requires conflicting spans and a contest note.
- `RESONATES_WITH` requires status `editorial` (or `disputed`) and a non-empty `scope_note`.
- Every `extractor` record carries 6 provenance fields: `model`, `version`, `prompt_sha`, `run_id`, `chunk_sha`, and `offset_system` (`unicode_codepoint_nfc`).

---

## 4. Ten Stage-5 Write Invariants (`lib/pipeline/invariants.ts`)

1. **Closed Node Types**: Every node type is in the 14-type enumeration.
2. **Closed Edge Types**: Every edge type is in the 20-type enumeration.
3. **Textual Span Verification**: Every `textual` edge has at least one span verified against an existing immutable vault source using NFC codepoints.
4. **Status Floor & Warrant**: Comparative types cannot be `textual`; `inferential`/`editorial` edges require a non-empty `warrant`.
5. **Reification Guard**: `RESONATES_WITH` requires a non-empty `scope_note`.
6. **Influence Acyclicity**: `INFLUENCED_BY` forms a strict DAG (no cycles).
7. **Two-Layer Integrity & Endpoint Existence**: Every Layer A edge references existing nodes, and Layer B (`discourse_edges`) remains isolated in its own table.
8. **Paradox Non-Resolution (Apex v2)**: Every `paradox` node enforces `resolution_blocked === true` and has `>= 2` outgoing `HAS_POLE` edges.
9. **Distinction Exact Cardinality (Apex v2)**: Every active `distinction` node has exactly `2` outgoing `CONTRASTS` edges.
10. **No Metadata Escape Hatch (EC-35)**: Node and edge `data` JSON payloads are recursively scanned at arbitrary object and array depth and cannot smuggle untyped relation keys (`related_to`, `connected_to`, `associated_with`, `links_to`, `relations`, `edges`, `custom_edges`, `extra_relations`).
