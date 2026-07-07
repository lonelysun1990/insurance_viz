// experiment.mjs — actually chase the 45-vs-72 gap.
// Reuses the saved session; replays the claims query with several variations
// (default filter, no status filter, wide-open) and reports what comes back.
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("/Users/Larry.Jin/.npm/_npx/9833c18b2d85bc59/node_modules/playwright");

const ROOT = path.dirname(new URL(import.meta.url).pathname);
const PROFILE = path.join(ROOT, "data", "profile");
const log = (m) => console.log(`[${new Date().toISOString()}] ${m}`);
const CLAIMS_RE = /facets\/claims\/summary\/v\d/i;
const cleanHeaders = (h) => { const o={}; for(const[k,v]of Object.entries(h)){ if(["cookie","content-length","host","accept-encoding","connection"].includes(k.toLowerCase())||k.startsWith(":"))continue; o[k]=v;} o["content-type"]="application/json"; return o; };

const ctx = await chromium.launchPersistentContext(PROFILE, { headless:false, channel:"chrome", viewport:{width:1400,height:900} });
const page = ctx.pages()[0] || await ctx.newPage();
let claimsReq = null;
ctx.on("request", (req) => { if (CLAIMS_RE.test(req.url()) && req.method()==="POST" && !claimsReq) claimsReq = { url:req.url(), headers:req.headers(), body:req.postData() }; });

const onLogin = (u)=>/ping-ext|authorization\.oauth2|\/login|signin|pingfederate/i.test(u);
const authed = ()=>ctx.pages().some(p=>!onLogin(p.url())&&p.url().includes("memberwebapp/connect"));
log("Opening claims page...");
await page.goto("https://www.blueshieldca.com/memberwebapp/connect/claimsummary/medical",{waitUntil:"domcontentloaded",timeout:60000}).catch(e=>log("warn "+e.message));
await page.waitForTimeout(5000);
if(!authed()){ log("Please LOG IN (up to 5 min)."); const dl=Date.now()+3e5; while(Date.now()<dl&&!authed())await page.waitForTimeout(3000); }
if(!authed()){ log("ERROR not authed"); await ctx.close(); process.exit(1); }
log("Authenticated.");
for(let i=0;i<20&&!claimsReq;i++) await page.waitForTimeout(1000);
if(!claimsReq){ log("ERROR no claims request observed"); await ctx.close(); process.exit(1); }

async function run(label, mutate) {
  const obj = JSON.parse(claimsReq.body);
  const crit = obj.requestBody.searchCriteria;
  crit.offset = 0; crit.maxRecords = 5000;
  for (const c of crit.criteria) { if(c.name==="startdateofservice")c.value="20190101"; if(c.name==="enddateofservice")c.value="20261231"; }
  mutate(crit);
  const r = await ctx.request.post(claimsReq.url, { headers:cleanHeaders(claimsReq.headers), data:JSON.stringify(obj) });
  if(!r.ok()){ log(`${label}: HTTP ${r.status()}`); return null; }
  const d = await r.json();
  const pm = (d.responseBody||d).planMembers;
  if(!pm){ log(`${label}: no planMembers. respBody keys=${JSON.stringify(Object.keys(d.responseBody||d))} header=${JSON.stringify((d.responseHeader||{}))}`.slice(0,300)); return null; }
  const claims = pm.planMember?.[0]?.claims?.claim || [];
  const roll = pm.claimAmounts||{};
  log(`${label}: returned=${claims.length}  rollupTotal=${roll.totalNumberOfClaims}  criteria=${JSON.stringify(crit.criteria.map(c=>c.name+"="+c.value))}`);
  return claims;
}

const base = await run("A default filter (01,02,11,15)", ()=>{});
const noStatus = await run("B no claimStatus criterion", (crit)=>{ crit.criteria = crit.criteria.filter(c=>c.name!=="claimStatus"); });
const emptyStatus = await run("C claimStatus empty", (crit)=>{ for(const c of crit.criteria) if(c.name==="claimStatus") c.value=""; });

// Analyze the widest result set for what the extra claims are.
const widest = [noStatus, emptyStatus, base].filter(Boolean).sort((a,b)=>b.length-a.length)[0] || [];
const byStatus={}, byYear={}, byType={};
for(const c of widest){
  const k=(c.claimStatusCode||"?")+" "+(c.claimStatusDescription||"");
  byStatus[k]=(byStatus[k]||0)+1;
  byYear[(c.dateofService||"").slice(0,4)]=(byYear[(c.dateofService||"").slice(0,4)]||0)+1;
  byType[c.claimTypeCode||"?"]=(byType[c.claimTypeCode||"?"]||0)+1;
}
log("WIDEST set size: "+widest.length);
log("by status: "+JSON.stringify(byStatus,null,0));
log("by year: "+JSON.stringify(byYear));
log("by claimTypeCode: "+JSON.stringify(byType));

fs.writeFileSync(path.join(ROOT,"data","experiment-widest.json"), JSON.stringify(widest,null,2));
log("Saved data/experiment-widest.json");
await ctx.close();
log("Done.");
