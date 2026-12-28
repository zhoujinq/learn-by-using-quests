import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const m = html.match(/<script id="core-logic">([\s\S]*?)<\/script>/);
const sandbox = { Date, Math, Number, String, Array, Object, JSON, Set };
sandbox.globalThis = sandbox;
vm.runInNewContext(m[1], sandbox, { filename: "core-logic.js" });
const C = sandbox.LearnByUsingQuests;

const quests = C.generateQuests({ topic: "SQL 索引优化", level: "copy", duration: 30 }).quests;
const failNote = { consequence: "EXPLAIN 仍是全表扫描", cause: "索引列顺序放反了" };

function fail(ledger, quest, at, note = failNote, topic = "SQL 索引优化") {
  return C.recordStage(ledger, { outcome: "fail", quest, failure: note, topic, at });
}
function pass(ledger, quest, at, failures, topic = "SQL 索引优化") {
  const payload = { outcome: "pass", quest, checked: quest.checks.map(() => true), topic, at };
  if (failures) payload.failures = failures;
  return C.recordStage(ledger, payload);
}

test("pass after an earlier failure of the same topic and stage counts as overcome even if the run did not carry the notes", () => {
  let L = C.emptyLedger();
  L = fail(L, quests[0], "2026-12-22T10:00:00.000Z").ledger;
  const p = pass(L, quests[0], "2026-12-22T10:20:00.000Z");
  assert.equal(p.ok, true);
  assert.equal(p.entry.failures.length, 1);
  assert.equal(p.entry.failures[0].consequence, failNote.consequence);
  assert.equal(p.entry.failures[0].cause, failNote.cause);
  const agg = C.aggregate(p.ledger);
  assert.equal(agg.overcome, 1);
  assert.equal(agg.failures, 1);
});

test("a later pass without a new failure is not counted as overcome again", () => {
  let L = C.emptyLedger();
  L = fail(L, quests[0], "2026-12-22T10:00:00.000Z").ledger;
  L = pass(L, quests[0], "2026-12-22T10:20:00.000Z").ledger;
  const again = pass(L, quests[0], "2026-12-22T11:00:00.000Z");
  assert.equal(again.entry.failures.length, 0);
  assert.equal(C.aggregate(again.ledger).overcome, 1);
});

test("a new failure after a pass is attached to the next pass of that stage", () => {
  let L = C.emptyLedger();
  L = fail(L, quests[0], "2026-12-22T10:00:00.000Z").ledger;
  L = pass(L, quests[0], "2026-12-22T10:20:00.000Z").ledger;
  L = fail(L, quests[0], "2026-12-22T11:00:00.000Z", { consequence: "rows 仍然接近全表", cause: "函数包裹了索引列" }).ledger;
  const p = pass(L, quests[0], "2026-12-22T11:30:00.000Z");
  assert.equal(p.entry.failures.length, 1);
  assert.equal(p.entry.failures[0].cause, "函数包裹了索引列");
  assert.equal(C.aggregate(p.ledger).overcome, 2);
});

test("failures of another stage or topic are not attached to this pass", () => {
  let L = C.emptyLedger();
  L = fail(L, quests[1], "2026-12-22T10:00:00.000Z").ledger;
  L = fail(L, quests[0], "2026-12-22T10:05:00.000Z", failNote, "HTTP 缓存头").ledger;
  const p = pass(L, quests[0], "2026-12-22T10:20:00.000Z");
  assert.equal(p.entry.failures.length, 0);
  assert.equal(C.aggregate(p.ledger).overcome, 0);
});

test("carried failure notes are kept and earlier notes missing from the run are restored", () => {
  let L = C.emptyLedger();
  const f1 = fail(L, quests[0], "2026-12-22T10:00:00.000Z");
  L = f1.ledger;
  const f2 = fail(L, quests[0], "2026-12-22T10:10:00.000Z", { consequence: "依然触发回表扫描", cause: "未把查询列放进覆盖索引" });
  L = f2.ledger;
  const p = pass(L, quests[0], "2026-12-22T10:30:00.000Z", f2.entry.failures);
  assert.equal(p.entry.failures.length, 2);
  assert.deepEqual(Array.from(p.entry.failures.map((f) => f.cause)), ["索引列顺序放反了", "未把查询列放进覆盖索引"]);
  const agg = C.aggregate(p.ledger);
  assert.equal(agg.failures, 2);
  assert.equal(agg.overcome, 1);
});

test("pass without any earlier failure stays without failure notes", () => {
  const p = pass(C.emptyLedger(), quests[0], "2026-12-22T10:00:00.000Z");
  assert.equal(p.entry.failures.length, 0);
  assert.equal(C.aggregate(p.ledger).overcome, 0);
});
