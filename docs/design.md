# Blue Shield Medical Spending Dashboard — Design

## Goal
A local, offline-capable dashboard that compares annual medical spending across years
(2024, 2025, 2026, and future years) using claims data from Blue Shield of California.
For each year: **total billed**, **plan paid** (Blue Shield), **your responsibility**
(out-of-pocket), and **claim count**. Table + simple bar charts. Annual totals.

## Key constraint
Data lives behind an OIDC login (Ping Federate) + 2FA. We never handle credentials in
code. Instead we drive the member's *own installed Chrome* against a dedicated profile;
the member logs in once by hand, and the session persists in `data/profile/` for future
refreshes (verified: refresh reuses the session with no 2FA).

## Data source (confirmed by recon)
The SPA fetches claims from an authenticated JSON gateway. Auth is via session cookies
(the JWT in request bodies is a static placeholder).

**Claims** — `POST /memberwebapp/reverseproxy-secured/v10/bsc/aip/api/bsc/gateway/facets/claims/summary/v4`
```json
{"requestHeader":{...},"requestBody":{"searchCriteria":{
  "offset":0,"maxRecords":<large>,"criteria":[
    {"name":"memberIdentifier","value":"<id>"},
    {"name":"startdateofservice","value":"YYYYMMDD"},
    {"name":"enddateofservice","value":"YYYYMMDD"},
    {"name":"groupNumber","value":"<grp>"},
    {"name":"claimStatus","value":"01, 02, 11, 15"}]}}}
```
Response: `responseBody.planMembers.planMember[0].claims.claim[]`, each with:
`claimNumber` (dedup key), `dateofService` (YYYYMMDD → year bucket),
`totalBilledAmount`, `totalPaidAmount`, `patientResponsibilityAmount`,
`copayAmount`, `coinsurance`, `deductibleAmount`, `nonCoverageAmount`,
`totalAllowedAmount`, `totalSavedAmount`, `providerName`, `claimStatusDescription`.
Plus a `claimAmounts` rollup used only as a sanity cross-check.

- The default UI window is a rolling 2 years, which clips older claims. We request a
  **wide window** (e.g. 2019-01-01 → today) with a large `maxRecords` to pull all history
  in one call — no pagination needed for this volume.

**Accumulators (My Plans cross-check)** —
`POST .../gateway/member/benefits/claims/accumulation/v2` with
`requestPeriodStartDate`/`requestPeriodEndDate` (per year). Gives plan deductible/OOP
limits + met/remaining. Used to sanity-check the current-year claim totals.

Member identifiers (`memberIdentifier`, `subscriberIdentifier`, `groupNumber`,
`memberIdentifierSuffixNumber`) are read from the live session, not hardcoded.

## Components
```
fetch.mjs       Launch Chrome (saved profile) → ensure logged in → replay claims POST
                with a wide date range → merge into data/raw/claims.json, dedup by
                claimNumber → also fetch per-year accumulators. Network only here.
compile.mjs     Pure local. Read data/raw/claims.json → bucket by dateofService year →
                sum metrics → write data/summary.json. Flags partial/low-count years.
dashboard.html  Self-contained (inline CSS/JS, hand-rolled SVG bars). Reads summary.json
                (embedded at build or via fetch) → annual comparison table + bar charts.
build.mjs       Convenience: run compile, then inline summary.json into dashboard.html
                so the HTML opens standalone with no server.
```

## Data flow & refresh
1. `node fetch.mjs` — refresh raw claims from the live session (login once if expired).
2. `node build.mjs` — compile + regenerate the standalone dashboard.
3. Open `dashboard.html`.

Re-running `fetch.mjs` merges new claims and dedups by `claimNumber`; adding a future
year (2027+) is automatic because the date window extends to "today". After the first
fetch everything is deterministic from local files — no network needed to re-render.

## Storage
- `data/raw/claims.json` — canonical merged claim records (committed; it's your data).
- `data/summary.json` — compiled annual rollup.
- `data/profile/` — Chrome session (gitignored; cookies, never credentials).
- `data/recon/`, `data/discover/` — exploration dumps (gitignored).

## Data accuracy notes
- **Cost-share components, not the rollup.** "Your responsibility" is summed from
  `copayAmount + coinsurance + deductibleAmount + nonCoverageAmount`, NOT from the
  `patientResponsibilityAmount` rollup. That rollup lags on recently-finalized claims
  (observed reading $0 while `copayAmount` is $15 on ~3 months of trailing 2026 claims,
  a $180 undercount). The components are populated immediately. `compile.mjs` warns when
  the two disagree.
- **"Total paid" ≠ "applied to OOP max."** Our "your responsibility" is what you actually
  paid. The "My Plan" OOP accumulator is what applies to your out-of-pocket *maximum* —
  a different figure. Non-covered amounts and pending/reprocessing claims count as
  spending but may not apply to the OOP max (2025: $1,714.59 paid vs $429.59 applied;
  2026: one $17.28 Rx that moved in/out of the accumulator on consecutive days). The two
  will not generally match, by design.
- **Future work (deferred):** optionally surface the plan's OOP-max usage as a separate
  labeled metric alongside "you paid" so the dashboard and the My Plan tab never look
  contradictory. Accumulator data is already fetched into `data/raw/accumulators.json`.

## Out of scope (YAGNI)
Per-claim drill-down UI, provider/filtering, PDF export. Per-claim data is retained in
`claims.json` so these can be added later without re-fetching.

## Privacy
Raw data includes member name/ID and provider names. It stays local. Only the session
folder is sensitive for access; it is gitignored.
```
