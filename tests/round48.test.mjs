import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

process.env.TZ = "Asia/Shanghai";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const m = html.match(/<script id="core-logic">([\s\S]*?)<\/script>/);
const sandbox = { Date, Math, Number, String, Array, Object, JSON, Set };
sandbox.globalThis = sandbox;
vm.runInNewContext(m[1], sandbox, { filename: "core-logic.js" });
const C = sandbox.LearnByUsingQuests;

function entry(id, at, extra = {}) {
  return { id, topic: "SQL 索引优化", stage: "L1", stageName: "最小闭环", title: "", level: "", levelLabel: "", status: "failed",
    checks: [], failures: [{ consequence: "仍然全表扫描", cause: "索引列顺序反了", at }], at, ...extra };
}
function ledgerOf(entries, removed) {
  const l = { version: 1, entries, recovered: false };
  if (removed) l.removed = removed;
  return l;
}
function rowTime(md, topic = "SQL 索引优化") {
  const line = md.split("\n").find((l) => l.startsWith("|") && l.includes(topic) && !l.includes("知识点"));
  return line ? line.split("|")[1].trim() : null;
}

test("Markdown export shows ledger times in local time, like the ledger table", () => {
  const md = C.exportMarkdown(ledgerOf([entry("a", "2026-12-27T16:30:00.000Z")]), null);
  assert.equal(rowTime(md), "2026-12-28 00:30");
});

test("Markdown export converts explicit offsets and keeps timestamps without a zone as written", () => {
  assert.equal(rowTime(C.exportMarkdown(ledgerOf([entry("a", "2026-12-27T20:30:00+00:00")]), null)), "2026-12-28 04:30");
  assert.equal(rowTime(C.exportMarkdown(ledgerOf([entry("a", "2026-12-27T20:30:00-0500")]), null)), "2026-12-28 09:30");
  assert.equal(rowTime(C.exportMarkdown(ledgerOf([entry("a", "2026-12-27T09:15:00")]), null)), "2026-12-27 09:15");
  assert.equal(rowTime(C.exportMarkdown(ledgerOf([entry("a", "2026-12-27")]), null)), "2026-12-27");
  assert.equal(rowTime(C.exportMarkdown(ledgerOf([entry("a", "not a date Z")]), null)), "not a date Z");
});

test("mergeLedgers keeps records written by another tab and does not duplicate shared ones", () => {
  assert.equal(typeof C.mergeLedgers, "function");
  const shared = entry("s", "2026-12-27T01:00:00.000Z");
  const mine = ledgerOf([shared, entry("mine", "2026-12-27T03:00:00.000Z")]);
  const stored = ledgerOf([shared, entry("theirs", "2026-12-27T02:00:00.000Z")]);
  const merged = C.mergeLedgers(mine, stored);
  assert.deepEqual(Array.from(merged.entries.map((e) => e.id)), ["s", "theirs", "mine"]);
});

test("records cleared in one tab are not resurrected by another tab's stale copy", () => {
  assert.equal(typeof C.clearLedger, "function");
  const stored = ledgerOf([entry("a", "2026-12-27T01:00:00.000Z"), entry("b", "2026-12-27T02:00:00.000Z")]);
  const cleared = C.clearLedger(stored, stored);
  assert.equal(cleared.entries.length, 0);
  const roundtrip = C.parseLedger(C.serializeLedger(cleared));
  const staleTab = ledgerOf([entry("a", "2026-12-27T01:00:00.000Z"), entry("b", "2026-12-27T02:00:00.000Z"), entry("c", "2026-12-27T03:00:00.000Z")]);
  const merged = C.mergeLedgers(staleTab, roundtrip);
  assert.deepEqual(Array.from(merged.entries.map((e) => e.id)), ["c"]);
  // A later record keeps the tombstones.
  const q = C.generateQuests({ topic: "SQL 索引优化", level: "copy", duration: 30 }).quests[0];
  const rec = C.recordStage(merged, { outcome: "fail", quest: q, topic: "SQL 索引优化", failure: { consequence: "仍然全表扫描", cause: "索引列顺序反了" }, id: "d" });
  const again = C.parseLedger(C.serializeLedger(rec.ledger));
  assert.deepEqual(Array.from(C.mergeLedgers(staleTab, again).entries.map((e) => e.id)), ["c", "d"]);
});

test("serializeLedger output is unchanged for ledgers that were never cleared", () => {
  const l = ledgerOf([entry("a", "2026-12-27T01:00:00.000Z")]);
  assert.equal(C.serializeLedger(l), JSON.stringify({ version: 1, entries: l.entries }));
  assert.equal(C.parseLedger(JSON.stringify({ version: 1, entries: l.entries })).removed, undefined);
});
