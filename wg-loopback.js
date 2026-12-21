// WG Loopback clean-room replica v3 (one-click, AltLoad mode): on manual refresh, fix
// everything via the profile-section API (iOS 6.1.0+): generate a paired
// X25519 key set into [WireGuard local-loop-a/b], append LocalLoop-A/B to
// [Proxy], prepend the target rule to [Rule], add tun-included-routes to
// [General]. Idempotent; originals backed up to $persistentStore first;
// any failed step rolls back the sections already changed. Existing
// section content is preserved verbatim (read-modify-write, never blind
// overwrite); masked or #!include content aborts before any write.
// Keys and profile content never leave the device.
function arg(k,d){var m=String(typeof $argument!=="undefined"?$argument:"").match(new RegExp(k+"=([^&]*)"));return m?decodeURIComponent(m[1]):d;}
var TARGET=arg("target","10.7.0.1"), IP_A=arg("ipa","10.7.0.2");
var PORT_A=arg("porta","51821"), PORT_B=arg("portb","51822"), MTU=arg("mtu","1280");
var AUTO=arg("auto","true")==="true";
// AltLoad mode: user pastes AltLoad tunnel keys into module params (stored
// only on-device). Both filled -> mimic WireGuard-app config in Surge:
// [WireGuard altload-loop] private-key/self-ip + peer(endpoint 127.0.0.1:51820),
// policy AltLoop, rule TARGET->AltLoop. Both empty -> original dual tunnel.
var ALT_PRIV=arg("altpriv","").trim(), ALT_PUB=arg("altpub","").trim();
var ALT_ADDR=arg("altaddr","10.7.0.10"), ALT_EP=arg("altep","127.0.0.1:51820");
var ALT=!!(ALT_PRIV&&ALT_PUB), ALT_HALF=!!(ALT_PRIV||ALT_PUB)&&!ALT;
function validKey(k){try{return /^[A-Za-z0-9+/]{43}=$/.test(k)&&atob(k).length===32;}catch(e){return false;}}
function altSection(){return ["private-key = "+ALT_PRIV,"self-ip = "+ALT_ADDR,"mtu = "+MTU,
 "peer = (public-key = "+ALT_PUB+", allowed-ips = "+TARGET+"/32, endpoint = "+ALT_EP+", keepalive = 25)"].join("\n");}
// --- X25519 (RFC 7748) with BigInt ---
var P=(1n<<255n)-19n;
function pow(b,e){var r=1n;b%=P;while(e>0n){if(e&1n)r=r*b%P;b=b*b%P;e>>=1n;}return r;}
function x25519(k,u){var x1=u,x2=1n,z2=0n,x3=u,z3=1n,swap=0n;
 for(var t=254;t>=0;t--){var kt=(k>>BigInt(t))&1n;swap^=kt;
  if(swap===1n){var s=x2;x2=x3;x3=s;s=z2;z2=z3;z3=s;}swap=kt;
  var A=(x2+z2)%P,AA=A*A%P,B=(x2-z2+P)%P,BB=B*B%P,E=(AA-BB+P)%P;
  var C=(x3+z3)%P,D=(x3-z3+P)%P,DA=D*A%P,CB=C*B%P;
  var t1=(DA+CB)%P;x3=t1*t1%P;var t2=(DA-CB+P)%P;z3=x1*(t2*t2%P)%P;
  x2=AA*BB%P;z2=E*((AA+121665n*E)%P)%P;}
 if(swap===1n){var s2=x2;x2=x3;x3=s2;s2=z2;z2=z3;z3=s2;}
 return x2*pow(z2,P-2n)%P;}
