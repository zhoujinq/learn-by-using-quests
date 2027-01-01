import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const source = html.match(/<script id="core-logic">([\s\S]*?)<\/script>/)[1];
const uiSource = html.match(/<script id="ui-logic">([\s\S]*?)<\/script>/)[1];

function load() {
  const sandbox = { Date, Math, Number, String, Array, Object, JSON, Set };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox, { filename: "core-logic.js" });
  return sandbox.LearnByUsingQuests;
}
const C = load();
const plain = (x) => JSON.parse(JSON.stringify(x));
const AT = "2026-12-27T01:00:00.000Z";
const TRUNCATED = '{"version":1,"entries":[{"id":"q1","topic":"截断';
const UNREADABLE = [
  TRUNCATED, "[]", '[{"entries":[]}]', "null", '"损坏的字符串"', "42", "0", "true", "false",
  "{}", '{"version":1}', '{"entries":{}}', '{"entries":null}', "   ",
  '\uFEFF{"entries":[]}', "  <img src=x onerror=alert(1)>损坏原文🙂\r\n\t "
];
const quest = C.generateQuests({ topic: "SQL 索引优化", level: "copy", duration: 30 }).quests[0];

function entry(id, topic, extra = {}) {
  return {
    id, topic, stage: "L1", stageName: "最小闭环", title: "", level: "", levelLabel: "",
    status: "failed", checks: [], failures: [], at: AT, ...extra
  };
}

function makeStore(raw) {
  const m = new Map();
  if (raw !== undefined) m.set(C.STORAGE_KEY, raw);
  const writes = [];
  const faults = {};
  const storage = {
    get length() { return m.size; },
    key(i) { return Array.from(m.keys())[i] ?? null; },
    getItem(k) {
      if (k === C.STORAGE_KEY && faults.readMain) throw new Error("read denied");
      if (k !== C.STORAGE_KEY) {
        if (faults.readBackup === "throw") throw new Error("backup read denied");
        if (faults.readBackup === "throttle" && m.has(k)) return m.get(k).slice(0, 1);
      }
      return m.has(k) ? m.get(k) : null;
    },
    setItem(k, v) {
      writes.push([k, String(v)]);
      if (k !== C.STORAGE_KEY) {
        if (faults.writeBackup === "throw") throw new Error("quota");
        if (faults.writeBackup === "ignore") return;
      }
      if (k === C.STORAGE_KEY && faults.writeMain) throw new Error("quota");
      m.set(k, String(v));
    },
    removeItem(k) { m.delete(k); }
  };
  return { m, writes, faults, storage };
}

function backups(m) {
  return Array.from(m.entries()).filter(([k]) => k !== C.STORAGE_KEY);
}
function backupValues(m) {
  return backups(m).map(([, v]) => v);
}
function recordFailure(core, ledger) {
  const r = core.recordStage(ledger, {
    outcome: "fail", quest, topic: "SQL 索引优化", at: AT,
    failure: { consequence: "查询结果不正确", cause: "遗漏了筛选条件" }
  });
  assert.equal(r.ok, true);
  return r.ledger;
}
function recoverAndSave(storage) {
  const loaded = C.loadLedger(storage);
  return C.saveLedger(storage, recordFailure(C, loaded));
}

test("saving over truncated JSON backs up the exact original before overwriting", () => {
  const { m, writes, storage } = makeStore(TRUNCATED);
  const loaded = C.loadLedger(storage);
  assert.equal(loaded.recovered, true);
  assert.equal(loaded.entries.length, 0);
  assert.equal(m.get(C.STORAGE_KEY), TRUNCATED, "loading must not change the original");
  assert.equal(writes.length, 0, "loading must not write");

  const next = recordFailure(C, loaded);
  assert.equal(C.saveLedger(storage, next), true);
  assert.equal(writes.length, 2);
  assert.match(writes[0][0], /^lbuq\.ledger\.v1\.unreadable\..+/);
  assert.equal(writes[0][1], TRUNCATED);
  assert.equal(writes[1][0], C.STORAGE_KEY);
  assert.deepEqual(backupValues(m), [TRUNCATED]);
  assert.equal(load().loadLedger(storage).entries.length, 1);

  assert.equal(C.saveLedger(storage, C.loadLedger(storage)), true);
  assert.deepEqual(backupValues(m), [TRUNCATED], "later normal saves keep the backup without adding another");
});

test("every wholly unreadable value is backed up verbatim", () => {
  for (const raw of UNREADABLE) {
    const { m, storage } = makeStore(raw);
    assert.equal(C.loadLedger(storage).recovered, true, JSON.stringify(raw));
    assert.equal(recoverAndSave(storage), true, JSON.stringify(raw));
    assert.deepEqual(backupValues(m), [raw], JSON.stringify(raw));
    assert.ok(backups(m)[0][0].startsWith("lbuq.ledger.v1.unreadable."));
    assert.equal(C.loadLedger(storage).recovered, false);
  }
});

