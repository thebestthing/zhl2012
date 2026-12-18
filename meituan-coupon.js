// meituan-coupon.js v1 — 美团外卖红包定时领取（抓包重放模式）
// 原理：MITM 捕获你手动在美团 App 里领券时的领券请求（URL/headers/body 只存本机
// $persistentStore，绝不外传），cron 每天 10:00/14:00/20:00 原样重放该请求领取。
// 说明：美团领券接口未实测，抓到什么重放什么；请求里若带一次性签名/时间戳，
// 重放可能失效，届时通知会提示重新手动领一次抓包。定时重放属自动化操作，
// 理论上可能触发账号风控，介意勿用。
(function () {
  "use strict";

  var STORE_KEY = "meituan-coupon-capture";
  var LAST_KEY = "meituan-coupon-last";

  function parseArgs(s) {
    var out = {};
    String(s || "").split("&").forEach(function (kv) {
      var i = kv.indexOf("=");
      if (i > 0) out[kv.slice(0, i).trim()] = kv.slice(i + 1).trim();
    });
    return out;
  }
  var args = parseArgs(typeof $argument !== "undefined" ? $argument : "");
  var ENABLED = !/^(0|false|no)$/i.test(args.ENABLED || "true");
  var NOTIFY = !/^(0|false|no)$/i.test(args.NOTIFY || "true");

  function notify(title, sub, body) {
    if (!NOTIFY) return;
    try { $notification.post(title, sub || "", body || ""); } catch (e) {}
  }
  function saveLast(ok, msg) {
    try {
      $persistentStore.write(JSON.stringify({
        time: new Date().toISOString(), ok: !!ok, msg: String(msg || "")
      }), LAST_KEY);
    } catch (e) {}
  }

  // ---------- 抓包模式：http-request 脚本 ----------
  // 只抓疑似「领取动作」的请求：美团域名 + 路径含领券关键词 + 领取动词或 POST。
  // 普通浏览/列表请求不存，避免误抓。原请求一律原样放行，绝不拦截改写。
  var CLAIM_RE = /(coupon|redpacket|red_packet|hongbao|fuli|voucher|welfare)/i;
  var ACTION_RE = /(claim|receive|draw|grab|take|get|exchange|participate|join)/i;

  function isClaimRequest(url, method) {
    if (!/^https?:\/\/[^/]*\.meituan\.com\//i.test(url)) return false;
    if (!CLAIM_RE.test(url)) return false;
    return ACTION_RE.test(url) || /^POST$/i.test(method || "");
  }

  function capture(req) {
    try {
      if (!isClaimRequest(req.url || "", req.method || "")) { $done({}); return; }
      var headers = {};
      var drop = { host: 1, "content-length": 1, "accept-encoding": 1, connection: 1 };
      Object.keys(req.headers || {}).forEach(function (k) {
        if (!drop[k.toLowerCase()]) headers[k] = req.headers[k];
      });
      var prev = null;
      try { prev = JSON.parse($persistentStore.read(STORE_KEY) || "null"); } catch (e) {}
      $persistentStore.write(JSON.stringify({
        url: req.url, method: (req.method || "POST").toUpperCase(),
        headers: headers, body: req.body || "",
        capturedAt: new Date().toISOString()
      }), STORE_KEY);
      if (!prev) {
        notify("美团领券抓包成功", "已保存领券请求",
          "之后每天 10:00/14:00/20:00 自动重放领取。请求只存本机。");
      }
    } catch (e) {}
    $done({});
  }

  // ---------- 重放模式：cron / generic 脚本 ----------
  function classify(status, text) {
    var t = String(text || "");
    if (status === 401 || status === 403 || /(登录失效|请先登录|未登录|token.{0,6}(失效|过期)|session.{0,6}(失效|过期))/i.test(t)) {
      return { ok: false, msg: "登录失效：打开美团 App 手动领一次重新抓包" };
    }
    if (/(已领取|已领过|重复领取|今日已领|已经领过|领取次数.*(上限|用完)|次数已达上限)/.test(t)) {
      return { ok: true, msg: "已领过（今日额度已领）" };
    }
    if (/(领取成功|成功领取|红包已到账|已到账|恭喜)/.test(t) ||
        /"(code|status|ret|errno)"\s*:\s*0\b/.test(t) ||
        /"(success|isSuccess)"\s*:\s*true/i.test(t)) {
      return { ok: true, msg: "领取成功，去美团「我的→红包卡券」确认" };
    }
    if (/(活动.*(结束|未开始)|已抢光|抢完了|库存不足|来晚了)/.test(t)) {
      return { ok: false, msg: "没抢到：活动结束或已抢光" };
    }
    return { ok: false, msg: "结果未知 HTTP " + status + "：" + t.replace(/\s+/g, " ").slice(0, 120) };
  }

  function replay() {
    if (!ENABLED) { $done({}); return; }
    var cap = null;
    try { cap = JSON.parse($persistentStore.read(STORE_KEY) || "null"); } catch (e) {}
    if (!cap || !cap.url) {
      saveLast(false, "未抓包");
      notify("美团领券未抓包", "先手动领一次",
        "装好模块并开 MITM 后，在美团 App 手动领一次红包，脚本会自动保存领券请求。");
      $done({});
      return;
    }
    var finished = false;
    function finish(ok, msg) {
      if (finished) return; finished = true;
      saveLast(ok, msg);
      notify("美团外卖红包" + (ok ? "" : "领取失败"), "", msg);
      $done({});
    }
    setTimeout(function () { finish(false, "重放超时，稍后手动领或等下个时段"); }, 25000);
    var opt = { url: cap.url, headers: cap.headers || {}, timeout: 20 };
    if (cap.body) opt.body = cap.body;
    var fn = /^GET$/i.test(cap.method || "") ? $httpClient.get : $httpClient.post;
    fn(opt, function (err, resp, data) {
      if (err) { finish(false, "网络错误：" + String(err).slice(0, 100)); return; }
      var r = classify(resp && resp.status, data);
      finish(r.ok, r.msg);
    });
  }

  // ---------- 面板模式 ----------
  function panel() {
    var cap = null, last = null;
    try { cap = JSON.parse($persistentStore.read(STORE_KEY) || "null"); } catch (e) {}
    try { last = JSON.parse($persistentStore.read(LAST_KEY) || "null"); } catch (e) {}
    var lines = [];
    lines.push(cap ? "已抓包：" + String(cap.capturedAt || "").replace("T", " ").slice(0, 16)
                   : "未抓包：开 MITM 后在美团 App 手动领一次");
    lines.push("定时：每天 10:00 / 14:00 / 20:00 重放领取");
    if (last) lines.push("上次：" + String(last.time || "").replace("T", " ").slice(0, 16) + " " + (last.msg || ""));
    $done({ title: "美团外卖红包 v1", content: lines.join("\n"), style: cap ? "good" : "alert" });
  }

  if (typeof $request !== "undefined" && $request && $request.url) capture($request);
  else if ((args.MODE || "") === "panel") panel();
  else replay();
})();
