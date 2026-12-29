// Surge MCP v2 one-click panel script.
// Manual refresh writes, via the profile-section API (iOS 6.1.0+):
//   1. [Tailscale <section>] with allow-peer-access = true and one login
//      method (auth-key param if filled, else interactive-login = true;
//      an existing auth-key in the section is preserved),
//   2. one [Proxy] line: <policy> = tailscale, section-name=<section>.
// Order matters: section first, policy second, so whole-profile
// validation never sees a dangling section-name reference.
// Idempotent; originals backed up to $persistentStore before first
// write; masked or #!include [Proxy] content aborts before any write.
// The one thing no script can do: Tailscale account authorization.
// With interactive-login the user opens the new policy in Surge and
// signs in once; with an auth-key param the node registers itself.
// API_KEY is deliberately NOT passed to this script.
function arg(k, d) {
  var m = String(typeof $argument !== "undefined" ? $argument : "")
    .match(new RegExp(k + "=([^&]*)"));
  return m ? decodeURIComponent(m[1]) : d;
}
var POLICY = arg("policy", "Muse-Tailnet").trim();
var SECTION = arg("section", "muse-mcp").trim();
var HOSTNAME = arg("hostname", "surge-iphone-mcp").trim().toLowerCase();
var AUTH_KEY = arg("authkey", "").trim();
var PORT = arg("port", "6171").trim();
var BACKUP_KEY = "surge-mcp-backup-v2";

