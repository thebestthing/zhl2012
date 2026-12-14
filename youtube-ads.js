// YouTube 去广告（Surge 响应改写脚本）
// 原理参考社区成熟方案（Maasea/sgmodule、app2smile/rules、ConnersHua/RuleGo 的
// YouTube 模块思路）：YouTube 广告与正片同源下发，域名拦截无效，只能在
// youtubei 接口响应里删除广告字段。本脚本为自写干净实现，仅做本地 JSON
// 响应改写：不联网、不外发数据、不伪造 Premium。
// 局限：iOS App 多数接口走 protobuf 二进制，本脚本识别到非 JSON 响应会原样
// 放行（不破坏播放）；服务端硬插广告（SSAI/SABR）任何客户端脚本都去不掉。

const AD_KEYS = new Set([
  "adPlacements",
  "playerAds",
  "adSlots",
  "adBreakHeartbeatParams",
  "adBreakParams",
  "adPlacementRenderer",
  "instreamAdPlayerOverlayRenderer",
  "adPlayerOverlayRenderer",
  "promotedVideoRenderer",
  "promotedSparklesWebRenderer",
  "promotedSparklesTextSearchRenderer",
  "searchPyvRenderer",
  "adSlotRenderer",
  "inFeedAdLayoutRenderer",
  "statementBannerRenderer",
  "mealbarPromoRenderer",
  "backgroundPromoRenderer",
]);

// 数组元素若是广告 renderer 容器（只有一个广告键），整项移除
function isAdItem(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return false;
  const keys = Object.keys(item);
  return keys.length === 1 && AD_KEYS.has(keys[0]);
}

function clean(node) {
  if (Array.isArray(node)) {
    const kept = [];
    for (const item of node) {
      if (isAdItem(item)) continue;
      kept.push(clean(item));
    }
    return kept;
  }
  if (node && typeof node === "object") {
    for (const key of Object.keys(node)) {
      if (AD_KEYS.has(key)) {
        delete node[key];
      } else {
        node[key] = clean(node[key]);
      }
    }
    return node;
  }
  return node;
}

function main() {
  const body = $response.body;
  if (!body || typeof body !== "string") return $done({});
  const trimmed = body.trimStart();
  // 非 JSON（protobuf 二进制等）原样放行，绝不破坏播放
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return $done({});
  let data;
  try {
    data = JSON.parse(body);
  } catch (e) {
    return $done({});
  }
  const before = body.length;
  const cleaned = clean(data);
  const out = JSON.stringify(cleaned);
  if (out.length === before) return $done({});
  return $done({ body: out });
}

try {
  main();
} catch (e) {
  $done({});
}
