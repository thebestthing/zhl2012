/***********************************
> 应用名称：Pixiv 去广告（Surge 版）
> 原作：ddgksf2013（墨鱼）pixivAds.js，2022-12-03，针对 Pixiv 7.14.9
> 适配：小恩老弟（去混淆重写，逻辑与原作一致，逐项核对过）
> 原理：拦截 oauth.secure.pixiv.net/auth/token 的响应，
>       把 user.is_premium 置为 true，App 视为高级会员，底部广告消失。
> 安全：仅在本地改写响应，不联网、不读写存储、不外传任何数据。
> 说明：原脚本两处赋值无守卫，响应结构变化时会整脚本报错失效；
>       本版逐项守卫，结构变了只跳过该项，不影响正常登录。
***********************************/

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
