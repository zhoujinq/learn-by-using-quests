// Headless Chrome E2E: desktop 1280x900 + mobile 390x844.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const pwPath = "/usr/local/lib/pnpm/5/.pnpm/playwright-core@1.59.1/node_modules/playwright-core/index.js";
const { chromium } = require(fs.existsSync(pwPath) ? pwPath : "playwright-core");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const html = fs.readFileSync(path.join(rootDir, "index.html"), "utf8");
const liveUrl = process.env.E2E_URL || "";

const server = http.createServer((req, res) => {
  const url = (req.url || "").split("?")[0];
  if (url === "/" || url === "/index.html") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(html);
    return;
  }
  res.writeHead(404);
  res.end("Not Found");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const baseUrl = liveUrl || "http://127.0.0.1:" + server.address().port + "/";
const origin = new URL(baseUrl).origin;

const VIEWPORTS = [
  { name: "desktop", viewport: { width: 1280, height: 900 } },
  { name: "desktop-1440", viewport: { width: 1440, height: 900 } },
  { name: "mobile", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }
];

const results = [];
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });

async function runViewport(vp) {
  const consoleErrors = [], pageErrors = [], badResponses = [], externalRequests = [];
  const context = await browser.newContext({ viewport: vp.viewport, isMobile: !!vp.isMobile, hasTouch: !!vp.hasTouch, deviceScaleFactor: vp.deviceScaleFactor || 1, acceptDownloads: true });
  const page = await context.newPage();
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  let dialogAction = "dismiss";
  const dialogs = [];
  page.on("dialog", (d) => {
    dialogs.push(d.message());
    (dialogAction === "accept" ? d.accept() : d.dismiss()).catch(() => {});
  });
  page.on("response", (r) => { if (r.status() >= 400) badResponses.push(r.status() + " " + r.url()); });
  page.on("requestfailed", (r) => badResponses.push("FAILED " + r.url()));
  page.on("request", (r) => {
    const u = r.url();
    if (!u.startsWith(origin) && !u.startsWith("data:") && !u.startsWith("blob:")) externalRequests.push(u);
  });
  const txt = async (s) => (await page.textContent(s)).trim();
  const status = (i) => page.getAttribute('.gate[data-idx="' + i + '"] .stage-status', "data-status");
  const checks = [];
  const check = (name, fn) => checks.push([name, fn]);

  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "networkidle" });

  check("initial: 4 example chips, empty gates, svg chart", async () => {
    assert.equal(await page.locator("#example-chips .chip").count(), 4);
    assert.match(await txt("#gate-empty"), /请先在模块 A/);
    assert.equal(await page.locator("#chart-box svg").count(), 1);
  });

  check("empty topic rejected", async () => {
    await page.click("#btn-generate");
    assert.match(await txt("#gen-msg"), /至少/);
    assert.equal(await page.locator("#quest-cards .quest").count(), 0);
  });

  check("chip generates 3 progressive cards with all 4 required blocks", async () => {
    await page.click('#example-chips .chip[data-topic="SQL 索引优化"]');
    assert.equal(await page.locator("#quest-cards .quest").count(), 3);
    const stages = await page.$$eval("#quest-cards .quest", (els) => els.map((e) => e.dataset.stage));
    assert.deepEqual(stages, ["L1", "L2", "L3"]);
    for (const s of ["L1", "L2", "L3"]) {
      const t = await txt('#quest-cards .quest[data-stage="' + s + '"]');
      for (const k of ["① 真实情境", "② 为什么不用这个知识就过不了关", "③ 做错会看到的真实失败后果", "④ 客观验收检查项"]) assert.ok(t.includes(k), s + " missing " + k);
    }
    assert.match(await txt("#quest-meta"), /SQL 索引优化/);
  });

  check("level + duration change output (15m -> 3 checks)", async () => {
    await page.click('label:has(input[name="duration"][value="15"])');
    await page.click('label:has(input[name="level"][value="debug"])');
    await page.click("#btn-generate");
    const n = await page.locator('#quest-cards .quest[data-stage="L1"] .block:last-child li').count();
    assert.equal(n, 3);
    assert.match(await txt("#quest-meta"), /想实战排错 ｜ 可用时长：15 分钟/);
    await page.click('label:has(input[name="duration"][value="30"])');
    await page.click('label:has(input[name="level"][value="copy"])');
    await page.click("#btn-generate");
  });

  check("XSS topic is rendered as text", async () => {
    await page.fill("#input-topic", '<img src=x onerror="window.__xss=1">正则');
    await page.click("#btn-generate");
    assert.equal(await page.evaluate(() => window.__xss), undefined);
    assert.equal(await page.locator("#quest-cards img, #gate-cards img").count(), 0);
    assert.match(await txt("#quest-meta"), /<img src=x/);
    await page.click('#example-chips .chip[data-topic="Git Rebase 冲突处理"]');
  });

  check("gating: L2/L3 locked until previous PASS; partial checks cannot PASS", async () => {
    assert.equal(await status(0), "open");
    assert.equal(await status(1), "locked");
    assert.equal(await status(2), "locked");
    assert.equal(await page.locator('.gate[data-idx="1"] input[type="checkbox"]').first().isDisabled(), true);
    const boxes = page.locator('.gate[data-idx="0"] input[type="checkbox"]');
    const n = await boxes.count();
    assert.ok(n >= 3);
    for (let i = 0; i < n - 1; i++) await boxes.nth(i).check();
    assert.equal(await page.locator('.gate[data-idx="0"] .btn-pass').isDisabled(), true, "submit disabled until all checked");
    assert.equal(await status(0), "open");
  });

  check("failure requires consequence + cause, then ledger records it", async () => {
    await page.click('.gate[data-idx="0"] .btn-fail');
    await page.click('.fail-form[data-idx="0"] .btn-save-fail');
    assert.match(await txt('.fail-form[data-idx="0"] .fail-msg'), /失败后果/);
    await page.fill('.fail-form[data-idx="0"] .f-consequence', "rebase 中途停下报 CONFLICT，文件残留冲突标记");
    await page.click('.fail-form[data-idx="0"] .btn-save-fail');
    assert.match(await txt('.fail-form[data-idx="0"] .fail-msg'), /错因/);
    await page.fill('.fail-form[data-idx="0"] .f-cause', '<b>把 rebase 时的 ours/theirs 看反了</b>');
    await page.click('.fail-form[data-idx="0"] .btn-save-fail');
    assert.equal(await page.locator("#ledger-body tr").count(), 1);
    assert.match(await txt("#ledger-body"), /FAILED/);
    assert.equal(await page.locator("#ledger-body b").count(), 0, "ledger escapes HTML");
    assert.match(await txt("#ledger-body"), /<b>把 rebase/);
  });

  check("all checks -> PASS, unlocks next stage; pass carries failure notes", async () => {
    const boxes = page.locator('.gate[data-idx="0"] input[type="checkbox"]');
    const n = await boxes.count();
    await boxes.nth(n - 1).check();
    assert.equal(await page.locator('.gate[data-idx="0"] .btn-pass').isDisabled(), false);
    await page.click('.gate[data-idx="0"] .btn-pass');
    assert.equal(await status(0), "pass");
    assert.equal(await status(1), "open");
    assert.equal(await status(2), "locked");
    assert.equal(await page.locator("#ledger-body tr").count(), 2);
    const kpis = await txt("#kpis");
    assert.match(kpis, /先失败后攻克/);
  });

  check("clear ledger then reload persistence", async () => {
    const stored = await page.evaluate(() => localStorage.getItem("lbuq.ledger.v1"));
    assert.equal(JSON.parse(stored).entries.length, 2);
    await page.reload({ waitUntil: "networkidle" });
    assert.equal(await page.locator("#ledger-body tr").count(), 2);
  });

  check("corrupt storage recovers with notice", async () => {
    await page.evaluate(() => localStorage.setItem("lbuq.ledger.v1", "{broken json"));
    await page.reload({ waitUntil: "networkidle" });
    assert.match(await txt("#ledger-msg"), /损坏/);
    assert.match(await txt("#ledger-body"), /暂无记录/);
    await page.evaluate(() => localStorage.setItem("lbuq.ledger.v1", JSON.stringify({ version: 1, entries: [
      { id: "a", topic: "HTTP 缓存头", stage: "L1", stageName: "最小闭环", status: "passed", failures: [], at: "2026-12-22T01:00:00.000Z" },
      { id: "b", topic: "坏记录", stage: "L7", status: "passed", failures: [], at: "x" }
    ] })));
    await page.reload({ waitUntil: "networkidle" });
    assert.equal(await page.locator("#ledger-body tr").count(), 1);
    assert.match(await txt("#ledger-body"), /HTTP 缓存头/);
  });

  check("custom topic + L1..L3 full clear updates stats & svg", async () => {
    await page.fill("#input-topic", "正则表达式");
    await page.click('label:has(input[name="duration"][value="60"])');
    await page.click("#btn-generate");
    assert.match(await txt("#quest-meta"), /自定义知识点/);
    for (let i = 0; i < 3; i++) {
      const boxes = page.locator('.gate[data-idx="' + i + '"] input[type="checkbox"]');
      const n = await boxes.count();
      for (let j = 0; j < n; j++) await boxes.nth(j).check();
      await page.click('.gate[data-idx="' + i + '"] .btn-pass');
      assert.equal(await status(i), "pass");
    }
    const stored = JSON.parse(await page.evaluate(() => localStorage.getItem("lbuq.ledger.v1")));
    assert.equal(stored.entries.length, 4);
    assert.equal(await page.locator("#chart-box svg rect.bar-pass").count(), 3);
    const md = await txt("#md-preview");
    assert.match(md, /三关全部通过的知识点：1 个/);
    assert.match(md, /## 当前任务组：正则表达式/);
  });

  check("markdown export downloads .md", async () => {
    const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#btn-export-md")]);
    assert.match(dl.suggestedFilename(), /^learn-by-using-quests-\d{4}-\d{2}-\d{2}\.md$/);
    const content = fs.readFileSync(await dl.path(), "utf8");
    assert.match(content, /^# 用以促学 · 闯关战果/);
    assert.match(await txt("#export-msg"), /已导出/);
  });

  check("paired links to learn-not-hoard", async () => {
    assert.match(await page.getAttribute("#pair-link-top", "href"), /learn-not-hoard/);
    assert.match(await page.getAttribute("#pair-link-bottom", "href"), /learn-not-hoard/);
  });

  check("keyboard: Space toggles a check and focus stays on that checkbox", async () => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "networkidle" });
    await page.click("#example-chips .chip");
    const box = page.locator('.gate[data-idx="0"] input[type="checkbox"]').first();
    await box.focus();
    await page.keyboard.press("Space");
    const active = await page.evaluate(() => {
      const a = document.activeElement;
      return { tag: a.tagName, type: a.getAttribute("type"), stage: a.getAttribute("data-stage-idx"), check: a.getAttribute("data-check-idx"), checked: a.checked };
    });
    assert.equal(active.tag, "INPUT");
    assert.equal(active.type, "checkbox");
    assert.equal(active.stage, "0");
    assert.equal(active.check, "0");
    assert.equal(active.checked, true);
    assert.match(await txt('.gate[data-idx="0"] .stage-status'), /已勾 1/);
    await page.keyboard.press("Space");
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute("data-check-idx")), "0");
    assert.equal(await page.locator('.gate[data-idx="0"] input[type="checkbox"]').first().isChecked(), false);
  });

  check("failure draft stays open when a check is toggled; labels point at inputs", async () => {
    await page.click('.gate[data-idx="0"] .btn-fail');
    await page.fill('.fail-form[data-idx="0"] .f-consequence', "草稿后果还在");
    await page.fill('.fail-form[data-idx="0"] .f-cause', "草稿错因还在");
    await page.locator('.gate[data-idx="0"] input[type="checkbox"]').first().check();
    assert.equal(await page.evaluate(() => document.querySelector('.fail-form[data-idx="0"]').classList.contains("open")), true);
    assert.equal(await page.inputValue('.fail-form[data-idx="0"] .f-consequence'), "草稿后果还在");
    assert.equal(await page.inputValue('.fail-form[data-idx="0"] .f-cause'), "草稿错因还在");
    const linked = await page.evaluate(() => [...document.querySelectorAll(".fail-form label")].every((l) => l.control && l.control.tagName === "TEXTAREA"));
    assert.equal(linked, true);
    await page.click('.fail-form[data-idx="0"] .btn-cancel-fail');
  });

  check("ledger topic named constructor survives reload and still draws the chart", async () => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "networkidle" });
    await page.fill("#input-topic", "constructor");
    await page.click("#btn-generate");
    const boxes = page.locator('.gate[data-idx="0"] input[type="checkbox"]');
    const n = await boxes.count();
    for (let j = 0; j < n; j++) await boxes.nth(j).check();
    await page.click('.gate[data-idx="0"] .btn-pass');
    assert.equal(await page.locator("#chart-box svg").count(), 1);
    await page.reload({ waitUntil: "networkidle" });
    assert.match(await txt("#ledger-body"), /constructor/);
    assert.equal(await page.locator("#chart-box svg").count(), 1);
    assert.equal(pageErrors.length, 0, pageErrors.join(" | "));
  });

  check("regenerate resets current run to L1 open and later stages locked", async () => {
    await page.fill("#input-topic", "constructor");
    await page.click("#btn-generate");
    const boxes = page.locator('.gate[data-idx="0"] input[type="checkbox"]');
    const n = await boxes.count();
    for (let j = 0; j < n; j++) await boxes.nth(j).check();
    await page.click('.gate[data-idx="0"] .btn-pass');
    assert.equal(await status(0), "pass");
    await page.click("#btn-generate");
    assert.equal(await status(0), "open");
    assert.equal(await status(1), "locked");
    assert.equal(await status(2), "locked");
    assert.match(await txt("#ledger-body"), /constructor/);
  });

  check("long unbroken topic does not widen the page", async () => {
    await page.fill("#input-topic", "A".repeat(60));
    await page.click("#btn-generate");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 1, "overflow " + overflow);
    await page.fill("#input-topic", "<".repeat(2) + "img src=x onerror=alert(1)>" + "B".repeat(20));
    await page.click("#btn-generate");
    assert.equal(await page.locator("#quest-cards img").count(), 0);
    const overflow2 = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow2 <= 1, "overflow " + overflow2);
  });

  check("storage write failure is announced", async () => {
    await page.evaluate(() => {
      Storage.prototype.setItem = function () { throw new DOMException("quota", "QuotaExceededError"); };
    });
    const boxes = page.locator('.gate[data-idx="0"] input[type="checkbox"]');
    const n = await boxes.count();
    for (let j = 0; j < n; j++) await boxes.nth(j).check();
    await page.click('.gate[data-idx="0"] .btn-pass');
    assert.match(await txt("#ledger-msg"), /本地存储写入失败/);
    await page.reload({ waitUntil: "networkidle" });
  });

  check("failure then pass does not double-count failures in KPIs", async () => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "networkidle" });
    await page.click('#example-chips .chip[data-topic="SQL 索引优化"]');
    await page.click('.gate[data-idx="0"] .btn-fail');
    await page.fill('.fail-form[data-idx="0"] .f-consequence', "EXPLAIN 仍显示 type=ALL 全表扫描");
    await page.fill('.fail-form[data-idx="0"] .f-cause', "联合索引列顺序放反了");
    await page.click('.fail-form[data-idx="0"] .btn-save-fail');
    const boxes = page.locator('.gate[data-idx="0"] input[type="checkbox"]');
    const n = await boxes.count();
    for (let j = 0; j < n; j++) await boxes.nth(j).check();
    await page.click('.gate[data-idx="0"] .btn-pass');
    const failKpi = await page.evaluate(() => {
      const kpis = [...document.querySelectorAll("#kpis .kpi")];
      const target = kpis.find((el) => el.textContent.includes("沉淀的错因记录"));
      return target ? target.querySelector("b").textContent.trim() : null;
    });
    assert.equal(failKpi, "1");
  });

  check("canceling fail form clears stale validation error; storage error clears after next successful save", async () => {
    await page.click('.gate[data-idx="1"] .btn-fail');
    await page.click('.fail-form[data-idx="1"] .btn-save-fail');
    assert.match(await txt('.fail-form[data-idx="1"] .fail-msg'), /失败后果/);
    await page.click('.fail-form[data-idx="1"] .btn-cancel-fail');
    await page.click('.gate[data-idx="1"] .btn-fail');
    assert.equal(await txt('.fail-form[data-idx="1"] .fail-msg'), "");
    await page.click('.fail-form[data-idx="1"] .btn-cancel-fail');

    await page.evaluate(() => {
      window.__origSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function () { throw new DOMException("quota", "QuotaExceededError"); };
    });
    const boxes1 = page.locator('.gate[data-idx="1"] input[type="checkbox"]');
    const n1 = await boxes1.count();
    for (let j = 0; j < n1; j++) await boxes1.nth(j).check();
    await page.click('.gate[data-idx="1"] .btn-pass');
    assert.match(await txt("#ledger-msg"), /本地存储写入失败/);

    await page.evaluate(() => {
      Storage.prototype.setItem = window.__origSetItem;
    });
    const boxes2 = page.locator('.gate[data-idx="2"] input[type="checkbox"]');
    const n2 = await boxes2.count();
    for (let j = 0; j < n2; j++) await boxes2.nth(j).check();
    await page.click('.gate[data-idx="2"] .btn-pass');
    assert.equal(await txt("#ledger-msg"), "");
  });

  check("clear ledger asks for confirmation and cancel keeps records", async () => {
    await page.evaluate(() => localStorage.setItem("lbuq.ledger.v1", JSON.stringify({ version: 1, entries: [
      { id: "a", topic: "HTTP 缓存头", stage: "L1", stageName: "L1", status: "passed", failures: [], at: "2026-12-22T01:00:00.000Z" }
    ] })));
    await page.reload({ waitUntil: "networkidle" });
    assert.equal(await page.locator("#ledger-body tr").count(), 1);
    dialogAction = "dismiss";
    await page.click("#btn-clear-ledger");
    assert.ok(dialogs.some((m) => /清空/.test(m)));
    assert.match(await txt("#ledger-body"), /HTTP 缓存头/);
    dialogAction = "accept";
    await page.click("#btn-clear-ledger");
    assert.match(await txt("#ledger-body"), /暂无记录/);
    dialogAction = "dismiss";
  });

  check("unreadable ledger is backed up before saving or clearing and remains downloadable", async () => {
    const ctx = await browser.newContext({ viewport: vp.viewport, isMobile: !!vp.isMobile, hasTouch: !!vp.hasTouch, acceptDownloads: true });
    try {
      const p = await ctx.newPage();
      p.on("pageerror", (err) => pageErrors.push(String(err)));
      p.on("dialog", (d) => d.accept());
      await p.goto(baseUrl, { waitUntil: "networkidle" });
      const raw = '{"version":1,"entries":[{"id":"q1","topic":"截断';
      await p.evaluate((value) => localStorage.setItem("lbuq.ledger.v1", value), raw);
      await p.reload({ waitUntil: "networkidle" });
      assert.equal(await p.locator("#ledger-backups").isVisible(), false);
      await p.click('#example-chips .chip[data-topic="Git Rebase 冲突处理"]');
      await p.click('.gate[data-idx="0"] .btn-fail');
      await p.fill('.fail-form[data-idx="0"] .f-consequence', "rebase 中途停下出现冲突");
      await p.fill('.fail-form[data-idx="0"] .f-cause', "没有检查冲突的文件内容");

      await p.evaluate(() => {
        window.__backupOriginalSetItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (k, v) {
          if (String(k).startsWith("lbuq.ledger.v1.unreadable.")) throw new DOMException("quota", "QuotaExceededError");
          return window.__backupOriginalSetItem.call(this, k, v);
        };
      });
      await p.click('.fail-form[data-idx="0"] .btn-save-fail');
      assert.equal(await p.evaluate(() => localStorage.getItem("lbuq.ledger.v1")), raw);
      assert.match(await p.textContent("#ledger-msg"), /损坏原文未能备份，已停止覆盖/);
      await p.evaluate(() => {
        Storage.prototype.setItem = window.__backupOriginalSetItem;
        delete window.__backupOriginalSetItem;
      });

      await p.reload({ waitUntil: "networkidle" });
      await p.click('#example-chips .chip[data-topic="Git Rebase 冲突处理"]');
      await p.click('.gate[data-idx="0"] .btn-fail');
      await p.fill('.fail-form[data-idx="0"] .f-consequence', "rebase 中途停下出现冲突");
      await p.fill('.fail-form[data-idx="0"] .f-cause', "没有检查冲突的文件内容");
      await p.click('.fail-form[data-idx="0"] .btn-save-fail');
      assert.equal(await p.locator("#ledger-backups").isVisible(), true);
      assert.equal(await p.evaluate(() => JSON.parse(localStorage.getItem("lbuq.ledger.v1")).entries.length), 1);

      await p.reload({ waitUntil: "networkidle" });
      const [dl] = await Promise.all([p.waitForEvent("download"), p.click("#ledger-backups .btn-download-backup")]);
      assert.deepEqual(fs.readFileSync(await dl.path()), Buffer.from(raw, "utf8"));

      await p.evaluate(() => localStorage.setItem("lbuq.ledger.v1", "null"));
      await p.reload({ waitUntil: "networkidle" });
      await p.click("#btn-clear-ledger");
      const saved = await p.evaluate(() => Object.keys(localStorage)
        .filter((k) => k.startsWith("lbuq.ledger.v1.unreadable.")).map((k) => localStorage.getItem(k)));
      assert.deepEqual(saved.sort(), [raw, "null"].sort());
      assert.equal(await p.locator("#ledger-backups .btn-download-backup").count(), 2);
      const overflow = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(overflow <= 1, "backup panel should not cause horizontal overflow");
    } finally {
      await ctx.close();
    }
  });

  const failures = [];
  for (const [name, fn] of checks) {
    try { await fn(); } catch (e) { failures.push(name + ": " + (e && e.message)); }
  }
  const shotDir = process.env.E2E_SHOTS;
  if (shotDir) { fs.mkdirSync(shotDir, { recursive: true }); await page.screenshot({ path: path.join(shotDir, vp.name + ".png"), fullPage: true }); }
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await context.close();
  return { viewport: vp.name, checks: checks.length, failures, consoleErrors, pageErrors, badResponses, externalRequests, overflow };
}

let ok = true;
for (const vp of VIEWPORTS) {
  const r = await runViewport(vp);
  results.push(r);
  const pass = !r.failures.length && !r.consoleErrors.length && !r.pageErrors.length && !r.badResponses.length && !r.externalRequests.length && r.overflow <= 1;
  if (!pass) ok = false;
  console.log((pass ? "PASS " : "FAIL ") + JSON.stringify(r));
}
await browser.close();
server.close();
if (process.env.E2E_JSON) fs.writeFileSync(process.env.E2E_JSON, JSON.stringify({ url: baseUrl, ok, results }, null, 2));
process.exit(ok ? 0 : 1);
