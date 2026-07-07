# Healthcare Spending Dashboard (Blue Shield of California)

A local, offline dashboard comparing your annual healthcare spending — total billed,
Blue Shield paid, your out-of-pocket, and claim count — across **medical and pharmacy**
claims. Data is downloaded once into local files; re-rendering needs no network.

## Quick start

```bash
node fetch.mjs      # opens Chrome, you log in once, pulls claims → data/raw/
node build.mjs      # compiles + regenerates dashboard.html
open dashboard.html # view it (or double-click in Finder)
```

Then open **`dashboard.html`** in any browser. It's fully self-contained.

## How it works

| File | Role |
|------|------|
| `fetch.mjs` | Launches your installed Chrome against a dedicated profile (`data/profile/`). You log in **yourself** — credentials never touch this code. It observes the medical **and** pharmacy claims API calls the page makes (clicking the Prescriptions tab to trigger the pharmacy one), then replays both with a wide date range to pull all available claims. Merges into `data/raw/claims.json` (medical, dedup by `claimNumber`) and `data/raw/pharmacy.json` (Rx, dedup by `claimControlNumber`). Also grabs per-year deductible/OOP accumulators. **Only this step uses the network.** |
| `compile.mjs` | Pure local. Buckets medical + pharmacy claims by service year, sums the metrics → `data/summary.json` (medical / pharmacy / combined). |
| `build.mjs` | Runs `compile.mjs`, then inlines the summary into `dashboard.template.html` → standalone `dashboard.html`. |
| `dashboard.template.html` | The dashboard UI (inline CSS/JS, hand-rolled SVG charts — no dependencies, no internet). |
| `discover.mjs` | Optional diagnostic: dumps the API requests/responses if Blue Shield changes its endpoints and `fetch.mjs` needs re-pointing. |

## Refreshing later (e.g. in 2027)

Just run `node fetch.mjs && node build.mjs` again. The fetch window always extends to
"today", so new claims and new years are picked up automatically and merged without
duplicates. After fetching, everything is deterministic from local files.

## Login notes

- The saved session in `data/profile/` expires fairly quickly, so most fetch runs will
  ask you to log in. Tick **"remember this device"** at login to reduce 2FA prompts.
- If SMS 2FA codes don't arrive, choose the **email** option.

## Data sources (Blue Shield gateway endpoints)

- **Medical claims:** `POST .../aip/api/bsc/gateway/facets/claims/summary/v4`
  (records under `responseBody.planMembers.planMember[0].claims.claim[]`).
- **Pharmacy claims:** `POST .../aip/api/bsc/gateway/pharmacy/claims/find/cloud/v2`
  (records under `responseBody.claims[]`; triggered by the "Prescriptions" tab).
- **Accumulators:** `POST .../aip/api/bsc/gateway/member/benefits/claims/accumulation/v2`.

Auth is via session cookies (the JWT in request bodies is a static placeholder).

## Data scope & caveats

- **Coverage extent:** claims only go back to **Oct 2024** (your current plan's history).
  Asking for earlier dates returns nothing — that data isn't available through this account.
- **The earliest year is partial** — 2024 medical is Oct–Dec only.
- **"Your responsibility"** = your out-of-pocket: copay + coinsurance + deductible +
  non-covered (medical); member-paid (pharmacy).
- **Pharmacy "billed"** = plan-paid + member-paid (the drug cost; the Rx endpoint has no
  separate billed field).
- The dashboard sums actual per-claim records (verifiable). The medical API's
  `totalNumberOfClaims` (~72) is a broader account-wide counter that includes pharmacy and
  other categories; it is **not** used for totals.

## Files that stay local / private

- `data/profile/` — your Chrome login session (cookies, **not** credentials). Gitignored.
- `data/raw/claims.json` — your claim records (includes provider names). Committed as
  your local copy; keep this repo private.
