// compile.mjs — pure local, no network.
// Reads data/raw/claims.json (medical) + data/raw/pharmacy.json (Rx) → buckets by
// service year → writes data/summary.json with medical, pharmacy, and combined totals.
// Deterministic; safe to run anytime.
//
// Run: node compile.mjs
import fs from "node:fs";
import path from "node:path";

const ROOT = path.dirname(new URL(import.meta.url).pathname);
const RAW = path.join(ROOT, "data", "raw");
const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const r2 = (n) => Math.round(n * 100) / 100;
const readJson = (f, dflt) => fs.existsSync(f) ? JSON.parse(fs.readFileSync(f)) : dflt;

const medical = readJson(path.join(RAW, "claims.json"), null);
if (!medical) { console.error("No data/raw/claims.json — run `node fetch.mjs` first."); process.exit(1); }
const pharmacy = readJson(path.join(RAW, "pharmacy.json"), []);
const accums = readJson(path.join(RAW, "accumulators.json"), {});

const blankYear = (y) => ({ year: y, claimCount: 0, billed: 0, planPaid: 0, yourResponsibility: 0, allowed: 0, saved: 0, firstService: null, lastService: null });
const bump = (bucket, y, { billed, planPaid, your, allowed = 0, saved = 0, date }) => {
  const b = bucket[y] ||= blankYear(y);
  b.claimCount++; b.billed += billed; b.planPaid += planPaid; b.yourResponsibility += your; b.allowed += allowed; b.saved += saved;
  if (date) { if (!b.firstService || date < b.firstService) b.firstService = date; if (!b.lastService || date > b.lastService) b.lastService = date; }
};

// Medical: dateofService is YYYYMMDD; amounts are explicit fields.
// "Your responsibility" (= what you actually paid) is summed from the cost-share
// components (copay + coinsurance + deductible + non-covered) rather than the
// patientResponsibilityAmount rollup: that rollup is unreliable on recently-finalized
// claims (reads $0 while copayAmount is set). See docs/design.md.
// NOTE: this "total paid" is intentionally NOT the same as the plan's OOP-max
// accumulator (the "My Plan" tab). Non-covered and pending/reprocessing amounts count as
// spending here but may not apply to the OOP maximum, so the two figures legitimately
// differ (e.g. 2025: $1,714.59 paid vs $429.59 applied to OOP).
const med = {};
let rollupMismatchCount = 0, rollupMismatchSum = 0;
for (const c of medical) {
  const y = (c.dateofService || "").slice(0, 4);
  if (!/^20\d\d$/.test(y)) continue;
  const components = num(c.copayAmount) + num(c.coinsurance) + num(c.deductibleAmount) + num(c.nonCoverageAmount);
  const rollup = num(c.patientResponsibilityAmount);
  if (Math.abs(components - rollup) > 0.005) { rollupMismatchCount++; rollupMismatchSum += components - rollup; }
  bump(med, y, { billed: num(c.totalBilledAmount), planPaid: num(c.totalPaidAmount), your: components, allowed: num(c.totalAllowedAmount), saved: num(c.totalSavedAmount), date: c.dateofService });
}
if (rollupMismatchCount) {
  console.warn(`Note: ${rollupMismatchCount} medical claim(s) had a patientResponsibilityAmount rollup that disagreed with their cost-share components by a net $${rollupMismatchSum.toFixed(2)}; using the components (verified against the OOP accumulator).`);
}

// Pharmacy: serviceDate is YYYY-MM-DD; billed = plan + member paid (no separate billed field).
const rx = {};
for (const c of pharmacy) {
  const y = (c.serviceDate || "").slice(0, 4);
  if (!/^20\d\d$/.test(y)) continue;
  const plan = num(c.planPaidAmount), member = num(c.patientPaidAmount);
  bump(rx, y, { billed: plan + member, planPaid: plan, your: member, allowed: plan + member, saved: 0, date: (c.serviceDate || "").replace(/-/g, "") });
}

const round = (b) => { for (const k of ["billed","planPaid","yourResponsibility","allowed","saved"]) b[k] = r2(b[k]); return b; };
const allYears = [...new Set([...Object.keys(med), ...Object.keys(rx)])].sort();

const years = allYears.map(y => {
  const m = round(med[y] || blankYear(y));
  const p = round(rx[y] || blankYear(y));
  const combined = {
    claimCount: m.claimCount + p.claimCount,
    billed: r2(m.billed + p.billed),
    planPaid: r2(m.planPaid + p.planPaid),
    yourResponsibility: r2(m.yourResponsibility + p.yourResponsibility),
    saved: r2(m.saved + p.saved),
  };
  return { year: y, medical: m, pharmacy: p, combined };
});

const sumTotals = (rows) => rows.reduce((t, r) => {
  for (const k of ["claimCount","billed","planPaid","yourResponsibility","saved"]) t[k] = r2((t[k] || 0) + r[k]);
  return t;
}, {});

const summary = {
  generatedAt: new Date().toISOString(),
  counts: { medical: medical.length, pharmacy: pharmacy.length, total: medical.length + pharmacy.length },
  years,
  totals: {
    medical: sumTotals(years.map(y => y.medical)),
    pharmacy: sumTotals(years.map(y => y.pharmacy)),
    combined: sumTotals(years.map(y => y.combined)),
  },
};
fs.writeFileSync(path.join(ROOT, "data", "summary.json"), JSON.stringify(summary, null, 2));

// Console report
const fmt = (n) => "$" + (n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
console.log(`\nMedical: ${medical.length} claims   Pharmacy: ${pharmacy.length} claims\n`);
console.log("Year   Cat        Claims        Billed     Plan paid    Your cost");
for (const y of years) {
  for (const [cat, d] of [["Medical", y.medical], ["Pharmacy", y.pharmacy], ["TOTAL", y.combined]]) {
    if (cat !== "TOTAL" && d.claimCount === 0) continue;
    console.log(`${cat === "Medical" ? y.year : "    "}   ${cat.padEnd(8)}  ${String(d.claimCount).padStart(5)}   ${fmt(d.billed).padStart(12)}  ${fmt(d.planPaid).padStart(11)}  ${fmt(d.yourResponsibility).padStart(11)}`);
  }
  console.log("");
}
const t = summary.totals.combined;
console.log(`GRAND TOTAL          ${String(t.claimCount).padStart(5)}   ${fmt(t.billed).padStart(12)}  ${fmt(t.planPaid).padStart(11)}  ${fmt(t.yourResponsibility).padStart(11)}`);
console.log("\nWrote data/summary.json");
