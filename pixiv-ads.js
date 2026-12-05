/***********************************
> 应用名称：Pixiv 去广告（Surge 版）v2
> 原作：ddgksf2013（墨鱼）pixivAds.js，2022-12-03
> 适配：小恩老弟（去混淆重写，逻辑与原作一致，逐项核对过）
> 三层处理：
>   1) oauth.secure.pixiv.net/auth/token 响应：user.is_premium 置 true，
>      App 视为高级会员（原作逻辑）；
>   2) d.socdm.com/adsv/（底栏广告位）：直接返回空 JSON，
>      广告位拿不到素材（做法来自公开去广告合集的底栏规则）；
>   3) 模块规则层另拦截 open-pixon.ads-pixiv.net（Pixiv 自有广告域名）。
> 安全：仅在本地改写/应答，不联网、不读写存储、不外传任何数据。
***********************************/

(function () {
  var url = (typeof $request !== "undefined" && $request && $request.url) || "";

  // 底栏广告位：空响应
  if (url.indexOf("d.socdm.com") !== -1) {
    $done({
      response: {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: "{}",
      },
    });
    return;
  }

  // 登录令牌：标记高级会员（逐项守卫，结构变化只跳过不报错）
  try {
    var obj = JSON.parse($response.body);
    if (obj && obj.response && obj.response.user) {
      obj.response.user.is_premium = true;
    }
    if (obj && obj.user) {
      obj.user.is_premium = true;
    }
    $done({ body: JSON.stringify(obj) });
  } catch (e) {
    $done({});
  }
})();
