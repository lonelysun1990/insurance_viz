// discover-pharmacy.mjs — find the pharmacy/Rx claims endpoint (if the portal has one).
// Reuses saved session. Visits candidate pharmacy pages + scans the claims page nav
// for pharmacy/prescription links, capturing every data API call it sees.
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("/Users/Larry.Jin/.npm/_npx/9833c18b2d85bc59/node_modules/playwright");

const ROOT = path.dirname(new URL(import.meta.url).pathname);
const PROFILE = path.join(ROOT, "data", "profile");
const OUT = path.join(ROOT, "data", "discover-rx");
fs.mkdirSync(OUT, { recursive: true });
const LOG = path.join(OUT, "log.txt"); fs.writeFileSync(LOG, "");
const log = (m) => { const l=`[${new Date().toISOString()}] ${m}`; console.log(l); fs.appendFileSync(LOG, l+"\n"); };

// Broad: any gateway/claim/pharmacy/rx/drug/prescription data call.
const isData = (u) => /aip\/api|gateway|claim|pharmac|\/rx|drug|prescri/i.test(u) && !/kill-switch|auditing|splunk|\.js|\.css|i18n|translate|assets\/config|cms\/bsca/i.test(u);
const reqs = [], resps = []; let n = 0;

const ctx = await chromium.launchPersistentContext(PROFILE, { headless:false, channel:"chrome", viewport:{width:1400,height:900} });
const page = ctx.pages()[0] || await ctx.newPage();
ctx.on("request", (req) => { const u=req.url(); if(isData(u)){ reqs.push({method:req.method(),url:u,postData:req.postData()||null}); log(`REQ ${req.method()} ${u.slice(0,150)}`); const pd=req.postData(); if(pd)log("   body: "+pd.slice(0,220)); } });
ctx.on("response", async (resp) => { const u=resp.url(); if(!isData(u))return; const ct=(resp.headers()["content-type"]||"").toLowerCase(); if(!ct.includes("json"))return; const b=await resp.body().catch(()=>null); if(!b)return; const f=`rx_${String(++n).padStart(2,"0")}.json`; fs.writeFileSync(path.join(OUT,f),b); resps.push({url:u,status:resp.status(),file:f,bytes:b.length}); log(`RESP ${resp.status()} ${b.length}b -> ${f}  ${u.slice(0,110)}`); });

const onLogin = (u)=>/ping-ext|authorization\.oauth2|\/login|signin|pingfederate/i.test(u);
const authed = ()=>ctx.pages().some(p=>!onLogin(p.url())&&p.url().includes("memberwebapp/connect"));
log("Opening claims page...");
await page.goto("https://www.blueshieldca.com/memberwebapp/connect/claimsummary/medical",{waitUntil:"domcontentloaded",timeout:60000}).catch(e=>log("warn "+e.message));
await page.waitForTimeout(5000);
if(!authed()){ log("Please LOG IN (up to 5 min)."); const dl=Date.now()+3e5; while(Date.now()<dl&&!authed())await page.waitForTimeout(3000); }
if(!authed()){ log("ERROR not authed"); await ctx.close(); process.exit(1); }
log("Authenticated.");
await page.waitForTimeout(4000);

// 1) Screenshot the claims page and dump ALL short clickable/tab labels.
await page.waitForTimeout(4000);
await page.screenshot({ path: path.join(OUT, "claims_page.png"), fullPage: true }).catch(()=>{});
const clickables = await page.evaluate(() => [...document.querySelectorAll("a,button,[role=tab],li,span,div")]
  .map(e => (e.textContent||"").replace(/\s+/g," ").trim())
  .filter(t => t && t.length <= 22 && /medical|pharm|dental|vision|prescri|\brx\b|drug/i.test(t)));
log("tab/label candidates: " + JSON.stringify([...new Set(clickables)]).slice(0, 400));

// 2) Try clicking a Pharmacy / Prescription tab on the claims page.
for (const label of ["Pharmacy", "Prescription", "Prescriptions", "Rx", "Dental"]) {
  try {
    const el = page.getByText(new RegExp(`^${label}$`, "i")).first();
    if (await el.count().catch(()=>0)) {
      log(`clicking tab: ${label}`);
      await el.click({ timeout: 4000 }).catch(e=>log("  click warn "+e.message));
      await page.waitForTimeout(8000);
      log(`  after ${label} click, url=${page.url().slice(0,80)}`);
      await page.screenshot({ path: path.join(OUT, `after_${label}.png`) }).catch(()=>{});
    }
  } catch (e) { log("tab "+label+" warn "+e.message); }
}

// 3) Direct pharmacy URL, longer wait, screenshot, and capture rendered text.
log("visiting /claimsummary/pharmacy directly...");
await page.goto("https://www.blueshieldca.com/memberwebapp/connect/claimsummary/pharmacy", { waitUntil:"domcontentloaded", timeout:45000 }).catch(e=>log("warn "+e.message));
await page.waitForTimeout(15000);
log(`  landed ${page.url().slice(0,90)}`);
await page.screenshot({ path: path.join(OUT, "pharmacy_page.png"), fullPage: true }).catch(()=>{});
const rxText = await page.evaluate(() => (document.body.innerText||"").replace(/\s+/g," ").trim().slice(0, 600));
log("pharmacy page text: " + rxText);

fs.writeFileSync(path.join(OUT,"requests.json"), JSON.stringify(reqs,null,2));
fs.writeFileSync(path.join(OUT,"responses.json"), JSON.stringify(resps,null,2));
log(`DONE. ${reqs.length} data requests, ${resps.length} JSON responses.`);
await page.waitForTimeout(3000);
await ctx.close();
log("Closed.");
