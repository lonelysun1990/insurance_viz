// fetch.mjs — refresh raw claims from the live Blue Shield session.
//
// Launches your installed Chrome against the dedicated profile in ./data/profile.
// If the saved session is still valid it proceeds with NO login/2FA; otherwise it
// waits for you to log in by hand (credentials never touch this code).
//
// It observes the claims request the page makes (to learn your member IDs + exact
// request shape), then replays it with a WIDE date range + high maxRecords to pull
// your full claim history in one call. New claims merge into data/raw/claims.json,
// deduped by claimNumber, so re-running is safe and future years are picked up
// automatically (the window always extends to "today").
//
// Run: node fetch.mjs
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require("/Users/Larry.Jin/.npm/_npx/9833c18b2d85bc59/node_modules/playwright");

const ROOT = path.dirname(new URL(import.meta.url).pathname);
const PROFILE = path.join(ROOT, "data", "profile");
const RAW = path.join(ROOT, "data", "raw");
fs.mkdirSync(RAW, { recursive: true });

const HISTORY_START = "20190101";            // pull everything from here forward
const yyyymmdd = (d) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
const TODAY = yyyymmdd(new Date());

const CLAIMS_URL_RE = /facets\/claims\/summary\/v\d/i;
const ACCUM_URL_RE = /benefits\/claims\/accumulation\/v\d/i;
const PHARM_URL_RE = /pharmacy\/claims\/find\/cloud\/v\d/i;
const TODAY_ISO = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, "0")}-${String(new Date().getDate()).padStart(2, "0")}`;
const log = (m) => console.log(`[${new Date().toISOString()}] ${m}`);

// Strip headers that must not be replayed verbatim; cookies are supplied by the context.
const cleanHeaders = (h) => {
  const out = {};
  for (const [k, v] of Object.entries(h)) {
    if (["cookie", "content-length", "host", "accept-encoding", "connection"].includes(k.toLowerCase())) continue;
    if (k.startsWith(":")) continue;
    out[k] = v;
  }
  out["content-type"] = "application/json";
  return out;
};

const ctx = await chromium.launchPersistentContext(PROFILE, {
  headless: false, channel: "chrome", viewport: { width: 1400, height: 900 },
});
const page = ctx.pages()[0] || await ctx.newPage();

// Capture the page's own claims + accumulator + pharmacy requests to learn the exact shape.
let claimsReq = null, accumReq = null, pharmReq = null;
ctx.on("request", (req) => {
  const u = req.url();
  if (CLAIMS_URL_RE.test(u) && req.method() === "POST" && !claimsReq) {
    claimsReq = { url: u, headers: req.headers(), body: req.postData() };
    log("observed medical claims request");
  }
  if (ACCUM_URL_RE.test(u) && req.method() === "POST" && !accumReq) {
    accumReq = { url: u, headers: req.headers(), body: req.postData() };
    log("observed accumulator request");
  }
  if (PHARM_URL_RE.test(u) && req.method() === "POST" && !pharmReq) {
    pharmReq = { url: u, headers: req.headers(), body: req.postData() };
    log("observed pharmacy claims request");
  }
});

const onLogin = (u) => /ping-ext|authorization\.oauth2|\/login|signin|pingfederate/i.test(u);
const authed = () => ctx.pages().some(p => !onLogin(p.url()) && p.url().includes("memberwebapp/connect"));

log("Opening claims page...");
await page.goto("https://www.blueshieldca.com/memberwebapp/connect/claimsummary/medical", { waitUntil: "domcontentloaded", timeout: 60000 }).catch(e => log("goto warn: " + e.message));
await page.waitForTimeout(5000);
if (!authed()) {
  log("Please LOG IN in the Chrome window (up to 5 minutes). Tick 'remember this device' to skip 2FA next time.");
  const dl = Date.now() + 5 * 60 * 1000;
  while (Date.now() < dl && !authed()) await page.waitForTimeout(3000);
}
if (!authed()) { log("ERROR: not authenticated; aborting."); await ctx.close(); process.exit(1); }
log("Authenticated.");

// Wait until we've observed the claims request (page fires it on load).
for (let i = 0; i < 20 && !claimsReq; i++) await page.waitForTimeout(1000);
if (!claimsReq) { log("ERROR: never saw the claims request; aborting."); await ctx.close(); process.exit(1); }

// Build a widened claims request from the observed one.
const reqObj = JSON.parse(claimsReq.body);
const crit = reqObj.requestBody.searchCriteria;
crit.offset = 0;
crit.maxRecords = 5000;
for (const c of crit.criteria) {
  if (c.name === "startdateofservice") c.value = HISTORY_START;
  if (c.name === "enddateofservice") c.value = TODAY;
}
log(`Requesting claims ${HISTORY_START} → ${TODAY} (maxRecords ${crit.maxRecords})...`);
const resp = await ctx.request.post(claimsReq.url, { headers: cleanHeaders(claimsReq.headers), data: JSON.stringify(reqObj) });
if (!resp.ok()) { log(`ERROR: claims POST returned ${resp.status()}`); await ctx.close(); process.exit(1); }
const data = await resp.json();
const pm = (data.responseBody || data).planMembers;
const rollup = pm.claimAmounts || {};
const fetched = pm.planMember?.[0]?.claims?.claim || [];
log(`Fetched ${fetched.length} claim records. Rollup says totalNumberOfClaims=${rollup.totalNumberOfClaims}.`);
if (rollup.totalNumberOfClaims && Number(rollup.totalNumberOfClaims) > fetched.length) {
  log(`NOTE: rollup total (${rollup.totalNumberOfClaims}) exceeds returned records (${fetched.length}); some may be outside the window or filtered by status.`);
}

// Merge + dedup by claimNumber.
const rawFile = path.join(RAW, "claims.json");
const existing = fs.existsSync(rawFile) ? JSON.parse(fs.readFileSync(rawFile)) : [];
const byId = new Map(existing.map(c => [c.claimNumber, c]));
let added = 0;
for (const c of fetched) { if (!byId.has(c.claimNumber)) added++; byId.set(c.claimNumber, c); }
const merged = [...byId.values()].sort((a, b) => (b.dateofService || "").localeCompare(a.dateofService || ""));
fs.writeFileSync(rawFile, JSON.stringify(merged, null, 2));
log(`Saved data/raw/claims.json: ${merged.length} total claims (${added} new this run).`);

// Fetch per-year accumulators (deductible / OOP) for the My Plans cross-check.
if (accumReq) {
  const years = [...new Set(fetched.map(c => (c.dateofService || "").slice(0, 4)).filter(Boolean))].sort();
  const accums = {};
  for (const y of years) {
    try {
      const a = JSON.parse(accumReq.body);
      a.requestBody.planMember.requestPeriodStartDate = `${y}0101`;
      a.requestBody.planMember.requestPeriodEndDate = (y === TODAY.slice(0, 4)) ? TODAY : `${y}1231`;
      const ar = await ctx.request.post(accumReq.url, { headers: cleanHeaders(accumReq.headers), data: JSON.stringify(a) });
      if (ar.ok()) { accums[y] = await ar.json(); log(`accumulator ${y} ok`); }
    } catch (e) { log(`accumulator ${y} warn: ${e.message}`); }
  }
  fs.writeFileSync(path.join(RAW, "accumulators.json"), JSON.stringify(accums, null, 2));
  log(`Saved data/raw/accumulators.json (${Object.keys(accums).length} years).`);
}

// ---- Pharmacy claims: trigger the Prescriptions tab, then replay wide. ----
try {
  log("Loading Prescriptions (pharmacy) tab...");
  await page.getByText(/^Prescriptions$/i).first().click({ timeout: 8000 }).catch(async () => {
    await page.goto("https://www.blueshieldca.com/memberwebapp/connect/claimsummary/pharmacy", { waitUntil: "domcontentloaded", timeout: 45000 }).catch(() => {});
  });
  for (let i = 0; i < 20 && !pharmReq; i++) await page.waitForTimeout(1000);
  if (pharmReq) {
    const pobj = JSON.parse(pharmReq.body);
    pobj.requestBody.startDate = "2019-01-01";
    pobj.requestBody.endDate = TODAY_ISO;
    pobj.requestBody.pageIndex = 1;
    pobj.requestBody.pageSize = "1000";
    const pr = await ctx.request.post(pharmReq.url, { headers: cleanHeaders(pharmReq.headers), data: JSON.stringify(pobj) });
    if (pr.ok()) {
      const pdata = await pr.json();
      const rxAll = ((pdata.responseBody || pdata).claims || []).filter(c => c.reverseIndicator !== "1");
      const rxFile = path.join(RAW, "pharmacy.json");
      const rxExisting = fs.existsSync(rxFile) ? JSON.parse(fs.readFileSync(rxFile)) : [];
      const rxById = new Map(rxExisting.map(c => [c.claimControlNumber, c]));
      let rxAdded = 0;
      for (const c of rxAll) { if (!rxById.has(c.claimControlNumber)) rxAdded++; rxById.set(c.claimControlNumber, c); }
      const rxMerged = [...rxById.values()].sort((a, b) => (b.serviceDate || "").localeCompare(a.serviceDate || ""));
      fs.writeFileSync(rxFile, JSON.stringify(rxMerged, null, 2));
      log(`Saved data/raw/pharmacy.json: ${rxMerged.length} pharmacy claims (${rxAdded} new this run).`);
    } else log(`pharmacy POST returned ${pr.status()}`);
  } else log("NOTE: never observed the pharmacy request; skipped pharmacy.");
} catch (e) { log("pharmacy warn: " + e.message); }

await ctx.close();
log("Done.");
