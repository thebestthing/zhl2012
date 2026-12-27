// vless-sub v3: no-MITM subscription converter for Surge (iOS 6.1+).
// Parses vless/ss/trojan/vmess/hy2/tuic URIs (Base64 or plain list, Clash
// YAML, sing-box JSON) and serves them as a Surge policy list from a fake
// plain-HTTP host intercepted by an http-request script; the profile only
// gets one policy-path group line. See the v3 architecture note below.
// Subscription URL and node credentials never leave the device except the
// fetch itself; nothing is logged.
"use strict";

// ---------- arguments (url last: it may contain & and =) ----------
var ARGSTR = typeof $argument !== "undefined" ? String($argument) : "";
function arg(k, d) {
  var head = ARGSTR, i = ARGSTR.indexOf("&url=");
  if (k !== "url" && i >= 0) head = ARGSTR.slice(0, i);
  if (k === "url") return i >= 0 ? ARGSTR.slice(i + 5) : (ARGSTR.indexOf("url=") === 0 ? ARGSTR.slice(4) : d);
  var m = head.match(new RegExp("(?:^|&)" + k + "=([^&]*)"));
  if (!m) return d;
  try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; }
}
var MODE = arg("mode", "panel");
var GROUP = arg("group", "机场订阅").trim() || "机场订阅";
var GROUP_TYPE = arg("gtype", "select").trim();
var PREFIX = arg("prefix", "");
var INCLUDE = arg("include", "");
var EXCLUDE = arg("exclude", "");
var FETCH_POLICY = arg("policy", "DIRECT").trim();
var UA = arg("ua", "v2rayN/6.45");
var UPDATE_INTERVAL = parseInt(arg("interval", "21600"), 10) || 21600;
var MAX_NODES = parseInt(arg("max", "200"), 10) || 200;
var UDP = arg("udp", "true") === "true";
var SUB_URL = arg("url", "").trim();

var BEGIN = "# >>> vless-sub begin (auto, do not edit)";
var END = "# <<< vless-sub end";
var STATE_KEY = "vless-sub-state-v1";

