/**
 * Reven · Surge 版
 * 适配自 Stash 覆写 Reven.stoverride / Loon 插件 reven.lpx（jsforbaby）
 *
 * 作用：把 RevenueCat / Superwall / Adapty 的 API 请求透明转发到 reven 服务，
 *       由服务端返回解锁后的订阅数据。
 *
 * Surge 参数（$argument）：{"bypass":"-","strategy":"auto"}
 * 兼容旧格式：Bypass=x&Strategy=y / [x,y] / 纯字符串
 *
 * 与原版的差异：
 *   1. 转发时剔除 host / content-length / accept-encoding / connection，
 *      否则把 api.revenuecat.com 的 Host 头发给 workers.dev 会让 Workers 路由错乱。
 *   2. 响应头剔除 content-length / content-encoding / transfer-encoding / etag，
 *      长度交给 Surge 引擎重算，不手写 Content-Length。
 *   3. 转发失败不再伪造 500，直接 $done({}) 放行真实请求，避免 App 接口整体不可用。
 *   4. URL 已带查询串时用 & 拼接，不再拼出两个 ?。
 */

(function () {
  var ENDPOINT = 'https://reven.jsforbaby.workers.dev/reven';
  var HOSTS = [
    'api.revenuecat.com',
    'api.rc-backup.com',
    'rc.visionarytech.ltd',
    'revenue.cuto.app',
    'proxy.linearity.io',
    'subscriptions-api.superwall.com',
    'api.adapty.io'
  ];
  var STRATEGIES = ['auto', 'lifetime_sub', 'year', 'month', 'all'];

  function safeDecode(s) {
    try {
      return decodeURIComponent(s);
    } catch (e) {
      return s;
    }
  }

  function parseArgument(raw) {
    var out = { bypass: '-', strategy: 'auto' };
    if (raw === undefined || raw === null || raw === '') return out;

    if (typeof raw === 'object') {
      var b = raw.bypass !== undefined ? raw.bypass : raw.Bypass;
      var s = raw.strategy !== undefined ? raw.strategy : raw.Strategy;
      if (b !== undefined && b !== null) out.bypass = String(b);
      if (s !== undefined && s !== null) out.strategy = String(s);
      if (Array.isArray(raw)) {
        if (raw.length > 0) out.bypass = String(raw[0]);
        if (raw.length > 1) out.strategy = String(raw[1]);
      }
      return out;
    }

    var str = String(raw).trim();

    // JSON 对象
    if (str.charAt(0) === '{') {
      try {
        return parseArgument(JSON.parse(str));
      } catch (e) {
        /* 落到下面的字符串解析 */
      }
    }

    // Bypass=x&Strategy=y
    if (/bypass\s*=|strategy\s*=/i.test(str)) {
      var bm = str.match(/bypass\s*=\s*([^&]*)/i);
      var sm = str.match(/strategy\s*=\s*([^&]*)/i);
      if (bm && bm[1]) out.bypass = safeDecode(bm[1]);
      if (sm && sm[1]) out.strategy = safeDecode(sm[1]).toLowerCase();
      return out;
    }

    // [Bypass, Strategy] / [Filebar, XXX, YYYY, auto]
    if (str.charAt(0) === '[' && str.charAt(str.length - 1) === ']') {
      var parts = str
        .slice(1, -1)
        .split(',')
        .map(function (s) { return s.trim(); })
        .filter(function (s) { return s.length > 0; });
      if (parts.length === 1) {
        out.bypass = parts[0];
      } else if (parts.length > 1) {
        var last = parts[parts.length - 1].toLowerCase();
        if (STRATEGIES.indexOf(last) >= 0) {
          out.strategy = last;
          out.bypass = parts.slice(0, -1).join(',');
        } else {
          out.bypass = parts.join(',');
        }
      }
      return out;
    }

    out.bypass = str;
    return out;
  }

  function pickHost(url) {
    for (var i = 0; i < HOSTS.length; i++) {
      var prefix = 'https://' + HOSTS[i] + '/';
      if (url.indexOf(prefix) === 0) {
        return { host: HOSTS[i], rest: url.slice(prefix.length) };
      }
    }
    return null;
  }

  // 转发前要剔除的请求头（小写）
  var DROP_REQUEST = {
    host: 1,
    'content-length': 1,
    'content-encoding': 1,
    'accept-encoding': 1,
    connection: 1,
    'keep-alive': 1,
    'proxy-connection': 1,
    te: 1,
    'transfer-encoding': 1
  };
  // 回包时要剔除的响应头（小写），长度与压缩交回引擎
  var DROP_RESPONSE = {
    'content-length': 1,
    'content-encoding': 1,
    'transfer-encoding': 1,
    connection: 1,
    'keep-alive': 1,
    etag: 1,
    digest: 1,
    'content-md5': 1
  };

  var cfg = parseArgument(typeof $argument === 'undefined' ? '' : $argument);
  var matched = pickHost(String($request.url || ''));

  if (!matched) {
    $done({});
    return;
  }

  var rest = matched.rest;
  var target =
    ENDPOINT +
    '/' +
    matched.host +
    '/' +
    rest +
    (rest.indexOf('?') >= 0 ? '&' : '?') +
    'bypass=' +
    encodeURIComponent(cfg.bypass) +
    '&strategy=' +
    encodeURIComponent(cfg.strategy);

  var headers = {};
  var srcHeaders = $request.headers || {};
  for (var k in srcHeaders) {
    if (!Object.prototype.hasOwnProperty.call(srcHeaders, k)) continue;
    if (DROP_REQUEST[k.toLowerCase()]) continue;
    headers[k] = srcHeaders[k];
  }

  var method = String($request.method || 'GET').toLowerCase();
  var send = $httpClient[method];
  if (typeof send !== 'function') {
    $done({});
    return;
  }

  var options = {
    url: target,
    headers: headers,
    timeout: 10,
    'auto-redirect': true
  };
  if ($request.body !== undefined && $request.body !== null && $request.body !== '') {
    options.body = $request.body;
  }

  send.call($httpClient, options, function (error, response, data) {
    // 转发失败：放行真实请求，宁可这次没解锁，也不把 App 接口打成 500
    if (error || !response) {
      console.log('reven: upstream failed, passthrough -> ' + (error || 'no response'));
      $done({});
      return;
    }

    var outHeaders = {};
    var respHeaders = response.headers || {};
    for (var h in respHeaders) {
      if (!Object.prototype.hasOwnProperty.call(respHeaders, h)) continue;
      if (DROP_RESPONSE[h.toLowerCase()]) continue;
      outHeaders[h] = respHeaders[h];
    }

    var status = response.status || response.statusCode || 200;
    var body = data === undefined || data === null ? '' : data;

    $done({
      response: {
        status: status,
        headers: outHeaders,
        body: body
      }
    });
  });
})();