test("clearing a ledger also backs up unreadable content through saveLedger", () => {
  for (const raw of [TRUNCATED, "[]", "null"]) {
    const { m, storage } = makeStore(raw);
    const mine = C.parseLedger(JSON.stringify({ version: 1, entries: [entry("old", "旧记录")] }));
    const cleared = C.clearLedger(mine, C.loadLedger(storage));
    assert.equal(C.saveLedger(storage, cleared), true);
    assert.deepEqual(backupValues(m), [raw]);
    const saved = C.loadLedger(storage);
    assert.equal(saved.entries.length, 0);
    assert.ok(saved.removed.includes("old"));
    assert.equal(C.mergeLedgers(mine, saved).entries.length, 0, "tombstones still prevent restoration");
  }
});

test("different corrupt values get separate backups and existing backup keys are never overwritten", () => {
  const { m, storage } = makeStore(TRUNCATED);
  m.set("lbuq.ledger.v1.unreadable.1", "之前的备份");
  m.set("lbuq.ledger.v1.unreadable.2", "");
  assert.equal(recoverAndSave(storage), true);
  m.set(C.STORAGE_KEY, "[1,2,3]");
  assert.equal(recoverAndSave(storage), true);
  assert.equal(m.get("lbuq.ledger.v1.unreadable.1"), "之前的备份");
  assert.equal(m.get("lbuq.ledger.v1.unreadable.2"), "");
  assert.deepEqual(backupValues(m).sort(), ["之前的备份", "", TRUNCATED, "[1,2,3]"].sort());
});

test("minimal storage adapters without key enumeration also retain backups", () => {
  const { m } = makeStore(TRUNCATED);
  const minimal = {
    getItem: (k) => m.has(k) ? m.get(k) : null,
    setItem: (k, v) => { m.set(k, String(v)); }
  };
  assert.equal(recoverAndSave(minimal), true);
  m.set(C.STORAGE_KEY, "null");
  assert.equal(recoverAndSave(minimal), true);
  assert.deepEqual(backupValues(m), [TRUNCATED, "null"]);
  assert.equal(C.loadLedger(minimal).entries.length, 1);
});

test("backup failures stop the overwrite and leave the original intact", () => {
  for (const mode of ["write-throw", "write-ignore", "read-throw", "read-mismatch", "existing-mismatch"]) {
    const { m, writes, faults, storage } = makeStore(TRUNCATED);
    if (mode === "write-throw") faults.writeBackup = "throw";
    if (mode === "write-ignore") faults.writeBackup = "ignore";
    if (mode === "read-throw") faults.readBackup = "throw";
    if (mode === "read-mismatch") faults.readBackup = "throttle";
    if (mode === "existing-mismatch") {
      m.set("lbuq.ledger.v1.unreadable.1", TRUNCATED);
      const original = storage.getItem.bind(storage);
      let seen = 0;
      storage.getItem = (k) => {
        const v = original(k);
        if (k === "lbuq.ledger.v1.unreadable.1" && ++seen > 1) return "不一致";
        return v;
      };
    }
    assert.equal(recoverAndSave(storage), false, mode);
    assert.equal(m.get(C.STORAGE_KEY), TRUNCATED, mode);
    assert.equal(writes.some(([k]) => k === C.STORAGE_KEY), false, mode);
  }
});

test("reading the current ledger failing prevents any write", () => {
  for (const raw of [undefined, "", TRUNCATED, '{"version":1,"entries":[]}']) {
    const { m, writes, faults, storage } = makeStore(raw);
    faults.readMain = true;
    assert.equal(C.saveLedger(storage, recordFailure(C, C.emptyLedger())), false);
    assert.equal(writes.length, 0);
    assert.equal(m.get(C.STORAGE_KEY), raw);
  }
});

test("a failed final write keeps both the original and its backup, and retry succeeds", () => {
  const { m, faults, storage } = makeStore(TRUNCATED);
  faults.writeMain = true;
  assert.equal(recoverAndSave(storage), false);
  assert.equal(m.get(C.STORAGE_KEY), TRUNCATED);
  assert.deepEqual(backupValues(m), [TRUNCATED]);
  faults.writeMain = false;
  assert.equal(recoverAndSave(storage), true);
  assert.ok(backupValues(m).includes(TRUNCATED));
  assert.equal(C.loadLedger(storage).entries.length, 1);
});