// ---------- small helpers ----------
function trim(s) { return String(s == null ? "" : s).replace(/^\s+|\s+$/g, ""); }
function safeDecode(s) {
  s = String(s == null ? "" : s);
  try { return decodeURIComponent(s); } catch (e) { return s; }
}
function utf8Decode(bytes) {
  var out = "", i = 0;
  while (i < bytes.length) {
    var b = bytes[i++];
    if (b < 0x80) out += String.fromCharCode(b);
    else if (b >= 0xc0 && b < 0xe0 && i < bytes.length)
      out += String.fromCharCode(((b & 0x1f) << 6) | (bytes[i++] & 0x3f));
    else if (b >= 0xe0 && b < 0xf0 && i + 1 < bytes.length)
      out += String.fromCharCode(((b & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f));
    else if (b >= 0xf0 && i + 2 < bytes.length) {
      var cp = ((b & 0x07) << 18) | ((bytes[i++] & 0x3f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
      cp -= 0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    } else out += "�";
  }
  return out;
}
function b64Decode(s) {
  s = String(s).replace(/-/g, "+").replace(/_/g, "/").replace(/\s+/g, "");
  while (s.length % 4) s += "=";
  var bin = atob(s), bytes = [];
  for (var i = 0; i < bin.length; i++) bytes.push(bin.charCodeAt(i));
  return utf8Decode(bytes);
}
function isTrue(v) { return v === true || v === 1 || /^(1|true|yes)$/i.test(trim(v)); }
function qv(v) { // quote a Surge parameter value when needed
  v = String(v).replace(/[\r\n]/g, "");
  if (/[,\s"]/.test(v)) return '"' + v.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
  return v;
}
function cleanName(name, fallback) {
  name = trim(String(name || "").replace(/[,=#\r\n]/g, " ").replace(/\s+/g, " "));
  if (!name) name = fallback || "node";
  if (name.length > 60) name = trim(name.slice(0, 60));
  return name;
}
function params(pairs) { // [[key,value],...] skip empty -> ", k=v, k=v"
  var out = [];
  pairs.forEach(function (p) {
    if (p[1] === undefined || p[1] === null || p[1] === "") return;
    out.push(p[0] + "=" + qv(p[1]));
  });
  return out.length ? ", " + out.join(", ") : "";
}
function parseQuery(qs) {
  var o = {};
  if (!qs) return o;
  qs.split("&").forEach(function (kv) {
    if (!kv) return;
    var i = kv.indexOf("=");
    if (i < 0) o[safeDecode(kv)] = "";
    else o[safeDecode(kv.slice(0, i))] = safeDecode(kv.slice(i + 1));
  });
  return o;
}
// authority: [userinfo@]host:port  (host may be [ipv6]; port may be list "443,5000-6000")
function parseAuthority(auth) {
  var userinfo = "", hostport = auth, at = auth.lastIndexOf("@");
  if (at >= 0) { userinfo = auth.slice(0, at); hostport = auth.slice(at + 1); }
  var host = "", port = "";
  if (hostport.charAt(0) === "[") {
    var close = hostport.indexOf("]");
    if (close < 0) return null;
    host = hostport.slice(1, close);
    var rest = hostport.slice(close + 1);
    if (rest.charAt(0) === ":") port = rest.slice(1);
  } else {
    var c = hostport.indexOf(":");
    if (c < 0) host = hostport;
    else { host = hostport.slice(0, c); port = hostport.slice(c + 1); }
  }
  host = safeDecode(host);
  if (!host || !port) return null;
  return { userinfo: userinfo, host: host, port: port };
}
function splitURI(uri) {
  var m = uri.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/(.*)$/);
  if (!m) return null;
  var scheme = m[1].toLowerCase(), rest = m[2], name = "";
  var h = rest.indexOf("#");
  if (h >= 0) { name = safeDecode(rest.slice(h + 1)); rest = rest.slice(0, h); }
  var query = {}, q = rest.indexOf("?");
  if (q >= 0) { query = parseQuery(rest.slice(q + 1)); rest = rest.slice(0, q); }
  rest = rest.replace(/\/$/, "");
  return { scheme: scheme, authority: rest, query: query, name: name };
}
// Surge client-fingerprint only accepts apple-26 / chromium-155 / auto /
// none (iOS 6.1+); share-link uTLS names like "safari" are rejected by the
// profile loader (real-device error 2026-12-27), so map known names the
// way Surge's own share-link import does and drop anything unknown.
function mapFingerprint(fp) {
  var v = trim(fp).toLowerCase();
  if (!v) return "";
  if (v === "apple-26" || v === "chromium-155" || v === "auto" || v === "none") return v;
  if (/safari|ios|apple|macos/.test(v)) return "apple-26";
  if (/chrome|chromium|edge|android|360|qq/.test(v)) return "chromium-155";
  if (/firefox|golang|random/.test(v)) return "auto";
  return "";
}
function tlsPairs(query, opts) {
  opts = opts || {};
  var sni = query.sni || query.peer || query.servername || query.serverName || "";
  var pairs = [];
  if (sni) pairs.push(["sni", sni]);
  if (isTrue(query.allowInsecure) || isTrue(query.insecure) || isTrue(query.allow_insecure))
    pairs.push(["skip-cert-verify", "true"]);
  if (query.alpn) pairs.push(["alpn", query.alpn]);
  if (query.pcs || query.pinSHA256) pairs.push(["server-cert-fingerprint-sha256", query.pcs || query.pinSHA256]);
  if (query.vcn) pairs.push(["server-cert-verify-name", query.vcn]);
  if (query.fp && !opts.noFp) {
    var fp = mapFingerprint(query.fp);
    if (fp) pairs.push(["client-fingerprint", fp]);
  }
  return pairs;
}
// ws / httpupgrade / grpc / xhttp transport pairs for vless+vmess+trojan
function transportPairs(type, query, allowGrpcXhttp) {
  type = (type || "tcp").toLowerCase();
  if (type === "tcp" || type === "raw" || type === "none" || type === "") return [];
  if (type === "ws" || type === "websocket" || type === "httpupgrade") {
    var pairs = [["ws", "true"]];
    if (type === "httpupgrade") pairs.push(["ws-http-upgrade", "true"]);
    if (query.path) pairs.push(["ws-path", query.path]);
    if (query.host) pairs.push(["ws-headers", "Host:" + query.host]);
    return pairs;
  }
  if (!allowGrpcXhttp) return null; // unsupported transport -> skip node
  if (type === "grpc") {
    var g = [["grpc", "true"]];
    if (query.serviceName) g.push(["grpc-service-name", query.serviceName]);
    if (query.authority) g.push(["grpc-authority", query.authority]);
    if (query.mode === "multi") g.push(["grpc-mode", "multi"]);
    return g;
  }
  if (type === "xhttp" || type === "splithttp") {
    var x = [["xhttp", "true"]];
    if (query.path) x.push(["xhttp-path", query.path]);
    if (query.host) x.push(["xhttp-host", query.host]);
    if (query.mode) x.push(["xhttp-mode", query.mode]);
    return x;
  }
  return null;
}

// ---------- URI parsers: return {name, body} or null ----------
function parseVless(u) {
  var a = parseAuthority(u.authority), query = u.query;
  if (!a) {
    // Shadowrocket form: vless://<base64 of none:id@host:port>?...&remarks=
    try {
      var dec = b64Decode(u.authority);
      a = parseAuthority(dec.replace(/^none:/, ""));
      if (a && !u.name && query.remarks) u.name = query.remarks;
      if (a && query.peer && !query.sni) query.sni = query.peer;
      if (a && query.xtls === "2" && !query.flow) query.flow = "xtls-rprx-vision";
      if (a && query.obfs === "websocket" && !query.type) { query.type = "ws"; query.host = query.obfsParam || query.host; }
      if (a && query.obfs === "grpc" && !query.type) { query.type = "grpc"; query.serviceName = query.path; }
      if (a && isTrue(query.tls) && !query.security) query.security = query.pbk ? "reality" : "tls";
    } catch (e) { a = null; }
  }
  if (!a || !a.userinfo) return null;
  var id = safeDecode(a.userinfo);
  var tp = transportPairs(query.type, query, true);
  if (tp === null) return null;
  var pairs = [["username", id]];
  if (query.flow) pairs.push(["flow", query.flow]);
  var security = (query.security || "").toLowerCase();
  if (security === "reality" || query.pbk) {
    if (!query.pbk) return null;
    pairs.push(["reality-public-key", query.pbk]);
    if (query.sid) pairs.push(["reality-short-id", query.sid]);
    if (query.pqv) pairs.push(["reality-mldsa65-verify", query.pqv]);
  } else if (security === "tls") pairs.push(["tls", "true"]);
  else if (security && security !== "none") return null;
  pairs = pairs.concat(tp);
  if (query.encryption && query.encryption !== "none") pairs.push(["encryption", query.encryption]);
  pairs = pairs.concat(tlsPairs(query));
  return { name: u.name, body: "vless, " + a.host + ", " + a.port.split(",")[0] + params(pairs) };
}
function parseVmess(u) {
  var query = u.query, a = parseAuthority(u.authority);
  if (!a || !a.userinfo) {
    // v2rayN form: vmess://<base64 JSON>
    try {
      var j = JSON.parse(b64Decode(u.authority));
      if (!j.add || !j.port || !j.id) return null;
      var q2 = { path: j.path || "", host: j.host || "", sni: j.sni || "", alpn: j.alpn || "", fp: j.fp || "" };
      var tp2 = transportPairs(j.net, q2, false);
      if (tp2 === null) return null;
      var pairs2 = [["username", j.id]];
      if (j.scy && /^(chacha20-ietf-poly1305|aes-128-gcm)$/.test(j.scy)) pairs2.push(["encrypt-method", j.scy]);
      if (String(j.aid || "0") === "0") pairs2.push(["vmess-aead", "true"]);
      if ((j.tls || "") === "tls") pairs2.push(["tls", "true"]);
      pairs2 = pairs2.concat(tp2).concat(tlsPairs(q2));
      if (UDP) pairs2.push(["udp-relay", "true"]);
      return { name: j.ps || u.name, body: "vmess, " + j.add + ", " + j.port + params(pairs2) };
    } catch (e) { return null; }
  }
  var tp = transportPairs(query.type, query, false);
  if (tp === null) return null;
  var pairs = [["username", safeDecode(a.userinfo)]];
  if (query.encryption && /^(chacha20-ietf-poly1305|aes-128-gcm)$/.test(query.encryption))
    pairs.push(["encrypt-method", query.encryption]);
  pairs.push(["vmess-aead", "true"]);
  var security = (query.security || "").toLowerCase();
  if (security === "tls") pairs.push(["tls", "true"]);
  else if (security && security !== "none") return null;
  pairs = pairs.concat(tp).concat(tlsPairs(query));
  if (UDP) pairs.push(["udp-relay", "true"]);
  return { name: u.name, body: "vmess, " + a.host + ", " + a.port.split(",")[0] + params(pairs) };
}
function parseTrojan(u) {
  var a = parseAuthority(u.authority), query = u.query;
  if (!a || !a.userinfo) return null;
  var tp = transportPairs(query.type, query, false);
  if (tp === null) return null;
  var pairs = [["password", safeDecode(a.userinfo)]].concat(tp).concat(tlsPairs(query));
  if (UDP) pairs.push(["udp-relay", "true"]);
  return { name: u.name, body: "trojan, " + a.host + ", " + a.port.split(",")[0] + params(pairs) };
}
function parseSS(u) {
  var query = u.query, a = parseAuthority(u.authority), method = "", password = "";
  if (a && a.userinfo) {
    var ui = a.userinfo;
    if (ui.indexOf(":") >= 0) { // plain method:password
      var i = ui.indexOf(":");
      method = safeDecode(ui.slice(0, i)); password = safeDecode(ui.slice(i + 1));
    } else {
      try {
        var dec = b64Decode(ui), j = dec.indexOf(":");
        if (j < 0) return null;
        method = dec.slice(0, j); password = dec.slice(j + 1);
      } catch (e) { return null; }
    }
  } else {
    // legacy: ss://<base64 of method:password@host:port>
    try {
      var whole = b64Decode(u.authority);
      a = parseAuthority(whole);
      if (!a || !a.userinfo) return null;
      var k = a.userinfo.indexOf(":");
      if (k < 0) return null;
      method = a.userinfo.slice(0, k); password = a.userinfo.slice(k + 1);
    } catch (e) { return null; }
  }
  if (!method || !password) return null;
  var pairs = [["encrypt-method", method], ["password", password]];
  if (query.plugin) {
    var plug = query.plugin.split(";");
    if (!/^(obfs-local|simple-obfs)$/.test(plug[0])) return null; // shadow-tls etc: skip, counted
    var po = {};
    plug.slice(1).forEach(function (kv) {
      var i2 = kv.indexOf("=");
      if (i2 > 0) po[kv.slice(0, i2)] = kv.slice(i2 + 1);
    });
    if (po.obfs) pairs.push(["obfs", po.obfs]);
    if (po["obfs-host"]) pairs.push(["obfs-host", po["obfs-host"]]);
    if (po["obfs-uri"]) pairs.push(["obfs-uri", po["obfs-uri"]]);
  }
  if (UDP) pairs.push(["udp-relay", "true"]);
  return { name: u.name, body: "ss, " + a.host + ", " + a.port.split(",")[0] + params(pairs) };
}
function parseHy2(u) {
  var a = parseAuthority(u.authority), query = u.query;
  if (!a || !a.userinfo) return null;
  var ports = a.port.split(",");
  var pairs = [["password", safeDecode(a.userinfo)]];
  var hopping = query.mport || (ports.length > 1 ? a.port : "");
  if (hopping) pairs.push(["port-hopping", hopping.replace(/,/g, ";")]);
  if (query.obfs) {
    pairs.push(["obfs", query.obfs]);
    if (query["obfs-password"]) pairs.push(["obfs-password", query["obfs-password"]]);
  }
  pairs = pairs.concat(tlsPairs(query, { noFp: true }));
  return { name: u.name, body: "hysteria2, " + a.host + ", " + ports[0].split("-")[0] + params(pairs) };
}
function parseTuic(u) {
  var a = parseAuthority(u.authority), query = u.query;
  if (!a || !a.userinfo) return null;
  var ui = safeDecode(a.userinfo), pairs, type;
  var i = ui.indexOf(":");
  if (i > 0) { // uuid:password = v5
    type = "tuic-v5";
    pairs = [["uuid", ui.slice(0, i)], ["password", ui.slice(i + 1)]];
  } else {
    type = "tuic";
    pairs = [["token", ui]];
  }
  if (!query.alpn) query.alpn = "h3";
  pairs = pairs.concat(tlsPairs(query, { noFp: true }));
  return { name: u.name, body: type + ", " + a.host + ", " + a.port.split(",")[0] + params(pairs) };
}
function parseURI(uri) {
  var u = splitURI(trim(uri));
  if (!u) return null;
  switch (u.scheme) {
    case "vless": return parseVless(u);
    case "vmess": return parseVmess(u);
    case "trojan": case "trojan-go": return parseTrojan(u);
    case "ss": return parseSS(u);
    case "hysteria2": case "hy2": return parseHy2(u);
    case "tuic": return parseTuic(u);
    default: return null;
  }
}

// ---------- Clash YAML (minimal proxies: parser) ----------
function yamlScalar(v) {
  v = trim(v);
  if ((v.charAt(0) === '"' && v.charAt(v.length - 1) === '"') ||
      (v.charAt(0) === "'" && v.charAt(v.length - 1) === "'")) {
    var inner = v.slice(1, -1);
    return v.charAt(0) === '"' ? inner.replace(/\\"/g, '"').replace(/\\\\/g, "\\") : inner.replace(/''/g, "'");
  }
  if (v.charAt(0) === "[" && v.charAt(v.length - 1) === "]")
    return v.slice(1, -1).split(",").map(function (s) { return yamlScalar(s); }).filter(function (s) { return s !== ""; });
  if (/^(true|false)$/i.test(v)) return /^true$/i.test(v);
  return v;
}
function parseClashProxies(text) {
  var lines = text.split(/\r?\n/), items = [], inProxies = false, cur = null, stack = [];
  function setKey(obj, key, val) { obj[key] = val; }
  for (var n = 0; n < lines.length; n++) {
    var line = lines[n];
    if (/^\s*#/.test(line) || !trim(line)) continue;
    var indent = line.match(/^\s*/)[0].length;
    var content = trim(line);
    if (indent === 0) {
      inProxies = /^proxies\s*:/.test(content);
      cur = null; stack = [];
      continue;
    }
    if (!inProxies) continue;
    var itemMatch = content.match(/^-\s+(.*)$/);
    if (itemMatch && (cur === null || indent <= cur._indent)) {
      cur = { _indent: indent };
      items.push(cur);
      stack = [{ indent: indent, obj: cur }];
      content = itemMatch[1];
      if (!content) continue;
      if (content.charAt(0) === "{") { // flow style one-liner
        content.replace(/^\{|\}$/g, "").split(/,\s*(?=[\w-]+\s*:)/).forEach(function (kv) {
          var i = kv.indexOf(":");
          if (i > 0) setKey(cur, trim(kv.slice(0, i)), yamlScalar(kv.slice(i + 1)));
        });
        continue;
      }
      indent += 2; // "- name: x" keys align after the dash
    }
    if (!cur) continue;
    var km = content.match(/^([\w-]+)\s*:\s*(.*)$/);
    if (!km) continue;
    while (stack.length > 1 && indent <= stack[stack.length - 1].indent) stack.pop();
    var parent = stack[stack.length - 1].obj;
    if (km[2] === "") {
      var child = {};
      parent[km[1]] = child;
      stack.push({ indent: indent, obj: child });
    } else parent[km[1]] = yamlScalar(km[2]);
  }
  items.forEach(function (it) { delete it._indent; });
  return items;
}
function clashToNode(p) {
  var type = String(p.type || "").toLowerCase();
  if (!p.server || !p.port) return null;
  var q = {
    path: (p["ws-opts"] && p["ws-opts"].path) || "",
    host: (p["ws-opts"] && p["ws-opts"].headers && (p["ws-opts"].headers.Host || p["ws-opts"].headers.host)) || "",
    serviceName: (p["grpc-opts"] && p["grpc-opts"]["grpc-service-name"]) || "",
    sni: p.servername || p.sni || "",
    alpn: Array.isArray(p.alpn) ? p.alpn.join(",") : (p.alpn || ""),
    fp: p["client-fingerprint"] || ""
  };
  if (isTrue(p["skip-cert-verify"])) q.allowInsecure = "1";
  var net = p.network || "tcp", pairs, tp;
  if (type === "vless" || type === "vmess") {
    if (!p.uuid) return null;
    tp = transportPairs(net, q, type === "vless");
    if (tp === null) return null;
    pairs = [["username", p.uuid]];
    if (type === "vless" && p.flow) pairs.push(["flow", p.flow]);
    if (type === "vmess") {
      if (p.cipher && /^(chacha20-ietf-poly1305|aes-128-gcm)$/.test(p.cipher)) pairs.push(["encrypt-method", p.cipher]);
      if (String(p.alterId || "0") === "0") pairs.push(["vmess-aead", "true"]);
    }
    var reality = p["reality-opts"];
    if (type === "vless" && reality && reality["public-key"]) {
      pairs.push(["reality-public-key", reality["public-key"]]);
      if (reality["short-id"]) pairs.push(["reality-short-id", reality["short-id"]]);
    } else if (isTrue(p.tls)) pairs.push(["tls", "true"]);
    pairs = pairs.concat(tp);
    if (type === "vless" && p.encryption && p.encryption !== "none") pairs.push(["encryption", p.encryption]);
    pairs = pairs.concat(tlsPairs(q));
    if (type === "vmess" && UDP) pairs.push(["udp-relay", "true"]);
    return { name: p.name || "", body: type + ", " + p.server + ", " + p.port + params(pairs) };
  }
  if (type === "trojan") {
    if (!p.password) return null;
    tp = transportPairs(net, q, false);
    if (tp === null) return null;
    pairs = [["password", p.password]].concat(tp).concat(tlsPairs(q));
    if (UDP) pairs.push(["udp-relay", "true"]);
    return { name: p.name || "", body: "trojan, " + p.server + ", " + p.port + params(pairs) };
  }
  if (type === "ss" || type === "shadowsocks") {
    if (!p.cipher || !p.password) return null;
    pairs = [["encrypt-method", p.cipher], ["password", p.password]];
    if (p.plugin === "obfs" && p["plugin-opts"]) {
      if (p["plugin-opts"].mode) pairs.push(["obfs", p["plugin-opts"].mode]);
      if (p["plugin-opts"].host) pairs.push(["obfs-host", p["plugin-opts"].host]);
    } else if (p.plugin) return null;
    if (UDP) pairs.push(["udp-relay", "true"]);
    return { name: p.name || "", body: "ss, " + p.server + ", " + p.port + params(pairs) };
  }
  if (type === "hysteria2" || type === "hy2") {
    if (!p.password) return null;
    pairs = [["password", p.password]];
    if (p.ports) pairs.push(["port-hopping", String(p.ports).replace(/,/g, ";")]);
    if (p.obfs) {
      pairs.push(["obfs", p.obfs]);
      if (p["obfs-password"]) pairs.push(["obfs-password", p["obfs-password"]]);
    }
    pairs = pairs.concat(tlsPairs(q, { noFp: true }));
    return { name: p.name || "", body: "hysteria2, " + p.server + ", " + String(p.port).split("-")[0] + params(pairs) };
  }
  if (type === "tuic") {
    if (p.uuid && p.password) pairs = [["uuid", p.uuid], ["password", p.password]];
    else if (p.token) pairs = [["token", p.token]];
    else return null;
    if (!q.alpn) q.alpn = "h3";
    pairs = pairs.concat(tlsPairs(q, { noFp: true }));
    return { name: p.name || "", body: (p.uuid ? "tuic-v5" : "tuic") + ", " + p.server + ", " + p.port + params(pairs) };
  }
  return null;
}

// ---------- sing-box JSON ----------
function singboxToNode(o) {
  var type = String(o.type || "").toLowerCase();
  if (!o.server || !o.server_port) return null;
  var tls = o.tls || {}, tr = o.transport || {};
  var q = {
    path: tr.path || "",
    host: (tr.headers && (tr.headers.Host || tr.headers.host)) || (Array.isArray(tr.host) ? tr.host[0] : tr.host) || "",
    serviceName: tr.service_name || "",
    sni: tls.server_name || "",
    alpn: Array.isArray(tls.alpn) ? tls.alpn.join(",") : (tls.alpn || ""),
    fp: (tls.utls && tls.utls.fingerprint) || ""
  };
  if (tls.insecure) q.allowInsecure = "1";
  var net = tr.type || "tcp", pairs, tp;
  if (type === "vless" || type === "vmess") {
    if (!o.uuid) return null;
    tp = transportPairs(net === "http" ? "xhttp" : net, q, type === "vless");
    if (tp === null) return null;
    pairs = [["username", o.uuid]];
    if (type === "vless" && o.flow) pairs.push(["flow", o.flow]);
    if (type === "vmess" && o.security && /^(chacha20-ietf-poly1305|aes-128-gcm)$/.test(o.security))
      pairs.push(["encrypt-method", o.security]);
    if (type === "vmess" && !o.alter_id) pairs.push(["vmess-aead", "true"]);
    if (type === "vless" && tls.reality && tls.reality.enabled && tls.reality.public_key) {
      pairs.push(["reality-public-key", tls.reality.public_key]);
      if (tls.reality.short_id) pairs.push(["reality-short-id", tls.reality.short_id]);
    } else if (tls.enabled) pairs.push(["tls", "true"]);
    pairs = pairs.concat(tp).concat(tlsPairs(q));
    if (type === "vmess" && UDP) pairs.push(["udp-relay", "true"]);
    return { name: o.tag || "", body: type + ", " + o.server + ", " + o.server_port + params(pairs) };
  }
  if (type === "trojan") {
    if (!o.password) return null;
    tp = transportPairs(net, q, false);
    if (tp === null) return null;
    pairs = [["password", o.password]].concat(tp).concat(tlsPairs(q));
    if (UDP) pairs.push(["udp-relay", "true"]);
    return { name: o.tag || "", body: "trojan, " + o.server + ", " + o.server_port + params(pairs) };
  }
  if (type === "shadowsocks") {
    if (!o.method || !o.password) return null;
    if (o.plugin) return null;
    pairs = [["encrypt-method", o.method], ["password", o.password]];
    if (UDP) pairs.push(["udp-relay", "true"]);
    return { name: o.tag || "", body: "ss, " + o.server + ", " + o.server_port + params(pairs) };
  }
  if (type === "hysteria2") {
    if (!o.password) return null;
    pairs = [["password", o.password]];
    if (o.server_ports && o.server_ports.length)
      pairs.push(["port-hopping", o.server_ports.join(";").replace(/:/g, "-")]);
    if (o.obfs && o.obfs.type) {
      pairs.push(["obfs", o.obfs.type]);
      if (o.obfs.password) pairs.push(["obfs-password", o.obfs.password]);
    }
    pairs = pairs.concat(tlsPairs(q, { noFp: true }));
    return { name: o.tag || "", body: "hysteria2, " + o.server + ", " + o.server_port + params(pairs) };
  }
  if (type === "tuic") {
    if (!o.uuid || !o.password) return null;
    if (!q.alpn) q.alpn = "h3";
    pairs = [["uuid", o.uuid], ["password", o.password]].concat(tlsPairs(q, { noFp: true }));
    return { name: o.tag || "", body: "tuic-v5, " + o.server + ", " + o.server_port + params(pairs) };
  }
  return null;
}

// ---------- subscription entry ----------
function parseSubscription(text) {
  text = String(text || "").replace(/^﻿/, "");
  var nodes = [], total = 0, skipped = 0;
  function push(node) {
    total++;
    if (node && node.body) nodes.push(node); else skipped++;
  }
  var trimmed = trim(text);
  if (trimmed.charAt(0) === "{") {
    try {
      var j = JSON.parse(trimmed);
      if (j && Array.isArray(j.outbounds)) {
        j.outbounds.forEach(function (o) {
          if (/^(direct|block|dns|selector|urltest|fallback)$/.test(String(o.type || ""))) return;
          push(singboxToNode(o));
        });
        return { nodes: nodes, total: total, skipped: skipped };
      }
    } catch (e) { /* fall through */ }
  }
  if (/^proxies\s*:/m.test(text)) {
    parseClashProxies(text).forEach(function (p) { push(clashToNode(p)); });
    return { nodes: nodes, total: total, skipped: skipped };
  }
  var body = text;
  if (body.indexOf("://") < 0) {
    try {
      var dec = b64Decode(body);
      if (dec.indexOf("://") >= 0) body = dec;
    } catch (e) { /* keep original */ }
  }
  body.split(/\r?\n/).forEach(function (line) {
    line = trim(line);
    if (!line || line.charAt(0) === "#") return;
    if (line.indexOf("://") < 0) { total++; skipped++; return; }
    push(parseURI(line));
  });
  return { nodes: nodes, total: total, skipped: skipped };
}
// Built-in info-node filter: airports embed fake nodes carrying traffic /
// expiry notices ("距离下次重置剩余：1天", "剩余流量…", "套餐到期…").
// Always applied on top of the EXCLUDE argument, so a stale saved EXCLUDE
// value from an older module version cannot let them through.
var INFO_NODE_RE = /距离.*重置|下次重置|重置剩余|剩余流量|流量剩余|已用流量|可用流量|总流量|套餐到期|到期时间|到期日期|过期时间|订阅到期|官网|客服|请更新订阅|更新订阅获取|expire|expiry|traffic\s*(remaining|used|left)|remaining\s*(traffic|data)/i;
function filterNodes(nodes) {
  var inc = null, exc = null;
  if (INCLUDE) inc = new RegExp(INCLUDE, "i");
  if (EXCLUDE) exc = new RegExp(EXCLUDE, "i");
  var kept = [], filtered = 0;
  nodes.forEach(function (n) {
    var name = n.name || "";
    if (INFO_NODE_RE.test(name) || (inc && !inc.test(name)) || (exc && exc.test(name))) { filtered++; return; }
    kept.push(n);
  });
  if (kept.length > MAX_NODES) { filtered += kept.length - MAX_NODES; kept = kept.slice(0, MAX_NODES); }
  return { nodes: kept, filtered: filtered };
}

// ---------- policy-path architecture (v3) ----------
// v1/v2 wrote every node line into [Proxy] via POST /v1/profiles/section:
// Surge validates the whole section, so ONE field it dislikes (real device
// 2026-12-27: client-fingerprint=safari) rejects the entire write and no
// node lands at all. v3 never writes node lines into the profile:
//   * this script also runs as an http-request script for the fake plain-
//     HTTP host vless-sub.local (no MITM: HTTPS needs decryption, plain
//     HTTP does not; [Host] maps the name to 127.0.0.1 so a missed script
//     fails closed instead of leaking to a public domain),
//   * it fetches + converts the subscription on demand and answers with a
//     Surge policy list,
//   * the profile only ever gets ONE known-valid [Proxy Group] line:
//       GROUP = select, policy-path=http://vless-sub.local/nodes.txt, ...
//   * Surge's policy-path loader skips invalid lines individually
//     (official manual: "Invalid lines are logged and skipped"), so a bad
//     node can no longer take down the whole subscription,
//   * Surge itself re-fetches policy-path every update-interval; no cron,
//     no repeated profile rewrites, no rollback dance.
var SERVE_HOST = "vless-sub.local";
var SERVE_URL = "http://" + SERVE_HOST + "/nodes.txt";
var CACHE_KEY = "vless-sub-cache-v3";
var CACHE_TTL_MS = 10 * 60 * 1000;

function buildLines(nodes) {
  var taken = { DIRECT: 1, REJECT: 1, "REJECT-DROP": 1, "REJECT-TINYGIF": 1 };
  taken[GROUP] = 1;
  var lines = [], names = [];
  nodes.forEach(function (n, idx) {
    var base = cleanName(PREFIX + (n.name || ""), "node-" + (idx + 1));
    var name = base, k = 2;
    while (taken[name]) { name = base + " " + k; k++; }
    taken[name] = 1;
    names.push(name);
    lines.push(name + " = " + n.body);
  });
  return { lines: lines, names: names };
}
function groupLine() {
  var type = /^(select|url-test|fallback|load-balance)$/.test(GROUP_TYPE) ? GROUP_TYPE : "select";
  var line = GROUP + " = " + type + ", policy-path=" + SERVE_URL +
             ", update-interval=" + UPDATE_INTERVAL;
  if (type !== "select") line += ", url=http://www.gstatic.com/generate_204, interval=600";
  if (type === "url-test") line += ", tolerance=50";
  return line;
}
function planGroup(content) {
  var lines = String(content || "").split("\n").filter(function (l) {
    var m = l.match(/^\s*([^#=]+?)\s*=/);
    return !(m && trim(m[1]) === GROUP);
  });
  while (lines.length && trim(lines[lines.length - 1]) === "") lines.pop();
  lines.push(groupLine());
  return lines.join("\n");
}
// Remove the v1/v2 marked node block from [Proxy] during migration.
function stripOldBlock(content) {
  content = String(content || "");
  var bi = content.indexOf(BEGIN), ei = content.indexOf(END);
  if (bi < 0 && ei < 0) return { content: content, removed: false };
  if (bi < 0 || ei < 0 || ei < bi) return null; // corrupt markers
  var before = content.slice(0, bi).replace(/\s+$/, "");
  var after = content.slice(ei + END.length).replace(/^\s+/, "");
  return { content: [before, after].filter(function (s) { return s !== ""; }).join("\n"),
           removed: true };
}
function guard(name, content) {
  if (/#!include/.test(content)) return name + " 含 #!include，脚本不改（防展开）";
  if (/<masked>|masked,\s*1234/.test(content)) return name + " 内容被脱敏，脚本拒绝回写（防毁凭据）";
  return "";
}

// ---------- Surge runtime ----------
function donePanel(title, content, style) {
  $done({ title: title, content: content, style: style || "info",
          icon: "antenna.radiowaves.left.and.right",
          "icon-color": style === "error" ? "#FF3B30" : style === "good" ? "#34C759" : "#0A84FF" });
}
function fmtBytes(n) {
  n = Number(n) || 0;
  if (n >= 1099511627776) return (n / 1099511627776).toFixed(2) + " TB";
  if (n >= 1073741824) return (n / 1073741824).toFixed(2) + " GB";
  if (n >= 1048576) return (n / 1048576).toFixed(1) + " MB";
  return n + " B";
}
function fmtTime(ts) {
  var d = new Date(ts);
  function p(x) { return (x < 10 ? "0" : "") + x; }
  return (d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
}
function stateText(st, extra) {
  var lines = [];
  if (extra) lines.push(extra);
  if (st) {
    lines.push("节点 " + st.ok + "/" + st.total + "（跳过 " + st.skipped + "，过滤 " + (st.filtered || 0) + "）· 组「" + st.group + "」");
    if (st.traffic) lines.push(st.traffic);
    lines.push("更新 " + fmtTime(st.ts));
  }
  return lines.join("\n");
}
function loadJSON(key) {
  try {
    var raw = $persistentStore.read(key);
    return raw ? JSON.parse(raw) : null;
  } catch (e) { return null; }
}
function saveJSON(key, obj) {
  try { return !!$persistentStore.write(JSON.stringify(obj), key); } catch (e) { return false; }
}
function fail(msg) { donePanel("机场订阅 · 失败", msg, "error"); }
function getSection(name, cb) {
  $httpAPI("GET", "/v1/profiles/section?name=" + encodeURIComponent(name), null, function (r) {
    if (!r || r.error || typeof r.content !== "string")
      return cb(r && r.error ? String(r.error) : "无响应（需 Surge iOS 6.1+ 且开启 HTTP API）", null);
    cb("", { content: r.content, revision: r.revision || "" });
  });
}
function postSection(name, content, cb) {
  getSection(name, function (err, cur) {
    if (err) return cb(err);
    if (cur.content.replace(/\s+$/, "") === content.replace(/\s+$/, "")) return cb("");
    var body = { name: name, content: content };
    if (cur.revision) body.revision = cur.revision;
    $httpAPI("POST", "/v1/profiles/section", body, function (r) {
      cb(r && r.error ? String(r.error) : "");
    });
  });
}

// Fetch + convert the subscription. cb(err, {body, info, st})
function convert(cb) {
  if (!/^https?:\/\//i.test(SUB_URL))
    return cb("先在模块参数 SUB_URL 填机场订阅链接（只存手机本地），再点面板刷新");
  var opts = { url: SUB_URL, timeout: 25, headers: { "User-Agent": UA, "Accept": "*/*" } };
  if (FETCH_POLICY) opts.policy = FETCH_POLICY;
  $httpClient.get(opts, function (error, response, data) {
    if (error) return cb("抓订阅失败：" + error + (FETCH_POLICY ? "\n当前抓取策略 " + FETCH_POLICY + "，直连不通可把 FETCH_POLICY 改成现有可用策略名或留空走规则" : ""));
    var status = response && (response.status || response.statusCode);
    if (status && (status < 200 || status >= 300)) return cb("抓订阅失败：HTTP " + status);
    var traffic = "", info = "";
    try {
      var headers = (response && response.headers) || {};
      Object.keys(headers).forEach(function (k) {
        if (k.toLowerCase() === "subscription-userinfo") info = headers[k];
      });
      if (info) {
        var kv = {};
        info.split(";").forEach(function (p) {
          var i = p.indexOf("=");
          if (i > 0) kv[trim(p.slice(0, i))] = trim(p.slice(i + 1));
        });
        var used = (Number(kv.upload) || 0) + (Number(kv.download) || 0);
        traffic = "流量 " + fmtBytes(used) + (kv.total ? " / " + fmtBytes(kv.total) : "");
        if (kv.expire && Number(kv.expire) > 0) {
          var d = new Date(Number(kv.expire) * 1000);
          traffic += " · 到期 " + d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate();
        }
      }
    } catch (e) {}
    var parsed, filtered;
    try {
      parsed = parseSubscription(data || "");
      filtered = filterNodes(parsed.nodes);
    } catch (e) { return cb("解析订阅异常：" + (e && e.message || e)); }
    if (!parsed.total) return cb("订阅里没解析到节点（可能是专属 App 登录/加密订阅，或链接不对）");
    if (!filtered.nodes.length)
      return cb("解析到 " + parsed.total + " 条，过滤后 0 个可用节点");
    var built = buildLines(filtered.nodes);
    var st = { ts: Date.now(), total: parsed.total, ok: built.names.length,
               skipped: parsed.skipped, filtered: filtered.filtered,
               group: GROUP, traffic: traffic };
    cb("", { body: built.lines.join("\n") + "\n", info: info, st: st });
  });
}

// http-request mode: answer policy-path fetches with the converted list.
function serve() {
  var url = "";
  try { url = String($request.url || ""); } catch (e) {}
  var force = /[?&]force=1/.test(url);
  var cache = loadJSON(CACHE_KEY);
  if (!force && cache && cache.body && Date.now() - cache.ts < CACHE_TTL_MS)
    return respond(cache.body, cache.info);
  convert(function (err, res) {
    if (err) {
      if (cache && cache.body) return respond(cache.body, cache.info); // stale beats empty
      return respond("# vless-sub error: " + String(err).replace(/[\r\n]+/g, " ") + "\n", "", 502);
    }
    saveJSON(CACHE_KEY, { ts: res.st.ts, body: res.body, info: res.info });
    saveJSON(STATE_KEY, res.st);
    respond(res.body, res.info);
  });
}
function respond(body, info, status) {
  var headers = { "Content-Type": "text/plain; charset=utf-8" };
  if (info) headers["subscription-userinfo"] = info;
  $done({ response: { status: status || 200, headers: headers, body: body } });
}

// Panel mode: install/repair the single policy-path group line, migrate
// away the v1/v2 [Proxy] block, then self-test the serve path end to end.
function install() {
  getSection("Proxy Group", function (e1, group) {
    if (e1) return fail("读 [Proxy Group] 失败：" + e1);
    var g = guard("[Proxy Group]", group.content);
    if (g) return fail(g);
    postSection("Proxy Group", planGroup(group.content), function (e2) {
      if (e2) return fail("写 [Proxy Group] 失败：" + e2 + "\n未改节点，检查配置是否托管/只读");
      getSection("Proxy", function (e3, proxy) {
        var note = "";
        function verify() {
          // force a fresh conversion through the same URL policy-path uses
          $httpClient.get({ url: SERVE_URL + "?force=1", timeout: 30 }, function (error, response, data) {
            var st = loadJSON(STATE_KEY);
            if (error || !data || data.charAt(0) === "#")
              return fail("策略组已写入，但本地转换自测失败：" + (error || trim(data || "空响应")) +
                          "\n确认模块已启用、脚本与重写开关已开（不用开 MITM）" + note);
            var count = data.split("\n").filter(function (l) { return trim(l) && trim(l).charAt(0) !== "#"; }).length;
            donePanel("机场订阅 · 已就绪",
                      stateText(st, "组「" + GROUP + "」policy-path 已写入，转换出 " + count +
                                " 个节点，Surge 每 " + Math.round(UPDATE_INTERVAL / 360) / 10 +
                                " 小时自动更新" + note), "good");
          });
        }
        if (e3) { note = "\n（旧节点块清理跳过：读 [Proxy] 失败）"; return verify(); }
        var stripped = stripOldBlock(proxy.content);
        if (!stripped) { note = "\n（旧标记块损坏，手动删 [Proxy] 里 vless-sub 标记行）"; return verify(); }
        if (!stripped.removed) return verify();
        if (guard("[Proxy]", proxy.content)) { note = "\n（旧节点块未清理：内容含 include/脱敏）"; return verify(); }
        postSection("Proxy", stripped.content, function (e4) {
          if (e4) note = "\n（旧节点块清理失败，不影响新组：" + e4 + "）";
          else note = "\n旧版写入的节点块已清理";
          verify();
        });
      });
    });
  });
}
function main() {
  if (MODE === "serve") return serve();
  var manual = false;
  try { manual = ($trigger === "button" || $trigger === "intent"); } catch (e) {}
  if (manual) return install();
  var st = loadJSON(STATE_KEY);
  if (!st) return donePanel("机场订阅", "填好模块参数 SUB_URL 后点右上角刷新\n写入一条 policy-path 策略组，节点本地转换\n不用开 MITM", "info");
  donePanel("机场订阅", stateText(st, "点右上角刷新重新安装/自测"), "info");
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { parseSubscription: parseSubscription, parseURI: parseURI,
                     planGroup: planGroup, groupLine: groupLine,
                     stripOldBlock: stripOldBlock, buildLines: buildLines,
                     filterNodes: filterNodes, mapFingerprint: mapFingerprint,
                     SERVE_URL: SERVE_URL, BEGIN: BEGIN, END: END };
} else {
  try { main(); }
  catch (e) {
    if (MODE === "serve") respond("# vless-sub exception: " + String(e && e.message || e).replace(/[\r\n]+/g, " ") + "\n", "", 502);
    else donePanel("机场订阅 · 异常", String(e && e.message || e), "error");
  }
}
