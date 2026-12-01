# HxSnap beside the PACS: FHIRcast, URL launch, marketplaces

Status: FHIRcast follow and URL launch built and running on the simulated EHR (2026-11-30),
against a simulated hub and dictation system. Not tested with a real PACS. Synthetic data only.

The history itself reaches the report without HxSnap's page (automatic-delivery.md). The page
is for reading the sources, steering and asking the chart, so it should already be on the
right study when the radiologist looks at it, without a click.

## 1. FHIRcast: HxSnap follows the open study (primary)

*Verified:* [FHIRcast](https://hl7.org/fhir/uv/fhircast/2024May/index.html) is the HL7
standard that keeps reading-room apps on the same patient and study. A *driving application*
(PACS, worklist or reporting system) publishes events to a *hub*; subscribed apps follow. In
3.0 subscribers get events over a WebSocket. IHE's Integrated Reporting Applications (IRA)
profile builds on it for PACS, reporting and AI apps ([Medplum on
IRA](https://www.medplum.com/blog/ihe-ira-radiology-reporting)). Sectra promotes it
([Sectra](https://medical.sectra.com/?p=564311)); Rad AI uses it for vendor integrations
([Rad AI](https://eng.radai.com/p/the-evolution-of-radiology-reporting)).
*To confirm:* whether PowerScribe One or a site's Philips PACS acts as a driving app or hub.

**Built:**
- `ehr/fhircast/hub.mjs`: a small FHIRcast 3.0 hub (subscribe, WebSocket channel, publish,
  get current context; no auth, no content sharing). Service `hxsnap-fhircast` on 127.0.0.1;
  HxSnap's API passes `/api/hub` through, WebSockets included, so the browser needs no other port.
- `worker/src/hub.ts`: the same hub as a Cloudflare Durable Object (one per topic, WebSockets
  hibernating between events), served by the API wherever no `FHIRCAST_URL` is set, so the
  prototype on hxsnap.pages.dev follows too. There `public/room.js` gives each browser its own
  topic (kept in localStorage), so visitors do not drive one another's pages; `?topic=` joins a
  named one, for example from another machine.
- `public/widget.html`: HxSnap's compact panel, as a background window that follows the hub, or
  as a web PACS plugin given the study in its URL (`widget.html?acc=...`; `public/pacs.html` is a
  simulated web PACS that hosts it).
- The simulated dictation system is the driving app: opening a report publishes
  `DiagnosticReport-open` with `report`, `patient` and `study` (accession as an `ACSN`
  identifier); leaving it publishes `DiagnosticReport-close`.
- HxSnap subscribes to `DiagnosticReport-open/close` and `ImagingStudy-open/close` and opens
  the accession. A card above the worklist shows the state and turns following off and on.
  A subscriber that joins mid-session gets the current study at once. Measured: 0.2-1 s.
- Topic: one shared demo topic (`hxsnap-reading-room`, or `?topic=` on both pages). In a
  hospital the topic comes from the radiologist's sign-in (SMART on FHIR launch).

A PACS (or a script standing in for one) can drive it too:

```
curl -X POST https://<hxsnap>/api/hub -H 'Content-Type: application/json' -d '{"timestamp":"2026-11-30T09:00:00Z","id":"1",
 "event":{"hub.topic":"hxsnap-reading-room","hub.event":"ImagingStudy-open","context":[{"key":"study","resource":{"resourceType":
 "ImagingStudy","id":"s1","identifier":[{"type":{"coding":[{"code":"ACSN"}]},"value":"ACC-833101"}]}}]}}'
```

The reverse proxy in front of HxSnap must pass WebSocket upgrades on `/api/hub/ws/`.

**In a hospital:** point HxSnap at the site's hub instead of the demo one, get the topic and
an access token from the SMART launch, and match the study by accession (as now) or Study
Instance UID. Where the PACS is not a FHIRcast driver but the worklist is (for example a
reading-worklist product that drives PACS and dictation), subscribe to the worklist's hub.

## 2. URL launch: the fallback that works almost everywhere

*Verified:* most PACS can open an external URL with study fields filled in, as a toolbar button
or right-click item ([Intelerad](https://inteleviewer.documentation.intelerad.com/iv-help/PACS-5-3-1-P45/en/Content/Topics/IV_SequenceProtocols_Launch3rdParty.html),
[eRAD](https://helpserver.erad.com/links/EP/Server/en_US/9.9.9/Help/Admin_Settings/Server_Settings/External_Applications.htm);
for Philips IntelliSpace PACS Enterprise a third-party tool adds a
[right-click item](https://pacslogic.freshdesk.com/support/solutions/articles/16000077054-philips-isite-pacs-enterprise-integration),
and Philips offers an [API/SDK](https://www.philips.be/healthcare/product/HCNOCTN70/intellispace-pacs-application-program-interface)).

**Built:** `GET /launch?accession={AccessionNumber}` opens that study; an unknown accession
opens the worklist with a notice. The simulated dictation system shows the same link as
"Open in HxSnap". The PACS admin configures the URL template once. Missing for production:
single sign-on, so the radiologist does not sign in twice. Each launch is a click and a
window; it does not follow the next study.

## 3. Inside the viewer as a DICOM object (option, not built)

HxSnap could write its briefing into the study as a DICOM Structured Report or a secondary
capture image, which every PACS displays. Read-only: no steering or questions.

## 4. Proposal: vendor app marketplaces (after the hackathon)

PACS and AI-orchestration vendors run marketplaces that embed partner apps in the viewer and
handle deployment, sign-on and study context. The proposal: once FHIRcast and URL launch work
at a pilot site, apply to the marketplace of that site's PACS vendor (Philips, Sectra and
others) and to the AI-orchestration platforms the site uses, packaging HxSnap as a companion
panel that follows the open study. *To confirm with each vendor:* programme terms, the SDK
or embedding method, security review, and what regulatory status they require. Expect a
partnership, a validation project and months, not weeks.

## Questions for vendors
1. Does the PACS (version at the site) act as a FHIRcast driving application or host a hub?
   Which events (`ImagingStudy-open`, `DiagnosticReport-open`) and context does it send?
2. If not, does it support a URL launch with the accession number, and with SSO?
3. Does PowerScribe One publish or subscribe to FHIRcast (questions-for-microsoft.md, 10)?
