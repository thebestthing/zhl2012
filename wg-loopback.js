// WG Loopback clean-room replica: check profile, on manual refresh generate
// a paired X25519 key set and write [WireGuard local-loop-a/b] sections via
// $httpAPI, plus tun-included-routes. Keys never leave the device.
function arg(k,d){var m=String(typeof $argument!=="undefined"?$argument:"").match(new RegExp(k+"=([^&]*)"));return m?decodeURIComponent(m[1]):d;}
var TARGET=arg("target","10.7.0.1"), IP_A=arg("ipa","10.7.0.2");
var PORT_A=arg("porta","51821"), PORT_B=arg("portb","51822"), MTU=arg("mtu","1280");
var AUTO=arg("auto","true")==="true";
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
function post(name,content,cb){$httpAPI("POST","/v1/profiles/section",{name:name,content:content},function(r){cb(r&&r.error?String(r.error):"");});}
function check(p){
 var fails=[],a=section(p,"WireGuard local-loop-a"),b=section(p,"WireGuard local-loop-b");
 var missing=!a||!b, rule=section(p,"Rule"), gen=section(p,"General");
 if(!/LocalLoop-A\s*=\s*wireguard/.test(p)||!/LocalLoop-B\s*=\s*wireguard/.test(p))fails.push("[Proxy] 缺 LocalLoop-A/B（模块不能定义，需手动加）");
 if(rule.indexOf("IP-CIDR,"+TARGET+"/32,LocalLoop-A")<0)fails.push("[Rule] 缺 "+TARGET+" → LocalLoop-A（需手动加到第一条）");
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
 var missingTun=gen.indexOf("tun-included-routes")<0||gen.indexOf(TARGET+"/32")<0;
 if(missingTun)fails.push("tun-included-routes 缺 "+TARGET+"/32");
 return{fails:fails,missing:missing,missingTun:missingTun};
}
function patchTun(p,cb){
 var gen=section(p,"General").replace(/^\[General\]\s*\n?/,"").replace(/\s+$/,"");
 var lines=gen?gen.split("\n"):[],found=-1;
 for(var i=0;i<lines.length;i++)if(/^\s*tun-included-routes\s*=/.test(lines[i])){found=i;break;}
 if(found>=0){if(lines[found].indexOf(TARGET+"/32")>=0)return cb("");lines[found]=lines[found].replace(/\s*$/,"")+", "+TARGET+"/32";}
 else lines.push("tun-included-routes = "+TARGET+"/32");
 post("General",lines.join("\n"),cb);
}
function run(){
 var manual=false;try{manual=($trigger==="button"||$trigger==="intent");}catch(e){}
 $httpAPI("GET","/v1/profiles/current?sensitive=1",null,function(resp){
  var p=(resp&&resp.profile)||"";
  if(!p)return done("WG回环","读取配置失败","error","exclamationmark.triangle.fill","#FF3B30");
  var st=check(p);
  if(st.missing&&manual&&AUTO){
   var ka=genKey(),kb=genKey(),pubA=pubOf(ka),pubB=pubOf(kb);
   if(dh(ka,pubB)!==dh(kb,pubA))return done("WG回环","密钥自检失败","error","exclamationmark.triangle.fill","#FF3B30");
   var secA=["private-key = "+ka,"self-ip = "+IP_A,"mtu = "+MTU,"listen-port = "+PORT_A,"allow-peer-access = true",
     "peer = (public-key = "+pubB+", allowed-ips = "+TARGET+"/32, endpoint = 127.0.0.1:"+PORT_B+", keepalive = 25)"].join("\n");
   var secB=["private-key = "+kb,"self-ip = "+TARGET,"mtu = "+MTU,"listen-port = "+PORT_B,"allow-peer-access = true","peer-passthrough-ports = 1-65535",
     "peer = (public-key = "+pubA+", allowed-ips = "+IP_A+"/32, endpoint = 127.0.0.1:"+PORT_A+")"].join("\n");
   return post("WireGuard local-loop-a",secA,function(e1){
    if(e1)return done("WG回环","写入 a 段失败："+e1,"error","exclamationmark.triangle.fill","#FF3B30");
    post("WireGuard local-loop-b",secB,function(e2){
     if(e2)return done("WG回环","写入 b 段失败："+e2,"error","exclamationmark.triangle.fill","#FF3B30");
     patchTun(p,function(){
      done("WG回环 · 已生成","已写入双隧道\nA "+IP_A+" · B "+TARGET+"\n还需手动确认 [Proxy] 与 [Rule] 两行","good","key.fill","#0A84FF");
     });
    });
   });
  }
  if(!st.missing&&st.missingTun&&manual&&AUTO){
   return patchTun(p,function(e){
    var rest=st.fails.filter(function(f){return f.indexOf("tun-included")<0;});
    if(e)rest.push("补 tun 路由失败："+e);
    if(!rest.length)done("WG回环","Loopback OK\nA "+IP_A+" · B "+TARGET,"good","checkmark.circle.fill","#34C759");
    else done("WG回环 · "+rest.length+" 项异常",rest.join("\n"),"error","exclamationmark.triangle.fill","#FF3B30");
   });
  }
  if(!st.fails.length)return done("WG回环","Loopback OK\nA "+IP_A+" · B "+TARGET,"good","checkmark.circle.fill","#34C759");
  var extra=(st.missing&&!manual)?"\n点右上角刷新自动生成密钥并写入":"";
  done("WG回环 · "+st.fails.length+" 项异常",st.fails.join("\n")+extra,"error","exclamationmark.triangle.fill","#FF3B30");
 });
}
try{run();}catch(e){$done({title:"WG回环 · 异常",content:String(e&&e.message||e),style:"error"});}