test("guard: missing, empty and readable ledgers are saved without extra backups", () => {
  const good = entry("good", "HTTP 缓存头");
  const cases = [
    undefined,
    "",
    '{"version":1,"entries":[]}',
    '{"entries":[]}',
    JSON.stringify({ version: 1, entries: [good] }),
    JSON.stringify({ version: 1, entries: [], removed: ["gone"] })
  ];
  for (const raw of cases) {
    const { m, writes, storage } = makeStore(raw);
    assert.equal(recoverAndSave(storage), true);
    assert.deepEqual(writes.map(([k]) => k), [C.STORAGE_KEY]);
    assert.deepEqual(backups(m), []);
  }
});

test("guard: readable ledger with invalid entries still drops only those entries", () => {
  const good = entry("good", "HTTP 缓存头");
  const partial = entry("partial", "Git Rebase", { failures: [null, { consequence: "操作冲突", cause: "理解错误", at: AT }] });
  const raw = JSON.stringify({ version: 1, entries: [good, null, { id: "bad" }, partial] });
  const { m, storage } = makeStore(raw);
  const loaded = C.loadLedger(storage);
  assert.equal(loaded.recovered, true);
  assert.deepEqual(Array.from(loaded.entries, (e) => e.id), ["good", "partial"]);
  assert.equal(loaded.entries[1].failures.length, 1);
  assert.equal(C.saveLedger(storage, loaded), true);
  assert.deepEqual(backups(m), []);
  assert.deepEqual(Array.from(C.loadLedger(storage).entries, (e) => e.id), ["good", "partial"]);
});

test("cross-tab saves after corruption preserve local records, distinct same-id records and tombstones", () => {
  const { m, storage } = makeStore(JSON.stringify({
    version: 1, entries: [entry("shared", "HTTP 缓存头"), entry("cleared", "已清空")], removed: ["removed-before"]
  }));
  const tab = C.loadLedger(storage);
  const other = C.clearLedger(C.parseLedger(JSON.stringify({ version: 1, entries: [entry("cleared", "已清空")] })), C.emptyLedger());
  let local = C.mergeLedgers(tab, other);
  local.entries.push(entry("shared", "Git Rebase"));

  m.set(C.STORAGE_KEY, TRUNCATED);
  const corrupt = C.loadLedger(storage);
  assert.deepEqual(plain(corrupt), { version: 1, entries: [], recovered: true });
  const merged = C.mergeLedgers(local, corrupt);
  assert.equal(C.saveLedger(storage, merged), true);
  assert.deepEqual(backupValues(m), [TRUNCATED]);

  const saved = load().loadLedger(storage);
  assert.deepEqual(Array.from(saved.entries, (e) => e.topic).sort(), ["Git Rebase", "HTTP 缓存头"]);
  assert.equal(new Set(Array.from(saved.entries, (e) => e.id)).size, 2);
  assert.ok(saved.removed.includes("cleared"));
  assert.ok(saved.removed.includes("removed-before"));

  const again = C.mergeLedgers(tab, saved);
  assert.equal(C.saveLedger(storage, again), true);
  assert.equal(C.loadLedger(storage).entries.length, 2);
  assert.deepEqual(backupValues(m), [TRUNCATED]);
});

function openPage(storage) {
  const elements = new Map();
  const downloads = [];
  const urls = new Map();
  const windowEvents = {};
  let urlId = 0;

  function element(tag = "div") {
    const el = {
      tag, children: [], listeners: {}, dataset: {}, style: {}, value: "", hidden: false,
      className: "", innerHTML: "", _text: "",
      classList: { add() {}, remove() {}, contains() { return false; } },
      get textContent() { return this._text + this.children.map((c) => c.textContent).join(""); },
      set textContent(v) { this._text = v == null ? "" : String(v); this.children = []; },
      appendChild(child) { this.children.push(child); return child; },
      addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
      dispatch(type, event = {}) { for (const fn of this.listeners[type] || []) fn(event); },
      querySelector(sel) { return child(this, sel); },
      querySelectorAll() { return []; },
      focus() {}, remove() {},
      click() {
        if (this.tag === "a") downloads.push({ filename: this.download, blob: urls.get(this.href) });
        this.dispatch("click", { target: this });
      }
    };
    return el;
  }
  function child(parent, sel) {
    parent.sub ||= new Map();
    if (!parent.sub.has(sel)) parent.sub.set(sel, element());
    return parent.sub.get(sel);
  }
  const body = element("body");
  const document = {
    body,
    querySelector(sel) {
      if (sel === 'input[name="level"]:checked') return { value: "copy" };
      if (sel === 'input[name="duration"]:checked') return { value: "30" };
      if (!elements.has(sel)) {
        const el = element();
        if (sel === "#ledger-backups") el.hidden = true;
        elements.set(sel, el);
      }
      return elements.get(sel);
    },
    querySelectorAll() { return []; },
    createElement(tag) { return element(tag); }
  };
  const window = {
    localStorage: storage,
    confirm: () => true,
    addEventListener(type, fn) { (windowEvents[type] ||= []).push(fn); }
  };
  const sandbox = {
    Date, Math, Number, String, Array, Object, JSON, Set, Blob,
    URL: {
      createObjectURL(blob) { const u = "blob:" + (++urlId); urls.set(u, blob); return u; },
      revokeObjectURL() {}
    },
    setTimeout() {},
    document, window, navigator: {}, globalThis: null
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox, { filename: "core-logic.js" });
  vm.runInNewContext(uiSource, sandbox, { filename: "ui-logic.js" });

  const $ = (sel) => document.querySelector(sel);
  return {
    $, downloads,
    clear() { $("#btn-clear-ledger").click(); },
    recordFailure() {
      $("#input-topic").value = "SQL 索引优化";
      $("#btn-generate").click();
      const form = $('.fail-form[data-idx="0"]');
      form.querySelector(".f-consequence").value = "查询结果不正确";
      form.querySelector(".f-cause").value = "遗漏了筛选条件";
      const b = element("button");
      b.dataset.idx = "0";
      b.classList.contains = (name) => name === "btn-save-fail";
      b.closest = () => b;
      $("#gate-cards").dispatch("click", { target: b });
    },
    storageEvent(key) {
      for (const fn of windowEvents.storage || []) fn({ key, storageArea: storage });
    },
    downloadButtons() { return $("#ledger-backups-list").children; }
  };
}

