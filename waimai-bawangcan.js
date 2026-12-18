// 歪麦霸王餐优惠扫描（Surge）
// 接口逻辑参考 lyrric/xiaochan 的 WmmtHttp（歪麦小程序接口）：
//  1) POST fz-gateway.waimaimingtang.com/api/api/v2/index/newServiceConfig 拉动态 RSA 密钥（固定 AES 密钥加密）
//  2) POST wmapp-api-v2.waimaimingtang.com/api/bwc/waimaimt-web-bwc/shopIndex/getShopList
//     请求体随机 AES 密钥加密、密钥 RSA 公钥加密放 encrypt-key 头；响应同理用私钥解密
// 未登录只能看前两页；MITM 抓到 token 后带登录态扫描（token 只存本机）。
// 接口未实测，需真机验证；扫描频率克制（默认每小时、最多2页）防 WAF。
(function () {
  var STORE_TOKEN = "waimai-bawangcan-token";
  var STORE_SEEN = "waimai-bawangcan-seen";
  var STORE_STATE = "waimai-bawangcan-state";
  var LEGACY_AES_KEY = "jnd674751fh6fkgu";
  var SIGN_AES_KEY = "asdf545asdf4545d";
  var CONFIG_URL = "https://fz-gateway.waimaimingtang.com/api/api/v2/index/newServiceConfig";
  var SHOP_URL = "https://wmapp-api-v2.waimaimingtang.com/api/bwc/waimaimt-web-bwc/shopIndex/getShopList";

  function parseArgs(s) {
    var o = {};
    (s || "").split("&").forEach(function (p) {
      var i = p.indexOf("=");
      if (i > 0) o[p.slice(0, i)] = decodeURIComponent(p.slice(i + 1));
    });
    return o;
  }
  var args = parseArgs(typeof $argument !== "undefined" ? $argument : "");
  var CFG = {
    enabled: args.ENABLED !== "false",
    notify: args.NOTIFY !== "false",
    lat: parseFloat(args.LAT || "23.6567"),
    lng: parseFloat(args.LNG || "116.6227"),
    city: args.CITY || "潮州市",
    radiusKm: parseFloat(args.RADIUS || "5"),
    minRebate: parseFloat(args.MIN_REBATE || "10"),
    intervalMin: parseInt(args.INTERVAL || "60", 10),
    pages: Math.min(3, Math.max(1, parseInt(args.PAGES || "2", 10))),
    force: args.FORCE === "true",
    mode: args.MODE || ""
  };
  function notify(title, sub, body) {
    if (CFG.notify && typeof $notification !== "undefined") $notification.post(title, sub || "", body || "");
  }
  function readJSON(k, d) {
    try { var v = $persistentStore.read(k); return v ? JSON.parse(v) : d; } catch (e) { return d; }
  }
  function writeJSON(k, v) { try { $persistentStore.write(JSON.stringify(v), k); } catch (e) {} }

  // ---------- 抓包：存 token ----------
  if (typeof $request !== "undefined" && $request && $request.url) {
    try {
      var h = $request.headers || {};
      var token = h.token || h.Token || h.TOKEN || "";
      if (/waimaimingtang\.com/.test($request.url) && token) {
        var old = readJSON(STORE_TOKEN, null);
        if (!old || old.token !== token) {
          writeJSON(STORE_TOKEN, { token: token, at: Date.now() });
          notify("歪麦霸王餐", "登录态抓包成功", "之后定时扫描将带登录态（token 只存本机）");
        }
      }
    } catch (e) {}
    $done({});
    return;
  }

  // ---------- 面板 ----------
  if (CFG.mode === "panel") {
    var st = readJSON(STORE_STATE, null);
    var tok = readJSON(STORE_TOKEN, null);
    var content = st
      ? "上次扫描：" + new Date(st.at).toLocaleString() + "\n结果：" + st.summary + "\n登录态：" + (tok ? "已抓包" : "未抓包（只能看前两页）")
      : "尚未扫描。手动运行「歪麦立即扫描」试一次。\n登录态：" + (tok ? "已抓包" : "未抓包（只能看前两页）");
    $done({ title: "歪麦霸王餐", content: content, style: "info" });
    return;
  }

  if (!CFG.enabled && !CFG.force) { $done({}); return; }

  // 频率门控：cron 每30分钟触发，实际按 INTERVAL 执行
  var state = readJSON(STORE_STATE, null);
  if (!CFG.force && state && Date.now() - state.at < CFG.intervalMin * 60000 - 60000) { $done({}); return; }

  // ---------- 工具：UTF8 / Base64 ----------
  function utf8Bytes(str) {
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
        var c2 = str.charCodeAt(++i);
        var cp = 0x10000 + ((c & 0x3ff) << 10) + (c2 & 0x3ff);
        out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
      } else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return out;
  }
  function utf8Str(bytes) {
    var out = "", i = 0;
    while (i < bytes.length) {
      var b = bytes[i++];
      if (b < 0x80) out += String.fromCharCode(b);
      else if ((b & 0xe0) === 0xc0) out += String.fromCharCode(((b & 31) << 6) | (bytes[i++] & 63));
      else if ((b & 0xf0) === 0xe0) out += String.fromCharCode(((b & 15) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63));
      else {
        var cp = ((b & 7) << 18) | ((bytes[i++] & 63) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63);
        cp -= 0x10000;
        out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
      }
    }
    return out;
  }
  var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  function b64encode(bytes) {
    var out = "";
    for (var i = 0; i < bytes.length; i += 3) {
      var a = bytes[i], b = i + 1 < bytes.length ? bytes[i + 1] : 0, c = i + 2 < bytes.length ? bytes[i + 2] : 0;
      out += B64[a >> 2] + B64[((a & 3) << 4) | (b >> 4)] +
        (i + 1 < bytes.length ? B64[((b & 15) << 2) | (c >> 6)] : "=") +
        (i + 2 < bytes.length ? B64[c & 63] : "=");
    }
    return out;
  }
  function b64decode(str) {
    var clean = str.replace(/[^A-Za-z0-9+/=]/g, ""), out = [];
    for (var i = 0; i < clean.length; i += 4) {
      var a = B64.indexOf(clean[i]), b = B64.indexOf(clean[i + 1]);
      var c = clean[i + 2] === "=" ? -1 : B64.indexOf(clean[i + 2]);
      var d = clean[i + 3] === "=" ? -1 : B64.indexOf(clean[i + 3]);
      out.push((a << 2) | (b >> 4));
      if (c >= 0) out.push(((b & 15) << 4) | (c >> 2));
      if (d >= 0) out.push(((c & 3) << 6) | d);
    }
    return out;
  }

  // ---------- AES（ECB/PKCS7，128/192/256） ----------
  var SBOX = [], INV_SBOX = [];
  (function () {
    function gfMul(a, b) { var r = 0; while (b) { if (b & 1) r ^= a; a = (a << 1) ^ (a & 0x80 ? 0x11b : 0); b >>= 1; } return r & 0xff; }
    function gfInv(a) { if (!a) return 0; var r = 1, base = a, e = 254; while (e) { if (e & 1) r = gfMul(r, base); base = gfMul(base, base); e >>= 1; } return r; }
    for (var i = 0; i < 256; i++) {
      var inv = gfInv(i), s = inv;
      s ^= ((inv << 1) | (inv >> 7)) & 0xff; s ^= ((inv << 2) | (inv >> 6)) & 0xff;
      s ^= ((inv << 3) | (inv >> 5)) & 0xff; s ^= ((inv << 4) | (inv >> 4)) & 0xff;
      s = (s ^ 0x63) & 0xff;
      SBOX[i] = s; INV_SBOX[s] = i;
    }
  })();
  function aesKeyExpand(key) {
    var Nk = key.length / 4, Nr = Nk + 6, w = key.slice(), rcon = 1;
    function xtime(a) { return ((a << 1) ^ (a & 0x80 ? 0x11b : 0)) & 0xff; }
    for (var i = Nk; i < 4 * (Nr + 1); i++) {
      var t = w.slice((i - 1) * 4, i * 4);
      if (i % Nk === 0) { t = [SBOX[t[1]] ^ rcon, SBOX[t[2]], SBOX[t[3]], SBOX[t[0]]]; rcon = xtime(rcon); }
      else if (Nk > 6 && i % Nk === 4) t = [SBOX[t[0]], SBOX[t[1]], SBOX[t[2]], SBOX[t[3]]];
      for (var j = 0; j < 4; j++) w.push(w[(i - Nk) * 4 + j] ^ t[j]);
    }
    return { w: w, Nr: Nr };
  }
  function aesBlock(block, exp, decrypt) {
    var s = block.slice(), Nr = exp.Nr, w = exp.w, round, i, j;
    function addRK(r) { for (i = 0; i < 16; i++) s[i] ^= w[r * 16 + i]; }
    function subBytes(inv) { for (i = 0; i < 16; i++) s[i] = inv ? INV_SBOX[s[i]] : SBOX[s[i]]; }
    function shiftRows(inv) {
      var t = s.slice();
      for (i = 0; i < 4; i++) for (j = 0; j < 4; j++) {
        var src = inv ? (j - i + 4) % 4 : (j + i) % 4;
        s[j * 4 + i] = t[src * 4 + i];
      }
    }
    function xtime(a) { return ((a << 1) ^ (a & 0x80 ? 0x11b : 0)) & 0xff; }
    function mul(a, b) { var r = 0; while (b) { if (b & 1) r ^= a; a = xtime(a); b >>= 1; } return r; }
    function mixCols(inv) {
      for (j = 0; j < 4; j++) {
        var a = s.slice(j * 4, j * 4 + 4);
        if (!inv) {
          s[j * 4] = mul(a[0], 2) ^ mul(a[1], 3) ^ a[2] ^ a[3];
          s[j * 4 + 1] = a[0] ^ mul(a[1], 2) ^ mul(a[2], 3) ^ a[3];
          s[j * 4 + 2] = a[0] ^ a[1] ^ mul(a[2], 2) ^ mul(a[3], 3);
          s[j * 4 + 3] = mul(a[0], 3) ^ a[1] ^ a[2] ^ mul(a[3], 2);
        } else {
          s[j * 4] = mul(a[0], 14) ^ mul(a[1], 11) ^ mul(a[2], 13) ^ mul(a[3], 9);
          s[j * 4 + 1] = mul(a[0], 9) ^ mul(a[1], 14) ^ mul(a[2], 11) ^ mul(a[3], 13);
          s[j * 4 + 2] = mul(a[0], 13) ^ mul(a[1], 9) ^ mul(a[2], 14) ^ mul(a[3], 11);
          s[j * 4 + 3] = mul(a[0], 11) ^ mul(a[1], 13) ^ mul(a[2], 9) ^ mul(a[3], 14);
        }
      }
    }
    if (!decrypt) {
      addRK(0);
      for (round = 1; round < Nr; round++) { subBytes(false); shiftRows(false); mixCols(false); addRK(round); }
      subBytes(false); shiftRows(false); addRK(Nr);
    } else {
      addRK(Nr);
      for (round = Nr - 1; round >= 1; round--) { subBytes(true); shiftRows(true); addRK(round); mixCols(true); }
      subBytes(true); shiftRows(true); addRK(0);
    }
    return s;
  }
  function aesEncryptB64(plain, keyStr) {
    var key = utf8Bytes(keyStr), data = utf8Bytes(plain);
    var pad = 16 - (data.length % 16);
    for (var i = 0; i < pad; i++) data.push(pad);
    var exp = aesKeyExpand(key), out = [];
    for (i = 0; i < data.length; i += 16) out = out.concat(aesBlock(data.slice(i, i + 16), exp, false));
    return b64encode(out);
  }
  function aesDecryptB64(cipherB64, keyStr) {
    var key = utf8Bytes(keyStr), data = b64decode(cipherB64);
    var exp = aesKeyExpand(key), out = [];
    for (var i = 0; i < data.length; i += 16) out = out.concat(aesBlock(data.slice(i, i + 16), exp, true));
    var pad = out[out.length - 1];
    if (pad > 0 && pad <= 16) out = out.slice(0, out.length - pad);
    return utf8Str(out);
  }

  // ---------- RSA（PKCS1 v1.5，BigInt） ----------
  function derRead(bytes, pos) {
    var tag = bytes[pos++], len = bytes[pos++];
    if (len & 0x80) { var n = len & 0x7f; len = 0; while (n--) len = (len << 8) | bytes[pos++]; }
    return { tag: tag, start: pos, end: pos + len, next: pos + len };
  }
  function bytesToBigInt(bytes) {
    var v = 0n;
    for (var i = 0; i < bytes.length; i++) v = (v << 8n) | BigInt(bytes[i]);
    return v;
  }
  function bigIntToBytes(v, len) {
    var out = new Array(len).fill(0);
    for (var i = len - 1; i >= 0 && v > 0n; i--) { out[i] = Number(v & 255n); v >>= 8n; }
    return out;
  }
  function modPow(base, exp, mod) {
    var r = 1n; base %= mod;
    while (exp > 0n) { if (exp & 1n) r = (r * base) % mod; base = (base * base) % mod; exp >>= 1n; }
    return r;
  }
  function parseRsaKey(pem, isPrivate) {
    var b64 = pem.replace(/-----[^-]+-----/g, "").replace(/\s/g, "");
    var der = b64decode(b64);
    var seq = derRead(der, 0);
    var p = seq.start, ints = [];
    if (!isPrivate) {
      // SubjectPublicKeyInfo: SEQ { SEQ alg, BIT STRING { SEQ { n, e } } }
      var alg = derRead(der, p); p = alg.next;
      var bit = derRead(der, p);
      var inner = derRead(der, bit.start + 1);
      p = inner.start;
      for (var i = 0; i < 2; i++) { var t = derRead(der, p); ints.push(bytesToBigInt(der.slice(t.start, t.end))); p = t.next; }
      return { n: ints[0], e: ints[1] };
    }
    // PKCS8: SEQ { INT version, SEQ alg, OCTET STRING { SEQ { v,n,e,d,... } } }
    var v1 = derRead(der, p); p = v1.next;
    var alg2 = derRead(der, p); p = alg2.next;
    var oct = derRead(der, p);
    var inner2 = derRead(der, oct.start);
    p = inner2.start;
    for (var j = 0; j < 4; j++) { var t2 = derRead(der, p); ints.push(bytesToBigInt(der.slice(t2.start, t2.end))); p = t2.next; }
    return { n: ints[1], e: ints[2], d: ints[3] };
  }
  function rsaEncryptB64(plainStr, publicPem) {
    var key = parseRsaKey(publicPem, false);
    var k = Math.ceil(key.n.toString(2).length / 8);
    var msg = utf8Bytes(plainStr);
    var psLen = k - msg.length - 3;
    var ps = [];
    while (ps.length < psLen) { var r = Math.floor(Math.random() * 255) + 1; ps.push(r); }
    var em = [0, 2].concat(ps, [0], msg);
    return b64encode(bigIntToBytes(modPow(bytesToBigInt(em), key.e, key.n), k));
  }
  function rsaDecryptB64(cipherB64, privatePem) {
    var key = parseRsaKey(privatePem, true);
    var k = Math.ceil(key.n.toString(2).length / 8);
    var em = bigIntToBytes(modPow(bytesToBigInt(b64decode(cipherB64)), key.d, key.n), k);
    var i = 2;
    while (i < em.length && em[i] !== 0) i++;
    return utf8Str(em.slice(i + 1));
  }

  // ---------- 接口 ----------
  function randStr(len, digitsOnly) {
    var chars = digitsOnly ? "0123456789" : "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", s = "";
    for (var i = 0; i < len; i++) s += chars[Math.floor(Math.random() * chars.length)];
    return s;
  }
  function commonHeaders(token) {
    var nonce = randStr(16, true), ts = String(Date.now());
    var h = {
      "application": "overbear_one",
      "nonce": nonce, "timestamp": ts,
      "sign": aesEncryptB64(ts + nonce, SIGN_AES_KEY),
      "city": encodeURIComponent(CFG.city),
      "appversion": "1.1.175",
      "content-type": "application/json",
      "Referer": "https://servicewechat.com/wx5762f23d920ad9e5/346/page-frame.html",
      "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.0 NetType/WIFI MiniProgramEnv/Windows"
    };
    if (token) h.token = token;
    return h;
  }
  function post(url, headers, body, cb) {
    $httpClient.post({ url: url, headers: headers, body: body, timeout: 15 }, function (err, resp, data) {
      cb(err, resp, data);
    });
  }
  function fail(msg) {
    writeJSON(STORE_STATE, { at: Date.now(), summary: "失败：" + msg });
    notify("歪麦霸王餐", "扫描失败", msg + "（接口未实测，需真机验证）");
    $done({});
  }

  var tokenObj = readJSON(STORE_TOKEN, null);
  var token = tokenObj ? tokenObj.token : "";

  // 1) 拉动态密钥
  post(CONFIG_URL, commonHeaders(token),
    JSON.stringify({ json: aesEncryptB64(JSON.stringify({ city: CFG.city }), LEGACY_AES_KEY) }),
    function (err, resp, data) {
      if (err) return fail("拉密钥网络错误 " + err);
      var outer;
      try { outer = JSON.parse(data); } catch (e) { return fail("拉密钥响应非 JSON（HTTP " + (resp && resp.status) + "）"); }
      if (outer.code !== 1 || !outer.data) return fail("拉密钥业务失败 code=" + outer.code + " " + (outer.message || ""));
      var keys;
      try { keys = JSON.parse(aesDecryptB64(outer.data, LEGACY_AES_KEY)); }
      catch (e) { return fail("密钥解密失败"); }
      if (!keys.publicKey || !keys.privateKey) return fail("密钥字段缺失");
      scanPage(keys, null, 1, []);
    });

  function scanPage(keys, scrollPageData, page, collected) {
    var params = {
      userLongitude: String(CFG.lng), userLatitude: String(CFG.lat),
      city: CFG.city, limit: 15, sortWay: "comprehensive", categoryId: "",
      shopName: null, secKillFlag: 1, signUpFlag: 2, highRebatesFlag: 0,
      noCommentFlag: 0, takeawayPlatform: "", userTypes: [1, 2, 3],
      packageType: "", scrollPageData: scrollPageData, threeKmFlag: "", tabType: "bwc"
    };
    var aesKey = randStr(32, false);
    var headers = commonHeaders(token);
    try { headers["encrypt-key"] = rsaEncryptB64(b64encode(utf8Bytes(aesKey)), keys.publicKey); }
    catch (e) { return fail("RSA 加密失败（Surge JS 引擎可能不支持 BigInt）"); }
    post(SHOP_URL, headers, aesEncryptB64(JSON.stringify(params), aesKey), function (err, resp, data) {
      if (err) return fail("门店列表网络错误 " + err);
      var plain = data;
      var respKey = resp && resp.headers && (resp.headers["encrypt-key"] || resp.headers["Encrypt-Key"]);
      if (respKey) {
        try {
          var respAesKey = utf8Str(b64decode(rsaDecryptB64(respKey, keys.privateKey)));
          plain = aesDecryptB64(data, respAesKey);
        } catch (e) { return fail("响应解密失败"); }
      }
      var json;
      try { json = JSON.parse(plain); } catch (e) { return fail("门店响应非 JSON（HTTP " + (resp && resp.status) + "）"); }
      if (json.code !== 200) return fail("门店接口 code=" + json.code + " " + (json.msg || ""));
      var list = (json.data && json.data.data) || [];
      collected = collected.concat(parseShops(list));
      var nextScroll = json.data && json.data.scrollPageData;
      if (page < CFG.pages && nextScroll && list.length) {
        setTimeout(function () { scanPage(keys, nextScroll, page + 1, collected); }, 1500);
      } else finish(collected);
    });
  }

  function parseDistanceKm(s) {
    if (!s) return null;
    var m = String(s).match(/([\d.]+)\s*(km|公里|m|米)/i);
    if (!m) return null;
    var v = parseFloat(m[1]);
    return /km|公里/i.test(m[2]) ? v : v / 1000;
  }
  function parseShops(list) {
    var out = [];
    list.forEach(function (item) {
      var distKm = parseDistanceKm(item.distance);
      (item.overbearfoodList || []).forEach(function (sku) {
        var rebate = null, full = null;
        if (sku.maxGradeRebate) {
          full = parseFloat(sku.maxGradeRebate.fullMoney);
          rebate = parseFloat(sku.maxGradeRebate.rebateMoney) - parseFloat(sku.vipCompensationMoney || 0);
        } else if (sku.maxReturnMoney != null) {
          rebate = parseFloat(sku.maxReturnMoney);
        }
        out.push({
          id: String(sku.id || item.id),
          name: item.shopName || "未知门店",
          distKm: distKm, distance: item.distance || "",
          rebate: rebate, full: full,
          left: sku.surplusNumber,
          platform: sku.takeawayPlatform || ""
        });
      });
    });
    return out;
  }

  function finish(all) {
    var good = all.filter(function (s) {
      return s.rebate != null && s.rebate >= CFG.minRebate &&
        (s.distKm == null || s.distKm <= CFG.radiusKm) &&
        (s.left == null || s.left > 0);
    }).sort(function (a, b) { return b.rebate - a.rebate; });

    var seen = readJSON(STORE_SEEN, {});
    var fresh = good.filter(function (s) { return !seen[s.id]; });
    var now = Date.now();
    good.forEach(function (s) { seen[s.id] = now; });
    // 清理 3 天前的去重记录
    Object.keys(seen).forEach(function (k) { if (now - seen[k] > 3 * 86400000) delete seen[k]; });
    writeJSON(STORE_SEEN, seen);

    var summary = "扫到 " + all.length + " 个活动，好单 " + good.length + " 个，新单 " + fresh.length + " 个" +
      (token ? "" : "（未登录，仅前两页）");
    writeJSON(STORE_STATE, { at: now, summary: summary });

    if (fresh.length) {
      var lines = fresh.slice(0, 5).map(function (s) {
        return "• " + s.name + " 返¥" + s.rebate.toFixed(1) +
          (s.full ? "（满¥" + s.full + "）" : "") +
          (s.distance ? " " + s.distance : "") +
          (s.left != null ? " 剩" + s.left : "");
      });
      notify("歪麦霸王餐 · " + fresh.length + " 个新好单",
        CFG.city + " " + CFG.radiusKm + "km 内 · 返利≥¥" + CFG.minRebate,
        lines.join("\n") + (fresh.length > 5 ? "\n…共 " + fresh.length + " 个，打开歪麦看" : ""));
    } else if (CFG.force) {
      notify("歪麦霸王餐", "扫描完成", summary);
    }
    $done({});
  }
})();
