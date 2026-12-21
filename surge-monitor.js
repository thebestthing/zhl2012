// Surge Monitor + Tailscale clean-room replica.
// panel=memory : Surge traffic / requests / uptime via $httpAPI (internal).
// default      : Tailscale devices via official API with user token (phone-local).
// argument=record on engine-started/profile-reloaded records start time.
function arg(k,d){var m=String(typeof $argument!=="undefined"?$argument:"").match(new RegExp("(?:^|&)"+k+"=([^&]*)"));return m?decodeURIComponent(m[1]):d;}
var RAW=String(typeof $argument!=="undefined"?$argument:"");
function fmtBytes(n){n=Number(n)||0;var u=["B","KB","MB","GB","TB"],i=0;while(n>=1024&&i<4){n/=1024;i++;}return n.toFixed(i?1:0)+" "+u[i];}
function fmtDur(s){s=Math.max(0,Math.floor(s));var d=Math.floor(s/86400),h=Math.floor(s%86400/3600),m=Math.floor(s%3600/60);return (d?d+"天 ":"")+h+"时"+m+"分";}
function done(title,content,style){$done({title:title,content:content,style:style||"info",icon:"gauge.with.dots.needle.33percent","icon-color":"#0A84FF"});}
if(RAW==="record"||/(^|&)record(&|$)/.test(RAW)){
  try{$persistentStore.write(String(Date.now()),"surge-monitor-start");}catch(e){}
  $done({});
} else if(arg("panel","")==="memory"){
  var start=0;try{start=Number($persistentStore.read("surge-monitor-start"))||0;}catch(e){}
  $httpAPI("GET","/v1/traffic",null,function(t){
    $httpAPI("GET","/v1/requests/recent",null,function(r){
      var lines=[];
      if(start)lines.push("运行时长 "+fmtDur((Date.now()-start)/1000));
      var tr=(t&&(t.traffic||t))||{};
      var up=tr.upload||tr.up||tr.totalUpload, down=tr.download||tr.down||tr.totalDownload;
      if(up!==undefined||down!==undefined)lines.push("流量 ↑"+fmtBytes(up)+" ↓"+fmtBytes(down));
      var reqs=(r&&(r.requests||r.recent||r))||[];
      if(Array.isArray(reqs)){
        var active=reqs.filter(function(x){return x&&(x.active||x.status==="active"||!x.completed);}).length;
        lines.push("近期请求 "+reqs.length+" · 活跃 "+active);
        var byPolicy={};
        reqs.forEach(function(x){var p=(x&&(x.policyName||x.policy))||"";if(p)byPolicy[p]=(byPolicy[p]||0)+1;});
        var top=Object.keys(byPolicy).sort(function(a,b){return byPolicy[b]-byPolicy[a];}).slice(0,3);
        if(top.length)lines.push("策略 "+top.map(function(p){return p+"×"+byPolicy[p];}).join(" · "));
      }
      if(!lines.length)lines.push("读不到 Surge 状态（需开启 HTTP API 与 MCP）");
      done("Surge Monitor",lines.join("\n"));
    });
  });
} else {
  var tailnet=arg("tailnet","-"), key=arg("apikey","");
  var maxV=parseInt(arg("max_visible","5"),10)||5;
  var hideDup=arg("hide_dup","true")==="true", cleanDup=arg("clean_dup","false")==="true";
  var dryRun=arg("dry_run","false")==="true", minOff=parseFloat(arg("min_offline_hours","24"))||24;
  var showIp=arg("show_ip","true")==="true";
  if(!key||key.indexOf("xxx")>=0){done("Tailscale","请在模块参数填 API_KEY（tskey-api- 开头）","error");}
  else{
    var url="https://api.tailscale.com/api/v2/tailnet/"+encodeURIComponent(tailnet)+"/devices?fields=all";
    $httpClient.get({url:url,headers:{Authorization:"Bearer "+key},timeout:20},function(err,resp,data){
      if(err)return done("Tailscale","请求失败："+err,"error");
      var j;try{j=JSON.parse(data);}catch(e){return done("Tailscale","响应解析失败 HTTP "+(resp&&resp.status),"error");}
      if(!j.devices)return done("Tailscale","API 错误："+(j.message||JSON.stringify(j).slice(0,120)),"error");
      var devs=j.devices.slice().sort(function(a,b){return String(b.lastSeen||"").localeCompare(String(a.lastSeen||""));});
      var now=Date.now(), seen={}, dups=[];
      devs.forEach(function(d){
        var name=String(d.hostname||d.name||"").toLowerCase().replace(/-\d+$/,"");
        if(seen[name])dups.push(d);else seen[name]=d;
      });
      var online=devs.filter(function(d){return d.lastSeen&&(now-new Date(d.lastSeen).getTime())<5*60*1000;}).length;
      var lines=["设备 "+devs.length+" · 在线(5分内) "+online+(dups.length?" · 重复 "+dups.length:"")];
      var shown=0;
      devs.forEach(function(d){
        if(shown>=maxV)return;
        var isDup=dups.indexOf(d)>=0;
        if(hideDup&&isDup)return;
        var ago=d.lastSeen?fmtDur((now-new Date(d.lastSeen).getTime())/1000)+"前":"未知";
        var ip=showIp&&d.addresses&&d.addresses[0]?" "+d.addresses[0]:"";
        lines.push((d.hostname||d.name||d.id)+ip+" · "+ago+(isDup?" · 重复":""));
        shown++;
      });
      // optional cleanup of long-offline duplicates (default off; dry-run first)
      var targets=dups.filter(function(d){return d.lastSeen&&(now-new Date(d.lastSeen).getTime())>minOff*3600*1000;});
      if(cleanDup&&targets.length){
        if(dryRun){lines.push("清理预演：将删 "+targets.length+" 台离线>"+minOff+"h 重复设备（未执行）");return done("Tailscale WireGuard",lines.join("\n"));}
        var left=targets.length,ok=0;
        targets.forEach(function(d){
          $httpClient.delete({url:"https://api.tailscale.com/api/v2/device/"+encodeURIComponent(d.id),headers:{Authorization:"Bearer "+key},timeout:20},function(e2){
            if(!e2)ok++;if(--left===0){lines.push("已清理重复设备 "+ok+"/"+targets.length);done("Tailscale WireGuard",lines.join("\n"));}
          });
        });
        return;
      }
      done("Tailscale WireGuard",lines.join("\n"));
    });
  }
}
