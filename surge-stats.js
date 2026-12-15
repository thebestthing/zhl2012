// surge-stats.js v2 — Surge 当前配置统计面板
// 用 $httpAPI 读取本机 Surge：策略组/节点、规则、模块、脚本、MITM、流量
// API 依据 Surge 官方 HTTP API 文档（manual.nssurge.com/tools/http-api.html）
// 拿不到的项如实标注「不可读」，不编造。
(function () {
  var endpoints = [
    ["policies", "/v1/policies", { include_external: "true" }],
    ["groups", "/v1/policy_groups", null],
    ["rules", "/v1/rules", null],
    ["modules", "/v1/modules", null],
    ["scripting", "/v1/scripting", null],
    ["traffic", "/v1/traffic", null],
    ["mitm", "/v1/features/mitm", null],
    ["scriptingFeat", "/v1/features/scripting", null],
    ["rewrite", "/v1/features/rewrite", null],
    ["outbound", "/v1/outbound", null],
    ["extres", "/v1/external_resources", null]
  ];
  var results = {}, pending = endpoints.length, finished = false;

  function done() {
    if (finished) return; finished = true;
    var lines = [];
    try { lines = build(results); } catch (e) { lines = ["统计出错：" + e.message]; }
    $done({ title: "Surge 配置统计 v2", content: lines.join("\n"), icon: "chart.bar.fill", "icon-color": "#5E5CE6" });
  }
  setTimeout(done, 12000); // 兜底，防某个接口挂死面板空白

  endpoints.forEach(function (ep) {
    try {
      $httpAPI("GET", ep[1], ep[2] || {}, function (r) {
        results[ep[0]] = r; if (--pending === 0) done();
      });
    } catch (e) { results[ep[0]] = null; if (--pending === 0) done(); }
  });

  function isObj(o) { return o && typeof o === "object" && !Array.isArray(o); }
  function arr(o) { return Array.isArray(o) ? o : null; }
  function fmtBytes(n) {
    if (typeof n !== "number" || !isFinite(n)) return "?";
    var u = ["B", "KB", "MB", "GB", "TB"], i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return n.toFixed(i ? 1 : 0) + u[i];
  }
  // {键:计数} -> 按计数降序的 [[键,计数],...]
  function sorted(map) {
    return Object.keys(map).map(function (k) { return [k, map[k]]; })
      .sort(function (a, b) { return b[1] - a[1] || (a[0] < b[0] ? -1 : 1); });
  }
  // 紧凑分布行：TOP n 项，超出截断并标总数。unit 如「类」「组」
  function topJoin(map, n, unit) {
    var e = sorted(map);
    var s = e.slice(0, n).map(function (x) { return x[0] + " " + x[1]; }).join(" · ");
    if (e.length > n) s += " …共" + e.length + (unit || "类");
    return s;
  }
  // 占比条 ▓▓▓░░░（8 格）
  function bar(count, total) {
    var w = 8, filled = total > 0 ? Math.round(count / total * w) : 0;
    if (count > 0 && filled < 1) filled = 1;
    if (filled > w) filled = w;
    var s = "";
    for (var i = 0; i < w; i++) s += i < filled ? "▓" : "░";
    return s;
  }
  // 占比条多行：每行「　名称 ▓▓░░ 计数」；名称定宽对齐（按字符数补空格，中文近似）
  function barLines(map, total, n) {
    return sorted(map).slice(0, n).map(function (x) {
      return "　" + x[0] + " " + bar(x[1], total) + " " + x[1];
    });
  }

  // 规则行解析。真机形状示例：
  //   DOMAIN,example.com,REJECT,extended-matching #!FROM-MODULE:广告平台拦截器
  //   IP-CIDR,1.2.3.0/24,DIRECT,no-resolve #!FROM-MODULE:拦截 HTTPDNS
  //   URL-REGEX,^https://x\.com/(a,b),Proxy   （正则里可含逗号）
  //   FINAL,Proxy
  // 策略名在参数（no-resolve/extended-matching/pre-matching）之前、
  // 来源注释 #!FROM-MODULE: 之前；从尾部剥参数后最后一段即策略名，
  // 这样正则含逗号也不受影响。
  var RULE_OPTS = { "no-resolve": 1, "extended-matching": 1, "pre-matching": 1, "force-remote-dns": 1 };
  function parseRule(r) {
    if (isObj(r) && (r.policy || r.policyName)) {
      return {
        type: String(r.type || "?").trim().toUpperCase(),
        policy: String(r.policy || r.policyName).trim(),
        source: String(r.module || r.source || "配置文件").trim()
      };
    }
    var s = typeof r === "string" ? r : (r && (r.rule || r.text)) || "";
    s = String(s).trim();
    var source = "配置文件";
    var m = s.match(/\s*#!FROM-MODULE:\s*(.+?)\s*$/);
    if (m) { source = m[1]; s = s.slice(0, m.index).trim(); }
    else s = s.replace(/\s*#![^,]*$/, "").trim(); // 其他 #! 注释一并剥掉
    var seg = s.split(",").map(function (x) { return x.trim(); });
    var type = (seg[0] || "?").toUpperCase();
    while (seg.length > 1 && RULE_OPTS[seg[seg.length - 1].toLowerCase()]) seg.pop();
    var policy = null;
    if (type === "FINAL") { if (seg.length >= 2) policy = seg[1]; }
    else if (seg.length >= 3) policy = seg[seg.length - 1];
    if (policy && RULE_OPTS[policy.toLowerCase()]) policy = null;
    return { type: type, policy: policy || null, source: source };
  }

  function build(R) {
    var L = [];

    // ── 模式与开关 ──
    var mode = R.outbound && R.outbound.mode ? R.outbound.mode : "不可读";
    function feat(x) { return x && typeof x.enabled === "boolean" ? (x.enabled ? "开" : "关") : "?"; }
    L.push("🧭 " + mode + " 模式 · MITM " + feat(R.mitm) + " · 脚本 " + feat(R.scriptingFeat) + " · 重写 " + feat(R.rewrite));

    // ── 节点 / 策略组 ──
    var pol = R.policies, groupTotal = null;
    if (isObj(pol) && (arr(pol.proxies) || arr(pol["policy-groups"]))) {
      var proxies = pol.proxies || [], groups = pol["policy-groups"] || [];
      var ext = pol["external-policies"] || [];
      groupTotal = groups.length;
      var nodeDesc = [];
      if (ext.length) nodeDesc.push("外部订阅 " + ext.length);
      if (proxies.length) nodeDesc.push("本地 " + proxies.length);
      if (!nodeDesc.length) nodeDesc.push("0");
      L.push("📡 节点 " + (proxies.length + ext.length) + "（" + nodeDesc.join(" + ") + "）· 策略组 " + groups.length);
    } else L.push("📡 节点/策略组：不可读");

    // 各组选项数 TOP6（policy_groups 形状容错）
    var g = R.groups, gmap = null;
    if (isObj(g)) gmap = g.groups || g["policy-groups"] || g;
    if (isObj(gmap)) {
      var gcounts = {}, gsel = {};
      Object.keys(gmap).forEach(function (k) {
        var v = gmap[k];
        var opts = Array.isArray(v) ? v : (isObj(v) && (arr(v.options) || arr(v.policies)));
        if (opts) {
          gcounts[k] = opts.length;
          var sel = isObj(v) && (v.selected || v.policy || v.current);
          if (sel) gsel[k] = sel;
        }
      });
      var gnames = Object.keys(gcounts);
      if (gnames.length) {
        var top = sorted(gcounts).slice(0, 6).map(function (x) {
          return x[0] + " " + x[1] + (gsel[x[0]] ? "→" + gsel[x[0]] : "");
        }).join(" · ");
        var total = groupTotal || gnames.length;
        L.push("　" + top + (gnames.length > 6 ? " …共" + total + "组" : ""));
      }
    }

    // ── 规则 ──
    var rules = arr(R.rules) || (isObj(R.rules) && (arr(R.rules.rules) || arr(R.rules.list)));
    if (rules) {
      var byType = {}, byPolicy = {}, bySource = {};
      rules.forEach(function (r) {
        var p = parseRule(r);
        byType[p.type] = (byType[p.type] || 0) + 1;
        if (p.policy) byPolicy[p.policy] = (byPolicy[p.policy] || 0) + 1;
        bySource[p.source] = (bySource[p.source] || 0) + 1;
      });
      L.push("📏 规则 " + rules.length + " 条");
      L.push("　" + topJoin(byType, 4, "类"));
      if (Object.keys(byPolicy).length) {
        L.push("　指向：");
        barLines(byPolicy, rules.length, 4).forEach(function (x) { L.push(x); });
        var pcount = Object.keys(byPolicy).length;
        if (pcount > 4) L.push("　…共" + pcount + "个策略");
      }
      L.push("　来源：" + topJoin(bySource, 3, "个来源"));
    } else L.push("📏 规则：不可读");

    // ── 模块 ──
    var m = R.modules;
    if (isObj(m) && (arr(m.enabled) || arr(m.available))) {
      var en = m.enabled || [], av = m.available || [];
      L.push("🧩 模块 " + en.length + "/" + av.length + " 已启用");
      if (arr(m.modules)) {
        var sec = {};
        m.modules.filter(function (x) { return x && x.enabled && isObj(x.sections); })
          .forEach(function (x) { Object.keys(x.sections).forEach(function (k) { sec[k] = (sec[k] || 0) + x.sections[k]; }); });
        if (Object.keys(sec).length) L.push("　内容 " + topJoin(sec, 4, "类"));
      }
    } else L.push("🧩 模块：不可读");

    // ── 脚本 ──
    var sc = R.scripting, scount = null, stypes = {};
    var slist = arr(sc) || (isObj(sc) && (arr(sc.scripts) || arr(sc.list)));
    if (slist) {
      scount = slist.length;
      slist.forEach(function (s) { var t = (s && (s.type || s["script-type"])) || "?"; stypes[t] = (stypes[t] || 0) + 1; });
    } else if (isObj(sc)) scount = Object.keys(sc).length;
    if (scount === null) L.push("⚙️ 脚本：不可读");
    else {
      L.push("⚙️ 脚本 " + scount + " 个");
      if (Object.keys(stypes).length > 1) {
        barLines(stypes, scount, 3).forEach(function (x) { L.push(x); });
        var tcount = Object.keys(stypes).length;
        if (tcount > 3) L.push("　其余 " + topJoin(
          sorted(stypes).slice(3).reduce(function (o, x) { o[x[0]] = x[1]; return o; }, {}), 3, "类"));
      }
    }

    // ── 外部资源 ──
    var er = R.extres && arr(R.extres.defines);
    if (er) {
      var et = {}, notReady = 0;
      er.forEach(function (d) { et[d.type || "?"] = (et[d.type || "?"] || 0) + 1; if (d.ready === false) notReady++; });
      L.push("📦 外部资源 " + er.length + "：" + topJoin(et, 4, "类") + (notReady ? " · ⚠️未就绪 " + notReady : ""));
    }

    // ── 流量 ──
    var tr = R.traffic;
    if (isObj(tr)) {
      var conn = tr.connector || tr.policies || tr.policy;
      if (isObj(conn)) {
        var rows = Object.keys(conn).map(function (k) {
          var v = conn[k] || {};
          var inn = v.in || v.download || v.rx || 0, out = v.out || v.upload || v.tx || 0;
          return { k: k, total: inn + out, inn: inn, out: out };
        }).filter(function (r) { return r.total > 0; }).sort(function (a, b) { return b.total - a.total; });
        if (rows.length) {
          var ti = rows.reduce(function (s, r) { return s + r.inn; }, 0);
          var to = rows.reduce(function (s, r) { return s + r.out; }, 0);
          L.push("📊 流量 ↓" + fmtBytes(ti) + " ↑" + fmtBytes(to) + " · 最高 " + rows[0].k + " " + fmtBytes(rows[0].total));
        } else L.push("📊 流量：暂无数据");
      } else L.push("📊 流量：不可读");
    } else L.push("📊 流量：不可读");

    var d = new Date();
    L.push("🕐 " + ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2) + " 更新");
    return L;
  }
})();
