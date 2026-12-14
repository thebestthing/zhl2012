// YouTube 去广告 v2（Surge 响应改写脚本，自写可审实现）
//
// v1 教训：规则层拦截广告请求（UDP 拒绝 / ad_break / oad 等）会让 App
// 广告位还在但广告流被掐，黑屏卡死。v2 撤掉全部规则与 URL 重写，只做
// 响应体字段删除，删不掉就原样放行，绝不卡播放。
//
// 原理（字段号为公开事实，参考 DualSubs/YouTube 的 get_watch schema 与
// Maasea YouTube.Enhance 公开脚本中的 protobuf schema 定义）：
//   youtubei player 响应 Player 消息：adPlacements = 7（repeated），
//   adSlots = 68（repeated）；captions = 10、playabilityStatus = 2 等
//   正常字段不动。
//   get_watch 响应 Watch 消息：contents = 1（repeated），其 Content
//   子消息 player = 2 内嵌 Player。
// 本脚本用通用 protobuf wire 格式解析器逐字段扫描，只丢弃目标字段，
// 其余字段字节原样保留（未知字段不丢）。解析失败/格式异常一律原样放行。
// 网页版 JSON 响应走 JSON 字段删除路径。
// 不联网、不外发数据、不伪造 Premium。服务端硬插广告（SSAI）去不掉。

const AD_KEYS = new Set([
  "adPlacements", "playerAds", "adSlots", "adBreakHeartbeatParams",
  "adBreakParams", "adPlacementRenderer", "instreamAdPlayerOverlayRenderer",
  "adPlayerOverlayRenderer", "promotedVideoRenderer",
  "promotedSparklesWebRenderer", "promotedSparklesTextSearchRenderer",
  "searchPyvRenderer", "adSlotRenderer", "inFeedAdLayoutRenderer",
  "statementBannerRenderer", "mealbarPromoRenderer", "backgroundPromoRenderer",
]);

function isAdItem(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return false;
  const keys = Object.keys(item);
  return keys.length === 1 && AD_KEYS.has(keys[0]);
}

function cleanJson(node) {
  if (Array.isArray(node)) {
    const kept = [];
    for (const item of node) {
      if (isAdItem(item)) continue;
      kept.push(cleanJson(item));
    }
    return kept;
  }
  if (node && typeof node === "object") {
    for (const key of Object.keys(node)) {
      if (AD_KEYS.has(key)) delete node[key];
      else node[key] = cleanJson(node[key]);
    }
    return node;
  }
  return node;
}

// ---------- protobuf wire 格式 ----------
function readVarint(buf, pos) {
  let result = 0n, shift = 0n;
  while (pos < buf.length) {
    const b = buf[pos++];
    result |= BigInt(b & 0x7f) << shift;
    if (!(b & 0x80)) return [result, pos];
    shift += 7n;
    if (shift > 70n) throw new Error("varint too long");
  }
  throw new Error("truncated varint");
}

function writeVarint(n) {
  const out = [];
  let v = BigInt(n);
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v) b |= 0x80;
    out.push(b);
  } while (v);
  return out;
}

// 解析一层消息为字段列表 [{no, wire, start, end, valueStart, valueEnd}]
// wire: 0 varint / 1 64bit / 2 length-delimited / 5 32bit；group(3/4) 直接抛错走原样放行
function parseFields(buf) {
  const fields = [];
  let pos = 0;
  while (pos < buf.length) {
    const start = pos;
    const [tag, afterTag] = readVarint(buf, pos);
    pos = afterTag;
    const no = Number(tag >> 3n), wire = Number(tag & 7n);
    if (no === 0) throw new Error("field 0");
    const valueStart = pos;
    if (wire === 0) {
      [, pos] = readVarint(buf, pos);
    } else if (wire === 1) {
      pos += 8;
    } else if (wire === 5) {
      pos += 4;
    } else if (wire === 2) {
      const [len, afterLen] = readVarint(buf, pos);
      pos = afterLen + Number(len);
      fields.push({ no, wire, start, end: pos, valueStart: afterLen, valueEnd: pos });
      if (pos > buf.length) throw new Error("overrun");
      continue;
    } else {
      throw new Error("unsupported wire " + wire);
    }
    if (pos > buf.length) throw new Error("overrun");
    fields.push({ no, wire, start, end: pos, valueStart, valueEnd: pos });
  }
  if (pos !== buf.length) throw new Error("trailing bytes");
  return fields;
}

function concatBytes(parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

// 删除 Player 消息中的 adPlacements(7) 与 adSlots(68)
function stripPlayer(buf) {
  const fields = parseFields(buf);
  const kept = fields.filter(f => f.no !== 7 && f.no !== 68);
  if (kept.length === fields.length) return null;
  return concatBytes(kept.map(f => buf.subarray(f.start, f.end)));
}

// get_watch: Watch.contents(1)[] -> Content.player(2) -> Player
function stripGetWatch(buf) {
  const fields = parseFields(buf);
  let changed = false;
  const parts = fields.map(f => {
    if (f.no !== 1 || f.wire !== 2) return buf.subarray(f.start, f.end);
    const content = buf.subarray(f.valueStart, f.valueEnd);
    let inner;
    try { inner = parseFields(content); } catch (e) { return buf.subarray(f.start, f.end); }
    let innerChanged = false;
    const innerParts = inner.map(g => {
      if (g.no !== 2 || g.wire !== 2) return content.subarray(g.start, g.end);
      try {
        const stripped = stripPlayer(content.subarray(g.valueStart, g.valueEnd));
        if (!stripped) return content.subarray(g.start, g.end);
        innerChanged = true;
        return concatBytes([
          new Uint8Array(writeVarint((2 << 3) | 2)),
          new Uint8Array(writeVarint(stripped.length)),
          stripped,
        ]);
      } catch (e) { return content.subarray(g.start, g.end); }
    });
    if (!innerChanged) return buf.subarray(f.start, f.end);
    changed = true;
    const newContent = concatBytes(innerParts);
    return concatBytes([
      new Uint8Array(writeVarint((1 << 3) | 2)),
      new Uint8Array(writeVarint(newContent.length)),
      newContent,
    ]);
  });
  return changed ? concatBytes(parts) : null;
}

function main() {
  const body = $response.body;
  if (body == null) return $done({});
  const url = ($request && $request.url) || "";
  const isGetWatch = url.includes("/get_watch");

  // JSON 路径（网页版）
  if (typeof body === "string") {
    const t = body.trimStart();
    if (!t.startsWith("{") && !t.startsWith("[")) return $done({});
    let data;
    try { data = JSON.parse(body); } catch (e) { return $done({}); }
    const out = JSON.stringify(cleanJson(data));
    return out.length === body.length ? $done({}) : $done({ body: out });
  }

  // 二进制路径（App protobuf）
  const buf = body instanceof Uint8Array ? body : new Uint8Array(body);
  if (buf.length === 0) return $done({});
  // 少数情况二进制模式下仍是 JSON 文本
  if (buf[0] === 0x7b || buf[0] === 0x5b) {
    try {
      const text = new TextDecoder().decode(buf);
      const out = JSON.stringify(cleanJson(JSON.parse(text)));
      return out.length === text.length ? $done({})
        : $done({ body: new TextEncoder().encode(out) });
    } catch (e) { return $done({}); }
  }
  try {
    const stripped = isGetWatch ? stripGetWatch(buf) : stripPlayer(buf);
    return stripped ? $done({ body: stripped }) : $done({});
  } catch (e) {
    return $done({}); // 解析失败原样放行，绝不卡播放
  }
}

try { main(); } catch (e) { $done({}); }
