// build.mjs — compile the raw claims, then inline the summary into a standalone
// dashboard.html that opens directly in a browser (no server, works offline).
//
// Run: node build.mjs   (runs compile.mjs first, then builds the HTML)
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.dirname(new URL(import.meta.url).pathname);

// 1) Compile raw → summary.json (surface its console report).
execFileSync("node", [path.join(ROOT, "compile.mjs")], { stdio: "inherit" });

// 2) Inline summary.json into the template.
const summary = fs.readFileSync(path.join(ROOT, "data", "summary.json"), "utf8");
const template = fs.readFileSync(path.join(ROOT, "dashboard.template.html"), "utf8");
const html = template.replace("/*__SUMMARY_DATA__*/ null", summary.trim());
const out = path.join(ROOT, "dashboard.html");
fs.writeFileSync(out, html);
console.log(`\nBuilt ${out} — open it in your browser.`);
