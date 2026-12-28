// Round 48 regression: two tabs writing the ledger, clearing across tabs, export time in preview.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const pwPath = "/usr/local/lib/pnpm/5/.pnpm/playwright-core@1.59.1/node_modules/playwright-core/index.js";
const { chromium } = require(fs.existsSync(pwPath) ? pwPath : "playwright-core");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const server = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(html);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + server.address().port + "/";
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });

let passed = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); passed++; console.log("PASS", name); }
  catch (err) { failed++; console.log("FAIL", name, "-", err && err.message); }
}
async function freshContext() {
  const ctx = await browser.newContext({ timezoneId: "Asia/Shanghai" });
  const errors = [];
  ctx.on("page", (p) => { p.on("pageerror", (e) => errors.push(String(e))); });
  return { ctx, errors };
}
async function open(ctx) {
  const p = await ctx.newPage();
  await p.goto(base);
  await p.fill("#input-topic", "SQL 索引优化");
  await p.click("#btn-generate");
  return p;
}
async function failStage(p, tag) {
  await p.click('.btn-fail[data-idx="0"]');
  await p.fill("#f-consequence-0", "失败后果 " + tag);
  await p.fill("#f-cause-0", "错因定位 " + tag);
  await p.click('.btn-save-fail[data-idx="0"]');
}
async function storedTags(p) {
  return p.evaluate(() => {
    const raw = localStorage.getItem("lbuq.ledger.v1");
    const data = raw ? JSON.parse(raw) : { entries: [] };
    return data.entries.map((e) => (e.failures[0] ? e.failures[0].consequence.replace("失败后果 ", "") : e.id));
  });
}
const rows = (p) => p.locator("#ledger-body tr").count();

await check("record saved in another tab is not overwritten by this tab's later save", async () => {
  const { ctx, errors } = await freshContext();
  const a = await open(ctx);
  const b = await open(ctx);
  await failStage(a, "tabA");
  await failStage(b, "tabB");
  assert.deepEqual(await storedTags(a), ["tabA", "tabB"]);
  assert.equal(await rows(b), 2, "saving tab shows both records");
  await b.waitForTimeout(100);
  assert.equal(await rows(a), 2, "other tab refreshes its ledger table");
  assert.deepEqual(errors, []);
  await ctx.close();
});

await check("clearing the ledger in one tab is not undone by another tab's stale copy", async () => {
  const { ctx, errors } = await freshContext();
  const a = await open(ctx);
  await failStage(a, "old");
  const b = await open(ctx);
  a.on("dialog", (d) => d.accept());
  await a.click("#btn-clear-ledger");
  assert.deepEqual(await storedTags(a), []);
  await failStage(b, "new");
  assert.deepEqual(await storedTags(b), ["new"]);
  await b.reload();
  assert.equal(await rows(b), 1);
  assert.match(await b.textContent("#ledger-body"), /new/);
  assert.doesNotMatch(await b.textContent("#ledger-body"), /old/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

await check("Markdown preview shows ledger time in local time", async () => {
  const { ctx, errors } = await freshContext();
  const a = await open(ctx);
  await a.evaluate(() => localStorage.setItem("lbuq.ledger.v1", JSON.stringify({ version: 1, entries: [{
    id: "tz", topic: "SQL 索引优化", stage: "L1", stageName: "最小闭环", status: "failed", checks: [],
    failures: [{ consequence: "仍然全表扫描", cause: "索引列顺序反了", at: "2026-12-27T16:30:00.000Z" }],
    at: "2026-12-27T16:30:00.000Z" }] })));
  await a.reload();
  assert.match(await a.textContent("#ledger-body"), /2026-12-28 00:30/);
  const md = await a.textContent("#md-preview");
  assert.match(md, /\| 2026-12-28 00:30 \|/);
  assert.doesNotMatch(md, /2026-12-27 16:30/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

await browser.close();
server.close();
console.log("round48 e2e: passed " + passed + " failed " + failed);
process.exit(failed ? 1 : 0);
