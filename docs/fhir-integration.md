# EHR / FHIR integration

The clinical product can exchange a **screening summary** with a hospital EHR as FHIR R4. Per the
brief we only ever **push a summary back into the record** — we never ingest imaging/EEG.

## What's built

- **Mapping** (`services/api/server/src/fhir.ts`): a patient + their completed screenings →
  - `Patient` (identified by **MRN**; name/DOB for reconciliation),
  - one `DiagnosticReport` per completed screening (screening-only, non-diagnostic conclusion),
  - `Observation`s for the objective scores (risk probability, word-recall, category fluency).
- **Export endpoint**: `GET /clinic/patients/:id/fhir` → a FHIR **collection** `Bundle`
  (`application/fhir+json`). Clinician-scoped (RLS). Also downloadable from the patient page
  ("Export FHIR").
- **Push endpoint**: `POST /clinic/patients/:id/fhir/push` → POSTs a FHIR **transaction** bundle to
  the configured server. Returns `503` when no FHIR endpoint is configured.
- **Pluggable client** (`FhirClient`): `HttpFhirClient` posts to a base FHIR URL with an optional
  bearer token. Wire it via env: `FHIR_BASE_URL` (+ optional `FHIR_TOKEN`).

## Deferred (needs hospital-provided sandbox + credentials)

- **Live SMART-on-FHIR launch** — the OAuth2 `authorization_code`/`client_credentials` flow that
  obtains a per-session access token against a specific EHR (Epic, Cerner/Oracle Health, or the SMART
  Health IT sandbox). `HttpFhirClient` takes a token today; the token-acquisition (launch context,
  scopes like `system/DiagnosticReport.write`, JWKS client auth) is the remaining piece and is
  EHR-specific. Drop-in: implement `FhirClient` with the vendor's launch, keep the mapping unchanged.
- **To demo end-to-end without an EHR**: point `FHIR_BASE_URL` at a public HAPI test server
  (e.g. `https://hapi.fhir.org/baseR4`) — the transaction bundle will create the resources there.

## Needs sign-off before production

- **Terminology mapping** — the `Observation`/`DiagnosticReport` codes currently use a local
  `CodeSystem` with human-readable displays (PLACEHOLDER). Map each concept to the agreed
  **LOINC/SNOMED** codes, and set the **MRN identifier system** to the hospital's OID.
- **Profiles** — conform resources to the hospital's required FHIR profiles (e.g. US Core) if asked.
- **Conclusion copy** — the non-diagnostic `DiagnosticReport.conclusion` strings are placeholders
  pending clinical review (they must stay screening-language, never diagnostic).
