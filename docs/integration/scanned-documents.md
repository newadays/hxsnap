# Scanned documents (Epic's Media tab, Oracle Health Document Imaging): pulling them in and making them searchable

Proposal, 2026-12-01. Not built. Claims marked *verified* (read in a source), *inferred* or
*to confirm*.

## Why

Much of the history that changes a read sits in documents no one typed into the EHR: faxed
outside records, scanned operative and pathology reports from another hospital, referral
letters, handwritten pre-procedure questionnaires (contrast reactions, implants), outside
imaging reports. In Epic these show on the **Media tab** of Chart Review. HxSnap's
`read_notes` reads typed notes and report text only, so today all of it is invisible to it.

## Where the documents live and how they reach Epic

- Scanned documents are usually stored in an enterprise content system (Hyland OnBase is
  common), and Epic shows them on the Media tab. *Verified*: Hyland's Integration for Epic
  docs say scanned documents appear on the Media tab in Chart Review, and that Epic calls an
  API with the OnBase document handle to show one
  ([Hyland: retrieving documents](https://support.hyland.com/r/OnBase/Integration-for-Epic/Foundation-23.1/Integration-for-Epic/Usage/Epic-Desktop-Document-Retrieval/Retrieving-Documents)).
- OnBase tells Epic about a new document through a DocumentReference endpoint on OnBase's FHIR
  server. *Verified*
  ([Hyland: missing DocumentReference endpoint](https://support.hyland.com/r/OnBase/Integration-for-Epic/Foundation-23.1/Integration-for-Epic/Installation/Troubleshooting/Front-Office-Scanning-Troubleshooting/Missing-Document-Reference-Endpoint)).
- Scans sent to Epic by interface use HL7 v2 **MDM** messages (Epic's incoming scanned
  document interface). *Inferred* from a third-party integration article
  ([Nirmitee: OnBase–Epic integration](https://nirmitee.io/blog/onbase-epic-integration/));
  *to confirm* against open.epic.com and the site's interface catalogue.
- Epic's FHIR API lists DocumentReference and Binary.Read for clinical notes and **outside
  record clinical notes**. *Verified* ([open.epic: FHIR](https://open.epic.com/Interface/FHIR)).
  Whether Media-tab scans are exposed through these at a given site is *to confirm*: it
  depends on the document type's configuration.
- US Core: a DocumentReference's `content.attachment.url` points to a Binary (or another
  endpoint) that holds the PDF or image; scanned reports may exist only as DocumentReference.
  *Verified* ([US Core clinical notes](https://hl7.org/fhir/us/core/clinical-notes.html)).

## Oracle Health (Cerner) Millennium

- Millennium stores scanned and imported documents in **Oracle Health Document Imaging**
  (formerly CAMM/ProVision Document Imaging), separate from Millennium multimedia (DICOM,
  audio, video, image files); each document is identified by a BLOB handle. *Verified* in
  Oracle's EHI export overview
  ([Oracle: EHI export data overview](https://oracle.com/a/ocom/docs/industries/healthcare/cerner-corp-patient-population-ehi-export-data-overview.pdf));
  CareAware MultiMedia (CAMM) archives images shown in PowerChart's multimedia section
  ([Cerner–Stryker integration slides](https://www.slideshare.net/slideshow/integrating-cerner-millennium-wstryker-surgical-imaging-system/120048679)).
- FHIR: DocumentReference contents are at the attachment URL, read through Binary. Oracle says
  Binary is currently limited to CCDs, clinical documents, diagnostic reports and message
  content, and PDF retrieval needs the Clinical Reporting (XR) product at the site. *Verified*
  ([Oracle: Binary](https://docs.oracle.com/en/industries/health/millennium-platform-apis/mfrap/binary.html),
  [Oracle: DocumentReference](https://fhir.cerner.com/millennium/r4/foundation/documents/document-reference)).
  Developers report 403, 404 and 422 errors and timeouts fetching XR PDF binaries
  ([Oracle forums](https://forums.oracle.com/ords/apexds/post/cannot-download-documentreferences-or-their-linked-binaries-0608)).
  Whether Document Imaging scans are exposed through FHIR at a given site is *to confirm*.
- HL7: inbound MDM for documents is asked about on Oracle's forums without an answer
  ([forum](https://forums.oracle.com/ords/apexds/post/hl7-mdm-t02-imaging-order-messages-inbound-to-client-cerner-4745));
  the site's interface team is the authority (*to confirm*).
- So on Millennium the acquisition order is the same: FHIR DocumentReference and Binary where
  the site exposes them; the interface engine's document feed; or the Document Imaging export by
  BLOB handle. Expect to retry Binary reads and to fall back to the feed.

## The pipeline

```
 MDM^T02 / FHIR DocumentReference+Binary / OnBase API
        │  (new document, or the backlog of a patient with an order)
        ▼
 1 acquire ─► 2 text ─► 3 chunk ─► 4 index (Postgres: full text + vectors) ─► 5 read_notes
                (born-digital PDF: text layer; scans: OCR by page)         hybrid search, quotes
```

1. **Acquire**, event-driven, three sources in order of preference:
   (a) FHIR `DocumentReference?patient=…` then `Binary` read, where the site exposes Media
   document types; (b) a copy of the MDM feed from the interface engine (OBX-5 as an encoded
   PDF or TIFF); (c) the content system's own API (OnBase), by document handle. When an order
   arrives (ORM), queue that patient's backlog, so documents are indexed before the study is
   opened. Store metadata: patient, document type, **date of service and scan date apart**
   (a 2019 operative note scanned in 2026 is dated 2019), source facility, page count and
   content hash (faxes arrive twice).
2. **Text.** A born-digital PDF keeps its text layer. Scans and faxes are transcribed page by
   page with a vision model (Claude reads PDFs and images directly, handles tables, stamps and
   handwriting, and can flag what it cannot read) or a classic OCR engine for volume. Text is
   kept **per page**, with a confidence flag, and the transcription is done once at ingest,
   never per study.
3. **Chunk** on section headings and page breaks, a few hundred words each with overlap, each
   chunk keeping its document, page and section.
4. **Index** in PostgreSQL (below): full text and an embedding per chunk.
5. **Retrieve.** `read_notes` searches scanned documents as it searches typed notes, adding a
   semantic search beside the pattern search: patterns find what notes abbreviate ("s/p R
   nephrectomy", "AICD"); embeddings find what is said differently ("the kidney was taken
   out"). Results from both are merged (reciprocal rank fusion) and returned as passages with
   document, page and date. **The quote check is unchanged**: a fact from a scan must quote words
   that the page's transcription contains, and the source drawer shows the page image beside the
   text, so the radiologist can check the transcription.

## Database: PostgreSQL with pgvector

Recommendation: **PostgreSQL 16+ with the pgvector extension**, one `chunks` table:

| Column | Use |
|---|---|
| patient_id, doc_id, page, section | scope every search to one patient; cite page |
| service_date, scan_date, doc_type, source | date filters; event date vs. filing date |
| text, `tsv tsvector` (GIN index) | lexical search, ranked |
| `embedding vector(1024)` (HNSW index) | semantic search |
| ocr_confidence, content_hash | warn on poor scans; drop duplicates |

Why this engine:
- **Every search is one patient's chart.** A patient has hundreds to a few thousand chunks,
  so a query filters to them first (B-tree on patient_id, hash partitions by patient) and
  ranks exactly; the vector index matters for scale across the enterprise, not per query.
- **Lexical and semantic search, metadata filters and transactions in one engine**, with no
  second store to keep in sync. pgvector's HNSW index scales to tens of millions of vectors on
  one node; partitioning, read replicas and a managed service (Aurora, Azure, Cloud SQL, all
  with pgvector) take it further. *Inferred* from pgvector's documentation.
- **It is already here**: the simulated EHR's HAPI FHIR server runs on Postgres. Hospitals run
  it under their own security, audit, backup and row-level security, and nothing leaves their
  network.
- Alternatives: OpenSearch/Elasticsearch (strong BM25 and vectors, but a second system to run
  and secure); a dedicated vector database (adds a store without lexical search we need);
  Cloudflare Vectorize + D1 (fine for the public demo, but PHI should stay in the hospital's
  network). The Worker can reach Postgres through Cloudflare Hyperdrive when needed.

**Embeddings.** Anthropic does not offer an embedding model. Options: Voyage AI (Anthropic's
recommended partner; needs a BAA for PHI) or an open model served inside the hospital
network. *To decide* with the site's security team.

## Safety and limits

- A transcription can be wrong. Facts from scans keep the page reference, the radiologist can
  open the image, and low-confidence pages are labelled as such in the briefing.
- Handwriting and poor faxes will be missed sometimes; a gap ("no outside operative note
  found") must say what was searched, never claim the document does not exist.
- PHI: documents, text and embeddings are PHI. Encrypt at rest, log every read, keep the index
  inside the hospital network, and use model and embedding providers only under a BAA.

## Prototype on the simulated EHR (next step)

1. Render some of `ehr/notes/` as scanned PDFs (skewed, faxed, a stamp, one handwritten
   page), synthetic as always, and send them as MDM^T02 through `ehr/interface/engine.mjs`.
2. An ingest worker in `ehr/` (transcribe with Claude, chunk, embed) writing to the HAPI
   Postgres with pgvector enabled.
3. `readNotes` in `worker/src/ehr.ts` gains the hybrid search behind the same tool; the quote
   check and the scenarios' answer keys stay as they are, plus a scenario whose history is
   only in a scanned outside operative note.