function b2n(b){var n=0n;for(var i=b.length-1;i>=0;i--)n=(n<<8n)|BigInt(b[i]);return n;}
function n2b(n){var b=new Uint8Array(32);for(var i=0;i<32;i++){b[i]=Number(n&255n);n>>=8n;}return b;}
function b64(u){var s="";for(var i=0;i<u.length;i++)s+=String.fromCharCode(u[i]);return btoa(s);}
function ub64(s){var bin=atob(s),u=new Uint8Array(bin.length);for(var i=0;i<bin.length;i++)u[i]=bin.charCodeAt(i);return u;}
function clamp(b){b=b.slice(0);b[0]&=248;b[31]&=127;b[31]|=64;return b;}
function genKey(){var b=new Uint8Array(32);crypto.getRandomValues(b);return b64(clamp(b));}
function pubOf(priv){var u=new Uint8Array(32);u[0]=9;return b64(n2b(x25519(b2n(clamp(ub64(priv))),b2n(u))));}
function dh(priv,pub){return b64(n2b(x25519(b2n(clamp(ub64(priv))),b2n(ub64(pub)))));}
// --- profile helpers ---
function section(t,name){var m=t.match(new RegExp("\\["+name.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")+"\\][\\s\\S]*?(?=\\n\\[|$)"));return m?m[0]:"";}
function val(block,key){var m=block.match(new RegExp("^\\s*"+key+"\\s*=\\s*(.+?)\\s*$","m"));return m?m[1]:"";}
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
function check(p){
 if(ALT_HALF)return{fails:["AltLoad 密钥只填了一半：ALT_PRIV 与 ALT_PUB 要么都填、要么都空"],missing:false};
 if(ALT&&(!validKey(ALT_PRIV)||!validKey(ALT_PUB)))return{fails:["AltLoad 密钥格式不对：应为 44 位 Base64（以 = 结尾），从隧道配置 PrivateKey/PublicKey 原样粘贴"],missing:false};
 if(ALT){
  var af=[],alt=section(p,"WireGuard altload-loop"),arule=section(p,"Rule"),agen=section(p,"General");
  if(!/AltLoop\s*=\s*wireguard/.test(p))af.push("[Proxy] 缺 AltLoop");
  if(arule.indexOf("IP-CIDR,"+TARGET+"/32,AltLoop")<0)af.push("[Rule] 缺 "+TARGET+" \u2192 AltLoop");
  if(!alt)af.push("缺 [WireGuard altload-loop] 段");
  else if(alt.replace(/^\[WireGuard altload-loop\]\s*\n?/,"").replace(/\s+$/,"")!==altSection())af.push("[WireGuard altload-loop] 与参数不一致（点刷新按参数重写）");
  if(agen.indexOf("tun-included-routes")<0||agen.indexOf(TARGET+"/32")<0)af.push("tun-included-routes 缺 "+TARGET+"/32");
  return{fails:af,missing:!alt};
 }
 var fails=[],a=section(p,"WireGuard local-loop-a"),b=section(p,"WireGuard local-loop-b");
 var missing=!a||!b, rule=section(p,"Rule"), gen=section(p,"General");
 if(!/LocalLoop-A\s*=\s*wireguard/.test(p)||!/LocalLoop-B\s*=\s*wireguard/.test(p))fails.push("[Proxy] 缺 LocalLoop-A/B");
 if(rule.indexOf("IP-CIDR,"+TARGET+"/32,LocalLoop-A")<0)fails.push("[Rule] 缺 "+TARGET+" → LocalLoop-A");
 if(missing)fails.push("缺 WireGuard local-loop-a/b 段");
 else{
  if(!val(a,"private-key")||!val(b,"private-key"))fails.push("私钥为空");
  var pa=val(a,"listen-port"),pb=val(b,"listen-port");
  var ea=(a.match(/endpoint\s*=\s*127\.0\.0\.1:(\d+)/)||[])[1]||"";
  var eb=(b.match(/endpoint\s*=\s*127\.0\.0\.1:(\d+)/)||[])[1]||"";
  if(!pa||!pb||ea!==pb||eb!==pa)fails.push("endpoint 未互指 127.0.0.1 对方端口");
  if(val(b,"self-ip")!==TARGET)fails.push("b 的 self-ip 应为 "+TARGET);
  if(!/peer-passthrough-ports\s*=\s*1-65535/.test(b))fails.push("b 缺 peer-passthrough-ports = 1-65535");
  if(!/allow-peer-access\s*=\s*true/.test(a)||!/allow-peer-access\s*=\s*true/.test(b))fails.push("缺 allow-peer-access = true");
 }
 if(gen.indexOf("tun-included-routes")<0||gen.indexOf(TARGET+"/32")<0)fails.push("tun-included-routes 缺 "+TARGET+"/32");
 return{fails:fails,missing:missing};
}
// --- read-modify-write planners: return new content, original lines kept ---
function planProxy(content){
 var want=ALT?{"AltLoop":"AltLoop = wireguard, section-name=altload-loop"}
  :{"LocalLoop-A":"LocalLoop-A = wireguard, section-name=local-loop-a",
    "LocalLoop-B":"LocalLoop-B = wireguard, section-name=local-loop-b"};
 var seen={},lines=content.trim()?content.replace(/\s+$/,"").split("\n"):[];
 lines=lines.map(function(l){
  var m=l.match(/^\s*(LocalLoop-[AB]|AltLoop)\s*=/);
  if(m&&want[m[1]]){seen[m[1]]=1;return want[m[1]];}
  return l;
 });
 Object.keys(want).forEach(function(k){if(!seen[k])lines.push(want[k]);});
 return lines.join("\n");
}
function planRule(content){
 var rule="IP-CIDR,"+TARGET+"/32,"+(ALT?"AltLoop":"LocalLoop-A")+",no-resolve";
 var lines=content.replace(/\s+$/,"").split("\n").filter(function(l){
  var c=l.replace(/\s+/g,"");
  return c.indexOf("IP-CIDR,"+TARGET+"/32,LocalLoop-A")!==0&&c.indexOf("IP-CIDR,"+TARGET+"/32,AltLoop")!==0;
 });
 return [rule].concat(lines).join("\n");
}
function planGeneral(content){
 var lines=content.replace(/\s+$/,"").split("\n"),found=-1;
 for(var i=0;i<lines.length;i++)if(/^\s*tun-included-routes\s*=/.test(lines[i])){found=i;break;}
 if(found>=0){if(lines[found].indexOf(TARGET+"/32")<0)lines[found]=lines[found].replace(/\s*$/,"")+", "+TARGET+"/32";}
 else lines.push("tun-included-routes = "+TARGET+"/32");
 return lines.join("\n");
}
function guard(name,content){
 if(/#!include/.test(content))return name+" 含 #!include，脚本不改（防展开订阅），请手动加";
 if(/<masked>|masked,\s*1234/.test(content))return name+" 内容被脱敏，脚本拒绝回写（防毁凭据）";
 return "";
}
function oneClick(p,st){
 // Preflight: read the three sections we may touch; abort before any
 // write if unreadable/guarded, so a partial state is never created
 // by a blind overwrite.
 getSection("Proxy",function(e1,proxy){
  if(e1)return done("WG回环 · 一键失败","读 [Proxy] 失败："+e1+"\n需 Surge iOS 6.1.0+ 且开启 HTTP API", "error","exclamationmark.triangle.fill","#FF3B30");
  getSection("Rule",function(e2,rule){
   if(e2)return done("WG回环 · 一键失败","读 [Rule] 失败："+e2,"error","exclamationmark.triangle.fill","#FF3B30");
   getSection("General",function(e3,gen){
    if(e3)return done("WG回环 · 一键失败","读 [General] 失败："+e3,"error","exclamationmark.triangle.fill","#FF3B30");
    var g=guard("[Proxy]",proxy.content)||guard("[Rule]",rule.content)||guard("[General]",gen.content);
    if(g)return done("WG回环 · 一键中止",g+"\n手动加：\n[Proxy]\n"+(ALT?"AltLoop = wireguard, section-name=altload-loop":"LocalLoop-A = wireguard, section-name=local-loop-a\nLocalLoop-B = wireguard, section-name=local-loop-b")+"\n[Rule] 第一条\nIP-CIDR,"+TARGET+"/32,"+(ALT?"AltLoop":"LocalLoop-A")+",no-resolve","error","exclamationmark.triangle.fill","#FF3B30");
    var steps=[]; // order matters: WG sections -> Proxy -> Rule -> General,
                  // so whole-profile validation never sees a dangling ref
    if(ALT){
     var curAlt=section(p,"WireGuard altload-loop").replace(/^\[WireGuard altload-loop\]\s*\n?/,"").replace(/\s+$/,"");
     if(curAlt!==altSection())steps.push({name:"WireGuard altload-loop",label:"AltLoad隧道",orig:curAlt,content:altSection()});
    }else if(st.missing){
     var ka=genKey(),kb=genKey(),pubA=pubOf(ka),pubB=pubOf(kb);
     if(dh(ka,pubB)!==dh(kb,pubA))return done("WG回环","密钥自检失败","error","exclamationmark.triangle.fill","#FF3B30");
     steps.push({name:"WireGuard local-loop-a",label:"隧道A",orig:section(p,"WireGuard local-loop-a").replace(/^\[WireGuard local-loop-a\]\s*\n?/,""),
      content:["private-key = "+ka,"self-ip = "+IP_A,"mtu = "+MTU,"listen-port = "+PORT_A,"allow-peer-access = true",
       "peer = (public-key = "+pubB+", allowed-ips = "+TARGET+"/32, endpoint = 127.0.0.1:"+PORT_B+", keepalive = 25)"].join("\n")});
     steps.push({name:"WireGuard local-loop-b",label:"隧道B",orig:section(p,"WireGuard local-loop-b").replace(/^\[WireGuard local-loop-b\]\s*\n?/,""),
      content:["private-key = "+kb,"self-ip = "+TARGET,"mtu = "+MTU,"listen-port = "+PORT_B,"allow-peer-access = true","peer-passthrough-ports = 1-65535",
       "peer = (public-key = "+pubA+", allowed-ips = "+IP_A+"/32, endpoint = 127.0.0.1:"+PORT_A+")"].join("\n")});
    }
    [["Proxy","策略",proxy,planProxy],["Rule","规则",rule,planRule],["General","tun路由",gen,planGeneral]].forEach(function(t){
     var planned=t[3](t[2].content);
     if(planned.replace(/\s+$/,"")!==t[2].content.replace(/\s+$/,""))
      steps.push({name:t[0],label:t[1],orig:t[2].content,content:planned,revision:t[2].revision});
    });
    if(!steps.length)return verify([]);
    // Backup originals before first write; abort if backup cannot persist.
    try{
     var bak={ts:new Date().toISOString(),sections:{}};
     steps.forEach(function(s){bak.sections[s.name]=s.orig;});
     if(typeof $persistentStore==="undefined"||!$persistentStore.write(JSON.stringify(bak),"wg-loopback-backup-v3"))
      return done("WG回环 · 一键中止","备份原配置失败，未做任何修改","error","exclamationmark.triangle.fill","#FF3B30");
    }catch(e){return done("WG回环 · 一键中止","备份原配置异常："+(e&&e.message||e)+"，未做任何修改","error","exclamationmark.triangle.fill","#FF3B30");}
    var doneSteps=[];
    (function next(i){
     if(i>=steps.length)return verify(doneSteps.map(function(s){return s.label;}));
     var s=steps[i];
     post(s.name,s.content,s.revision,function(err){
      if(!err){doneSteps.push(s);return next(i+1);}
      // Roll back in reverse (Rule before Proxy before WG) so validation
      // never sees a rule pointing at a removed policy.
      var rb=doneSteps.slice().reverse(),rbErr=[];
      (function back(j){
       if(j>=rb.length)return done("WG回环 · 一键失败",
        "写入 ["+s.name+"] 失败："+err+"\n已回滚："+(rb.length?rb.map(function(x){return x.label;}).join("、"):"无")+(rbErr.length?"\n回滚失败："+rbErr.join("；"):"")+"\n原配置备份在 persistentStore: wg-loopback-backup-v3",
        "error","exclamationmark.triangle.fill","#FF3B30");
       post(rb[j].name,rb[j].orig,"",function(e){if(e)rbErr.push(rb[j].name+": "+e);back(j+1);});
      })(0);
     });
    })(0);
   });
  });
 });
}
function verify(changed){
 $httpAPI("GET","/v1/profiles/current?sensitive=1",null,function(resp){
  var p=(resp&&resp.profile)||"";
  if(!p)return done("WG回环 · 已写入","已补齐："+(changed.join("、")||"无（原本完整）")+"\n复检读配置失败，刷新面板确认","info","key.fill","#0A84FF");
  var st=check(p);
  if(!st.fails.length)return done("WG回环 · 一键完成 v3",(ALT?"AltLoad Loopback OK\n"+ALT_ADDR+" \u2192 "+TARGET+" @ "+ALT_EP:"Loopback OK\nA "+IP_A+" · B "+TARGET)+(changed.length?"\n本次补齐："+changed.join("、"):"\n原本完整，无需修改"),"good","checkmark.circle.fill","#34C759");
  done("WG回环 · "+st.fails.length+" 项异常",st.fails.join("\n")+(changed.length?"\n本次已补齐："+changed.join("、"):""),"error","exclamationmark.triangle.fill","#FF3B30");
 });
}
function run(){
 var manual=false;try{manual=($trigger==="button"||$trigger==="intent");}catch(e){}
 $httpAPI("GET","/v1/profiles/current?sensitive=1",null,function(resp){
  var p=(resp&&resp.profile)||"";
  if(!p)return done("WG回环","读取配置失败（需开启 HTTP API）","error","exclamationmark.triangle.fill","#FF3B30");
  var st=check(p);
  if(manual&&AUTO&&!ALT_HALF&&!(ALT&&(!validKey(ALT_PRIV)||!validKey(ALT_PUB))))return oneClick(p,st);
  if(!st.fails.length)return done("WG回环",ALT?"AltLoad Loopback OK\n"+ALT_ADDR+" \u2192 "+TARGET+" @ "+ALT_EP:"Loopback OK\nA "+IP_A+" · B "+TARGET,"good","checkmark.circle.fill","#34C759");
  done("WG回环 · "+st.fails.length+" 项异常",st.fails.join("\n")+"\n点右上角刷新一键补齐","error","exclamationmark.triangle.fill","#FF3B30");
 });
}
try{run();}catch(e){$done({title:"WG回环 · 异常",content:String(e&&e.message||e),style:"error"});}
