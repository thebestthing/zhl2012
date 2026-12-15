// surge-ad-dns.js v2 — 广告拦截统计 + HTTPDNS 拦截审计 + DNS 解析质量 + DNS 整合（六层现状/收敛清单/HTTPDNS 覆盖）面板
// 采集：cron 每 10 分钟 + 面板刷新时，经 $httpAPI 读 /v1/requests/recent，
// 按请求 id 去重后累计进 $persistentStore（按天归档，保留 DAYS 天）。
// 分类：策略为 REJECT* 的请求中，规则/来源含 HTTPDNS 的记 HTTPDNS 拦截，
// 其余记广告/拦截（规则含广告字样单独标「广告规则命中」）。
// DNS 质量：对参数 DNS 列表逐个走对应 DoH JSON 接口实测延迟，
// 解析标志域名（google 应非 CN、baidu 应 CN、不存在域名应 NXDOMAIN）查污染。
// 边界：最近请求窗口之外的拦截数不到（cron 采集缩小漏记）；
// REJECT 请求若 Surge 不记入最近请求，面板会显示 0 并标注口径。
(function () {
  var args = {};
  try {
    String(typeof $argument !== "undefined" ? $argument : "").split("&").forEach(function (kv) {
      var i = kv.indexOf("="); if (i > 0) args[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1));
    });
  } catch (e) {}
  var DAYS = Math.max(1, Math.min(30, parseInt(args.DAYS, 10) || 7));
  var TOP = Math.max(1, Math.min(10, parseInt(args.TOP, 10) || 5));
  var DNS_LIST = String(args.DNS || "223.5.5.5,119.29.29.29,1.1.1.1,8.8.8.8")
    .split(",").map(function (s) { return s.trim(); }).filter(Boolean).slice(0, 6);
  var PLAN = String(args.PLAN || "1") !== "0";
  var STORE_KEY = "surge-ad-dns-v1";
  var isCron = typeof $script !== "undefined" && $script && $script.type === "cron";

  function dayStr(d) {
    return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2);
  }
  function loadStore() {
    try {
      var raw = $persistentStore.read(STORE_KEY);
      var s = raw ? JSON.parse(raw) : null;
      if (s && s.days) return s;
    } catch (e) {}
    return { days: {}, seen: {}, lastCollect: 0 };
  }
  function saveStore(s) {
    // 修剪：只留 DAYS 天；seen 只留最近 4000 个 id
    var keys = Object.keys(s.days).sort();
    while (keys.length > DAYS) delete s.days[keys.shift()];
    var seenKeys = Object.keys(s.seen);
    if (seenKeys.length > 4000) seenKeys.slice(0, seenKeys.length - 4000).forEach(function (k) { delete s.seen[k]; });
    try { $persistentStore.write(JSON.stringify(s), STORE_KEY); } catch (e) {}
  }
  function emptyDay() { return { ad: 0, adRule: 0, httpdns: 0, reject: 0, total: 0, domains: {}, hdDomains: {} }; }

  function hostOf(q) {
    var u = String(q.URL || q.url || q.host || q.hostname || "");
    var m = u.match(/^[a-z][a-z0-9+.-]*:\/\/([^\/:?#]+)/i);
    var h = (m ? m[1] : u.split("/")[0]).toLowerCase();
    return h || "?";
  }
  var HTTPDNS_HOSTS = /(httpdns|dns\.weixin|dns\.qq|httpdns\.|dns\.aliyun|httpdns-api)/i;
  function classify(q) {
    var policy = String(q.policyName || q.policy || q.finalPolicy || "");
    var rule = String(q.rule || q.ruleName || q.matchedRule || "");
    var host = hostOf(q);
    var url = String(q.URL || q.url || "");
    var rejected = /^REJECT/i.test(policy) || /REJECT/i.test(rule.split(",").slice(-2).join(","));
    var isHttpdns = /httpdns/i.test(rule) || HTTPDNS_HOSTS.test(host) || /[?&]dn=/.test(url);
    var isAdRule = /广告|adblock|ads/i.test(rule);
    return { host: host, rejected: rejected, httpdns: isHttpdns, adRule: isAdRule };
  }
  function reqKey(q) {
    if (q.id !== undefined && q.id !== null) return "id:" + q.id;
    return "k:" + (q.startDate || q.date || q.timestamp || "") + "|" + (q.URL || q.url || q.host || "");
  }
  function reqDay(q) {
    var t = q.startDate || q.date || q.timestamp || q.time;
    if (typeof t === "number" && t > 0) return dayStr(new Date(t > 1e12 ? t : t * 1000));
    return dayStr(new Date());
  }

  function collect(store, reqList) {
    var added = 0;
    (reqList || []).forEach(function (q) {
      if (!q || typeof q !== "object") return;
      var key = reqKey(q);
      if (store.seen[key]) return;
      store.seen[key] = 1; added++;
      var day = reqDay(q);
      if (!store.days[day]) store.days[day] = emptyDay();
      var d = store.days[day], c = classify(q);
      d.total++;
      if (c.rejected) {
        d.reject++;
        if (c.httpdns) { d.httpdns++; d.hdDomains[c.host] = (d.hdDomains[c.host] || 0) + 1; }
        else {
          d.ad++; if (c.adRule) d.adRule++;
          d.domains[c.host] = (d.domains[c.host] || 0) + 1;
        }
      } else if (c.httpdns) {
        // HTTPDNS 请求未被 REJECT（走了其他策略）也记审计数
        d.hdDomains[c.host] = (d.hdDomains[c.host] || 0) + 1;
      }
    });
    store.lastCollect = Date.now();
    return added;
  }

  // ---------- DNS 质量 ----------
  var DOH = {
    "223.5.5.5": "https://dns.alidns.com/resolve",
    "223.6.6.6": "https://dns.alidns.com/resolve",
    "119.29.29.29": "https://doh.pub/dns-query",
    "1.1.1.1": "https://cloudflare-dns.com/dns-query",
    "1.0.0.1": "https://cloudflare-dns.com/dns-query",
    "8.8.8.8": "https://dns.google/resolve",
    "8.8.4.4": "https://dns.google/resolve",
    "9.9.9.9": "https://dns.quad9.net:5053/dns-query"
  };
  function dohQuery(server, name) {
    return new Promise(function (resolve) {
      var base = DOH[server];
      if (!base) { resolve({ server: server, ok: false, err: "无 DoH 接口" }); return; }
      var t0 = Date.now(), done = false;
      var timer = setTimeout(function () { if (!done) { done = true; resolve({ server: server, ok: false, err: "超时" }); } }, 6000);
      try {
        $httpClient.get({
          url: base + "?name=" + encodeURIComponent(name) + "&type=A",
          headers: { accept: "application/dns-json" }, policy: "DIRECT", timeout: 6
        }, function (err, resp, data) {
          if (done) return; done = true; clearTimeout(timer);
          var ms = Date.now() - t0;
          if (err) { resolve({ server: server, ok: false, err: String(err).slice(0, 40), ms: ms }); return; }
          try {
            var j = JSON.parse(data);
            var ips = (j.Answer || []).filter(function (a) { return a.type === 1; }).map(function (a) { return a.data; });
            resolve({ server: server, ok: true, ms: ms, status: j.Status, ips: ips });
          } catch (e) { resolve({ server: server, ok: false, err: "响应非 JSON", ms: ms }); }
        });
      } catch (e) { clearTimeout(timer); resolve({ server: server, ok: false, err: String(e.message || e).slice(0, 40) }); }
    });
  }
  function geo(ip) {
    try { return (typeof $utils !== "undefined" && $utils.geoip) ? ($utils.geoip(ip) || "?") : "?"; }
    catch (e) { return "?"; }
  }
  function dnsQuality() {
    // 每台 DNS：延迟+google 解析；第一台额外查 baidu 与不存在域名
    return Promise.all(DNS_LIST.map(function (srv, idx) {
      return dohQuery(srv, "www.google.com").then(function (g) {
        var r = { server: srv, g: g };
        if (idx !== 0) return r;
        return Promise.all([dohQuery(srv, "www.baidu.com"),
          dohQuery(srv, "nxdomain-check-" + Math.floor(Math.random() * 1e9) + ".example.invalid")
        ]).then(function (x) { r.baidu = x[0]; r.nx = x[1]; return r; });
      });
    }));
  }


  // ---------- DNS 整合：读当前配置 ----------
  var HTTPDNS_KNOWN = ["httpdns.alicdn.com","httpdns-api.aliyuncs.com","httpdns-sc.aliyuncs.com",
    "dns.weixin.qq.com","httpdns.baidu.com","dig.bdurl.net","httpdns.volcengineapi.com",
    "httpdns.meituan.com","httpdns.bilivideo.com","httpdns.music.163.com","httpdns.n.netease.com",
    "httpdns.huaweicloud.com","httpdns.browser.miui.com","httpdns.ocloud.oppomobile.com",
    "httpdns.ocloud.heytapmobi.com","dns.qq.com"];
  function parseProfile(text) {
    if (!text || typeof text !== "string") return null;
    var g = function (key) {
      var m = text.match(new RegExp("^" + key + "\\s*=\\s*(.+)$", "m"));
      return m ? m[1].trim() : "";
    };
    var count = function (re) { var m = text.match(re); return m ? m.length : 0; };
    var dnsScript = text.match(/^\*\s*=\s*script:([^\s#]+)/m);
    var dnsArg = text.match(/type=dns,[^\n]*argument=([^\s#]+)/);
    var covered = HTTPDNS_KNOWN.filter(function (d) { return text.indexOf(d) >= 0; });
    return {
      dnsServer: g("dns-server"), encDns: g("encrypted-dns-server"),
      encFollow: g("encrypted-dns-follow-outbound-mode"), hijack: g("hijack-dns"),
      scriptHost: dnsScript ? dnsScript[1] : "", scriptArg: dnsArg ? dnsArg[1] : "",
      fries: count(/FROM-MODULE:🍟 Fries: 🌐 DNS enhanced/g),
      dnspod: count(/FROM-MODULE:DNSPod-DoH/g),
      warp: count(/FROM-MODULE:☁️ Cloudflare/g) + count(/FROM-MODULE:1\.1\.1\.1配置管理/g),
      httpdnsRules: count(/FROM-MODULE:拦截HTTPDNS/g),
      covered: covered, missing: HTTPDNS_KNOWN.filter(function (d) { return covered.indexOf(d) < 0; })
    };
  }
  function fetchProfile() {
    return new Promise(function (resolve) {
      try {
        $httpAPI("GET", "/v1/profiles/current", {}, function (r) {
          var text = typeof r === "string" ? r : (r && (r.profile || r.content || r.text)) || "";
          resolve(parseProfile(text));
        });
      } catch (e) { resolve(null); }
    });
  }
  function integrationLines(pf, dnsRows) {
    var L = [];
    L.push("🧩 DNS 整合（当前生效层）");
    if (!pf) { L.push("　配置接口不可读，无法判定六层现状"); return L; }
    if (pf.scriptHost) L.push("　① DNS 脚本接管全部解析（* = script:" + pf.scriptHost + "）" +
      (pf.scriptArg ? "，参数 " + pf.scriptArg.replace(/&/g, " ") : ""));
    if (pf.encDns) L.push("　② 加密 DNS：" + pf.encDns + (pf.encFollow ? "（follow-outbound=" + pf.encFollow + "）" : "") +
      (pf.scriptHost ? " ← 被①覆盖，基本不生效" : ""));
    if (pf.dnsServer) L.push("　③ dns-server：" + pf.dnsServer + (pf.scriptHost || pf.encDns ? "（兜底）" : ""));
    if (pf.hijack) L.push("　hijack-dns：" + pf.hijack);
    if (pf.fries) L.push("　④ Fries DNS enhanced：" + pf.fries + " 条 Host 映射（静态映射，与解析层不冲突）");
    if (pf.dnspod <= 1) L.push("　⑤ DNSPod-DoH/aliyun：已启用但配置里几乎无痕迹（" + pf.dnspod + " 行），属空转");
    if (pf.warp) L.push("　⑥ 1.1.1.1/WARP：" + pf.warp + " 行（只管 WARP 注册，不参与日常解析）");
    L.push("　HTTPDNS 覆盖：拦截规则 " + pf.httpdnsRules + " 条，主流域名 " +
      pf.covered.length + "/" + HTTPDNS_KNOWN.length +
      (pf.missing.length ? "，未覆盖 " + pf.missing.join("、") : "，全覆盖 ✅"));
    if (PLAN) {
      L.push("　📋 收敛清单（手动执行，脚本不能替你禁用模块）：");
      var fastest = null;
      (dnsRows || []).forEach(function (r) { if (r.g && r.g.ok && (!fastest || r.g.ms < fastest.g.ms)) fastest = r; });
      if (pf.scriptHost && pf.encDns) {
        L.push("　方案A（推荐）：禁用「DNS 脚本」，保留加密 DNS " + pf.encDns + " + dns-server 国内兜底");
        L.push("　方案B：保留 DNS 脚本防污染，删 encrypted-dns-server 一行，避免双层");
      }
      L.push("　禁用空转：DNSPod-DoH、aliyun" + (pf.warp ? "；不用 WARP 再禁 1.1.1.1配置管理+Cloudflare WARP" : ""));
      L.push("　保留：Fries DNS enhanced（Host 映射）、拦截HTTPDNS");
      if (fastest) L.push("　实测最快 DNS：" + fastest.server + " " + fastest.g.ms + "ms，收敛后优先用它");
      L.push("　预期：解析只剩一层，出问题一处排查；国内直连+银行域名解析更稳");
    }
    return L;
  }

  // ---------- 面板 ----------
  function sorted(map) {
    return Object.keys(map).map(function (k) { return [k, map[k]]; })
      .sort(function (a, b) { return b[1] - a[1] || (a[0] < b[0] ? -1 : 1); });
  }
  function bar(count, total) {
    var w = 8, f = total > 0 ? Math.round(count / total * w) : 0;
    if (count > 0 && f < 1) f = 1; if (f > w) f = w;
    var s = ""; for (var i = 0; i < w; i++) s += i < f ? "▓" : "░"; return s;
  }
  function build(store, dnsRows, recentOk, pf) {
    var L = [], today = dayStr(new Date());
    var d = store.days[today] || emptyDay();
    // 近 DAYS 天汇总
    var sum = emptyDay(), domAll = {}, hdAll = {};
    Object.keys(store.days).forEach(function (k) {
      var x = store.days[k];
      ["ad", "adRule", "httpdns", "reject", "total"].forEach(function (f) { sum[f] += x[f] || 0; });
      Object.keys(x.domains || {}).forEach(function (h) { domAll[h] = (domAll[h] || 0) + x.domains[h]; });
      Object.keys(x.hdDomains || {}).forEach(function (h) { hdAll[h] = (hdAll[h] || 0) + x.hdDomains[h]; });
    });
    var dayCount = Object.keys(store.days).length;

    L.push("🚫 广告拦截 今日 " + d.ad + " 次" + (d.adRule ? "（广告规则命中 " + d.adRule + "）" : ""));
    L.push("　近" + dayCount + "天累计 " + sum.ad + " · 全部 REJECT " + sum.reject + " / 请求样本 " + sum.total);
    var topDom = sorted(domAll).slice(0, TOP);
    if (topDom.length) {
      L.push("　TOP 拦截域名：");
      topDom.forEach(function (x) { L.push("　" + x[0] + " " + bar(x[1], sum.ad) + " " + x[1]); });
    } else L.push("　TOP 拦截域名：暂无（刚装或最近请求无 REJECT 记录）");

    L.push("🛡️ HTTPDNS 拦截 今日 " + d.httpdns + " 次 · 近" + dayCount + "天 " + sum.httpdns + " 次");
    var topHd = sorted(hdAll).slice(0, 3);
    if (topHd.length) L.push("　命中：" + topHd.map(function (x) { return x[0] + " " + x[1]; }).join(" · "));
    else L.push("　命中：暂无样本（模块在拦但最近请求未记录到）");

    L.push("🌐 DNS 解析质量（DoH 实测，DIRECT）");
    var curDns = [];
    try { curDns = ($network && $network.dns) || []; } catch (e) {}
    if (curDns.length) L.push("　当前网络 DNS：" + curDns.join(", "));
    dnsRows.forEach(function (r) {
      if (!r.g.ok) { L.push("　" + r.server + " ⚠️ " + r.g.err); return; }
      var ip = r.g.ips[0] || "无 A 记录", cc = r.g.ips[0] ? geo(r.g.ips[0]) : "?";
      var flag = cc === "CN" ? " ⚠️疑似污染" : "";
      L.push("　" + r.server + " " + r.g.ms + "ms · google→" + ip + "（" + cc + "）" + flag);
      if (r.baidu) {
        var bip = r.baidu.ok && r.baidu.ips[0] ? r.baidu.ips[0] : "失败";
        var bcc = r.baidu.ok && r.baidu.ips[0] ? geo(r.baidu.ips[0]) : "?";
        L.push("　　baidu→" + bip + "（" + bcc + "）" + (bcc !== "CN" && bcc !== "?" ? " ⚠️国内域名解析异常" : ""));
      }
      if (r.nx) {
        var nxOk = r.nx.ok && (r.nx.status === 3 || !r.nx.ips.length);
        L.push("　　不存在域名：" + (nxOk ? "正确 NXDOMAIN ✅" : "⚠️返回了 IP，疑似劫持"));
      }
    });

    integrationLines(pf, dnsRows).forEach(function (x) { L.push(x); });
    if (!recentOk) L.push("⚠️ 最近请求接口不可读，拦截统计为历史累计");
    var t = new Date();
    L.push("🕐 " + ("0" + t.getHours()).slice(-2) + ":" + ("0" + t.getMinutes()).slice(-2) +
      " 更新 · 口径：最近请求去重累计，窗口外漏记");
    return L;
  }

  // ---------- 主流程 ----------
  var store = loadStore();
  var finished = false;
  function finish(lines) {
    if (finished) return; finished = true;
    if (isCron) { $done({}); return; }
    $done({ title: "拦截与 DNS 审计", content: lines.join("\n"), icon: "shield.lefthalf.filled", "icon-color": "#FF9500" });
  }
  setTimeout(function () { finish(["采集超时，稍后刷新"]); }, 25000);

  var recentP = new Promise(function (resolve) {
    try {
      $httpAPI("GET", "/v1/requests/recent", {}, function (r) {
        var list = Array.isArray(r) ? r : (r && Array.isArray(r.requests) ? r.requests : null);
        resolve(list);
      });
    } catch (e) { resolve(null); }
  });

  recentP.then(function (list) {
    var recentOk = !!list;
    if (list) collect(store, list);
    saveStore(store);
    if (isCron) { finish([]); return; }
    return Promise.all([dnsQuality(), fetchProfile()]).then(function (x) {
      finish(build(store, x[0], recentOk, x[1]));
    }).catch(function () { finish(build(store, [], recentOk, null)); });
  }).catch(function (e) { finish(["出错：" + (e && e.message || e)]); });
})();
