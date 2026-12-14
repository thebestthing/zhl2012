// YouTube 去广告 v2：initplayback（Onesie）处理
// App 有时会走 googlevideo initplayback 加密通道拿 player 响应（UMP 格式），
// 绕过 youtubei/v1/player，广告字段删不到。对带 ack 参数的 initplayback
// 请求直接回空响应，App 会退回 youtubei/v1/player（社区模块的公开兜底做法），
// 那条响应由 youtube-ads.js 删除广告字段。不联网、不外发数据。
try {
  $done({ response: { status: 200, headers: { "Content-Type": "text/plain" }, body: new Uint8Array(0) } });
} catch (e) {
  $done({});
}
