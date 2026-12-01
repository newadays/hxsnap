# AI endpoints and MCP in EHRs: what HxSnap could plug into

Research, 2026-12-01. Public sources only; claims marked *verified* (read in a source, often a
press report rather than vendor documentation), *inferred* or *to confirm*.

## Summary

No major EHR ships a production MCP server for outside agents today. Epic announced one for
early 2027; Oracle Health documents FHIR R4 APIs, not MCP. Open-source and commercial FHIR MCP
servers wrap the same FHIR APIs HxSnap already uses. So HxSnap's record tools (`get_fhir_resource`,
`read_notes`) should stay thin wrappers over FHIR R4, and could later be **served as MCP tools**
or **swapped for an EHR's own MCP tools** without changing the agent's checks: the quote and
provenance checks run on whatever the tools return.

## Epic

- **MCP for outside agents, announced.** At HLTH (November 2026) Epic said authorized AI agents
  in third-party apps will retrieve EHR data through MCP by the first quarter of 2027, starting
  with capabilities of its FHIR APIs exposed as MCP tools in a backend context; Epic's own
  agents will also call out to other apps. *Verified* in press coverage
  ([Becker's](https://www.beckershospitalreview.com/healthcare-information-technology/ehrs/epic-to-let-outside-ai-agents-pull-ehr-data/),
  [TMCnet](https://blog.tmcnet.com/blog/rich-tehrani/ai/epic-is-opening-its-ehr-to-outside-ai-agents-through-mcp-a-front-door-beats-75000-side-doors.html),
  [Health API Guy](https://healthapiguy.substack.com/p/epic-mcp-and-the-right-to-click)).
  Which data categories and which apps: not announced (*to confirm*).
- **Agent Factory**: Epic's platform to build, run and monitor agents inside Epic; early
  adopters now, broadly available in 2027. Epic's own agents: Art (clinician documentation and
  coding), Emmie (patients, in MyChart), Penny (revenue cycle). *Verified*
  ([Fierce Healthcare, HIMSS26](https://www.fiercehealthcare.com/ai-and-machine-learning/himss26-epic-expands-ai-roadmap-previews-factory-build-and-orchestrate-ai)).
  Whether a third-party agent such as HxSnap can run inside Agent Factory: *to confirm*.
- **FHIR today**: DocumentReference and Binary.Read for clinical notes and outside-record notes
  ([open.epic: FHIR](https://open.epic.com/Interface/FHIR)); see
  [scanned-documents.md](scanned-documents.md).

## Oracle Health (Cerner)

- **No official MCP server found.** Oracle documents FHIR R4 APIs for Millennium and for the
  Oracle Health AI Application Suite
  ([Oracle Health AI Application Suite APIs](https://docs.oracle.com/en/industries/health/health-ai-application-suite/apis.html)).
  Third parties sell MCP servers over those FHIR APIs
  ([Scalekit](https://www.scalekit.com/connectors/oraclehealth),
  [ibl.ai](https://ibl.ai/developer/connectors/oracle-health-cerner)). *Verified* that these
  exist; their quality is untested.
- **Clinical AI Agent**: Oracle's ambient documentation agent, extended in 2026 with coding,
  dictation and chart review ([Oracle press release, Aug 2026](https://www.oracle.com/news/announcement/oracle-health-expands-clinical-ai-agent-with-coding-dictation-chart-review-2026-08-19/)).
  No developer API for it found (*to confirm*).

## Others

- **athenahealth**: a patient-facing MCP server reported as in progress (*verified* in one
  analyst piece only, [Scalekit](https://www.scalekit.com/blog/healthcare-ai-agent-development-stack); *to confirm*).
- **Open-source FHIR MCP servers**: WSO2 `fhir-mcp-server` (Apache-2.0; demos against the
  public HAPI server and the Epic sandbox, [README](https://raw.githubusercontent.com/wso2/fhir-mcp-server/HEAD/README.md)),
  fhirHydrant ([README](https://raw.githubusercontent.com/faulkj/fhirhydrant/HEAD/README.md)),
  healsens fhirmcp ([listing](https://mcpservers.org/es/servers/healsens/healsens-fhirmcp)), and the
  MCP-FHIR research framework ([arXiv 2506.13800](https://arxiv.org/html/2506.13800v1)).
  Any of them could front the simulated EHR's HAPI server.

## Standards that bear on AI output

- **HL7 AI Transparency on FHIR** (draft, 2026): tag a resource or element as AI-influenced and
  record the model, inputs and outputs in Provenance
  ([IG, Jan 2026 ballot](https://hl7.org/fhir/uv/aitransparency/2026Jan/index.html),
  [NIST](https://www.nist.gov/programs-projects/hl7-ai-transparency-fast-healthcare-interoperability-resources-fhir)).
  HxSnap already logs model, prompt version, cited records and quotes per run; writing that as
  a Provenance resource with the AI tag when the history is filed is a small step.
- **SMART on FHIR and CDS Hooks** remain the shipping ways for an outside app to launch in the
  EHR's context and to be called at order time (*inferred*: no AI-specific change found).

## What this means for HxSnap

1. Keep the record tools as FHIR R4 calls with HxSnap's own validation and caps. When an EHR's
   MCP server is available, map `get_fhir_resource` and `read_notes` onto its tools; the
   verification stays in HxSnap, because an outside agent must still prove every fact.
2. Optionally serve HxSnap itself as an MCP server ("get the verified history and briefing for
   accession X"), so an EHR's own agent (Epic Agent Factory, a Dragon Copilot extension) can call
   it.
3. Tag what HxSnap files with AI Transparency on FHIR when the IG is published.
