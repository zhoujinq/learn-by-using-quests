import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const source = html.match(/<script id="core-logic">([\s\S]*?)<\/script>/)[1];

function load(math = Math) {
  const sandbox = { Date, Math: math, Number, String, Array, Object, JSON, Set };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox, { filename: "core-logic.js" });
  return sandbox.LearnByUsingQuests;
}
const C = load();
const plain = (x) => JSON.parse(JSON.stringify(x));
const AT = "2026-12-27T01:00:00.000Z";

function entry(id, topic, extra = {}) {
  return {
    id, topic, stage: "L1", stageName: "最小闭环", title: "", level: "", levelLabel: "",
    status: "failed", checks: [],
    failures: [{ consequence: "查询结果不正确", cause: "遗漏了筛选条件", at: AT }],
    at: AT, ...extra
  };
}
function ledger(entries, removed) {
  return removed ? { version: 1, entries, removed } : { version: 1, entries };
}
function storageOf(data) {
  const m = new Map([[C.STORAGE_KEY, JSON.stringify(data)]]);
  return {
    getItem: (k) => m.has(k) ? m.get(k) : null,
    setItem: (k, v) => m.set(k, String(v))
  };
}
function topics(l) {
  return Array.from(l.entries, (e) => e.topic).sort();
}
function unique(l) {
  assert.equal(new Set(l.entries.map((e) => e.id)).size, l.entries.length);
}
const quest = C.generateQuests({ topic: "新增练习", level: "copy", duration: 30 }).quests[0];
function addFailure(core, l, extra = {}) {
  const r = core.recordStage(l, {
    outcome: "fail", quest, topic: "新增练习", at: AT,
    failure: { consequence: "查询结果不正确", cause: "遗漏了筛选条件" }, ...extra
  });
  assert.equal(r.ok, true);
  return r;
}

test("saving preserves distinct stored records that share an id", () => {
  const storage = storageOf(ledger([
    entry("shared", "SQL 索引优化"),
    entry("shared", "Git Rebase"),
    entry("shared", "HTTP 缓存头")
  ]));
  const loaded = C.loadLedger(storage);
  const next = addFailure(C, loaded).ledger;
  const merged = C.mergeLedgers(next, C.loadLedger(storage));
  assert.equal(C.saveLedger(storage, merged), true);
  const saved = C.loadLedger(storage);
  assert.deepEqual(topics(saved), ["Git Rebase", "HTTP 缓存头", "SQL 索引优化", "新增练习"].sort());
  unique(saved);
  assert.equal(saved.entries.find((e) => e.topic === "SQL 索引优化").id, "shared");
  assert.equal(C.aggregate(saved).failed, 4);
});

test("different records from two tabs with a colliding id are both preserved", () => {
  const a = ledger([entry("same", "SQL 索引优化")]);
  const b = ledger([entry("same", "Git Rebase")]);
  const before = plain([a, b]);
  for (const merged of [C.mergeLedgers(a, b), C.mergeLedgers(b, a)]) {
    assert.deepEqual(topics(merged), ["Git Rebase", "SQL 索引优化"]);
    unique(merged);
  }
  assert.deepEqual(plain([a, b]), before);
});

test("stale tabs and repeated saves do not duplicate repaired records", () => {
  const original = ledger([
    entry("same", "SQL 索引优化"),
    entry("same", "Git Rebase"),
    entry("same", "HTTP 缓存头")
  ]);
  const repaired = C.parseLedger(C.serializeLedger(C.mergeLedgers(original, original)));
  const reversed = ledger(original.entries.slice().reverse());
  for (const stale of [original, reversed, ledger([original.entries[1]])]) {
    for (const result of [C.mergeLedgers(stale, repaired), C.mergeLedgers(repaired, stale)]) {
      assert.deepEqual(topics(result), ["Git Rebase", "HTTP 缓存头", "SQL 索引优化"]);
      unique(result);
      const again = C.mergeLedgers(result, C.parseLedger(C.serializeLedger(result)));
      assert.deepEqual(plain(again.entries), plain(result.entries));
    }
  }
});

