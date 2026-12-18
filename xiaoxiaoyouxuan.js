// 晓晓优选每日任务（Surge）
// 抓包：打开晓晓优选 App 点「我的」，捕获 xx-token 存本机 $persistentStore，不外传
// 定时：签到(taskId=1) + 分享(taskId=2) + 看视频(taskId=3)，赚能量兑券
// 接口参考 fmz200/wool_scripts xxyx_signin.js（2025-05）与 Sliverkiss 晓晓优选脚本说明；未真机实测
const KEY = "xxyx_accounts";
const API = "https://xxyx-client-api.xiaoxiaoyouxuan.com";
const args = {};
(typeof $argument === "string" ? $argument : "").split("&").forEach(kv => {
  const [k, v] = kv.split("="); if (k) args[k] = decodeURIComponent(v || "");
});
const ENABLED = args.ENABLED !== "false";
const NOTIFY = args.NOTIFY !== "false";
function notify(t, s, b) { if (NOTIFY) $notification.post(t, s || "", b || ""); }
function load() { try { return JSON.parse($persistentStore.read(KEY) || "[]"); } catch (e) { return []; } }
function save(a) { $persistentStore.write(JSON.stringify(a), KEY); }
function headers(token) {
  return {
    "xx-time": String(Date.now()), "xx-token": token, "xx-version": "30705",
    "xx-platform": "ios", "xx-device-manufacture": "Apple",
    "User-Agent": "XiaoXiaoYouXuan/30705 CFNetwork/3896.300.71.2.4 Darwin/27.3.0",
    "Content-Type": "application/json;charset=utf-8"
  };
}
function req(method, url, token, body) {
  return new Promise(resolve => {
    const opt = { url, headers: headers(token), timeout: 15 };
    if (body !== undefined) opt.body = body;
    $httpClient[method](opt, (err, resp, data) => {
      if (err) return resolve(null);
      try { resolve(JSON.parse(data)); } catch (e) { resolve(null); }
    });
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

if (typeof $request !== "undefined" && $request.headers) {
  // 抓包模式：http-request，捕获 xx-token
  const h = $request.headers;
  const token = h["xx-token"] || h["Xx-Token"] || h["XX-TOKEN"];
  if (token) {
    const accts = load();
    if (!accts.some(a => a.token === token)) {
      accts.push({ token, at: Date.now() });
      save(accts);
      notify("晓晓优选", "抓包成功 ✅", "已保存账号（共 " + accts.length + " 个），定时任务将自动签到做任务");
    }
  }
  $done({});
} else if (args.MODE === "panel") {
  const accts = load();
  const last = $persistentStore.read("xxyx_last") || "尚未运行";
  $done({ title: "晓晓优选", content: "已抓包账号：" + accts.length + " 个\n上次结果：" + last, style: accts.length ? "good" : "alert" });
} else {
  (async () => {
    if (!ENABLED) { $done(); return; }
    const accts = load();
    if (!accts.length) { notify("晓晓优选", "未抓包", "打开晓晓优选 App 点「我的」完成抓包"); $done(); return; }
    const lines = [];
    for (let i = 0; i < accts.length; i++) {
      const token = accts[i].token;
      let energy = 0, done = [];
      const list = await req("get", API + "/client/energy/mall/getTaskList?platform=ios", token);
      if (!list || !list.success) { lines.push("账号" + (i + 1) + "：任务列表失败（登录可能失效，重新打开 App「我的」抓包）"); continue; }
      for (const task of (list.data || [])) {
        if (task.taskId === 1) {
          const r = await req("post", API + "/client/energy/mall/v2/signIn", token, "{}");
          if (r && r.success) { energy += task.energyBase || 0; done.push("签到"); }
        } else if (task.taskId === 2 || task.taskId === 3) {
          let remain = (task.dailyCount || 0) - (task.completedTimes || 0);
          let ok = 0;
          while (remain-- > 0) {
            const r = await req("post", API + "/client/energy/mall/completeTask/" + task.taskId + "?", token,
              JSON.stringify({ taskId: task.taskId, platform: "ios" }));
            if (r && r.success) { ok++; energy += task.energyBase || 0; }
            await sleep(800);
          }
          if (ok) done.push((task.taskName || ("任务" + task.taskId)) + "×" + ok);
        }
      }
      lines.push("账号" + (i + 1) + "：" + (done.join("、") || "无可做任务") + "，+" + energy + " 能量");
    }
    const msg = lines.join("\n");
    $persistentStore.write(new Date().toLocaleString("zh-CN") + " " + msg, "xxyx_last");
    notify("晓晓优选每日任务", "", msg);
    $done();
  })();
}