test("page records over corrupt data and offers the exact backup for download, including after reload", async () => {
  const raw = '  <img src=x onerror="alert(1)">损坏原文🙂\r\n';
  const { m, storage } = makeStore(raw);
  const page = openPage(storage);
  assert.match(page.$("#ledger-msg").textContent, /损坏/);
  page.recordFailure();
  assert.deepEqual(backupValues(m), [raw]);
  assert.equal(C.loadLedger(storage).entries.length, 1);
  assert.equal(page.$("#ledger-backups").hidden, false);
  assert.match(page.$("#ledger-backups-msg").textContent, /下载/);
  assert.equal(page.downloadButtons().length, 1);

  const reloaded = openPage(storage);
  assert.equal(reloaded.$("#ledger-backups").hidden, false);
  assert.equal(reloaded.downloadButtons().length, 1);
  reloaded.downloadButtons()[0].click();
  assert.equal(reloaded.downloads.length, 1);
  const downloaded = Buffer.from(await reloaded.downloads[0].blob.arrayBuffer()).toString("utf8");
  assert.equal(downloaded, raw);
  assert.equal(reloaded.$("#ledger-backups").innerHTML, "");

  reloaded.clear();
  assert.equal(C.loadLedger(storage).entries.length, 0);
  assert.deepEqual(backupValues(m), [raw]);
  assert.equal(reloaded.downloadButtons().length, 1);
});

test("page clear button backs up corrupt data and shows downloads", () => {
  const { m, storage } = makeStore(TRUNCATED);
  const page = openPage(storage);
  page.clear();
  assert.deepEqual(backupValues(m), [TRUNCATED]);
  assert.equal(C.loadLedger(storage).recovered, false);
  assert.equal(page.$("#ledger-backups").hidden, false);
  assert.equal(page.downloadButtons().length, 1);
});

test("page reports stopped overwrite when backup fails during recording or clearing", () => {
  for (const action of ["recordFailure", "clear"]) {
    const { m, faults, storage } = makeStore(TRUNCATED);
    const page = openPage(storage);
    faults.writeBackup = "throw";
    page[action]();
    assert.equal(m.get(C.STORAGE_KEY), TRUNCATED, action);
    assert.match(page.$("#ledger-msg").textContent, /损坏原文未能备份，已停止覆盖/, action);
    assert.deepEqual(backupValues(m), []);
  }
});

test("other tabs show backups after a storage event", () => {
  const { storage } = makeStore(TRUNCATED);
  const page = openPage(storage);
  assert.equal(page.$("#ledger-backups").hidden, true);
  assert.equal(recoverAndSave(storage), true);
  page.storageEvent(C.STORAGE_KEY);
  assert.equal(page.$("#ledger-backups").hidden, false);
  assert.equal(page.downloadButtons().length, 1);
});

test("guard: page without backups does not show the backup download area", () => {
  const { m, storage } = makeStore('{"version":1,"entries":[]}');
  const page = openPage(storage);
  page.recordFailure();
  assert.equal(C.loadLedger(storage).entries.length, 1);
  assert.equal(page.$("#ledger-backups").hidden, true);
  assert.deepEqual(backupValues(m), []);
});