test("identical copies are still merged, including copies normalized by storage", () => {
  const recorded = addFailure(C, C.emptyLedger(), {
    quest: { ...quest, stageName: "" }, id: "one"
  });
  const stored = C.parseLedger(C.serializeLedger(recorded.ledger));
  const merged = C.mergeLedgers(recorded.ledger, stored);
  assert.equal(merged.entries.length, 1);
  assert.equal(merged.entries[0].id, "one");
});

test("repaired ids avoid existing ids and removed ids", () => {
  const a = entry("same", "SQL 索引优化");
  const b = entry("same", "Git Rebase");
  const first = C.mergeLedgers(ledger([a, b]), null);
  const derived = first.entries[1].id;

  const occupied = entry(derived, "HTTP 缓存头");
  const withOccupied = C.mergeLedgers(ledger([a, b, occupied]), null);
  assert.deepEqual(topics(withOccupied), ["Git Rebase", "HTTP 缓存头", "SQL 索引优化"]);
  assert.equal(withOccupied.entries[2].id, derived);
  unique(withOccupied);
  assert.equal(new Set(withOccupied.entries.map((e) => e.id)).has(derived + "~1"), true);

  const cleared = C.clearLedger(withOccupied, null);
  assert.equal(cleared.removed.includes(derived), true);
  assert.equal(cleared.removed.includes(derived + "~1"), true);
  assert.deepEqual(topics(C.mergeLedgers(ledger([a, b, occupied]), cleared)), []);

  // An independent record is not removed merely because another id looks like its prefix.
  const independent = C.mergeLedgers(ledger([occupied]), ledger([], ["same"]));
  assert.deepEqual(topics(independent), ["HTTP 缓存头"]);
});

test("clearing removes all records that shared an id and stale tabs cannot restore them", () => {
  const original = ledger([
    entry("same", "SQL 索引优化"),
    entry("same", "Git Rebase")
  ]);
  const repaired = C.mergeLedgers(original, original);
  const cleared = C.clearLedger(repaired, original);
  const stale = C.mergeLedgers(original, cleared);
  assert.equal(cleared.entries.length, 0);
  assert.equal(stale.entries.length, 0);
  assert.equal(C.mergeLedgers(repaired, cleared).entries.length, 0);
  const clearedDirectly = C.clearLedger(original, original);
  assert.equal(clearedDirectly.entries.length, 0);
  assert.deepEqual(Array.from(clearedDirectly.removed).sort(), Array.from(repaired.entries, (e) => e.id).sort());
});

test("a newly generated id does not reuse an existing or cleared record id", () => {
  const fixed = Object.create(Math);
  fixed.random = () => 0.25;
  const F = load(fixed);
  const q = F.generateQuests({ topic: "新增练习", level: "copy", duration: 30 }).quests[0];
  const add = (l, topic) => F.recordStage(l, {
    outcome: "fail", quest: q, topic, at: AT,
    failure: { consequence: "查询结果不正确", cause: "遗漏了筛选条件" }
  });

  const first = add(F.emptyLedger(), "第一次练习");
  const second = add(first.ledger, "第二次练习");
  assert.notEqual(second.entry.id, first.entry.id);
  assert.deepEqual(topics(F.mergeLedgers(second.ledger, first.ledger)), ["第一次练习", "第二次练习"].sort());

  const cleared = F.clearLedger(second.ledger, null);
  const third = add(cleared, "清空后练习");
  assert.equal(cleared.removed.includes(third.entry.id), false);
  assert.deepEqual(topics(F.mergeLedgers(third.ledger, cleared)), ["清空后练习"]);
});

test("prototype-like ids remain usable when distinct records share them", () => {
  const l = ledger([
    entry("__proto__", "SQL 索引优化"),
    entry("__proto__", "Git Rebase"),
    entry("constructor", "HTTP 缓存头")
  ]);
  const merged = C.mergeLedgers(l, l);
  assert.deepEqual(topics(merged), ["Git Rebase", "HTTP 缓存头", "SQL 索引优化"]);
  unique(merged);
});


