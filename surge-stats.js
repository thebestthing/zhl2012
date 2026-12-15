// surge-stats.js — Surge 当前配置统计面板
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
    $done({ title: "Surge 配置统计", content: lines.join("\n"), icon: "chart.bar.fill", "icon-color": "#5E5CE6" });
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
  function topCounts(map, n) {
    return Object.keys(map).sort(function (a, b) { return map[b] - map[a]; })
      .slice(0, n).map(function (k) { return k + " " + map[k]; }).join(" · ");
  }

  function build(R) {
    var L = [];

    // 出站模式 + 功能开关
    var mode = R.outbound && R.outbound.mode ? R.outbound.mode : "不可读";
    function feat(x) { return x && typeof x.enabled === "boolean" ? (x.enabled ? "开" : "关") : "?"; }
    L.push("模式 " + mode + " | MITM " + feat(R.mitm) + " | 脚本 " + feat(R.scriptingFeat) + " | 重写 " + feat(R.rewrite));

    // 节点 / 策略组
    var pol = R.policies;
    if (isObj(pol) && (arr(pol.proxies) || arr(pol["policy-groups"]))) {
      var proxies = pol.proxies || [], groups = pol["policy-groups"] || [];
      var ext = pol["external-policies"] || [];
      L.push("节点 " + proxies.length + (ext.length ? " + 外部订阅 " + ext.length : "") + " | 策略组 " + groups.length);
    } else L.push("节点/策略组：不可读");

    // 各组选项数（policy_groups 形状容错）
    var g = R.groups, gmap = null;
    if (isObj(g)) gmap = g.groups || g["policy-groups"] || g;
    if (isObj(gmap)) {
      var names = Object.keys(gmap).filter(function (k) {
        var v = gmap[k]; return Array.isArray(v) || (isObj(v) && (arr(v.options) || arr(v.policies)));
      });
      if (names.length) {
        var parts = names.slice(0, 8).map(function (k) {
          var v = gmap[k], opts = Array.isArray(v) ? v : (v.options || v.policies || []);
          var sel = isObj(v) && (v.selected || v.policy || v.current);
          return k + "(" + opts.length + (sel ? "→" + sel : "") + ")";
        });
        L.push("组：" + parts.join(" ") + (names.length > 8 ? " …共" + names.length + "组" : ""));
      }
    }

    // 规则
    var rules = arr(R.rules) || (isObj(R.rules) && (arr(R.rules.rules) || arr(R.rules.list)));
    if (rules) {
      var byType = {}, byPolicy = {};
      rules.forEach(function (r) {
        var s = typeof r === "string" ? r : (r && (r.rule || r.text || r.type)) || "";
        var seg = String(s).split(",");
        var t = (seg[0] || "?").trim().toUpperCase();
        byType[t] = (byType[t] || 0) + 1;
        var pi = seg.length - 1;
        if (pi > 0 && seg[pi].trim() === "no-resolve") pi--;
        if (pi >= 1) { var p = seg[pi].trim(); if (p) byPolicy[p] = (byPolicy[p] || 0) + 1; }
      });
      L.push("规则 " + rules.length + " 条：" + topCounts(byType, 5));
      if (Object.keys(byPolicy).length) L.push("规则指向：" + topCounts(byPolicy, 5));
    } else L.push("规则：不可读");

    // 模块
    var m = R.modules;
    if (isObj(m) && (arr(m.enabled) || arr(m.available))) {
      var en = m.enabled || [], av = m.available || [];
      L.push("模块 已启用 " + en.length + " / 可用 " + av.length);
      if (arr(m.modules)) {
        var sec = {};
        m.modules.filter(function (x) { return x && x.enabled && isObj(x.sections); })
          .forEach(function (x) { Object.keys(x.sections).forEach(function (k) { sec[k] = (sec[k] || 0) + x.sections[k]; }); });
        if (Object.keys(sec).length) L.push("启用模块内容：" + topCounts(sec, 6));
      }
    } else L.push("模块：不可读");

    // 脚本
    var sc = R.scripting, scount = null, stypes = {};
    var slist = arr(sc) || (isObj(sc) && (arr(sc.scripts) || arr(sc.list)));
    if (slist) {
      scount = slist.length;
      slist.forEach(function (s) { var t = (s && (s.type || s["script-type"])) || "?"; stypes[t] = (stypes[t] || 0) + 1; });
    } else if (isObj(sc)) scount = Object.keys(sc).length;
    L.push(scount === null ? "脚本：不可读" :
      "脚本 " + scount + " 个" + (Object.keys(stypes).length > 1 ? "：" + topCounts(stypes, 5) : ""));

    // 外部资源
    var er = R.extres && arr(R.extres.defines);
    if (er) {
      var et = {}, notReady = 0;
      er.forEach(function (d) { et[d.type || "?"] = (et[d.type || "?"] || 0) + 1; if (d.ready === false) notReady++; });
      L.push("外部资源 " + er.length + "：" + topCounts(et, 5) + (notReady ? " | 未就绪 " + notReady : ""));
    }

    // 流量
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
          L.push("流量 ↓" + fmtBytes(ti) + " ↑" + fmtBytes(to) + " | 最高 " + rows[0].k + " " + fmtBytes(rows[0].total));
        } else L.push("流量：暂无数据");
      } else L.push("流量：不可读");
    } else L.push("流量：不可读");

    var d = new Date();
    L.push("更新 " + ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2));
    return L;
  }
})();
