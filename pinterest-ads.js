/***********************************
> 应用名称：Pinterest 去广告（Surge 版）
> 原作：sontt9/CoSN 的 pinterest.js（已逐行核查：只过滤响应 JSON，
>   不联网、不读写存储、不发通知）
> 适配：小恩老弟（重写组织结构，判定字段与覆盖接口与原作一致）
> 原理：Pinterest App 的广告是混在信息流里的「推广 Pin」，由
>   api.pinterest.com 的 v3 接口下发，带有明确的推广标记字段。
>   本脚本在响应里把带标记的内容剔除，其余原样放行；解析失败
>   或没有广告时返回原始响应，不影响正常使用。
> 覆盖接口：主页信息流、搜索、画板灵感流、相关推荐、Shuffles。
***********************************/

(function () {
  var url = (typeof $request !== "undefined" && $request && $request.url) || "";
  var TARGET =
    /^https:\/\/api\.pinterest\.com\/v3\/(?:feeds\/home|search\/tab|boards\/[^/]+\/ideas\/feed|pins\/[^/]+\/related\/modules|users\/me\/shuffles)\/(?:\?|$)/;

  function isPromoted(item) {
    if (!item || typeof item !== "object") return false;
    if (
      item.is_promoted === true ||
      item.is_shopping_ad === true ||
      item.promoted_is_removable === true ||
      item.promoted_is_lead_ad === true ||
      item.promoted_is_max_video === true ||
      item.promoted_is_catalog_carousel_ad === true
    ) {
      return true;
    }
    // 推广容器：推荐理由标明是广告，或整个画板是广告专用
    if (item.recommendation_reason && item.recommendation_reason.reason === "PROMOTED_PIN") {
      return true;
    }
    if (item.type === "pin" && item.board && item.board.is_ads_only === true) {
      return true;
    }
    return false;
  }

  // 递归清理已知内容集合；story 容器被掏空后一并丢弃
  function sanitize(value, stats) {
    if (Array.isArray(value)) {
      var out = [];
      for (var i = 0; i < value.length; i++) {
        var item = value[i];
        if (isPromoted(item)) {
          stats.removed += 1;
          continue;
        }
        var before =
          item && Array.isArray(item.objects) ? item.objects.length : 0;
        var cleaned = sanitize(item, stats);
        if (
          cleaned &&
          typeof cleaned === "object" &&
          cleaned.type === "story" &&
          Array.isArray(cleaned.objects) &&
          cleaned.objects.length === 0 &&
          before > 0
        ) {
          stats.removed += 1;
          continue;
        }
        out.push(cleaned);
      }
      return out;
    }
    if (value && typeof value === "object") {
      var keys = ["objects", "items", "pins", "modules"];
      for (var k = 0; k < keys.length; k++) {
        if (Object.prototype.hasOwnProperty.call(value, keys[k])) {
          value[keys[k]] = sanitize(value[keys[k]], stats);
        }
      }
    }
    return value;
  }

  try {
    if (!TARGET.test(url)) {
      $done({});
      return;
    }
    var body = $response.body;
    var obj = JSON.parse(body);
    if (!obj || !Array.isArray(obj.data)) {
      $done({});
      return;
    }
    var stats = { removed: 0 };
    obj.data = sanitize(obj.data, stats);
    if (stats.removed > 0) {
      console.log("Pinterest 去广告：移除推广内容 " + stats.removed + " 条");
      $done({ body: JSON.stringify(obj) });
    } else {
      $done({});
    }
  } catch (e) {
    $done({});
  }
})();