test("clearing removes derived ids that another tab failed to save", () => {
  const fixed = Object.create(Math);
  fixed.random = () => 0.25;
  const F = load(fixed);
  const q = F.generateQuests({ topic: "新增练习", level: "copy", duration: 30 }).quests[0];
  function add(l, topic) {
    const r = F.recordStage(l, {
      outcome: "fail", quest: q, topic, at: AT,
      failure: { consequence: "查询结果不正确", cause: "遗漏了筛选条件" }
    });
    assert.equal(r.ok, true);
    return r.ledger;
  }
  const storage = storageOf(ledger([]));
  const a = F.mergeLedgers(add(F.loadLedger(storage), "SQL 索引优化"), F.loadLedger(storage));
  assert.equal(F.saveLedger(storage, a), true);

  const b = F.mergeLedgers(add(F.emptyLedger(), "HTTP 缓存头"), F.loadLedger(storage));
  const failing = { getItem: storage.getItem, setItem() { throw new Error("quota"); } };
  assert.equal(F.saveLedger(failing, b), false);
  const derived = b.entries.find((e) => e.topic === "SQL 索引优化");
  assert.notEqual(derived.id, a.entries[0].id);
  assert.equal(F.loadLedger(storage).entries.length, 1);

  const cleared = F.clearLedger(a, F.loadLedger(storage));
  assert.equal(F.saveLedger(storage, cleared), true);
  const reloaded = F.loadLedger(storage);
  const synced = F.mergeLedgers(b, reloaded);
  assert.deepEqual(topics(synced), []);
  assert.deepEqual(topics(F.mergeLedgers(reloaded, b)), []);
  assert.deepEqual(topics(F.parseLedger(F.serializeLedger(ledger(b.entries, reloaded.removed)))), []);

  const after = F.mergeLedgers(add(synced, "SQL 索引优化"), F.loadLedger(storage));
  assert.equal(F.saveLedger(storage, after), true);
  assert.deepEqual(topics(F.loadLedger(storage)), ["SQL 索引优化"]);
  assert.notEqual(F.loadLedger(storage).entries[0].id, derived.id);
  assert.deepEqual(topics(F.mergeLedgers(b, F.loadLedger(storage))), ["SQL 索引优化"]);
  assert.equal(F.mergeLedgers(b, F.loadLedger(storage)).entries[0].id, after.entries[0].id);
});

test("clearing remembers the original id when copies kept different records under it", () => {
  const original = ledger([entry("shared", "Alpha"), entry("shared", "Bravo")]);
  const first = C.mergeLedgers(original, null);
  const second = C.mergeLedgers(ledger(original.entries.slice().reverse()), null);
  const divergent = C.parseLedger(C.serializeLedger(C.mergeLedgers(first, second)));
  assert.deepEqual(topics(divergent), ["Alpha", "Bravo"]);
  assert.equal(divergent.entries.some((e) => e.id === "shared"), false);

  for (const [mine, stored] of [[divergent, divergent], [first, second], [second, first]]) {
    const storage = storageOf(stored);
    const cleared = C.clearLedger(mine, C.loadLedger(storage));
    assert.equal(C.saveLedger(storage, cleared), true);
    const reloaded = C.loadLedger(storage);
    for (const stale of [original, first, second, divergent]) {
      assert.deepEqual(topics(C.mergeLedgers(stale, reloaded)), []);
      assert.deepEqual(topics(C.mergeLedgers(reloaded, stale)), []);
    }
    assert.equal((reloaded.removed || []).includes("shared"), true);
    const next = addFailure(C, reloaded).ledger;
    const saved = C.mergeLedgers(next, reloaded);
    assert.deepEqual(topics(C.mergeLedgers(original, saved)), ["新增练习"]);
  }
});

test("a deleted derived id is not replaced by a new id for the same record", () => {
  const a = entry("same", "SQL 索引优化");
  const b = entry("same", "Git Rebase");
  const derived = C.mergeLedgers(ledger([a, b]), null).entries[1].id;
  const merged = C.mergeLedgers(ledger([a, b]), ledger([], [derived]));
  assert.deepEqual(topics(merged), ["SQL 索引优化"]);
  assert.deepEqual(topics(C.mergeLedgers(C.parseLedger(C.serializeLedger(merged)), merged)), ["SQL 索引优化"]);
});
