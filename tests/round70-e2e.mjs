// Round 70 regression: overcome after regenerating or reloading, and date-only ledger times.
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
const htmlPath = process.env.E2E_HTML || path.join(root, "index.html");
const html = fs.readFileSync(htmlPath, "utf8");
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
async function open(timezoneId = "Asia/Shanghai") {
  const ctx = await browser.newContext({ timezoneId });
  const errors = [];
  ctx.on("page", (p) => { p.on("pageerror", (e) => errors.push(String(e))); });
  const page = await ctx.newPage();
  await page.goto(base);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  return { ctx, page, errors };
}
async function failL1(page) {
  await page.click('.btn-fail[data-idx="0"]');
  await page.fill("#f-consequence-0", "EXPLAIN 仍显示 type=ALL");
  await page.fill("#f-cause-0", "联合索引列顺序放反了");
  await page.click('.btn-save-fail[data-idx="0"]');
}
async function passL1(page) {
  const boxes = page.locator('.gate[data-idx="0"] input[type="checkbox"]');
  const n = await boxes.count();
  for (let j = 0; j < n; j++) await boxes.nth(j).check();
  await page.click('.gate[data-idx="0"] .btn-pass');
}
async function overcome(page) {
  return page.evaluate(() => {
    const kpis = [...document.querySelectorAll("#kpis .kpi")];
    const t = kpis.find((el) => el.textContent.includes("先失败后攻克"));
    return t ? t.querySelector("b").textContent.trim() : null;
  });
}

await check("fail, regenerate the same cards, then pass still counts as overcome", async () => {
  const { ctx, page, errors } = await open();
  await page.click('#example-chips .chip[data-topic="SQL 索引优化"]');
  await failL1(page);
  await page.click("#btn-generate");
  await passL1(page);
  assert.equal(await overcome(page), "1");
  const md = await page.textContent("#md-preview");
  assert.match(md, /先失败后攻克：1 关/);
  const passRow = await page.locator("#ledger-body tr").first().textContent();
  assert.match(passRow, /PASS/);
  assert.match(passRow, /联合索引列顺序放反了/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

await check("fail, reload, regenerate, then pass still counts as overcome", async () => {
  const { ctx, page, errors } = await open();
  await page.click('#example-chips .chip[data-topic="SQL 索引优化"]');
  await failL1(page);
  await page.reload();
  await page.click('#example-chips .chip[data-topic="SQL 索引优化"]');
  await passL1(page);
  assert.equal(await overcome(page), "1");
  assert.deepEqual(errors, []);
  await ctx.close();
});

await check("date-only ledger time stays the written date in the table", async () => {
  for (const tz of ["Asia/Shanghai", "America/Los_Angeles"]) {
    const { ctx, page, errors } = await open(tz);
    await page.evaluate(() => localStorage.setItem("lbuq.ledger.v1", JSON.stringify({ version: 1, entries: [{
      id: "d", topic: "SQL 索引优化", stage: "L1", stageName: "最小闭环", status: "failed", checks: [],
      failures: [{ consequence: "仍然全表扫描", cause: "索引列顺序反了", at: "2026-12-27" }],
      at: "2026-12-27"
    }] })));
    await page.reload();
    const cell = (await page.locator("#ledger-body tr td").first().textContent()).trim();
    assert.equal(cell, "2026-12-27", tz + " table cell " + cell);
    const md = await page.textContent("#md-preview");
    assert.match(md, /\| 2026-12-27 \|/);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

await browser.close();
server.close();
console.log("round70 e2e: passed " + passed + " failed " + failed);
process.exit(failed ? 1 : 0);
