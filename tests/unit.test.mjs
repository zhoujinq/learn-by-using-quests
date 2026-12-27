import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");

function loadCore() {
  const m = html.match(/<script id="core-logic">([\s\S]*?)<\/script>/);
  assert.ok(m, "index.html must contain <script id=\"core-logic\">");
  const sandbox = { Date, Math, Number, String, Array, Object, JSON, Set };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(m[1], sandbox, { filename: "core-logic.js" });
  assert.ok(sandbox.LearnByUsingQuests, "core must expose LearnByUsingQuests");
  return sandbox.LearnByUsingQuests;
}
const C = loadCore();
const plain = (x) => JSON.parse(JSON.stringify(x));
const BUILTIN = ["SQL 索引优化", "Git Rebase 冲突处理", "B2B 异议拆解", "HTTP 缓存头"];
const LEVELS = ["concept", "copy", "debug"];
const DUR = [15, 30, 60];

test("zero external CDN: no external script/link/img/font, inline SVG favicon", () => {
  assert.match(html, /rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml,/);
  assert.doesNotMatch(html, /<script[^>]+\ssrc=/i);
  assert.doesNotMatch(html, /<link[^>]+href=["']?(https?:)?\/\//i);
  assert.doesNotMatch(html, /<(img|iframe|audio|video|source)[^>]+src=["']?(https?:)?\/\//i);
  assert.doesNotMatch(html, /@import|url\(\s*["']?(https?:)?\/\//i);
  assert.match(html, /--bg:\s*#f5f3ef/);
  assert.match(html, /--accent:\s*#2f5d45/);
});

test("paired link to learn-not-hoard exists (top + bottom)", () => {
  assert.match(html, /id="pair-link-top" href="https:\/\/zhoujinq\.github\.io\/learn-not-hoard\/"/);
  assert.match(html, /id="pair-link-bottom" href="https:\/\/github\.com\/zhoujinq\/learn-not-hoard"/);
});

test("version metadata: package.json 0.1.1, CHANGELOG and README mention v0.1.1", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(pkg.version, "0.1.1");
  assert.equal(C.VERSION, "0.1.1");
  assert.match(fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8"), /\[0\.1\.1\]/);
  assert.match(fs.readFileSync(path.join(root, "README.md"), "utf8"), /v0\.1\.1/);
});

test("4 built-in examples across different domains", () => {
  const list = plain(C.listExamples());
  assert.deepEqual(list.map((e) => e.topic), BUILTIN);
  assert.equal(new Set(list.map((e) => e.domain)).size, 4);
});

test("Module A: every topic × level × duration yields 3 progressive cards (L1→L2→L3) with all required fields non-empty", () => {
  for (const topic of [...BUILTIN, "正则表达式", "  Excel 数据透视表 "]) {
    for (const level of LEVELS) {
      for (const duration of DUR) {
        const r = C.generateQuests({ topic, level, duration });
        assert.equal(r.ok, true, topic + level + duration);
        assert.deepEqual(plain(C.validateQuestSet(r)), { ok: true, problems: [] });
        assert.deepEqual(plain(r.quests.map((q) => q.stage)), ["L1", "L2", "L3"]);
        assert.deepEqual(plain(r.quests.map((q) => q.stageName)), ["最小闭环", "边界踩坑", "排错 / 重构"]);
        for (const q of r.quests) {
          for (const k of ["scenario", "why", "failure", "title"]) assert.ok(q[k].trim().length >= 8, q.stage + " " + k);
          assert.ok(q.checks.length >= 3 && q.checks.length <= 4);
          assert.ok(q.checks.every((c) => c.trim().length > 0));
          assert.ok(q.twists.length >= 1);
          assert.doesNotMatch(JSON.stringify(q), /\{\w+\}/, "unfilled placeholder");
          assert.ok(q.minutes >= 5);
        }
        assert.equal(new Set(r.quests.map((q) => q.title)).size, 3);
      }
    }
  }
});

test("Module A: 15-minute mode trims to 3 checks; 30/60 keep 4 checks", () => {
  const a = C.generateQuests({ topic: "HTTP 缓存头", level: "copy", duration: 15 });
  const b = C.generateQuests({ topic: "HTTP 缓存头", level: "copy", duration: 60 });
  assert.ok(a.quests.every((q) => q.checks.length === 3));
  assert.ok(b.quests.every((q) => q.checks.length === 4));
});

test("Module A: level changes difficulty constraints and focus; unknown topic uses generic template containing the topic", () => {
  const c1 = C.generateQuests({ topic: "SQL 索引优化", level: "concept", duration: 30 });
  const c3 = C.generateQuests({ topic: "SQL 索引优化", level: "debug", duration: 30 });
  assert.notDeepEqual(plain(c1.quests[0].twists), plain(c3.quests[0].twists));
  assert.notEqual(c1.quests[0].focus, c3.quests[0].focus);
  const g = C.generateQuests({ topic: "正则表达式", level: "copy", duration: 30 });
  assert.equal(g.exampleId, "generic");
  assert.ok(g.quests.every((q) => q.scenario.includes("正则表达式") || q.why.includes("正则表达式") || q.title.includes("正则表达式")));
});

test("Module A: invalid input rejected", () => {
  assert.equal(C.generateQuests({ topic: "   ", level: "copy", duration: 30 }).ok, false);
  assert.equal(C.generateQuests({ topic: "x", level: "copy", duration: 30 }).ok, false);
  assert.equal(C.generateQuests({ topic: "一".repeat(61), level: "copy", duration: 30 }).ok, false);
  assert.equal(C.generateQuests({ topic: "SQL 索引优化", level: "master", duration: 30 }).ok, false);
  assert.equal(C.generateQuests({ topic: "SQL 索引优化", level: "copy", duration: 45 }).ok, false);
  assert.equal(C.generateQuests(null).ok, false);
});

test("validateQuestSet flags missing fields", () => {
  const r = plain(C.generateQuests({ topic: "SQL 索引优化", level: "copy", duration: 30 }));
  r.quests[1].failure = "  ";
  assert.equal(C.validateQuestSet(r).ok, false);
  const r2 = plain(C.generateQuests({ topic: "SQL 索引优化", level: "copy", duration: 30 }));
  r2.quests[2].checks = ["a", ""];
  assert.equal(C.validateQuestSet(r2).ok, false);
  assert.equal(C.validateQuestSet({ quests: [] }).ok, false);
});

test("Module B: PASS only when every check is ticked", () => {
  const q = C.generateQuests({ topic: "Git Rebase 冲突处理", level: "copy", duration: 30 }).quests[0];
  const n = q.checks.length;
  assert.equal(C.evaluateStage(q, []).pass, false);
  assert.equal(C.evaluateStage(q, new Array(n).fill(true).map((v, i) => i !== 1)).pass, false);
  assert.equal(C.evaluateStage(q, new Array(n - 1).fill(true)).pass, false);
  assert.equal(C.evaluateStage(q, new Array(n).fill("true")).pass, false, "truthy non-boolean must not count");
  const ok = C.evaluateStage(q, new Array(n).fill(true));
  assert.equal(ok.pass, true);
  assert.equal(ok.status, "PASS");
  assert.equal(C.evaluateStage({ checks: [] }, []).pass, false);
});

test("Module B: recordStage refuses pass when not all checked, ledger unchanged", () => {
  const q = C.generateQuests({ topic: "B2B 异议拆解", level: "copy", duration: 30 }).quests[1];
  const L0 = C.emptyLedger();
  const r = C.recordStage(L0, { outcome: "pass", quest: q, checked: [true, false, true, true], topic: "B2B 异议拆解" });
  assert.equal(r.ok, false);
  assert.match(r.errors[0], /未勾选/);
  assert.equal(r.ledger.entries.length, 0);
});

test("Module B: failure requires both observed consequence and located cause (min 4 chars each)", () => {
  assert.equal(C.validateFailure({ consequence: "", cause: "索引顺序错了" }).ok, false);
  assert.equal(C.validateFailure({ consequence: "EXPLAIN 全表扫描", cause: "   " }).ok, false);
  assert.equal(C.validateFailure({ consequence: "报错", cause: "索引顺序错了" }).ok, false);
  assert.equal(C.validateFailure({ consequence: "EXPLAIN 全表扫描", cause: "好" }).ok, false);
  assert.equal(C.validateFailure({ consequence: "EXPLAIN 全表扫描", cause: "索引顺序错了" }).ok, true);
  const q = C.generateQuests({ topic: "SQL 索引优化", level: "copy", duration: 30 }).quests[0];
  const r = C.recordStage(C.emptyLedger(), { outcome: "fail", quest: q, failure: { consequence: "EXPLAIN 全表扫描", cause: "" }, topic: "SQL 索引优化" });
  assert.equal(r.ok, false);
  assert.equal(r.ledger.entries.length, 0);
});

test("Module B: failure then pass carries failure notes, counts as overcome", () => {
  const q = C.generateQuests({ topic: "SQL 索引优化", level: "copy", duration: 30 }).quests[0];
  let L = C.emptyLedger();
  const f = C.recordStage(L, { outcome: "fail", quest: q, failure: { consequence: " EXPLAIN 仍是 type=ALL ", cause: "索引列顺序不对" }, topic: "SQL 索引优化", at: "2026-12-22T10:00:00.000Z" });
  assert.equal(f.ok, true);
  assert.equal(f.entry.status, "failed");
  assert.equal(f.entry.failures[0].consequence, "EXPLAIN 仍是 type=ALL");
  L = f.ledger;
  const p = C.recordStage(L, { outcome: "pass", quest: q, checked: q.checks.map(() => true), topic: "SQL 索引优化", failures: f.entry.failures, at: "2026-12-22T10:30:00.000Z" });
  assert.equal(p.ok, true);
  assert.equal(p.entry.status, "passed");
  assert.equal(p.entry.failures.length, 1);
  const agg = C.aggregate(p.ledger);
  assert.equal(agg.attempts, 2);
  assert.equal(agg.passed, 1);
  assert.equal(agg.failed, 1);
  assert.equal(agg.overcome, 1);
  assert.equal(agg.passRate, 50);
  assert.equal(L.entries.length, 1, "original ledger not mutated");
});

test("Module C: aggregate by stage and cleared topics", () => {
  const g = C.generateQuests({ topic: "HTTP 缓存头", level: "debug", duration: 60 });
  let L = C.emptyLedger();
  g.quests.forEach((q) => {
    L = C.recordStage(L, { outcome: "pass", quest: q, checked: q.checks.map(() => true), topic: g.topic }).ledger;
  });
  const g2 = C.generateQuests({ topic: "正则表达式", level: "copy", duration: 30 });
  L = C.recordStage(L, { outcome: "pass", quest: g2.quests[0], checked: g2.quests[0].checks.map(() => true), topic: g2.topic }).ledger;
  L = C.recordStage(L, { outcome: "fail", quest: g2.quests[1], failure: { consequence: "边界输入下匹配错误", cause: "没有锚定开头" }, topic: g2.topic }).ledger;
  const agg = plain(C.aggregate(L));
  assert.equal(agg.attempts, 5);
  assert.equal(agg.passed, 4);
  assert.equal(agg.byStage.L1.passed, 2);
  assert.equal(agg.byStage.L2.failed, 1);
  assert.equal(agg.clearedTopics, 1);
  assert.equal(agg.topics.length, 2);
  assert.equal(C.aggregate(C.emptyLedger()).passRate, 0);
});

test("Module C: SVG chart is self-contained and reflects counts", () => {
  const g = C.generateQuests({ topic: "HTTP 缓存头", level: "debug", duration: 60 });
  const L = C.recordStage(C.emptyLedger(), { outcome: "pass", quest: g.quests[0], checked: g.quests[0].checks.map(() => true), topic: g.topic }).ledger;
  const svg = C.renderProgressSvg(L);
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.doesNotMatch(svg, /<script|onload=|href=/i);
  assert.match(svg, /class="bar-pass" data-stage="L1"[^>]*height="(?!0\.0")/);
  assert.equal((svg.match(/class="bar-pass"/g) || []).length, 3);
  assert.equal((svg.match(/class="bar-fail"/g) || []).length, 3);
  assert.ok(C.renderProgressSvg(C.emptyLedger()).includes("<svg"));
});

test("Module C: Markdown export includes stats, current quests, ledger and failure notes", () => {
  const g = C.generateQuests({ topic: "B2B 异议拆解", level: "copy", duration: 30 });
  const L = C.recordStage(C.emptyLedger(), { outcome: "fail", quest: g.quests[0], failure: { consequence: "客户说再考虑就挂了电话", cause: "直接给了折扣没有拆解顾虑" }, topic: g.topic, at: "2026-12-22T12:00:00.000Z" }).ledger;
  const md = C.exportMarkdown(L, g, "2026-12-22T12:00:00");
  assert.match(md, /^# 用以促学 · 闯关战果（2026-12-22）/);
  assert.match(md, /闯关结算次数：1/);
  assert.match(md, /## 当前任务组：B2B 异议拆解/);
  assert.equal((md.match(/- \[ \] /g) || []).length, g.quests.reduce((s, q) => s + q.checks.length, 0));
  assert.match(md, /FAILED/);
  assert.match(md, /错因：直接给了折扣没有拆解顾虑/);
  assert.match(md, /learn-not-hoard/);
  assert.match(C.exportMarkdown(C.emptyLedger(), null), /（暂无记录）/);
});

test("XSS: escapeHtml neutralizes markup; UI escapes all dynamic text", () => {
  assert.equal(C.esc(`<img src=x onerror="alert(1)">&'`), "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&amp;&#39;");
  assert.equal(C.esc(null), "");
  const g = C.generateQuests({ topic: `<img src=x onerror=alert(1)>`, level: "copy", duration: 30 });
  assert.equal(g.ok, true);
  const md = C.exportMarkdown(C.emptyLedger(), g);
  assert.doesNotMatch(md, /<img/);
  const ui = html.match(/<script id="ui-logic">([\s\S]*?)<\/script>/)[1];
  for (const expr of ["q.title", "q.scenario", "q.why", "q.failure", "q.focus", "en.topic", "f.consequence", "f.cause"]) {
    const re = new RegExp("esc\\(" + expr.replace(".", "\\."));
    assert.match(ui, re, "UI should escape " + expr);
  }
  assert.doesNotMatch(ui, /insertAdjacentHTML/);
  // current.topic only reaches the DOM via textContent
  assert.ok(ui.includes('#quest-meta").textContent = "知识点：" + current.topic'), "current.topic rendered via textContent");
  assert.doesNotMatch(ui, /innerHTML[^;]*current\.topic/);
});

test("storage: corrupt JSON, wrong shape and invalid entries fall back safely", () => {
  assert.deepEqual(plain(C.parseLedger(null)).entries, []);
  const bad = plain(C.parseLedger("{not json"));
  assert.equal(bad.recovered, true);
  assert.deepEqual(bad.entries, []);
  assert.equal(C.parseLedger("[1,2]").recovered, true);
  assert.equal(C.parseLedger('{"entries": "x"}').recovered, true);
  const mixed = C.parseLedger(JSON.stringify({ version: 1, entries: [
    { id: "a", topic: "t", stage: "L1", status: "passed", failures: [], at: "2026-12-22T00:00:00Z" },
    { id: "b", topic: "t", stage: "L9", status: "passed", failures: [], at: "x" },
    null,
    { id: 5 }
  ] }));
  assert.equal(mixed.entries.length, 1);
  assert.equal(mixed.recovered, true);
  const throwing = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("quota"); } };
  assert.equal(C.loadLedger(throwing).recovered, true);
  assert.equal(C.saveLedger(throwing, C.emptyLedger()), false);
});

test("storage: roundtrip through localStorage-like object", () => {
  const mem = {};
  const store = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = v; } };
  const g = C.generateQuests({ topic: "SQL 索引优化", level: "copy", duration: 30 });
  const L = C.recordStage(C.emptyLedger(), { outcome: "pass", quest: g.quests[0], checked: g.quests[0].checks.map(() => true), topic: g.topic }).ledger;
  assert.equal(C.saveLedger(store, L), true);
  assert.ok(C.STORAGE_KEY in mem);
  const back = C.loadLedger(store);
  assert.equal(back.entries.length, 1);
  assert.equal(back.recovered, false);
  assert.equal(back.entries[0].topic, "SQL 索引优化");
});

test("privacy scan: no personal paths, emails, phone numbers, tokens or private names", () => {
  const files = [];
  const walk = (d) => {
    for (const f of fs.readdirSync(d)) {
      if (f === ".git" || f === "node_modules") continue;
      const p = path.join(d, f);
      if (fs.statSync(p).isDirectory()) walk(p); else files.push(p);
    }
  };
  walk(root);
  const P = (...parts) => parts.join("");
  const patterns = [
    new RegExp(P("/", "Users/")), new RegExp(P("C:", "\\\\", "Users"), "i"), new RegExp(P("D:", "\\\\", "私人")),
    new RegExp(P("gavin", "zhou"), "i"), new RegExp(P("周", "锦全")), new RegExp(P("娜", "娜")), new RegExp(P("陈", "医生")), new RegExp(P("豆包", "工作的Agent")),
    /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.(com|cn|io)\b/, /\b1[3-9]\d{9}\b/, /gh[pousr]_[A-Za-z0-9]{20,}/, /AKIA[0-9A-Z]{16}/,
    new RegExp(P("星尘", "智能") + "|" + P("TP", "-Link") + "|" + P("阿里", "云"))
  ];
  const hits = [];
  for (const f of files) {
    const txt = fs.readFileSync(f, "utf8");
    for (const p of patterns) if (p.test(txt)) hits.push(path.relative(root, f) + " :: " + p);
  }
  assert.deepEqual(hits, []);
});

test("SKILL.md defines situational questioner + strict examiner guardrails", () => {
  const s = fs.readFileSync(path.join(root, "SKILL.md"), "utf8");
  assert.match(s, /^---\nname: learn-by-using-quests\n/);
  assert.match(s, /选择题/);
  assert.match(s, /背诵/);
  assert.match(s, /失败后果/);
  assert.match(s, /learn-not-hoard/);
  assert.match(s, /不给过关|不予过关|不能过关/);
});

test("storage stats: topic names that match Object.prototype keys do not crash aggregate or export", () => {
  for (const topic of ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf"]) {
    const L = C.parseLedger(JSON.stringify({ version: 1, entries: [
      { id: "a", topic, stage: "L1", status: "passed", failures: [], at: "2026-12-22T00:00:00Z" },
      { id: "b", topic, stage: "L2", status: "failed", failures: [{ consequence: "看到报错", cause: "条件写反了" }], at: "2026-12-22T00:01:00Z" }
    ] }));
    assert.equal(L.entries.length, 2, topic);
    const agg = C.aggregate(L);
    assert.equal(agg.attempts, 2, topic);
    assert.equal(agg.topics.length, 1, topic);
    assert.equal(agg.topics[0].topic, topic);
    assert.equal(agg.topics[0].passed, 1);
    assert.equal(agg.topics[0].failed, 1);
    assert.match(C.renderProgressSvg(L), /<svg/);
    assert.match(C.exportMarkdown(L, null, "2026-12-22T12:00:00"), /闯关结算次数：2/);
  }
  const mixed = C.parseLedger(JSON.stringify({ version: 1, entries: [
    { id: "a", topic: "constructor", stage: "L1", status: "passed", failures: [], at: "2026-12-22T00:00:00Z" },
    { id: "b", topic: "SQL 索引优化", stage: "L1", status: "passed", failures: [], at: "2026-12-22T00:00:00Z" }
  ] }));
  assert.deepEqual(plain(C.aggregate(mixed).topics.map((t) => t.topic)), ["constructor", "SQL 索引优化"]);
});

test("boundary: generated quests reset is independent of ledger; partial checks never pass", () => {
  const g = C.generateQuests({ topic: "constructor", level: "debug", duration: 15 });
  assert.equal(g.ok, true);
  assert.equal(g.topic, "constructor");
  const q = g.quests[0];
  assert.equal(C.evaluateStage(q, q.checks.map((_, i) => i === 0)).pass, false);
  assert.equal(C.evaluateStage(q, []).pass, false);
  assert.equal(C.evaluateStage(q, q.checks.map(() => true)).pass, true);
  assert.equal(C.evaluateStage({ checks: [] }, []).pass, false);
  assert.equal(C.recordStage(C.emptyLedger(), { outcome: "pass", quest: q, checked: [true], topic: g.topic }).ok, false);
});

test("UI hardening: checkbox updates in place, failure labels are associated, long text can wrap, clear asks first", () => {
  const ui = html.match(/<script id="ui-logic">([\s\S]*?)<\/script>/)[1];
  const start = ui.indexOf('$("#gate-cards").addEventListener("change"');
  const change = ui.slice(start, ui.indexOf('$("#gate-cards").addEventListener("click"', start));
  assert.match(change, /refreshGateProgress\(i\)/);
  assert.doesNotMatch(change, /renderGates\(\)/);
  assert.match(html, /for="f-consequence-' \+ i \+ '"/);
  assert.match(html, /id="f-consequence-' \+ i \+ '"/);
  assert.match(html, /for="f-cause-' \+ i \+ '"/);
  assert.match(html, /id="f-cause-' \+ i \+ '"/);
  assert.match(html, /overflow-wrap:\s*anywhere/);
  assert.match(ui, /window\.confirm\(/);
  assert.match(ui, /function persistLedger\(/);
  assert.match(ui, /本地存储写入失败/);
});

test("built index.html matches src/template.html with src/core.js inlined", () => {
  const tpl = fs.readFileSync(path.join(root, "src/template.html"), "utf8");
  const core = fs.readFileSync(path.join(root, "src/core.js"), "utf8");
  assert.equal(html, tpl.replace("/*__CORE__*/", () => core.trim()));
});

test("aggregate: carried failure notes on a passed entry are not double-counted", () => {
  const g = C.generateQuests({ topic: "SQL 索引优化", level: "copy", duration: 30 });
  let L = C.emptyLedger();
  const f1 = C.recordStage(L, { outcome: "fail", quest: g.quests[0], failure: { consequence: "EXPLAIN 仍是全表扫描", cause: "索引列顺序放反了" }, topic: g.topic, at: "2026-12-22T10:00:00.000Z" });
  L = f1.ledger;
  const p1 = C.recordStage(L, { outcome: "pass", quest: g.quests[0], checked: g.quests[0].checks.map(() => true), topic: g.topic, failures: f1.entry.failures, at: "2026-12-22T10:15:00.000Z" });
  L = p1.ledger;
  let agg = C.aggregate(L);
  assert.equal(agg.failures, 1);
  assert.equal(agg.topics[0].failures, 1);
  assert.equal(agg.overcome, 1);

  const f2 = C.recordStage(L, { outcome: "fail", quest: g.quests[1], failure: { consequence: "排序触发 Using filesort", cause: "范围条件截断了后续索引列" }, topic: g.topic, at: "2026-12-22T10:20:00.000Z" });
  L = f2.ledger;
  const f3 = C.recordStage(L, { outcome: "fail", quest: g.quests[1], failure: { consequence: "依然触发回表扫描", cause: "未把查询列放进覆盖索引" }, topic: g.topic, at: "2026-12-22T10:25:00.000Z" });
  L = f3.ledger;
  const p2 = C.recordStage(L, { outcome: "pass", quest: g.quests[1], checked: g.quests[1].checks.map(() => true), topic: g.topic, failures: [f2.entry.failures[0], f3.entry.failures[0]], at: "2026-12-22T10:40:00.000Z" });
  L = p2.ledger;
  agg = C.aggregate(L);
  assert.equal(agg.failures, 3);
  assert.equal(agg.topics[0].failures, 3);
  assert.equal(agg.overcome, 2);

  // Standalone passed entry carrying a failure without a separate failed entry still counts once.
  const standalone = C.recordStage(C.emptyLedger(), {
    outcome: "pass",
    quest: g.quests[0],
    checked: g.quests[0].checks.map(() => true),
    topic: "__proto__",
    failures: [{ consequence: "首次尝试超时失败", cause: "缺少必要前置索引", at: "2026-12-22T11:00:00.000Z" }],
    at: "2026-12-22T11:05:00.000Z"
  });
  const aggStandalone = C.aggregate(standalone.ledger);
  assert.equal(aggStandalone.failures, 1);
  assert.equal(aggStandalone.overcome, 1);
});

test("Module A: stage minutes always sum to selected duration across every level and duration", () => {
  for (const level of LEVELS) {
    for (const duration of DUR) {
      const r = C.generateQuests({ topic: "SQL 索引优化", level, duration });
      assert.equal(r.ok, true);
      const mins = r.quests.map((q) => q.minutes);
      assert.equal(mins.reduce((a, b) => a + b, 0), duration, level + "/" + duration + " got " + JSON.stringify(mins));
      assert.ok(mins.every((m) => m >= 5));
      assert.ok(mins[0] <= mins[1] && mins[1] <= mins[2], "non-decreasing minutes: " + JSON.stringify(mins));
    }
  }
});

test("ledger hardening: blank topics, non-string stageName, aliased failures, and invalid export date are handled safely", () => {
  const parsed = C.parseLedger(JSON.stringify({
    version: 1,
    entries: [
      { id: "a", topic: "   ", stage: "L1", status: "passed", failures: [], at: "2026-12-22T00:00:00Z" },
      { id: "b", topic: "  SQL 索引优化  ", stage: "L2", stageName: { bad: true }, status: "failed", failures: [null, { consequence: "缺少字段" }, { consequence: "全表扫描超时", cause: "未建联合索引", at: "2026-12-22T00:00:00Z" }], at: "2026-12-22T00:00:00Z" }
    ]
  }));
  assert.equal(parsed.recovered, true);
  assert.equal(parsed.entries.length, 1);
  assert.equal(parsed.entries[0].topic, "SQL 索引优化");
  assert.equal(parsed.entries[0].stageName, "边界踩坑");
  assert.equal(parsed.entries[0].failures.length, 1);

  const onlyCorruptFailures = C.parseLedger(JSON.stringify({
    version: 1,
    entries: [
      { id: "c", topic: "HTTP 缓存头", stage: "L1", stageName: "最小闭环", status: "failed", failures: [null, { consequence: "有效后果说明", cause: "有效错因说明", at: "2026-12-22T00:00:00Z" }], at: "2026-12-22T00:00:00Z" }
    ]
  }));
  assert.equal(onlyCorruptFailures.recovered, true);
  assert.equal(onlyCorruptFailures.entries[0].failures.length, 1);

  const q = C.generateQuests({ topic: "SQL 索引优化", level: "copy", duration: 30 }).quests[0];
  const blankRes = C.recordStage(C.emptyLedger(), { outcome: "pass", quest: q, checked: q.checks.map(() => true), topic: "   " });
  assert.equal(blankRes.ok, false);
  assert.equal(blankRes.ledger.entries.length, 0);

  const srcFailure = { consequence: "原后果内容", cause: "原错因内容", at: "2026-12-22T00:00:00Z" };
  const passRes = C.recordStage(C.emptyLedger(), {
    outcome: "pass",
    quest: q,
    checked: q.checks.map(() => true),
    topic: "SQL 索引优化",
    failures: [srcFailure, null, { consequence: 123 }]
  });
  assert.equal(passRes.ok, true);
  assert.equal(passRes.entry.failures.length, 1);
  srcFailure.cause = "外部篡改";
  assert.equal(passRes.entry.failures[0].cause, "原错因内容");

  const md = C.exportMarkdown(C.emptyLedger(), null, "not-a-valid-date");
  assert.doesNotMatch(md, /NaN/);
  assert.match(md, /^# 用以促学 · 闯关战果（\d{4}-\d{2}-\d{2}）/);
});

test("UI hardening: storage notice clears on next successful save and fail-form cancel resets error", () => {
  const ui = html.match(/<script id="ui-logic">([\s\S]*?)<\/script>/)[1];
  const pStart = ui.indexOf("function persistLedger(");
  const pBody = ui.slice(pStart, ui.indexOf("function renderLedger(", pStart));
  assert.match(pBody, /setMsg\("#ledger-msg",\s*""/);
  const cStart = ui.indexOf('b.classList.contains("btn-cancel-fail")');
  const cBody = ui.slice(cStart, ui.indexOf('b.classList.contains("btn-save-fail")', cStart));
  assert.match(cBody, /\.fail-msg/);
});
