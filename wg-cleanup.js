// WG Loopback cleanup: manual panel refresh deletes all loopback config
// written by wg-loopback.js via profile-section API (iOS 6.1.0+):
// [Rule] IP-CIDR,10.7.0.1/32,* line, [Proxy] AltLoop/LocalLoop-A/B,
// [Proxy Group] tokens referencing them, tun-included-routes 10.7.0.1/32
// (other routes kept; line removed if it becomes empty). The section API
// has no delete and Surge rejects an empty [WireGuard *] section
// (private-key required, device-verified 2026-12-21), so those sections
// are overwritten with an inert placeholder: one-time dummy keys,
// self-ip 10.7.0.99, peer 10.7.0.98/32 @127.0.0.1:51821, no policy
// referencing it -> never handshakes, no traffic. Marker comment makes
// re-runs idempotent; delete the empty-looking section manually anytime.
// Order Rule -> Proxy/Group -> General -> WireGuard so validation never
// sees a dangling reference. Idempotent; originals backed up to
// $persistentStore first; any failed step rolls back. Masked or
// #!include content aborts before any write. Nothing leaves the device.
function arg(k,d){var m=String(typeof $argument!=="undefined"?$argument:"").match(new RegExp(k+"=([^&]*)"));return m?decodeURIComponent(m[1]):d;}
var TARGET=arg("target","10.7.0.1");
var WG_SECTIONS=["WireGuard altload-loop","WireGuard local-loop-a","WireGuard local-loop-b"];
var POLICIES=["AltLoop","LocalLoop-A","LocalLoop-B"];
function done(title,content,style,icon,color){$done({title:title,content:content,style:style,icon:icon,"icon-color":color});}
function post(name,content,revision,cb){
 var body={name:name,content:content};
 if(revision)body.revision=revision;
 $httpAPI("POST","/v1/profiles/section",body,function(r){cb(r&&r.error?String(r.error):"",r||{});});
}
function getSection(name,cb){
 $httpAPI("GET","/v1/profiles/section?name="+encodeURIComponent(name),null,function(r){
  if(!r||r.error||typeof r.content!=="string")return cb(r&&r.error?String(r.error):"无响应",null);
  cb("",{content:r.content,revision:r.revision||""});
 });
}
function guard(name,content){
 if(/#!include/.test(content))return name+" 含 #!include，脚本不改（防展开订阅），请手动删";
 if(/<masked>|masked,\s*1234/.test(content))return name+" 内容被脱敏，脚本拒绝回写（防毁凭据）";
 return "";
}
function esc(s){return s.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");}
var PLACEHOLDER_MARK="wg-cleanup placeholder";
function dummyKey(){
 var b=[],i,s="";
 for(i=0;i<32;i++)b.push(Math.floor(Math.random()*256));
 b[0]&=248;b[31]=(b[31]&127)|64; // Curve25519 clamp, like a real WG private key
 for(i=0;i<32;i++)s+=String.fromCharCode(b[i]);
 return btoa(s);
}
function placeholder(){
 return "# "+PLACEHOLDER_MARK+" (inert, no policy uses it, safe to delete manually)\n"
  +"private-key = "+dummyKey()+"\n"
  +"self-ip = 10.7.0.99\n"
  +"mtu = 1280\n"
  +"peer = (public-key = "+dummyKey()+", allowed-ips = 10.7.0.98/32, endpoint = 127.0.0.1:51821)";
}
function isPlaceholder(content){return content.indexOf(PLACEHOLDER_MARK)>=0;}
// --- planners: return new content, unrelated lines kept verbatim ---
function planRule(content){
 return content.replace(/\s+$/,"").split("\n").filter(function(l){
  return !new RegExp("^\\s*IP-CIDR,\\s*"+esc(TARGET)+"/32\\s*,").test(l);
 }).join("\n");
}
function planProxy(content){
 return content.replace(/\s+$/,"").split("\n").filter(function(l){
  return !new RegExp("^\\s*("+POLICIES.join("|")+")\\s*=").test(l);
 }).join("\n");
}
function planGroup(content){
 return content.replace(/\s+$/,"").split("\n").map(function(l){
  var m=l.match(/^(\s*[^=]+=\s*)(.*)$/);
  if(!m)return l;
  var parts=m[2].split(",").map(function(s){return s.trim();})
   .filter(function(s){return POLICIES.indexOf(s)<0;});
  return m[1]+parts.join(", ");
 }).join("\n");
}
function planGeneral(content){
 var out=[];
 content.replace(/\s+$/,"").split("\n").forEach(function(l){
  var m=l.match(/^(\s*tun-included-routes\s*=\s*)(.*)$/);
  if(!m){out.push(l);return;}
  var routes=m[2].split(",").map(function(s){return s.trim();})
   .filter(function(s){return s&&s!==TARGET+"/32";});
  if(routes.length)out.push(m[1]+routes.join(", "));
  // empty after removal -> drop the line entirely
 });
 return out.join("\n");
}
function present(p){
 var found=[];
 WG_SECTIONS.forEach(function(n){
  var m=p.match(new RegExp("\\["+esc(n)+"\\]([^\\[]*)"));
  if(m&&!isPlaceholder(m[1]))found.push("["+n+"]");
 });
 POLICIES.forEach(function(n){
  if(new RegExp("^\\s*"+esc(n)+"\\s*=","m").test(p))found.push("[Proxy] "+n);
 });
 if(new RegExp("IP-CIDR,\\s*"+esc(TARGET)+"/32\\s*,").test(p))found.push("[Rule] "+TARGET+"/32");
 if(new RegExp("tun-included-routes[^\\n]*"+esc(TARGET)+"/32").test(p))found.push("tun-included-routes "+TARGET+"/32");
 return found;
}
function cleanup(){
 var names=["Rule","Proxy","Proxy Group","General"].concat(WG_SECTIONS);
 var secs={},i=0;
 (function readNext(){
  if(i>=names.length)return plan(secs);
  var name=names[i++];
  getSection(name,function(err,sec){
   // WireGuard / Proxy Group may not exist at all: treat as absent.
   if(err&&(name.indexOf("WireGuard ")===0||name==="Proxy Group")){secs[name]=null;return readNext();}
   if(err)return done("WG回环清理 · 失败","读 ["+name+"] 失败："+err+"\n需 Surge iOS 6.1.0+ 且开启 HTTP API","error","exclamationmark.triangle.fill","#FF3B30");
   secs[name]=sec;readNext();
  });
 })();
}
function plan(secs){
 var g=guard("[Rule]",secs.Rule.content)||guard("[Proxy]",secs.Proxy.content)||guard("[General]",secs.General.content)
  ||(secs["Proxy Group"]?guard("[Proxy Group]",secs["Proxy Group"].content):"");
 if(g)return done("WG回环清理 · 中止",g+"\n手动删：[WireGuard altload-loop/local-loop-a/local-loop-b] 整段、[Proxy] AltLoop/LocalLoop-A/B、[Rule] IP-CIDR,"+TARGET+"/32 那条、tun-included-routes 里的 "+TARGET+"/32","error","exclamationmark.triangle.fill","#FF3B30");
 var steps=[];
 [["Rule","规则",planRule],["Proxy","策略",planProxy],["Proxy Group","策略组引用",planGroup],["General","tun路由",planGeneral]].forEach(function(t){
  var sec=secs[t[0]];
  if(!sec)return;
  var planned=t[2](sec.content);
  if(planned.replace(/\s+$/,"")!==sec.content.replace(/\s+$/,""))
   steps.push({name:t[0],label:t[1],orig:sec.content,content:planned,revision:sec.revision});
 });
 WG_SECTIONS.forEach(function(name){
  var sec=secs[name];
  if(sec&&sec.content.trim()&&!isPlaceholder(sec.content))
   steps.push({name:name,label:"["+name+"]→占位",orig:sec.content,content:placeholder(),revision:sec.revision});
 });
 if(!steps.length)return done("WG回环清理 · 已干净","配置里没有回环残留，无需删除","good","checkmark.circle.fill","#34C759");
 try{
  var bak={ts:new Date().toISOString(),sections:{}};
  steps.forEach(function(s){bak.sections[s.name]=s.orig;});
  if(typeof $persistentStore==="undefined"||!$persistentStore.write(JSON.stringify(bak),"wg-cleanup-backup-v1"))
   return done("WG回环清理 · 中止","备份原配置失败，未做任何修改","error","exclamationmark.triangle.fill","#FF3B30");
 }catch(e){return done("WG回环清理 · 中止","备份原配置异常："+(e&&e.message||e)+"，未做任何修改","error","exclamationmark.triangle.fill","#FF3B30");}
 var doneSteps=[];
 (function next(j){
  if(j>=steps.length)return verify(doneSteps.map(function(s){return s.label;}));
  var s=steps[j];
  post(s.name,s.content,s.revision,function(err){
   if(!err){doneSteps.push(s);return next(j+1);}
   var rb=doneSteps.slice().reverse(),rbErr=[];
   (function back(k){
    if(k>=rb.length)return done("WG回环清理 · 失败",
     "写入 ["+s.name+"] 失败："+err+"\n已回滚："+(rb.length?rb.map(function(x){return x.label;}).join("、"):"无")+(rbErr.length?"\n回滚失败："+rbErr.join("；"):"")+"\n原配置备份在 persistentStore: wg-cleanup-backup-v1",
     "error","exclamationmark.triangle.fill","#FF3B30");
    post(rb[k].name,rb[k].orig,"",function(e){if(e)rbErr.push(rb[k].name+": "+e);back(k+1);});
   })(0);
  });
 })(0);
}
function verify(removed){
 $httpAPI("GET","/v1/profiles/current?sensitive=1",null,function(resp){
  var p=(resp&&resp.profile)||"";
  if(!p)return done("WG回环清理 · 已删除","已删："+removed.join("、")+"\n复检读配置失败，刷新面板确认","info","trash.fill","#0A84FF");
  var left=present(p);
  if(!left.length)return done("WG回环清理 · 完成","已删："+removed.join("、")+"\n回环已清干净（WireGuard 段 API 删不掉，已换无害占位、无流量，可手动删段）\n备份在 persistentStore: wg-cleanup-backup-v1","good","checkmark.circle.fill","#34C759");
  done("WG回环清理 · 还有残留","已删："+removed.join("、")+"\n残留："+left.join("、")+"\n再点一次刷新重试","error","exclamationmark.triangle.fill","#FF3B30");
 });
}
function run(){
 var manual=false;try{manual=($trigger==="button"||$trigger==="intent");}catch(e){}
 if(manual)return cleanup();
 $httpAPI("GET","/v1/profiles/current?sensitive=1",null,function(resp){
  var p=(resp&&resp.profile)||"";
  if(!p)return done("WG回环清理","读取配置失败（需开启 HTTP API）","error","exclamationmark.triangle.fill","#FF3B30");
  var found=present(p);
  if(!found.length)return done("WG回环清理 · 已干净","配置里没有回环残留","good","checkmark.circle.fill","#34C759");
  done("WG回环清理","发现回环配置："+found.join("、")+"\n点右上角刷新一键删除","info","trash.fill","#FF9500");
 });
}
try{run();}catch(e){$done({title:"WG回环清理 · 异常",content:String(e&&e.message||e),style:"error"});}
