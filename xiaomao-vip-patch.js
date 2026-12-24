/**
 * XiaoMao vip_patch · 参数化版（Surge 模块 #!arguments 驱动，免改代码）
 * 原脚本：https://github.com/xiaomaoJT/QxScript/blob/main/rewrite/script/js/vip_patch.js
 * 说明：把原版写在代码里的 RULES 改成读 Surge 模块参数；
 *       仅在响应为 JSON 时改写，非 JSON 自动放行，不破坏二进制流。
 */

//==================== 参数解析 ====================
const ARG = {};
(function () {
  const raw = typeof $argument !== 'undefined' ? String($argument == null ? '' : $argument) : '';
  raw.split('&').forEach(function (kv) {
    const i = kv.indexOf('=');
    if (i > 0) {
      const k = kv.slice(0, i).trim();
      try { ARG[k] = decodeURIComponent(kv.slice(i + 1)); } catch (e) { ARG[k] = kv.slice(i + 1); }
    }
  });
})();

function argStr(k, d) {
  const v = ARG[k];
  return v == null || String(v).trim() === '' ? d : String(v).trim();
}
function argList(k) {
  const v = argStr(k, '');
  return v ? v.split(/[,\n]/).map(function (x) { return x.trim(); }).filter(Boolean) : [];
}
function argBool(k, d) {
  const v = argStr(k, '');
  return v === '' ? d : /^(1|true|yes|on)$/i.test(v);
}
function argInt(k, d) {
  const n = parseInt(argStr(k, ''), 10);
  return isNaN(n) ? d : n;
}

const HOSTS = argList('HOSTS');
const PATH_RAW = argStr('VIP_PATH', '');
const VIP_FIELDS = argList('VIP_FIELDS');
const TIME_FIELDS = argList('VIP_TIME_FIELDS');
const LEVEL_FIELDS = argList('VIP_LEVEL_FIELDS');
const DELETE_FIELDS = argList('VIP_DELETE_FIELDS');
const NOTIFY = argBool('NOTIFY', true);
const DISCOVERY = argBool('DISCOVERY', false);
const TIME_VALUE = argStr('VIP_TIME_VALUE', '2099-12-31');
const LEVEL_VALUE = argInt('VIP_LEVEL_VALUE', 9);
const WHOLE = argStr('VIP_WHOLE_JSON', '');

//==================== 工具 ====================
function matchHost(ruleHost, host) {
  if (ruleHost === '*') return true;
  if (ruleHost.indexOf('*.') === 0) {
    const suffix = ruleHost.slice(1);
    return host === suffix.slice(1) || host.endsWith(suffix);
  }
  if (ruleHost.indexOf('*') >= 0) {
    const re = new RegExp('^' + ruleHost.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^.]*') + '$');
    return re.test(host);
  }
  return host === ruleHost;
}

function patchByKey(node, key, fn, depth) {
  if (!node || typeof node !== 'object' || depth > 8) return 0;
  let n = 0;
  if (Array.isArray(node)) {
    node.forEach(function (v) { n += patchByKey(v, key, fn, depth + 1); });
    return n;
  }
  for (const k of Object.keys(node)) {
    if (k === key && typeof node[k] !== 'object') {
      node[k] = fn(node[k]);
      n++;
    }
    if (node[k] && typeof node[k] === 'object') n += patchByKey(node[k], key, fn, depth + 1);
  }
  return n;
}

function delByKey(node, key, depth) {
  if (!node || typeof node !== 'object' || depth > 8) return 0;
  let n = 0;
  if (Array.isArray(node)) {
    node.forEach(function (v) { n += delByKey(v, key, depth + 1); });
    return n;
  }
  for (const k of Object.keys(node)) {
    if (k === key) { delete node[k]; n++; continue; }
    if (node[k] && typeof node[k] === 'object') n += delByKey(node[k], key, depth + 1);
  }
  return n;
}

function timeStampFn(ref) {
  const t = new Date(String(TIME_VALUE).replace(/-/g, '/')).getTime();
  const base = isNaN(t) ? null : Math.floor(t / 1000);
  return function (v) {
    if (typeof v !== 'number') return v;
    if (base === null) return v;
    return String(v).length >= 13 ? base * 1000 : base;
  };
}

//==================== 主流程 ====================
const url = $request.url;
let host = ((url.match(/^https?:\/\/([^\/?#]+)/) || [])[1] || url).split(':')[0];
const reqPath = (url.match(/^https?:\/\/[^\/?#]+([^?#]*)/) || [0, '/'])[1] || '/';

if (!HOSTS.length) {
  console.log('[vip_patch] 未配置 HOSTS，已静默放行');
} else if (!HOSTS.some(function (h) { return matchHost(h, host); })) {
  console.log('[vip_patch] 非目标域名，放行：' + host);
} else {
  let pathHit = true;
  if (PATH_RAW) {
    try { pathHit = new RegExp(PATH_RAW, 'i').test(url); } catch (e) { pathHit = url.indexOf(PATH_RAW) >= 0; }
  }
  if (!pathHit) {
    if (DISCOVERY) console.log('[vip_patch 发现] 域名命中、路径未命中：' + reqPath + '（把 VIP_PATH 改成 ' + reqPath.replace(/\/[^\/]*$/, '') + ' 可覆盖）');
  } else {
    run();
  }
}

function run() {
  if (WHOLE) {
    console.log('[vip_patch] 整体替换响应');
    $done({ body: WHOLE });
    return;
  }

  let obj = null;
  try {
    obj = JSON.parse($response.body);
  } catch (e) {
    console.log('[vip_patch] 非 JSON 响应，放行');
    return;
  }
  if (!obj || typeof obj !== 'object') {
    console.log('[vip_patch] 响应不是对象，放行');
    return;
  }

  const changes = [];
  const setTime = timeStampFn();

  VIP_FIELDS.forEach(function (k) {
    const n = patchByKey(obj, k, function () { return true; }, 0);
    if (n) changes.push(k + '→true (' + n + ')');
  });

  TIME_FIELDS.forEach(function (k) {
    const n = patchByKey(obj, k, setTime, 0);
    if (n) changes.push(k + '→' + TIME_VALUE + ' (' + n + ')');
  });

  LEVEL_FIELDS.forEach(function (k) {
    const n = patchByKey(obj, k, function () { return LEVEL_VALUE; }, 0);
    if (n) changes.push(k + '→' + LEVEL_VALUE + ' (' + n + ')');
  });

  DELETE_FIELDS.forEach(function (k) {
    const n = delByKey(obj, k, 0);
    if (n) changes.push(k + ' 已删除 (' + n + ')');
  });

  if (changes.length) {
    console.log('[vip_patch] ' + host + ' 改写：\n  ' + changes.join('\n  '));
    if (NOTIFY) $notify('vip_patch · 已改写', host, changes.join('\n').slice(0, 900));
    $done({ body: JSON.stringify(obj) });
  } else {
    console.log('[vip_patch] ' + host + ' 无字段命中（响应结构与 VIP_FIELDS / VIP_TIME_FIELDS 不匹配）');
  }
}
