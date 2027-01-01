(function (root) {
  "use strict";

  var VERSION = "0.1.3";
  var STORAGE_KEY = "lbuq.ledger.v1";
  var UNREADABLE_BACKUP_PREFIX = STORAGE_KEY + ".unreadable.";
  var MIN_FAILURE_CHARS = 4;
  var MIN_TOPIC_CHARS = 2;
  var MAX_TOPIC_CHARS = 60;
  var STAGE_IDS = ["L1", "L2", "L3"];
  var STAGES = [
    { id: "L1", name: "最小闭环", weight: 0 },
    { id: "L2", name: "边界踩坑", weight: 1 },
    { id: "L3", name: "排错 / 重构", weight: 2 }
  ];
  var LEVELS = [
    { id: "concept", label: "刚看概念", weight: 0 },
    { id: "copy", label: "会照抄", weight: 1 },
    { id: "debug", label: "想实战排错", weight: 2 }
  ];
  var DURATIONS = [15, 30, 60];

  // Level twists: how much of the task setup is handed to the learner.
  var TWISTS = [
    [
      ["先拿到一份最小可用样例（数据 / 仓库 / 对话脚本）", "交付时附上每一步的实际输出或截图说明"],
      ["交付时附上每一步的实际输出或截图说明"]
    ],
    [
      ["全程关掉教程和 AI 补全，只允许查官方文档", "交付时附上「我改动了哪一处、为什么」的一句话说明"],
      ["样例只给目标，不给起始代码或话术", "全程关掉教程和 AI 补全，只允许查官方文档"]
    ],
    [
      ["起始状态由一份故意出错的样例给出，先复现故障再动手", "限时内完成，并写出故障根因"],
      ["起始状态是一份能跑但结果不对的「半成品」，禁止推倒重写，只能定位并修复", "限时内完成，并写出故障根因"]
    ]
  ];

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function norm(s) {
    return String(s == null ? "" : s).replace(/\s+/g, " ").trim();
  }

  function charLen(s) {
    return Array.from(norm(s)).length;
  }

  function fill(tpl, ctx) {
    return String(tpl).replace(/\{(\w+)\}/g, function (_, k) {
      return ctx[k] == null ? "" : String(ctx[k]);
    });
  }

  function findById(list, id) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  // ---------------------------------------------------------------------
  // Knowledge base: 4 built-in examples across 4 domains. 100% fictional.
  // ---------------------------------------------------------------------
  var EXAMPLES = [
    {
      id: "sql-index",
      domain: "工程 · 数据库",
      topic: "SQL 索引优化",
      concepts: {
        concept: "索引与全表扫描的区别、最左前缀、索引失效的常见写法",
        copy: "EXPLAIN 执行计划里的 type / key / rows / Extra 字段",
        debug: "覆盖索引、回表、隐式类型转换与函数包裹导致的索引失效"
      },
      stages: [
        {
          title: "让一条慢查询从全表扫描变成走索引",
          scenario: "虚构电商后台「订单列表」页在 {rows} 行 orders 表上按 user_id + created_at 倒序取最近 20 条，接口 P95 已经超过 {sla} 秒。你手上只有这份 SQLite/MySQL 样本库和一个查询日志。",
          why: "不理解「索引如何被查询命中」，你只能靠加机器或加缓存掩盖问题；要让 EXPLAIN 的 type 从 ALL 变成 range/ref、rows 从全表降到几十行，必须自己判断该建什么索引、按什么列顺序。",
          failure: "EXPLAIN 仍显示 type=ALL、rows≈全表行数；加了索引但查询日志里耗时几乎不变（索引没被用上）。",
          checks: [
            "改动前已保存 EXPLAIN 输出，且能指出 type=ALL 与 rows 数值",
            "新建的索引列顺序与 WHERE + ORDER BY 的过滤/排序顺序一致，并能说明理由",
            "改动后 EXPLAIN 的 key 字段显示新索引，rows 至少下降一个数量级",
            "同一条查询在改动前后各执行 3 次，记录的耗时中位数有可复现的下降"
          ]
        },
        {
          title: "亲手制造 3 种「建了索引却用不上」的写法",
          scenario: "同事提交的报表 SQL 明明建了索引却依然很慢。你要在同一份样本库里复现 3 种常见索引失效写法（例如对索引列做函数运算、前导模糊匹配 LIKE '%xx'、联合索引跳过最左列），并各给出一种等价改写。",
          why: "只知道「建索引会变快」的人无法解释为什么索引失效；必须掌握最左前缀和「索引列被表达式包裹就无法走索引」的边界，才能定位并改写。",
          failure: "改写后的 SQL EXPLAIN 依旧 type=ALL 或出现 Using filesort；或者改写后结果集与原 SQL 不一致（行数/内容对不上）。",
          checks: [
            "3 种失效写法各自附有 EXPLAIN 证据，证明索引未被使用",
            "每种写法都给出等价改写，且改写后 EXPLAIN 显示命中索引",
            "每组改写前后的查询结果用 EXCEPT / 行数对比验证完全一致",
            "写出 1 条自己总结的「索引失效判定规则」，并能用其中一个例子验证"
          ]
        },
        {
          title: "排查并重构一条线上风格的多表慢查询",
          scenario: "一份虚构的「用户订单统计」SQL 连接了 users、orders、order_items 三张表，耗时 {slow} 秒。已知其中至少有两处问题：一处 JOIN 列类型不一致导致隐式转换，一处 SELECT * 造成大量回表。",
          why: "排错要求你从执行计划反推根因，而不是套模板；必须理解回表、覆盖索引与类型转换对索引的影响，才能在不改变结果的前提下把耗时压下来。",
          failure: "你改了索引但耗时没降，或结果行数发生变化；EXPLAIN 里仍出现 Using temporary 或全表扫描的驱动表。",
          checks: [
            "写出至少 2 处根因，每处都对应 EXPLAIN 输出中的具体字段证据",
            "修复后三表查询的 EXPLAIN 不再出现全表扫描的驱动表",
            "修复前后结果集逐行对比一致（含排序）",
            "给出重构后的索引清单，并说明每个索引服务哪条查询、是否存在冗余索引"
          ]
        }
      ]
    },
    {
      id: "git-rebase",
      domain: "工程 · 版本控制",
      topic: "Git Rebase 冲突处理",
      concepts: {
        concept: "rebase 与 merge 的区别、冲突标记 <<<<<<< ======= >>>>>>> 的含义",
        copy: "git rebase --continue / --abort / --skip 与 git status 的冲突提示",
        debug: "交互式 rebase、reflog 找回、rebase 过程中重复冲突的成因"
      },
      stages: [
        {
          title: "在本地仓库完成一次带冲突的 rebase 并保留正确内容",
          scenario: "虚构项目里，你的 feature 分支改了 config/app.yml 的 timeout，main 分支同一行改成了另一个值。现在要把 feature 变基到最新 main 上，最终 timeout 必须是双方约定的新值 {value}。",
          why: "冲突时必须读懂冲突标记两侧分别属于哪个分支（rebase 时 ours/theirs 与直觉相反），并决定保留什么；只会「随便选一边」或直接 --abort，就无法得到约定结果。",
          failure: "rebase 中途停下报 CONFLICT；解决后文件里残留 <<<<<<< 标记；或最终 timeout 不是约定值；或提交历史里出现重复提交。",
          checks: [
            "冲突发生时用 git status 列出冲突文件，并说清冲突标记上下两侧各属于哪个分支",
            "解决后的文件中不存在任何冲突标记（grep 结果为空）",
            "最终 config/app.yml 的 timeout 等于约定值 {value}",
            "git log --oneline --graph 显示 feature 提交线性位于 main 最新提交之后"
          ]
        },
        {
          title: "处理连续多个提交逐个冲突的 rebase",
          scenario: "你的 feature 分支有 {commits} 个提交，其中两个先后修改了同一函数。rebase 到 main 时会连续冲突两次。要求每一次都正确解决，并保证中间提交的语义不丢。",
          why: "连续冲突时很容易误用 --skip 丢掉提交，或把上一轮的解决方案覆盖掉；必须理解 rebase 是逐个重放提交，才能在每一步做出正确取舍。",
          failure: "git log 中 feature 的提交数量变少（误用了 --skip）；或最终代码缺少某个提交引入的改动；或仓库停在 rebase 中间状态无法继续。",
          checks: [
            "rebase 完成后 feature 分支的提交数量与 rebase 前一致",
            "每个中间提交 git show 后仍包含它原本引入的改动",
            "git status 显示工作区干净，且不处于 rebase 进行中状态",
            "故意制造一次错误解决后，能用 git rebase --abort 或 reflog 回到 rebase 之前的状态"
          ]
        },
        {
          title: "从一次失败的 rebase 中恢复并改用更稳妥的流程",
          scenario: "虚构同事在共享分支上执行 rebase 后强推，导致你本地分支「提交不见了」、出现分叉历史。你需要找回丢失的提交，并把这次协作流程改成不会互相覆盖的做法。",
          why: "恢复依赖 reflog 与提交哈希，重构流程依赖对「rebase 会改写提交哈希」的理解；只背命令的人在这种事故里找不回代码。",
          failure: "git reflog 中找不到丢失提交；恢复后的分支缺少文件改动；或再次推送时又覆盖了对方的提交。",
          checks: [
            "用 git reflog 找到 rebase 前的提交哈希，并据此恢复出丢失的提交",
            "恢复后 git diff 与事故前的分支内容一致",
            "写出事故根因：哪一步改写了历史、哪一步覆盖了远端",
            "给出替代流程（如在共享分支上用 merge 或先沟通再 rebase），并在本地模拟验证不会丢提交"
          ]
        }
      ]
    },
    {
      id: "b2b-objection",
      domain: "业务 · B2B 销售",
      topic: "B2B 异议拆解",
      concepts: {
        concept: "异议 ≠ 拒绝，区分「借口型异议」与「真实顾虑」",
        copy: "倾听—确认—提问—回应—确认推进的异议处理步骤",
        debug: "识别异议背后的决策链角色、预算周期与风险偏好"
      },
      stages: [
        {
          title: "把客户一句「太贵了」拆成可验证的真实顾虑",
          scenario: "虚构客户「云杉制造」的采购经理在方案汇报后说：「你们比现在的供应商贵了 {pct}%，我们再考虑考虑。」你要在一次 10 分钟跟进电话里弄清楚这句话背后的真实顾虑，并约到下一步。",
          why: "直接降价或罗列卖点，会把「贵」当成唯一原因；必须用拆解式提问区分是预算不足、价值没被看见，还是在拿你当压价筹码，否则回应一定打偏。",
          failure: "客户继续说「再考虑考虑」并结束对话；你给出了折扣但客户没有承诺任何下一步；通话记录里没有任何一个关于「贵在哪里」的客户原话。",
          checks: [
            "通话脚本或角色扮演记录中，至少提出 2 个开放式拆解问题（如「和什么比贵」「贵会影响到什么」）",
            "记录下客户对「贵」的具体解释原话，并归类为预算 / 价值 / 比较 / 拖延中的一种",
            "回应内容针对归类后的顾虑，而不是直接降价",
            "对话结束时拿到一个明确的下一步（时间 + 参与人），而不是「保持联系」"
          ]
        },
        {
          title: "应对「我们已经有供应商了」这类挡箭牌异议",
          scenario: "虚构客户「北辰物流」的运营负责人说：「我们已经和现在的供应商合作三年了，挺稳定的。」同时你了解到他们上季度出现过两次交付延误。你要判断这是真实满意还是回避，并找到切入点。",
          why: "把挡箭牌当拒绝就会放弃；必须区分「现状满意」与「不愿改变的风险顾虑」，并用对方自己的业务事实（延误）来重新定义问题。",
          failure: "你反驳对方供应商不好，客户开始防御并结束对话；或你没有引用任何客户自身的业务事实，对话停留在泛泛介绍产品。",
          checks: [
            "先用确认式回应接纳对方现状，而不是立刻反驳（记录中可见）",
            "至少提出 1 个让客户自己评估现状成本的问题",
            "引用客户自身的业务事实（如两次交付延误）而非竞品缺点",
            "判断并写明该异议属于「真实满意」还是「回避改变」，并给出对应的下一步策略"
          ]
        },
        {
          title: "复盘一场失败的异议处理并重写关键回合",
          scenario: "给你一段虚构的失败通话记录：销售在客户提出「要走招标流程，周期很长」后连续三次强调产品功能，客户最终以「内部流程复杂」为由搁置。你要定位失败回合，重写这段对话。",
          why: "复盘要求识别异议背后的决策流程与多角色利益，而不是话术对错；只有拆出「谁在决策、流程卡在哪」，才能写出推进招标的回应。",
          failure: "重写稿仍然在介绍功能；或没有识别出决策链中的关键角色；或下一步仍然没有时间节点。",
          checks: [
            "标出原记录中第一个「回应与异议错位」的回合，并说明错位原因",
            "列出该客户招标流程中至少 2 个角色及其关注点",
            "重写稿中至少有 1 个问题用于摸清流程节点与时间表",
            "重写稿结尾给出带日期的下一步，并说明如何帮助客户推进内部流程"
          ]
        }
      ]
    },
    {
      id: "http-cache",
      domain: "工程 · Web 网络",
      topic: "HTTP 缓存头",
      concepts: {
        concept: "强缓存（Cache-Control max-age / Expires）与协商缓存（ETag / Last-Modified）的区别",
        copy: "Cache-Control 常见指令：no-cache、no-store、max-age、public、private",
        debug: "缓存失效、CDN 与浏览器多层缓存、静态资源指纹与版本更新"
      },
      stages: [
        {
          title: "让一个静态资源第二次请求命中缓存",
          scenario: "虚构站点「山岚文档」的首页每次刷新都重新下载 800KB 的 logo.png。你要在本地起一个静态服务器，配置响应头，让浏览器第二次请求直接使用本地缓存或返回 304。",
          why: "必须分清强缓存与协商缓存分别由哪些响应头控制、各自的状态码表现是什么，才能配置出可验证的缓存行为；靠感觉加头往往没有任何效果。",
          failure: "开发者工具 Network 面板中第二次请求仍返回 200 且完整下载；或响应头里根本没有 Cache-Control / ETag；或资源被缓存后改了内容却一直不更新。",
          checks: [
            "记录第一次请求的响应头与状态码",
            "第二次请求在 Network 中显示 from disk/memory cache 或状态码 304",
            "能说清当前命中的是强缓存还是协商缓存，并指出依据的响应头",
            "修改资源内容后，能通过调整缓存策略让浏览器拿到新版本"
          ]
        },
        {
          title: "区分 no-cache 与 no-store，并制造一次缓存错误",
          scenario: "虚构后台的「用户余额」接口被错误地加上了 max-age=3600，导致用户充值后一小时内看到旧余额。你要复现这个问题，并改成正确的缓存策略。",
          why: "no-cache 表示使用前必须验证，no-store 表示完全不存储；混淆两者或对个性化数据使用强缓存，就会出现「看到旧数据」这类线上事故。",
          failure: "充值后刷新页面余额不变；或你把接口改成 no-cache 却没有配置验证头，导致每次都完整返回却仍可能被中间层缓存。",
          checks: [
            "复现出修改数据后仍读到旧值的现象，并截取或记录对应的响应头",
            "写出 no-cache 与 no-store 的区别，并用两次实际请求的表现验证",
            "修复后修改数据，刷新页面立即显示新值",
            "说明该接口为什么不应被 public 缓存，以及 private 指令在这里的作用"
          ]
        },
        {
          title: "排查「发版后用户仍看到旧页面」的多层缓存问题",
          scenario: "虚构站点发版后，部分用户反馈页面样式错乱。排查发现 HTML 被缓存了旧版本，而新 CSS 已经更新；同时前面还有一层虚构 CDN 缓存。你要定位是哪一层返回了旧内容并修复发布策略。",
          why: "多层缓存下必须结合响应头（Age、Via、ETag）与文件指纹判断旧内容来自浏览器还是 CDN；不理解缓存层级就只能靠「让用户清缓存」。",
          failure: "你只清了浏览器缓存，换一台设备仍看到旧页面；或给所有资源都加了 no-store，导致加载变慢却仍有用户看到错乱样式。",
          checks: [
            "通过响应头证据判断旧 HTML 来自浏览器缓存还是 CDN 缓存",
            "给出修复策略：HTML 使用协商缓存，带指纹的静态资源使用长期强缓存",
            "模拟发版后，HTML 与新 CSS 版本一致，页面不再错乱",
            "对比修复前后静态资源的重复请求次数或传输体积，确认没有牺牲缓存收益"
          ]
        }
      ]
    }
  ];

  var GENERIC = {
    id: "generic",
    domain: "自定义知识点",
    concepts: {
      concept: "「{topic}」的核心机制与适用前提",
      copy: "「{topic}」的标准操作步骤与常见参数",
      debug: "「{topic}」在异常输入、边界条件与组合场景下的表现"
    },
    stages: [
      {
        title: "用「{topic}」交付一个最小可用结果",
        scenario: "虚构任务：你刚接手一个需要用到「{topic}」的小需求，手上只有一份最小样例。要求在限定时间内做出一个别人能直接检查的结果，而不是一份学习笔记。",
        why: "只看懂概念或照着教程抄一遍，并不需要真正判断「{topic}」在这个情境里该怎么用；这个任务要求你独立做出结果，绕不开对「{topic}」的实际运用。",
        failure: "结果无法运行、无法展示，或检查时发现「{topic}」根本没有被用上；只能口头说「我懂了」。",
        checks: [
          "不照抄现成答案，独立做出一个可运行或可展示的最小结果",
          "能指出结果中哪一步用到了「{topic}」，以及不用它时这一步会怎样",
          "留下可核对的证据（输出、前后对比或操作记录）",
          "换一组输入或条件后，结果依然正确"
        ]
      },
      {
        title: "在「{topic}」的边界条件下踩坑并修正",
        scenario: "虚构任务：上一关的结果要放到更苛刻的条件下使用（异常输入、极端规模或与其他规则组合）。你要主动构造至少 2 个会让朴素做法出错的边界情况，并修正。",
        why: "边界条件会暴露对「{topic}」适用前提的误解；只记住标准用法的人，在这里会得到错误结果却不知道为什么。",
        failure: "边界输入下结果出错、报错或悄悄给出错误答案；修正后正常情况反而被改坏。",
        checks: [
          "至少构造 2 个边界情况，并记录朴素做法在其中的实际错误表现",
          "每个边界情况都能指出违反了「{topic}」的哪条适用前提",
          "修正后所有边界情况结果正确",
          "修正后回归检查正常情况，结果与修正前一致"
        ]
      },
      {
        title: "排查一个因误用「{topic}」导致的故障并重构",
        scenario: "虚构任务：接手一份「看起来能用但结果不对」的半成品，其中至少有 2 处与「{topic}」相关的错误。禁止推倒重写，只能定位根因并修复。",
        why: "排错要求从错误现象反推根因，必须理解「{topic}」的机制才能判断哪里被误用；凭感觉改到「看起来对」往往掩盖问题。",
        failure: "修复后原故障仍能复现；或修好一处又引入新错误；或无法说清根因，只是碰巧改对。",
        checks: [
          "先复现故障，并记录故障现象",
          "写出至少 2 处根因，每处都有对应的证据",
          "修复后原故障无法再复现",
          "说明修复方案为什么优于原来的做法，并列出仍存在的风险"
        ]
      }
    ]
  };

  var LEVEL_PARAMS = {
    15: { rows: "50 万", sla: "2", value: "30s", commits: "3", pct: "18", slow: "6" },
    30: { rows: "200 万", sla: "1.5", value: "45s", commits: "4", pct: "22", slow: "9" },
    60: { rows: "800 万", sla: "1", value: "60s", commits: "5", pct: "27", slow: "14" }
  };

  function findExample(topic) {
    var t = norm(topic).toLowerCase();
    for (var i = 0; i < EXAMPLES.length; i++) {
      if (EXAMPLES[i].topic.toLowerCase() === t) return EXAMPLES[i];
    }
    return null;
  }

  function listExamples() {
    return EXAMPLES.map(function (e) {
      return { id: e.id, topic: e.topic, domain: e.domain };
    });
  }

  function validateInput(input) {
    input = input || {};
    var topic = norm(input.topic);
    var errors = [];
    if (charLen(topic) < MIN_TOPIC_CHARS) errors.push("请填写至少 " + MIN_TOPIC_CHARS + " 个字的知识点");
    if (charLen(topic) > MAX_TOPIC_CHARS) errors.push("知识点请控制在 " + MAX_TOPIC_CHARS + " 字以内");
    if (!findById(LEVELS, input.level)) errors.push("请选择当前水平");
    if (DURATIONS.indexOf(Number(input.duration)) === -1) errors.push("可用时长只能是 15 / 30 / 60 分钟");
    return { ok: errors.length === 0, errors: errors, topic: topic };
  }

  function allocateMinutes(duration, levelWeight) {
    var d = Number(duration);
    // Later stages get more time; debug-level learners shift time toward L3.
    var ratios = levelWeight === 2 ? [0.2, 0.3, 0.5] : levelWeight === 1 ? [0.25, 0.35, 0.4] : [0.3, 0.35, 0.35];
    var mins = ratios.map(function (r) { return Math.max(5, Math.round((d * r) / 5) * 5); });
    var sum = mins[0] + mins[1] + mins[2];
    while (sum > d) {
      var trimmed = false;
      for (var i = mins.length - 1; i >= 0 && sum > d; i--) {
        if (mins[i] > 5) { mins[i] -= 5; sum -= 5; trimmed = true; }
      }
      if (!trimmed) break;
    }
    while (sum < d) {
      mins[mins.length - 1] += 5;
      sum += 5;
    }
    return mins;
  }

  function generateQuests(input) {
    var v = validateInput(input);
    if (!v.ok) return { ok: false, errors: v.errors, quests: [] };
    var level = findById(LEVELS, input.level);
    var duration = Number(input.duration);
    var example = findExample(v.topic);
    var base = example || GENERIC;
    var params = LEVEL_PARAMS[duration];
    var ctx = { topic: v.topic };
    Object.keys(params).forEach(function (k) { ctx[k] = params[k]; });
    var mins = allocateMinutes(duration, level.weight);
    var quests = STAGES.map(function (stage, i) {
      var src = base.stages[i];
      var twists = TWISTS[level.weight][stage.weight === 0 ? 0 : 1].slice();
      var checks = src.checks.map(function (c) { return fill(c, ctx); });
      if (duration === 15) checks = checks.slice(0, 3);
      var focus = fill(base.concepts[level.id], ctx);
      return {
        id: stage.id,
        stage: stage.id,
        stageName: stage.name,
        title: fill(src.title, ctx),
        scenario: fill(src.scenario, ctx),
        why: fill(src.why, ctx),
        failure: fill(src.failure, ctx),
        checks: checks,
        twists: twists,
        focus: focus,
        minutes: mins[i],
        level: level.id,
        levelLabel: level.label
      };
    });
    return {
      ok: true,
      errors: [],
      topic: v.topic,
      exampleId: example ? example.id : "generic",
      domain: example ? example.domain : GENERIC.domain,
      level: level.id,
      levelLabel: level.label,
      duration: duration,
      quests: quests
    };
  }

  function validateQuestSet(result) {
    var problems = [];
    if (!result || !Array.isArray(result.quests) || result.quests.length !== 3) {
      return { ok: false, problems: ["必须恰好生成 3 张任务卡"] };
    }
    result.quests.forEach(function (q, i) {
      if (q.stage !== STAGE_IDS[i]) problems.push("第 " + (i + 1) + " 张卡阶段应为 " + STAGE_IDS[i]);
      ["title", "scenario", "why", "failure"].forEach(function (k) {
        if (!norm(q[k])) problems.push(q.stage + " 缺少 " + k);
      });
      if (!Array.isArray(q.checks) || q.checks.length < 3 || q.checks.length > 4) {
        problems.push(q.stage + " 验收项应为 3–4 条");
      } else if (q.checks.some(function (c) { return !norm(c); })) {
        problems.push(q.stage + " 存在空验收项");
      }
    });
    return { ok: problems.length === 0, problems: problems };
  }

  // ---------------------------------------------------------------------
  // Module B: stage evaluation, failure records, ledger
  // ---------------------------------------------------------------------
  function evaluateStage(quest, checked) {
    var total = quest && Array.isArray(quest.checks) ? quest.checks.length : 0;
    var arr = Array.isArray(checked) ? checked : [];
    var count = 0;
    for (var i = 0; i < total; i++) if (arr[i] === true) count++;
    var pass = total >= 3 && count === total;
    return { pass: pass, status: pass ? "PASS" : "IN_PROGRESS", checked: count, total: total };
  }

  function validateFailure(record) {
    record = record || {};
    var errors = [];
    if (charLen(record.consequence) < MIN_FAILURE_CHARS) errors.push("请写下实际看到的失败后果（至少 " + MIN_FAILURE_CHARS + " 个字）");
    if (charLen(record.cause) < MIN_FAILURE_CHARS) errors.push("请写下错因定位（至少 " + MIN_FAILURE_CHARS + " 个字）");
    return { ok: errors.length === 0, errors: errors };
  }

  function emptyLedger() {
    return { version: 1, entries: [], recovered: false };
  }

  // Ids of records removed by "clear ledger". Kept as tombstones so that another
  // tab still holding an older copy cannot write those records back.
  function cleanRemoved(list) {
    var out = [], seen = Object.create(null);
    if (!Array.isArray(list)) return out;
    list.forEach(function (id) {
      if (typeof id === "string" && id && !seen[id]) { seen[id] = true; out.push(id); }
    });
    return out;
  }

  function withRemoved(ledger, removed) {
    if (removed.length) ledger.removed = removed;
    return ledger;
  }

  function sanitizeFailure(f) {
    if (!f || typeof f !== "object" || typeof f.consequence !== "string" || typeof f.cause !== "string") return null;
    return { consequence: norm(f.consequence), cause: norm(f.cause), at: typeof f.at === "string" ? f.at : "" };
  }

  function isValidEntry(e) {
    return !!e && typeof e === "object" && typeof e.id === "string" && typeof e.topic === "string" &&
      norm(e.topic).length > 0 && STAGE_IDS.indexOf(e.stage) !== -1 &&
      (e.status === "passed" || e.status === "failed") &&
      Array.isArray(e.failures) && typeof e.at === "string";
  }

  function parseLedger(raw) {
    if (raw == null || raw === "") return emptyLedger();
    var data;
    try {
      data = JSON.parse(raw);
    } catch (err) {
      var bad = emptyLedger();
      bad.recovered = true;
      return bad;
    }
    if (!data || typeof data !== "object" || Array.isArray(data) || !Array.isArray(data.entries)) {
      var bad2 = emptyLedger();
      bad2.recovered = true;
      return bad2;
    }
    var droppedFailures = false;
    var good = data.entries.filter(isValidEntry).map(function (e) {
      var cleanedFailures = [];
      e.failures.forEach(function (f) {
        var sf = sanitizeFailure(f);
        if (sf) cleanedFailures.push(sf); else droppedFailures = true;
      });
      var stageName = typeof e.stageName === "string" && norm(e.stageName)
        ? norm(e.stageName)
        : ((findById(STAGES, e.stage) || {}).name || "");
      return {
        id: e.id,
        topic: norm(e.topic),
        stage: e.stage,
        stageName: stageName,
        title: typeof e.title === "string" ? e.title : "",
        level: typeof e.level === "string" ? e.level : "",
        levelLabel: typeof e.levelLabel === "string" ? e.levelLabel : "",
        status: e.status,
        checks: Array.isArray(e.checks) ? e.checks.filter(function (c) { return typeof c === "string"; }) : [],
        failures: cleanedFailures,
        at: e.at
      };
    });
    var removed = cleanRemoved(data.removed);
    var gone = Object.create(null);
    removed.forEach(function (id) { gone[id] = true; });
    var kept = removed.length ? good.filter(function (e) { return !isRemoved(e, gone); }) : good;
    return withRemoved({ version: 1, entries: kept, recovered: good.length !== data.entries.length || droppedFailures }, removed);
  }

  function serializeLedger(ledger) {
    var out = { version: 1, entries: (ledger && ledger.entries) || [] };
    var removed = cleanRemoved(ledger && ledger.removed);
    if (removed.length) out.removed = removed;
    return JSON.stringify(out);
  }

  // Compare records as they are stored, so a newly recorded entry and its
  // reloaded copy are recognized as the same record.
  function entryContent(e) {
    var failures = Array.isArray(e.failures)
      ? e.failures.map(sanitizeFailure).filter(function (f) { return !!f; })
      : e.failures;
    return JSON.stringify([
      typeof e.topic === "string" ? norm(e.topic) : e.topic,
      e.stage,
      typeof e.stageName === "string" && norm(e.stageName)
        ? norm(e.stageName) : ((findById(STAGES, e.stage) || {}).name || ""),
      typeof e.title === "string" ? e.title : "",
      typeof e.level === "string" ? e.level : "",
      typeof e.levelLabel === "string" ? e.levelLabel : "",
      e.status,
      Array.isArray(e.checks) ? e.checks.filter(function (c) { return typeof c === "string"; }) : [],
      failures,
      e.at
    ]);
  }

  function duplicateIdBase(id, content) {
    var h1 = 2166136261, h2 = 5381;
    for (var i = 0; i < content.length; i++) {
      var c = content.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
      h2 = (Math.imul(h2, 33) ^ c) >>> 0;
    }
    return id + "~dup~" + h1.toString(36) + "-" + h2.toString(36);
  }

  function duplicateId(base, n) {
    return n === 0 ? base : base + "~" + n;
  }

  // Recover the original ids encoded in a derived id, verifying that the
  // derived id belongs to this record's content.
  function duplicateAncestors(e) {
    var ancestors = [];
    if (e.id.indexOf("~dup~") === -1) return ancestors;
    var id = e.id;
    var content;
    while (id.indexOf("~dup~") !== -1) {
      var match = /~dup~[0-9a-z]+-[0-9a-z]+(?:~[1-9][0-9]*)?$/.exec(id);
      if (!match) break;
      var parent = id.slice(0, match.index);
      if (content === undefined) content = entryContent(e);
      var base = duplicateIdBase(parent, content);
      var suffix = id.slice(base.length);
      if (id.indexOf(base) !== 0) break;
      if (suffix !== "" && !/^~[1-9][0-9]*$/.test(suffix)) break;
      ancestors.push(parent);
      id = parent;
    }
    return ancestors;
  }

  function isRemoved(e, gone) {
    if (gone[e.id]) return true;
    return duplicateAncestors(e).some(function (id) { return !!gone[id]; });
  }

  // Union of two copies of the ledger by record id (this tab's copy and what is
  // currently stored), ordered by record time. Tombstoned ids stay removed.
  // Different records that share an id are all kept under distinct ids.
  function mergeLedgers(mine, stored) {
    var removed = cleanRemoved(((mine && mine.removed) || []).concat((stored && stored.removed) || []));
    var gone = Object.create(null);
    removed.forEach(function (id) { gone[id] = true; });
    var input = [];
    var byId = Object.create(null);
    [mine, stored].forEach(function (src) {
      var entries = src && Array.isArray(src.entries) ? src.entries : [];
      entries.forEach(function (e) {
        if (!e || typeof e.id !== "string" || isRemoved(e, gone)) return;
        input.push(e);
        if (!byId[e.id]) byId[e.id] = [];
        byId[e.id].push(e);
      });
    });

    var seen = Object.create(null);
    var list = [];
    function sameContent(a, b) {
      return a === b || entryContent(a) === entryContent(b);
    }

    var hasRepairedIds = Object.keys(byId).some(function (id) {
      return id.indexOf("~dup~") !== -1;
    });

    input.forEach(function (e) {
      var id = e.id;

      // A stale tab may still hold a record under its original shared id.
      // Map it to the distinct id already assigned by an earlier merge.
      if (hasRepairedIds) {
        var baseForAlias = duplicateIdBase(e.id, entryContent(e));
        for (var a = 0; ; a++) {
          var alias = duplicateId(baseForAlias, a);
          if (!byId[alias]) break;
          if (byId[alias].some(function (other) { return sameContent(other, e); })) {
            id = alias;
            break;
          }
        }
      }

      if (!seen[id]) {
        seen[id] = id === e.id ? e : copyEntryWithId(e, id);
        list.push(seen[id]);
        return;
      }
      if (sameContent(seen[id], e)) return;

      var base = duplicateIdBase(e.id, entryContent(e));
      for (var n = 0; ; n++) {
        var candidate = duplicateId(base, n);
        // This record was cleared under its derived id; do not give it a new id.
        if (gone[candidate]) return;
        if (seen[candidate]) {
          if (sameContent(seen[candidate], e)) return;
          continue;
        }
        // Do not take an id that another stored record already uses.
        if (byId[candidate]) continue;
        seen[candidate] = copyEntryWithId(e, candidate);
        list.push(seen[candidate]);
        return;
      }
    });
    var decorated = list.map(function (e, i) { return { e: e, i: i, t: Date.parse(e.at) }; });
    decorated.sort(function (a, b) {
      if (isNaN(a.t) || isNaN(b.t) || a.t === b.t) return a.i - b.i;
      return a.t - b.t;
    });
    return withRemoved({
      version: 1,
      entries: decorated.map(function (d) { return d.e; }),
      recovered: !!((mine && mine.recovered) || (stored && stored.recovered))
    }, removed);
  }

  function copyEntryWithId(e, id) {
    var out = {};
    Object.keys(e).forEach(function (k) { out[k] = e[k]; });
    out.id = id;
    return out;
  }

  // Clear every record known to this tab or currently stored, remembering their ids.
  function clearLedger(mine, stored) {
    var merged = mergeLedgers(mine, stored);
    var ids = (merged.removed || []).concat(merged.entries.map(function (e) { return e.id; }));
    // Keep every id from both copies, including ids that merging replaced.
    var sources = mine === stored ? [mine] : [mine, stored];
    sources.forEach(function (src) {
      var entries = src && Array.isArray(src.entries) ? src.entries : [];
      entries.forEach(function (e) {
        if (!e || typeof e.id !== "string") return;
        ids.push(e.id);
        duplicateAncestors(e).forEach(function (id) { ids.push(id); });
      });
    });
    var removed = cleanRemoved(ids);
    return withRemoved({ version: 1, entries: [], recovered: false }, removed);
  }

  function loadLedger(storage) {
    try {
      return parseLedger(storage.getItem(STORAGE_KEY));
    } catch (err) {
      var bad = emptyLedger();
      bad.recovered = true;
      return bad;
    }
  }

  // Only data that is unreadable as a whole needs a backup. A readable object
  // with some invalid entries is cleaned item by item by parseLedger.
  function isUnreadableLedger(raw) {
    if (raw == null || raw === "") return false;
    var data;
    try {
      data = JSON.parse(raw);
    } catch (err) {
      return true;
    }
    return !data || typeof data !== "object" || Array.isArray(data) || !Array.isArray(data.entries);
  }

  function readUnreadableBackups(storage) {
    var backups = [];
    if (typeof storage.key === "function") {
      var count = storage.length;
      for (var i = 0; i < count; i++) {
        var k = storage.key(i);
        if (typeof k === "string" && k.indexOf(UNREADABLE_BACKUP_PREFIX) === 0) {
          var value = storage.getItem(k);
          if (value != null) backups.push({ key: k, value: value });
        }
      }
    } else {
      // Simple storage adapters and the in-memory fallback only implement getItem and setItem.
      for (var n = 1; ; n++) {
        var key = UNREADABLE_BACKUP_PREFIX + n;
        var v = storage.getItem(key);
        if (v == null) break;
        backups.push({ key: key, value: v });
      }
    }
    return backups.sort(function (a, b) {
      var x = Number(a.key.slice(UNREADABLE_BACKUP_PREFIX.length));
      var y = Number(b.key.slice(UNREADABLE_BACKUP_PREFIX.length));
      return x - y;
    });
  }

  // Returns null when the stored backups cannot be read.
  function listUnreadableBackups(storage) {
    try {
      return readUnreadableBackups(storage);
    } catch (err) {
      return null;
    }
  }

  function saveLedgerWithStatus(storage, ledger) {
    var raw;
    try {
      raw = storage.getItem(STORAGE_KEY);
    } catch (err) {
      return { ok: false, error: "read" };
    }
    try {
      var serialized = serializeLedger(ledger);
      if (isUnreadableLedger(raw)) {
        try {
          var backupKey = null;
          var backups = readUnreadableBackups(storage);
          // Reuse an identical backup, for example when the previous overwrite failed.
          for (var i = 0; i < backups.length; i++) {
            if (backups[i].value === raw) { backupKey = backups[i].key; break; }
          }
          if (backupKey === null) {
            var n = 1;
            while (storage.getItem(UNREADABLE_BACKUP_PREFIX + n) != null) n++;
            backupKey = UNREADABLE_BACKUP_PREFIX + n;
            storage.setItem(backupKey, raw);
          }
          if (storage.getItem(backupKey) !== raw) return { ok: false, error: "backup" };
        } catch (err) {
          return { ok: false, error: "backup" };
        }
        // Do not overwrite content that changed after it was backed up.
        try {
          if (storage.getItem(STORAGE_KEY) !== raw) return { ok: false, error: "read" };
        } catch (err) {
          return { ok: false, error: "read" };
        }
      }
      storage.setItem(STORAGE_KEY, serialized);
      return { ok: true, error: "" };
    } catch (err) {
      return { ok: false, error: "write" };
    }
  }

  function saveLedger(storage, ledger) {
    return saveLedgerWithStatus(storage, ledger).ok;
  }

  function makeId(now, rand) {
    return "q_" + Number(now).toString(36) + "_" + Math.floor((rand == null ? Math.random() : rand) * 1e6).toString(36);
  }

  // Newly generated ids must not reuse an existing or cleared record's id.
  function newRecordId(base, at) {
    var initial = makeId(Date.parse(at) || Date.now());
    var used = Object.create(null);
    cleanRemoved(base.removed).forEach(function (id) { used[id] = true; });
    base.entries.forEach(function (e) {
      if (e && typeof e.id === "string") used[e.id] = true;
    });
    var id = initial;
    for (var n = 1; used[id]; n++) id = initial + "~" + n;
    return id;
  }

  // Record a stage result. Passing requires every check ticked; failing requires
  // the observed consequence and the located cause.
  function recordStage(ledger, payload) {
    payload = payload || {};
    var quest = payload.quest;
    var base = ledger && Array.isArray(ledger.entries) ? ledger : emptyLedger();
    if (!quest || STAGE_IDS.indexOf(quest.stage) === -1) {
      return { ok: false, errors: ["无效的关卡"], ledger: base };
    }
    var topic = norm(payload.topic);
    if (!topic) {
      return { ok: false, errors: ["请填写知识点"], ledger: base };
    }
    var at = payload.at || new Date().toISOString();
    var failures = [];
    if (Array.isArray(payload.failures)) {
      payload.failures.forEach(function (f) {
        var sf = sanitizeFailure(f);
        if (sf) failures.push(sf);
      });
    }
    function copyFailure(f) {
      return { consequence: f.consequence, cause: f.cause, at: typeof f.at === "string" ? f.at : "" };
    }

    // Failures recorded for this topic and stage since it was last passed.
    // The page keeps those notes only for the current run, so regenerating the
    // cards or reloading drops them from the pass payload.
    function failuresSinceLastPass(entries, topicName, stage) {
      var lastPass = -1;
      var i;
      for (i = 0; i < entries.length; i++) {
        var prev = entries[i];
        if (prev && prev.topic === topicName && prev.stage === stage && prev.status === "passed") lastPass = i;
      }
      var out = [];
      for (i = lastPass + 1; i < entries.length; i++) {
        var row = entries[i];
        if (!row || row.topic !== topicName || row.stage !== stage || row.status !== "failed") continue;
        var list = Array.isArray(row.failures) ? row.failures : [];
        list.forEach(function (f) {
          if (f && typeof f.consequence === "string" && typeof f.cause === "string") out.push(copyFailure(f));
        });
      }
      return out;
    }

    function failureNoteKey(f) {
      return (f.at || "") + "\0" + (f.consequence || "") + "\0" + (f.cause || "");
    }

    var status;
    if (payload.outcome === "pass") {
      var ev = evaluateStage(quest, payload.checked);
      if (!ev.pass) {
        return { ok: false, errors: ["还有 " + (ev.total - ev.checked) + " 条验收项未勾选，不能判定 PASS"], ledger: base };
      }
      status = "passed";
      var prior = failuresSinceLastPass(base.entries, topic, quest.stage);
      if (prior.length) {
        var seenNotes = Object.create(null);
        var mergedNotes = [];
        prior.concat(failures).forEach(function (f) {
          var k = failureNoteKey(f);
          if (seenNotes[k]) return;
          seenNotes[k] = true;
          mergedNotes.push(f);
        });
        failures = mergedNotes;
      }
    } else if (payload.outcome === "fail") {
      var vf = validateFailure(payload.failure);
      if (!vf.ok) return { ok: false, errors: vf.errors, ledger: base };
      failures.push({ consequence: norm(payload.failure.consequence), cause: norm(payload.failure.cause), at: at });
      status = "failed";
    } else {
      return { ok: false, errors: ["未知的结算类型"], ledger: base };
    }
    var entry = {
      id: payload.id || newRecordId(base, at),
      topic: topic,
      stage: quest.stage,
      stageName: quest.stageName || "",
      title: quest.title || "",
      level: quest.level || "",
      levelLabel: quest.levelLabel || "",
      status: status,
      checks: (quest.checks || []).slice(),
      failures: failures,
      at: at
    };
    return { ok: true, errors: [], entry: entry, ledger: withRemoved({ version: 1, entries: base.entries.concat([entry]), recovered: !!base.recovered }, cleanRemoved(base.removed)) };
  }

  // ---------------------------------------------------------------------
  // Module C: aggregation + SVG chart + Markdown export
  // ---------------------------------------------------------------------
  function failureKey(topic, stage, f) {
    return topic + "\0" + stage + "\0" + (f.at || "") + "\0" + (f.consequence || "") + "\0" + (f.cause || "");
  }

  function aggregate(ledger) {
    var entries = (ledger && ledger.entries) || [];
    var byStage = {};
    STAGE_IDS.forEach(function (s) { byStage[s] = { passed: 0, failed: 0 }; });
    // Null prototype: a topic literally named "__proto__" or "constructor" must not hit Object.prototype.
    var topics = Object.create(null);
    var topicOrder = [];
    var failedCounts = Object.create(null);
    var passed = 0, failed = 0, failures = 0, overcome = 0;
    function ensureTopic(name) {
      if (!topics[name]) {
        topics[name] = { topic: name, passed: 0, failed: 0, failures: 0, stagesPassed: {} };
        topicOrder.push(name);
      }
      return topics[name];
    }
    entries.forEach(function (e) {
      var t = ensureTopic(e.topic);
      if (e.status === "passed") {
        passed++;
        byStage[e.stage].passed++;
        t.passed++;
        t.stagesPassed[e.stage] = true;
        if (e.failures.length > 0) overcome++;
      } else {
        failed++;
        byStage[e.stage].failed++;
        t.failed++;
        e.failures.forEach(function (f) {
          var k = failureKey(e.topic, e.stage, f);
          failedCounts[k] = (failedCounts[k] || 0) + 1;
          failures++;
          t.failures++;
        });
      }
    });
    entries.forEach(function (e) {
      if (e.status !== "passed" || !e.failures.length) return;
      var t = topics[e.topic];
      e.failures.forEach(function (f) {
        var k = failureKey(e.topic, e.stage, f);
        if (failedCounts[k] > 0) {
          failedCounts[k]--;
        } else {
          failures++;
          t.failures++;
        }
      });
    });
    var topicList = topicOrder.map(function (k) {
      var t = topics[k];
      return { topic: t.topic, passed: t.passed, failed: t.failed, failures: t.failures, cleared: STAGE_IDS.every(function (s) { return !!t.stagesPassed[s]; }) };
    });
    var attempts = passed + failed;
    return {
      attempts: attempts,
      passed: passed,
      failed: failed,
      failures: failures,
      overcome: overcome,
      passRate: attempts ? Math.round((passed / attempts) * 100) : 0,
      byStage: byStage,
      topics: topicList,
      clearedTopics: topicList.filter(function (t) { return t.cleared; }).length
    };
  }

  function renderProgressSvg(ledger) {
    var agg = aggregate(ledger);
    var W = 560, H = 250, left = 70, right = 24, top = 36, bottom = 56;
    var plotW = W - left - right, plotH = H - top - bottom;
    var maxVal = 1;
    STAGE_IDS.forEach(function (s) { maxVal = Math.max(maxVal, agg.byStage[s].passed, agg.byStage[s].failed); });
    var step = Math.max(1, Math.ceil(maxVal / 4));
    var yMax = step * 4;
    var groupW = plotW / 3;
    var barW = Math.min(44, groupW / 3.2);
    var out = [];
    out.push('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="各关卡通过与失败次数柱状图" class="progress-svg">');
    out.push('<rect x="0" y="0" width="' + W + '" height="' + H + '" fill="#f5f3ef"/>');
    for (var g = 0; g <= 4; g++) {
      var val = step * g;
      var y = top + plotH - (val / yMax) * plotH;
      out.push('<line x1="' + left + '" y1="' + y.toFixed(1) + '" x2="' + (W - right) + '" y2="' + y.toFixed(1) + '" stroke="#ddd6c9" stroke-width="1"/>');
      out.push('<text x="' + (left - 10) + '" y="' + (y + 4).toFixed(1) + '" text-anchor="end" font-size="12" fill="#6b655b">' + val + '</text>');
    }
    STAGES.forEach(function (st, i) {
      var cx = left + groupW * i + groupW / 2;
      var p = agg.byStage[st.id].passed, f = agg.byStage[st.id].failed;
      var hp = (p / yMax) * plotH, hf = (f / yMax) * plotH;
      var x1 = cx - barW - 4, x2 = cx + 4;
      out.push('<rect class="bar-pass" data-stage="' + st.id + '" x="' + x1.toFixed(1) + '" y="' + (top + plotH - hp).toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + hp.toFixed(1) + '" fill="#2f5d45" rx="3"/>');
      out.push('<rect class="bar-fail" data-stage="' + st.id + '" x="' + x2.toFixed(1) + '" y="' + (top + plotH - hf).toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + hf.toFixed(1) + '" fill="#b8895a" rx="3"/>');
      if (p) out.push('<text x="' + (x1 + barW / 2).toFixed(1) + '" y="' + (top + plotH - hp - 6).toFixed(1) + '" text-anchor="middle" font-size="12" fill="#2f5d45">' + p + '</text>');
      if (f) out.push('<text x="' + (x2 + barW / 2).toFixed(1) + '" y="' + (top + plotH - hf - 6).toFixed(1) + '" text-anchor="middle" font-size="12" fill="#8a6238">' + f + '</text>');
      out.push('<text x="' + cx.toFixed(1) + '" y="' + (top + plotH + 22) + '" text-anchor="middle" font-size="13" fill="#2b2a27">' + st.id + ' ' + esc(st.name) + '</text>');
    });
    out.push('<rect x="' + left + '" y="12" width="12" height="12" fill="#2f5d45" rx="2"/><text x="' + (left + 18) + '" y="23" font-size="12" fill="#2b2a27">通过</text>');
    out.push('<rect x="' + (left + 70) + '" y="12" width="12" height="12" fill="#b8895a" rx="2"/><text x="' + (left + 88) + '" y="23" font-size="12" fill="#2b2a27">失败记录</text>');
    out.push('</svg>');
    return out.join("");
  }

  // Ledger table shows local time; the export must agree. Timestamps carrying a
  // zone (Z or +HH:MM) are converted to local time; values without a zone are
  // already local wall time (or plain dates / free text) and are kept as written.
  function formatLedgerTime(at) {
    var s = String(at == null ? "" : at);
    if (/(?:Z|[+-]\d{2}:?\d{2})\s*$/i.test(s)) {
      var d = new Date(s.trim());
      if (!isNaN(d.getTime())) {
        var p = function (n) { return String(n).padStart(2, "0"); };
        return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
      }
    }
    return s.slice(0, 16).replace("T", " ");
  }

  function mdSafe(s) {
    return norm(s).replace(/\|/g, "\\|").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function exportMarkdown(ledger, current, now) {
    var agg = aggregate(ledger);
    var entries = (ledger && ledger.entries) || [];
    var date = (now ? new Date(now) : new Date());
    if (isNaN(date.getTime())) date = new Date();
    var day = date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
    var lines = [];
    lines.push("# 用以促学 · 闯关战果（" + day + "）");
    lines.push("");
    lines.push("- 闯关结算次数：" + agg.attempts);
    lines.push("- 通过：" + agg.passed + " ｜ 失败记录：" + agg.failed + " ｜ 通过率：" + agg.passRate + "%");
    lines.push("- 沉淀的失败后果与错因：" + agg.failures + " 条 ｜ 先失败后攻克：" + agg.overcome + " 关");
    lines.push("- 三关全部通过的知识点：" + agg.clearedTopics + " 个");
    lines.push("");
    if (current && current.ok && Array.isArray(current.quests)) {
      lines.push("## 当前任务组：" + mdSafe(current.topic) + "（" + mdSafe(current.levelLabel) + " · " + current.duration + " 分钟）");
      lines.push("");
      current.quests.forEach(function (q) {
        lines.push("### " + q.stage + " " + mdSafe(q.stageName) + " · " + mdSafe(q.title));
        lines.push("- 情境：" + mdSafe(q.scenario));
        lines.push("- 为什么不用这个知识就过不了关：" + mdSafe(q.why));
        lines.push("- 做错会看到的真实失败后果：" + mdSafe(q.failure));
        q.checks.forEach(function (c) { lines.push("- [ ] " + mdSafe(c)); });
        lines.push("");
      });
    }
    lines.push("## 已攻克能力账本");
    lines.push("");
    if (!entries.length) {
      lines.push("（暂无记录）");
    } else {
      lines.push("| 时间 | 知识点 | 关卡 | 结果 | 失败沉淀 |");
      lines.push("|---|---|---|---|---|");
      entries.forEach(function (e) {
        var fl = e.failures.map(function (f) { return "后果：" + mdSafe(f.consequence) + "；错因：" + mdSafe(f.cause); }).join("<br>") || "—";
        lines.push("| " + mdSafe(formatLedgerTime(e.at)) + " | " + mdSafe(e.topic) + " | " + e.stage + " " + mdSafe(e.stageName) + " | " + (e.status === "passed" ? "PASS" : "FAILED") + " | " + fl + " |");
      });
    }
    lines.push("");
    lines.push("> 配对方法：先用 learn-not-hoard 管住「只囤资料不动手」，再用 learn-by-using-quests 设计必须用到知识才能过关的实践情境。");
    lines.push("");
    return lines.join("\n");
  }

  var api = {
    VERSION: VERSION,
    STORAGE_KEY: STORAGE_KEY,
    UNREADABLE_BACKUP_PREFIX: UNREADABLE_BACKUP_PREFIX,
    STAGES: STAGES,
    LEVELS: LEVELS,
    DURATIONS: DURATIONS,
    EXAMPLES: EXAMPLES,
    esc: esc,
    listExamples: listExamples,
    findExample: findExample,
    validateInput: validateInput,
    generateQuests: generateQuests,
    validateQuestSet: validateQuestSet,
    evaluateStage: evaluateStage,
    validateFailure: validateFailure,
    emptyLedger: emptyLedger,
    parseLedger: parseLedger,
    serializeLedger: serializeLedger,
    loadLedger: loadLedger,
    saveLedger: saveLedger,
    saveLedgerWithStatus: saveLedgerWithStatus,
    listUnreadableBackups: listUnreadableBackups,
    recordStage: recordStage,
    mergeLedgers: mergeLedgers,
    clearLedger: clearLedger,
    aggregate: aggregate,
    renderProgressSvg: renderProgressSvg,
    exportMarkdown: exportMarkdown
  };
  root.LearnByUsingQuests = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
