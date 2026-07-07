// Discovery script: pin down the exact claims API contract.
// Reuses the saved login session in ./data/profile (should skip 2FA).
// Logs full request URL + method + POST body for gateway/claim calls,
// and saves their JSON responses, so we know how to page + filter by year.
//
// Run: node discover.mjs
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require("/Users/Larry.Jin/.npm/_npx/9833c18b2d85bc59/node_modules/playwright");

const ROOT = "/Users/Larry.Jin/Documents/projects/insurance";
const PROFILE = path.join(ROOT, "data", "profile");
const OUT = path.join(ROOT, "data", "discover");
const LOG = path.join(OUT, "discover.log");
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(LOG, ""); // truncate — no stale contamination

const log = (m) => { const l = `[${new Date().toISOString()}] ${m}`; console.log(l); fs.appendFileSync(LOG, l + "\n"); };

// Endpoints that carry real member/claims data (the authenticated gateway).
const isData = (u) => /aip\/api|gateway|claim/i.test(u) && !/kill-switch|auditing|splunk/i.test(u);

const requests = []; // {method, url, postData}
const responses = []; // {method, url, status, file, bytes}
let n = 0;

const ctx = await chromium.launchPersistentContext(PROFILE, {
  headless: false, channel: "chrome", viewport: { width: 1400, height: 900 },
});

ctx.on("request", (req) => {
  const u = req.url();
  if (!isData(u)) return;
  requests.push({ method: req.method(), url: u, postData: req.postData() || null });
  log(`REQ ${req.method()} ${u.slice(0, 160)}`);
  const pd = req.postData();
  if (pd) log(`    POST BODY: ${pd.slice(0, 300)}`);
});

ctx.on("response", async (resp) => {
  const u = resp.url();
  if (!isData(u)) return;
  const ct = (resp.headers()["content-type"] || "").toLowerCase();
  if (!ct.includes("json")) return;
  const body = await resp.body().catch(() => null);
  if (!body) return;
  const file = `resp_${String(++n).padStart(2, "0")}.json`;
  fs.writeFileSync(path.join(OUT, file), body);
  responses.push({ method: resp.request().method(), url: u, status: resp.status(), file, bytes: body.length });
  log(`RESP ${resp.status()} ${body.length}b -> ${file}  ${u.slice(0, 120)}`);
});

const onLogin = (u) => /ping-ext|authorization\.oauth2|\/login|signin|pingfederate/i.test(u);
const looksAuthed = () => ctx.pages().some(p => !onLogin(p.url()) && p.url().includes("memberwebapp/connect"));

const page = ctx.pages()[0] || await ctx.newPage();
log("Navigating to claims page (reusing saved session)...");
await page.goto("https://www.blueshieldca.com/memberwebapp/connect/claimsummary/medical", { waitUntil: "domcontentloaded", timeout: 60000 }).catch(e => log("goto warn: " + e.message));
await page.waitForTimeout(5000);

if (!looksAuthed()) {
  log("Session not active — please log in in the window (up to 5 min).");
  const dl = Date.now() + 5 * 60 * 1000;
  while (Date.now() < dl && !looksAuthed()) await page.waitForTimeout(3000);
}
log(looksAuthed() ? "Authenticated (session reused, no 2FA)." : "Still not authenticated.");

// Give the claims SPA time to fire all its data calls (no networkidle — SPA polls forever).
await page.waitForTimeout(10000);

fs.writeFileSync(path.join(OUT, "requests.json"), JSON.stringify(requests, null, 2));
fs.writeFileSync(path.join(OUT, "responses.json"), JSON.stringify(responses, null, 2));
log(`DONE. ${requests.length} data requests, ${responses.length} JSON responses saved.`);
await page.waitForTimeout(3000);
await ctx.close();
log("Closed.");