function trim(s) { return String(s == null ? "" : s).replace(/^\s+|\s+$/g, ""); }
function esc(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

// Extract one [Name] section body (without header) from profile text.
function sectionBody(profile, name) {
  var m = String(profile || "").match(
    new RegExp("\\[" + esc(name) + "\\][^\\S\\n]*\\n?([\\s\\S]*?)(?=\\n\\[|$)"));
  return m ? m[1].replace(/\s+$/, "") : null;
}
function kvVal(body, key) {
  var m = String(body || "").match(new RegExp("^\\s*" + esc(key) + "\\s*=\\s*(.+?)\\s*$", "m"));
  return m ? trim(m[1]) : "";
}

// Plan [Tailscale <section>] content. Existing unknown keys are kept
// verbatim (control-url etc.); only login/hostname/allow-peer-access
// are managed. Login precedence: AUTH_KEY param > existing auth-key >
// existing interactive-login > add interactive-login = true.
function planTailscale(existing) {
  var lines = existing ? existing.replace(/\s+$/, "").split("\n") : [];
  var hasAuth = !!kvVal(existing, "auth-key");
  var login = AUTH_KEY ? "auth-key = " + AUTH_KEY
    : hasAuth ? null // keep existing auth-key line as-is
    : "interactive-login = true";
  var managed = { "hostname": "hostname = " + HOSTNAME,
                  "allow-peer-access": "allow-peer-access = true" };
  var seen = {}, out = [];
  lines.forEach(function (l) {
    var m = l.match(/^\s*([A-Za-z0-9_-]+)\s*=/);
    var key = m ? m[1].toLowerCase() : "";
    if (key === "auth-key" || key === "interactive-login") {
      if (login && !seen.login) { out.push(login); seen.login = 1; }
      else if (!login && key === "auth-key" && !seen.login) { out.push(l); seen.login = 1; }
      return; // drop the other login method / duplicates
    }
    if (managed[key]) {
      if (!seen[key]) { out.push(managed[key]); seen[key] = 1; }
      return;
    }
    out.push(l);
  });
  if (login && !seen.login) out.unshift(login);
  ["hostname", "allow-peer-access"].forEach(function (k) {
    if (!seen[k]) out.push(managed[k]);
  });
  return out.join("\n");
}

// Plan [Proxy] content: replace our policy line or append it; every
// other line preserved verbatim. Returns null on section-name conflict
// (a different policy already references our section).
function planProxy(content) {
  var want = POLICY + " = tailscale, section-name=" + SECTION;
  var lines = trim(content) ? content.replace(/\s+$/, "").split("\n") : [];
  var seen = false, conflict = "";
  lines = lines.map(function (l) {
    var m = l.match(/^\s*([^#=]+?)\s*=\s*(.*)$/);
    if (!m) return l;
    var name = trim(m[1]), rest = m[2];
    var sm = rest.match(/section-name\s*=\s*([^,\s]+)/);
    if (name === POLICY) { seen = true; return want; }
    if (sm && sm[1] === SECTION && /^\s*tailscale\b/.test(rest)) conflict = name;
    return l;
  });
  if (conflict) return null;
  if (!seen) lines.push(want);
  return lines.join("\n");
}

function guard(name, content) {
  if (/#!include/.test(content)) return name + " 含 #!include，脚本不改（防展开），请手动加";
  if (/<masked>|masked,\s*1234/.test(content)) return name + " 内容被脱敏，脚本拒绝回写（防毁凭据）";
  return "";
}
function validateParams() {
  if (!POLICY || /[=,#\n]/.test(POLICY)) return "TS_POLICY 策略名不合法（不能含 = , #）";
  if (!/^[A-Za-z0-9_-]+$/.test(SECTION)) return "TS_SECTION 只允许字母数字 - _";
  if (!/^[a-z0-9][a-z0-9-]*$/.test(HOSTNAME)) return "TS_HOSTNAME 只允许小写字母数字 -";
  if (AUTH_KEY && /[\s&]/.test(AUTH_KEY)) return "TS_AUTH_KEY 含空白或 &，粘贴时可能带入杂质";
  return "";
}

// ---------- Surge runtime ----------
function done(title, content, style) {
  $done({ title: title, content: content, style: style || "info",
          icon: "antenna.radiowaves.left.and.right",
          "icon-color": style === "error" ? "#FF3B30" : style === "good" ? "#34C759" : "#0A84FF" });
}
function fail(msg) { done("Surge MCP · 失败", msg, "error"); }
function getSection(name, cb) {
  $httpAPI("GET", "/v1/profiles/section?name=" + encodeURIComponent(name), null, function (r) {
    if (!r || r.error || typeof r.content !== "string")
      return cb(r && r.error ? String(r.error) : "无响应（需 Surge iOS 6.1+ 且开启 HTTP API）", null);
    cb("", { content: r.content, revision: r.revision || "" });
  });
}
function postSection(name, content, revision, cb) {
  var body = { name: name, content: content };
  if (revision) body.revision = revision;
  $httpAPI("POST", "/v1/profiles/section", body, function (r) {
    cb(r && r.error ? String(r.error) : "");
  });
}
function nextStepText() {
  if (AUTH_KEY)
    return "节点将用 auth-key 自动注册。注册后在 Tailscale 后台或策略详情看节点尾网 IP，告诉 Muse 即可连 http://<节点IP>:" + PORT + "/v1/mcp";
  return "还差一步登录：在 Surge 策略列表点开「" + POLICY + "」完成 Tailscale 授权（只登一次）。\n登录后看该节点尾网 IP（策略详情或 Tailscale 后台），告诉 Muse 即可连 http://<节点IP>:" + PORT + "/v1/mcp";
}
function checkProfile(p) {
  var fails = [];
  var ts = sectionBody(p, "Tailscale " + SECTION);
  if (ts == null) fails.push("缺 [Tailscale " + SECTION + "] 段");
  else {
    if (kvVal(ts, "allow-peer-access") !== "true") fails.push("allow-peer-access 未开启");
    if (!kvVal(ts, "auth-key") && kvVal(ts, "interactive-login") !== "true")
      fails.push("缺登录方式（auth-key 或 interactive-login）");
  }
  var proxy = sectionBody(p, "Proxy") || "";
  var re = new RegExp("^\\s*" + esc(POLICY) + "\\s*=\\s*tailscale\\b[^\\n]*section-name\\s*=\\s*" + esc(SECTION) + "\\b", "m");
  if (!re.test(proxy)) fails.push("[Proxy] 缺策略「" + POLICY + "」");
  return fails;
}
function verify(changed) {
  $httpAPI("GET", "/v1/profiles/current?sensitive=1", null, function (resp) {
    var p = (resp && resp.profile) || "";
    if (!p) return done("Surge MCP · 已写入",
      "已补齐：" + (changed.join("、") || "无") + "\n复检读配置失败，刷新面板确认\n" + nextStepText(), "info");
    var fails = checkProfile(p);
    if (!fails.length) return done("Surge MCP · 一键完成",
      (changed.length ? "本次补齐：" + changed.join("、") : "原本完整，无需修改") +
      "\n策略「" + POLICY + "」+ allow-peer-access 已就绪\n" + nextStepText(), "good");
    done("Surge MCP · " + fails.length + " 项异常",
      fails.join("\n") + (changed.length ? "\n本次已补齐：" + changed.join("、") : "") +
      "\n点右上角刷新重试", "error");
  });
}
function oneClick(profile) {
  var bad = validateParams();
  if (bad) return fail(bad);
  getSection("Proxy", function (e1, proxy) {
    if (e1) return fail("读 [Proxy] 失败：" + e1 + "\n需 Surge iOS 6.1+ 且开启 HTTP API；主配置不能是托管/企业版");
    var g = guard("[Proxy]", proxy.content);
    if (g) return fail(g + "\n手动加：[Proxy] 一行 " + POLICY + " = tailscale, section-name=" + SECTION +
      "\n[Tailscale " + SECTION + "] 段写 interactive-login = true 与 allow-peer-access = true");
    var plannedProxy = planProxy(proxy.content);
    if (plannedProxy == null)
      return fail("已有其他策略引用 section-name=" + SECTION + "，为防冲突未修改。改模块参数 TS_SECTION 换个段名再点刷新");
    var curTs = sectionBody(profile, "Tailscale " + SECTION);
    var plannedTs = planTailscale(curTs || "");
    var steps = [];
    if (trim(curTs || "") !== trim(plannedTs))
      steps.push({ name: "Tailscale " + SECTION, label: "Tailscale段", orig: curTs || "", content: plannedTs, revision: "" });
    if (trim(proxy.content) !== trim(plannedProxy))
      steps.push({ name: "Proxy", label: "策略行", orig: proxy.content, content: plannedProxy, revision: proxy.revision });
    if (!steps.length) return verify([]);
    try {
      var bak = { ts: new Date().toISOString(), sections: {} };
      steps.forEach(function (s) { bak.sections[s.name] = s.orig; });
      if (typeof $persistentStore === "undefined" ||
          !$persistentStore.write(JSON.stringify(bak), BACKUP_KEY))
        return fail("备份原配置失败，未做任何修改");
    } catch (e) { return fail("备份原配置异常：" + (e && e.message || e) + "，未做任何修改"); }
    var doneSteps = [];
    (function next(i) {
      if (i >= steps.length) return verify(doneSteps.map(function (s) { return s.label; }));
      var s = steps[i];
      postSection(s.name, s.content, s.revision, function (err) {
        if (!err) { doneSteps.push(s); return next(i + 1); }
        // Roll back what we changed, reverse order. A newly created
        // Tailscale section (orig empty) is left in place: posting an
        // empty section would be invalid (no login method), and an
        // unreferenced section is harmless and reused next tap.
        var rb = doneSteps.slice().reverse(), rbErr = [], left = [];
        (function back(j) {
          if (j >= rb.length) return fail(
            "写入 [" + s.name + "] 失败：" + err +
            "\n已回滚：" + (rb.filter(function (x) { return x.orig; }).map(function (x) { return x.label; }).join("、") || "无") +
            (left.length ? "\n保留新建段（无害，下次刷新复用）：" + left.join("、") : "") +
            (rbErr.length ? "\n回滚失败：" + rbErr.join("；") : "") +
            "\n原配置备份在 persistentStore: " + BACKUP_KEY);
          if (!rb[j].orig) { left.push(rb[j].name); return back(j + 1); }
          postSection(rb[j].name, rb[j].orig, "", function (e) {
            if (e) rbErr.push(rb[j].name + ": " + e);
            back(j + 1);
          });
        })(0);
      });
    })(0);
  });
}
function main() {
  var manual = false;
  try { manual = ($trigger === "button" || $trigger === "intent"); } catch (e) {}
  $httpAPI("GET", "/v1/profiles/current?sensitive=1", null, function (resp) {
    var p = (resp && resp.profile) || "";
    if (!p) return fail("读取配置失败（需 Surge iOS 6.1+ 且开启 HTTP API）");
    if (manual) return oneClick(p);
    var fails = checkProfile(p);
    if (!fails.length) return done("Surge MCP",
      "策略「" + POLICY + "」+ allow-peer-access 已就绪\n" + nextStepText(), "good");
    done("Surge MCP · 未就绪", fails.join("\n") + "\n点右上角刷新一键补齐（登录授权需手动一次）", "info");
  });
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { planTailscale: planTailscale, planProxy: planProxy,
                     sectionBody: sectionBody, kvVal: kvVal,
                     checkProfile: checkProfile, validateParams: validateParams };
} else {
  try { main(); }
  catch (e) { done("Surge MCP · 异常", String(e && e.message || e), "error"); }
}
