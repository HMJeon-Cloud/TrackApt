/* scripts/brief_build.js — '지금 시장' 데이터를 매일 새벽에 만드는 스크립트 (v6.2)
   GitHub Actions(.github/workflows/brief.yml)가 매일 03:00 KST에 돌려 brief_data.json 을 저장소에 커밋한다.
   커밋되면 Vercel이 다시 배포하고, 앱은 정적 파일 brief_data.json 만 읽는다 (서버 함수 없음).

   실거래는 배포된 사이트의 /api/trades 를 통해 받는다 — 국토부 API 키는 Vercel 환경변수에만 있다.
   환경변수 SITE (기본 https://track-apt.vercel.app) 로 대상 사이트를 바꿀 수 있다.

   한 지역당 매매 4개월 + 전월세 2개월 = 6번(+ 1,000건 넘는 달은 쪽 넘김) → 253곳 ≈ 1,700회. 동시 3개 · 실패 시 2회 재시도.
   node 18+ (fetch 내장) */
var fs = require("fs"), path = require("path");
var SITE = (process.env.SITE || "https://track-apt.vercel.app").replace(/\/$/, "");
var CONC = Number(process.env.CONC || 3);
var ROOT = path.join(__dirname, "..");

/* ── 지역 목록: market_core.json 의 시군구 코드 (없으면 LAWD 표를 index.html 에서 뽑는다) ── */
function regionCodes() {
  try {
    var mc = JSON.parse(fs.readFileSync(path.join(ROOT, "market_core.json"), "utf8"));
    var codes = Object.keys(mc.regions || {});
    if (codes.length) return codes;
  } catch (e) {}
  var html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  var m = html.match(/var LAWD_GROUPS = (\[[\s\S]*?\n\]);/);
  var groups = eval(m[1]);          /* 우리 파일이라 eval 로 충분하다 */
  var out = [];
  groups.forEach(function (g) { g.items.forEach(function (it) { out.push(String(it[1]).split(":")[0]); }); });
  return out;
}

/* ── 월별 저장본(market_core.json)의 시·도 — 묶음 집계용 ── (v7.6: '최근 90일 보정'은 자동 봉인본으로 대체돼 없앴다) */
var MC_LAST = null, MC_SD = {};
(function () {
  try {
    var mc = JSON.parse(fs.readFileSync(path.join(ROOT, "market_core.json"), "utf8"));
    var y = Number(String(mc.m0).slice(0, 4)), m = Number(String(mc.m0).slice(4)), t = y * 12 + m - 1 + mc.months - 1;
    MC_LAST = Math.floor(t / 12) * 100 + (t % 12) + 1;
    Object.keys(mc.regions || {}).forEach(function (c) { MC_SD[c] = mc.regions[c].sd; });
  } catch (e) { MC_LAST = null; }
})();

/* ── 월별 집계 장부 data/monthly/{lawd}.json (v7.5) ────────────────────────
   월별 저장본(market_core.json)을 손으로 갈아 끼우지 않도록, 매일 받는 실거래로 달마다 집계를 쌓는다.
   규칙은 collect.html(수집기 v2.5)과 같다: 해제 제외 · 평당가 = 금액 ÷ (전용 ÷ 3.3058) 반올림 · 중위는 3건 이상, 짝수면 가운데 둘 평균 반올림
   · a84 [80,88) a59 [55,63) · 전세 = 월세 0 · d84/d59 = 전세 보증금 중위. 원룸형·일괄 거래 필터는 **쓰지 않는다**(옛 저장본과 이어지도록).
   모양: { v:1, m:{ YYYYMM:{ n,p,a84,a59, rn,j,d84,d59, final } }, raw:{ YYYYMM:{ p:[],a84:[],a59:[],d84:[],d59:[] } } } — raw 는 최근 6개월만(3개월 이동중위·시도 묶음용) */
var MO_DIR = path.join(ROOT, "data", "monthly"), PYEONG = 3.3058, B84 = [80, 88], B59 = [55, 63];
function med3(a) { if (!a || a.length < 3) return null; var s = a.slice().sort(function (x, y) { return x - y; }), n = s.length, h = n >> 1; return n % 2 ? s[h] : Math.round((s[h - 1] + s[h]) / 2); }
function monthlyCells(saleAll, rentAll, saleMonths, rentMonths) {
  var out = {};
  saleMonths.forEach(function (m) { out[m] = { n: 0, p: [], a84: [], a59: [], rn: null, j: null, d84: [], d59: [] }; });
  rentMonths.forEach(function (m) { if (!out[m]) out[m] = { n: null, p: [], a84: [], a59: [], rn: 0, j: 0, d84: [], d59: [] }; else { out[m].rn = 0; out[m].j = 0; } });
  saleAll.forEach(function (t) {
    var c = out[t._ym]; if (!c || c.n == null || !(t.area > 0) || !(t.amount > 0)) return;
    c.n++; c.p.push(Math.round(t.amount / (t.area / PYEONG)));
    if (t.area >= B84[0] && t.area < B84[1]) c.a84.push(t.amount); else if (t.area >= B59[0] && t.area < B59[1]) c.a59.push(t.amount);
  });
  rentAll.forEach(function (t) {
    var c = out[t._ym]; if (!c || c.rn == null || !(t.area > 0)) return;
    c.rn++;
    if (Number(t.rent || 0) === 0) { c.j++; if (t.deposit > 0) { if (t.area >= B84[0] && t.area < B84[1]) c.d84.push(t.deposit); else if (t.area >= B59[0] && t.area < B59[1]) c.d59.push(t.deposit); } }
  });
  return out;
}
function finalYmAsOf(today) {
  var t0 = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()), y = today.getFullYear(), m = today.getMonth() + 1, best = 0;
  for (var k = 1; k <= 4; k++) {
    var mm = m - k, yy = y; while (mm < 1) { mm += 12; yy--; }
    var lastDay = Date.UTC(yy, mm, 0); /* 그 달 마지막 날 */
    if (t0 > lastDay + 31 * 86400000) { best = yy * 100 + mm; break; }
  }
  return best;
}
/* v15.0 빈 응답 막기 — 2026.11.28 밤, 국토부 응답이 전부 '0건'으로 와서 253곳의 8월 매매·9월 전월세가 0으로 덮였고, 창(4개월)이 지나가 스스로 되돌아오지 못했다.
   → 장부에 값이 있던 달이 갑자기 비거나(0건) 확정된 달이 절반 아래로 줄면 새 값을 쓰지 않고 있던 값을 지킨다. */
var KEPT_CELLS = 0;
function emptied(now, was, fin) { return was >= 5 && (now === 0 || (fin && now < was * 0.5)); }
function saveMonthly(lawd, cells, finalBefore, keepFrom) {
  var p = path.join(MO_DIR, lawd + ".json"), L; try { L = JSON.parse(fs.readFileSync(p, "utf8")); } catch (e) { L = { v: 1, m: {}, raw: {} }; }
  Object.keys(cells).forEach(function (ym) {
    var c = cells[ym], old = L.m[ym] || {};
    if (c.n != null && emptied(c.n, old.n || 0, old.final)) { c.n = null; KEPT_CELLS++; }
    if (c.rn != null && emptied(c.rn, old.rn || 0, old.final)) { c.rn = null; KEPT_CELLS++; }
    var rec = { n: c.n != null ? c.n : old.n, p: c.n != null ? med3(c.p) : old.p, a84: c.n != null ? med3(c.a84) : old.a84, a59: c.n != null ? med3(c.a59) : old.a59,
      rn: c.rn != null ? c.rn : old.rn, j: c.rn != null ? c.j : old.j, d84: c.rn != null ? med3(c.d84) : old.d84, d59: c.rn != null ? med3(c.d59) : old.d59, final: Number(ym) <= finalBefore };
    L.m[ym] = rec;
    var r = L.raw[ym] || {};
    if (c.n != null) { r.p = c.p; r.a84 = c.a84; r.a59 = c.a59; }
    if (c.rn != null) { r.d84 = c.d84; r.d59 = c.d59; }
    L.raw[ym] = r;
  });
  Object.keys(L.raw).forEach(function (ym) { if (Number(ym) < keepFrom) delete L.raw[ym]; });
  fs.mkdirSync(MO_DIR, { recursive: true });
  fs.writeFileSync(p, JSON.stringify(L));
}

/* ── 날짜 ── */
function dayN(d) { return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate(); }
function shiftDay(d, n) { var x = new Date(d.getTime()); x.setDate(x.getDate() + n); return x; }
function ymOf(d) { return d.getFullYear() * 100 + (d.getMonth() + 1); }
function ymPrev(ym) { var y = Math.floor(ym / 100), m = ym % 100 - 1; return m === 0 ? (y - 1) * 100 + 12 : y * 100 + m; }
function band(area) { return area < 45 ? 36 : area < 55 ? 46 : area < 70 ? 59 : area < 95 ? 84 : area < 120 ? 101 : 135; }
function median(a) { if (!a.length) return null; var s = a.slice().sort(function (x, y) { return x - y; }); return s[Math.floor(s.length / 2)]; }
function dnum(t) { var ym = Number(t.ym || 0) || t._ym; return ym * 100 + (Number(t.day) || 1); }
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

/* ── 호출 (동시 3개 · 재시도) ── */
var active = 0, queue = [];
function slot() { return new Promise(function (res) { if (active < CONC) { active++; res(); } else queue.push(res); }); }
function release() { active--; if (queue.length) { active++; queue.shift()(); } }
var CALLS = 0, FAILS = 0;
async function getJson(url, tries) {
  await slot();
  try {
    for (var i = 0; i <= (tries || 2); i++) {
      try {
        CALLS++;
        var ac = new AbortController(), t = setTimeout(function () { ac.abort(); }, 25000);
        var r = await fetch(url, { signal: ac.signal, headers: { "user-agent": "TrackApt-brief-build/1.0" } });
        clearTimeout(t);
        var j = await r.json();
        var busy = r.status === 502 || r.status === 429 || r.status === 503 || /제한|초과|LIMIT|BUSY|TRAFFIC|일시/i.test((j.error || "") + (j.msg || ""));
        if (busy && i < (tries || 2)) { await sleep(800 * (i + 1)); continue; }
        return j;
      } catch (e) { if (i >= (tries || 2)) { FAILS++; return { error: String(e.message || e) }; } await sleep(800 * (i + 1)); }
    }
  } finally { release(); }
}
/* ── 아파트만 남기기 (v6.41) ────────────────────────────────────────────
   국토부 '아파트' 실거래에는 오피스텔·빌라(연립·다세대)는 없지만 도시형생활주택(원룸형)과
   통째로 넘어간 거래(일괄 매각·임대 분양전환)가 섞여 있다. 둘 다 시세와 무관해 뺀다.
     ⓞ 토지임대부 아파트(landLeaseholdGbn=Y) → 땅값이 빠진 가격이라 시세와 섞지 않는다 (v6.6)
     ① 전용 30㎡ 미만 → 도시형생활주택(원룸형) 추정 (매매·전월세 공통)
     ② 한 단지에서 같은 날 5건 이상, 그중 60% 이상이 직거래 → 일괄 거래 추정 (매매만)
        (2021.11 이전 신고는 거래유형이 비어 있어 같은 날 8건 이상이면 일괄로 본다)
        v15.1 같은 날 20건 이상이면 중개거래여도 일괄로 본다(2026.12.10 금천구 W컨템포287 하루 129건 — 그 구 30일 거래의 75%라 '거래 급증 1위'로 잘못 보였다)
     ③ 한 단지에서 한 달 직거래 10건 이상이고 그 단지 거래의 70% 이상 → 일괄·분양전환 추정 (그 직거래만)
   items 는 같은 시군구·같은 달 목록이어야 한다. 반환: { items, dropped:[{…t, why:"small"|"bulk"}] } */
var APT_MIN_AREA = 30;
function aptOnly(items, kind) {
  var keep = [], dropped = [];
  items.forEach(function (t) {
    if (/^(Y|1|토지)/i.test(t.landLease || "")) dropped.push(Object.assign({}, t, { why: "lease" }));      /* 토지임대부 — 땅값이 빠진 가격 */
    else if (t.area > 0 && t.area < APT_MIN_AREA) dropped.push(Object.assign({}, t, { why: "small" })); else keep.push(t);
  });
  if (kind !== "sale") return { items: keep, dropped: dropped };
  function isDirect(t) { return /직거래/.test(t.dealingGbn || ""); }
  function known(t) { return /거래/.test(t.dealingGbn || ""); }
  var byDay = {}, byApt = {};
  keep.forEach(function (t) {
    var a = t.dong + "|" + t.apt, d = a + "|" + t.ym + "|" + t.day;
    (byDay[d] = byDay[d] || []).push(t);
    var g = byApt[a] || (byApt[a] = { n: 0, direct: 0 }); g.n++; if (isDirect(t)) g.direct++;
  });
  var bad = new Set();
  Object.keys(byDay).forEach(function (d) {
    var L = byDay[d]; if (L.length < 5) return;
    var kn = L.filter(known).length, dr = L.filter(isDirect).length;
    if (L.length >= 20 || (kn ? dr / L.length >= 0.6 : L.length >= 8)) L.forEach(function (t) { bad.add(t); });
  });
  keep.forEach(function (t) {
    var g = byApt[t.dong + "|" + t.apt];
    if (isDirect(t) && g.direct >= 10 && g.direct / g.n >= 0.7) bad.add(t);
  });
  return {
    items: keep.filter(function (t) { return !bad.has(t); }),
    dropped: dropped.concat(keep.filter(function (t) { return bad.has(t); }).map(function (t) { return Object.assign({}, t, { why: "bulk" }); }))
  };
}

/* ── 비정상적으로 몰린 단지 걸러내기 (v6.8) ────────────────────────────
   '많이 거래된 단지'에 입주장(새 아파트 첫 전세 계약)이나 임대 일괄 계약이 오르면 순위가 무의미해진다
   (예: 다산지금데시앙 30일 전세 528건 / 529세대). 단지 세대수 대비 30일 계약이 10%를 넘으면 뺀다.
   세대수는 저장소 kapt/{코드}.json 에서 앱의 이름 짝짓기(matchKaptAll)로 찾는다 — 여기서는 '세대수 확인'에만
   쓰고, 못 찾았다고 거래를 빼지는 않는다. 세대수를 모르면 준공 2년 안 + 30일 30건 이상이면 입주장으로 본다. */
var KM = null, ODD_SHARE = 0.10;
(function () {
  try {
    var html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
    var a = html.indexOf("var NAME_ALIAS = ["), b = html.indexOf("/* 한 곳만 찾을 때");
    if (a < 0 || b < a) throw new Error("matchKaptAll 을 찾지 못함");
    KM = new Function(html.slice(a, b) + "\nNAME_ALIAS.push([/dmc/g, '디엠씨']);\nreturn { matchKaptAll: matchKaptAll };")();
  } catch (e) { console.warn("세대수 짝짓기 비활성:", e.message); KM = null; }
})();
var KLIST = {};
function kaptList(lawd) {
  if (KLIST[lawd] !== undefined) return KLIST[lawd];
  var list = null;
  try {
    var k = JSON.parse(fs.readFileSync(path.join(ROOT, "kapt", lawd + ".json"), "utf8"));
    list = (k.cx || []).map(function (x) { return { kaptCode: x.k, name: x.n, addr: x.a, _st: x }; });
  } catch (e) { list = null; }
  return (KLIST[lawd] = list && list.length ? list : null);
}
function householdsOf(lawd, groups) {             /* groups: [{apt, dong}] → 세대수 배열 (모르면 null) */
  var list = KM && kaptList(lawd);
  if (!list || !groups.length) return groups.map(function () { return null; });
  var res = KM.matchKaptAll(list, groups.map(function (g) { return { apt: g.apt.replace(/(\d+)\s*,\s*\d+/g, "$1"), dong: g.dong }; }));
  return res.map(function (r) { return r && r.it && r.it._st && r.it._st.hh ? r.it._st.hh : null; });
}
var ODD_LOG = [];
/* list: 순위 후보(단지·평형대별), all: 같은 종류의 30일 거래 전부 → 정상 단지만 12곳 + 뺀 단지 */
function dropOdd(lawd, list, all, kindName, thisYear) {
  var tot = {}, by = {};
  all.forEach(function (t) { var a = t.dong + "|" + t.apt; tot[a] = (tot[a] || 0) + 1; by[a] = Math.max(by[a] || 0, Number(t.buildYear) || 0); });
  var cand = list.slice(0, 30), hh = householdsOf(lawd, cand), keep = [], odd = [];
  cand.forEach(function (g, i) {
    var a = g.dong + "|" + g.apt, n = tot[a] || g.n, h = hh[i];
    if (h) g.hh = h;
    var bad = h ? n / h > ODD_SHARE : (by[a] >= thisYear - 1 && n >= 30);
    if (bad) { odd.push({ apt: g.apt, dong: g.dong, kind: kindName, n: n, hh: h || null, by: by[a] || null }); ODD_LOG.push(lawd + " " + g.apt + " " + kindName + " " + n + "건/" + (h || "?") + "세대"); }
    else keep.push(g);
  });
  return { keep: keep.slice(0, 12), odd: odd };
}

/* ── 대장아파트 (v7.1) ─────────────────────────────────────────────────
   사람들이 '그 동네 시세'로 보는 건 신축·대단지 대장의 값이다. 지역·평형대마다 3곳을 고른다.
     후보 순서: ① 500세대↑ & 준공 20년 이내 → ② 300세대↑ → ③ 150세대↑ (앞 단계에서 3곳이 안 차면 다음 단계로 채움)
     같은 단계 안에서는 최근 12개월 안 가장 최근 거래의 ㎡당 가격이 높은 순.
   세대수는 kapt/{코드}.json(이름·지번 짝짓기), 준공연도·거래는 실거래. 세대수 자료가 아예 없는 지역은 준공 20년 이내만으로 고른다.
   값은 '같은 면적의 가장 최근 거래'(직거래 제외), 전고점은 2020년 이후 같은 면적 최고가. */
var LEAD_RULE = String(process.env.LEAD_RULE || "price");   /* v13.4 "price" = 실거래 금액순(기본) · "tier" = 예전 규칙(대단지·신축 먼저) */
/* v14.4 고르는 법 — 실거래 금액 그대로, 빠지는 단지가 없게:
     ① 단지·면적(전용 반올림)마다 '대표 거래' = 최근 3개월(90일) 안에 가장 비싸게 팔린 거래. 3개월 안 거래가 없으면 최근 1년 안 가장 최근 거래.
        (예전엔 '가장 최근 거래 1건'이라 저층·급매 한 건에 대장이 통째로 밀려났다 — 인천 계양구 힐스테이트자이계양 59㎡: 30층 6.66억, 그 뒤 2층 4.2억 → 7위)
     ② 한 면적대 안에 타입이 여럿이면 대표 거래가 가장 비싼 타입이 그 단지의 값.
        (예전엔 '가장 최근에 거래된 타입'이라, 75㎡가 나중에 팔리면 84㎡ 대장이 75㎡ 값으로 밀려났다 — 수원 팔달구 매교역푸르지오SK뷰 85㎡ 11.4억이 75㎡ 9.9억으로)
     ③ 그 값이 높은 순으로 3곳(같으면 더 최근 거래).
   적는 값: p = 대표 거래 [금액, 날짜, 층] · ar = 그 거래의 전용면적(반올림 — ㎡당가 계산용, 화면 이름은 tyOf 규칙으로 84·59)
            · n3 = 그 타입의 최근 3개월 거래 수(0 이면 p 는 3개월 밖의 가장 최근 거래) · lt = 그 타입의 가장 최근 거래(p 와 다를 때만)
            · mx = 2020년 이후 같은 타입 최고가. v14.5 '면적'은 타입(tyOf) — 84.97㎡(반올림 85)와 84.4㎡ 는 같은 84 타입으로 묶는다.
   skip = 옛 기록만 남은 이름(phantomKeys). */
var LEAD_WIN = Number(process.env.LEAD_WIN || 90), LEAD_RULE_V = 2;
function lbOf(area) { return area < 55 ? "S" : area < 70 ? "59" : area < 95 ? "84" : "L"; }
function leadersOf(lawd, hi, sale, cur, today, skip) {
  leadersOf.pool = []; skip = skip || {};
  var cut = dayN(shiftDay(today, -365)), cut3 = dayN(shiftDay(today, -LEAD_WIN)), Y = today.getFullYear(), L = {}, M = {}, YR = {}, N30 = {}, H3 = {}, N3 = {};
  function put(ak, ty, rec, isMax) {          /* ty = 타입(tyOf) · rec = [금액, 날짜, 층, 반올림 면적] */
    var T = isMax ? M : L, row = T[ak] || (T[ak] = {}), c = row[ty];
    if (isMax ? (!c || rec[0] > c[0] || (rec[0] === c[0] && rec[1] < c[1])) : (!c || rec[1] > c[1] || (rec[1] === c[1] && rec[0] > c[0]))) row[ty] = rec;   /* 최고가가 같으면 처음 찍은 날 · 가장 최근 거래가 같은 날이면 높은 값 */
  }
  Object.keys(hi.l || {}).forEach(function (ak) { Object.keys(hi.l[ak]).forEach(function (ar) { var r = hi.l[ak][ar]; put(ak, String(tyOf(ar)), [r[0], r[1], r[2], Number(ar)], false); }); });
  Object.keys(hi.m || {}).forEach(function (ak) { Object.keys(hi.m[ak]).forEach(function (ar) { var r = hi.m[ak][ar]; put(ak, String(tyOf(ar)), [r[0], r[1], r[2], Number(ar)], true); }); });
  Object.keys(hi.y || {}).forEach(function (ak) { YR[ak] = hi.y[ak]; });
  sale.forEach(function (t) {
    if (!priced(t)) return;
    var ak = t.dong + "|" + t.apt, ty = String(tyOf(t.area)), rec = [t.amount, dnum(t), Number(t.floor) || 0, Math.round(t.area)];
    put(ak, ty, rec, false); put(ak, ty, rec, true);
    if (t.buildYear) YR[ak] = Number(t.buildYear);
    if (rec[1] > cut3) { var k3 = ak + "|" + ty, c3 = H3[k3]; N3[k3] = (N3[k3] || 0) + 1; if (!c3 || rec[0] > c3[0] || (rec[0] === c3[0] && rec[1] > c3[1])) H3[k3] = rec; }   /* 최근 3개월 최고가 거래 */
  });
  cur.forEach(function (t) { var k = t.dong + "|" + t.apt + "|" + lbOf(Math.round(t.area)); N30[k] = (N30[k] || 0) + 1; });
  var repOf = function (ak, ty) { var r = L[ak][ty]; if (!r || r[1] <= cut) return null; return H3[ak + "|" + ty] || r; };   /* 대표 거래 — 그 타입의 3개월 최고가, 없으면 1년 안 가장 최근 거래 */
  var better = function (a, b) { return !b || a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]); };
  var aks = Object.keys(L).filter(function (ak) { return !skip[ak] && Object.keys(L[ak]).some(function (ar) { return L[ak][ar][1] > cut; }); });
  if (!aks.length) return null;
  var groups = aks.map(function (ak) { var i = ak.indexOf("|"); return { dong: ak.slice(0, i), apt: ak.slice(i + 1) }; });
  var hh = householdsOf(lawd, groups), anyHH = hh.some(function (x) { return x; }), out = { hh: anyHH };
  var mk = function (i, ak, best, extra) {
    var lt = L[ak][String(best.ty)], c = { apt: groups[i].apt, dong: groups[i].dong, hh: hh[i] || null, by: YR[ak] || null, ar: best.ar, p: [best.p[0], best.p[1], best.p[2]], mx: [best.mx[0], best.mx[1]] };
    if (c.mx[0] < c.p[0]) c.mx = [c.p[0], c.p[1]];
    Object.keys(extra).forEach(function (k) { c[k] = extra[k]; });
    c.n3 = N3[ak + "|" + best.ty] || 0;
    if (lt && (lt[0] !== c.p[0] || lt[1] !== c.p[1])) c.lt = [lt[0], lt[1], lt[2]];
    return c;
  };
  ["S", "59", "84", "L"].forEach(function (bk) {
    var cand = [];
    aks.forEach(function (ak, i) {
      var best = null;
      Object.keys(L[ak]).forEach(function (ty) {
        if (lbOf(Number(ty)) !== bk) return;
        var r = repOf(ak, ty); if (!r) return;
        if (!best || better(r, best.p)) best = { ty: Number(ty), ar: r[3] || Number(ty), p: r, mx: (M[ak] && M[ak][ty]) || r };   /* 면적대 안에서 가장 비싸게 팔린 타입 */
      });
      if (!best) return;
      var h = hh[i], by = YR[ak] || null, young = by && by >= Y - 20;
      var tier = anyHH ? (h >= 500 && young ? 1 : h >= 300 ? 2 : h >= 150 ? 3 : 9) : (young ? 1 : 9);
      if (LEAD_RULE !== "price" && tier > 3) return;
      cand.push(mk(i, ak, best, { n30: N30[ak + "|" + bk] || 0, tier: tier, ppm: best.p[0] / best.ar }));
    });
    if (LEAD_RULE === "price") cand.sort(function (a, b) { return b.p[0] - a.p[0] || b.p[1] - a.p[1]; });   /* 실거래가 그대로 — 그 면적대에서 가장 비싸게 팔린 순(세대수·준공연도는 보지 않음, 참고로만 적는다) */
    else cand.sort(function (a, b) { return a.tier - b.tier || b.ppm - a.ppm; });
    if (cand.length) { cand.slice(0, bk === "59" || bk === "84" ? 5 : 3).forEach(function (c) { leadersOf.pool.push(c.dong + "|" + c.apt); });   /* 대장 실거래 장부용 후보(59·84는 5곳, 소형·대형은 3곳) */
      out[bk] = cand.slice(0, 3).map(function (c) { delete c.ppm; return c; }); }
  });
  /* v13.5 평단가 대장 "P" — 평형을 가리지 않고 ㎡당 실거래가가 가장 높은 3곳. 단지마다 면적별 대표 거래 중 ㎡당가가 제일 높은 것을 그 단지의 값으로 본다 */
  var pc = [];
  aks.forEach(function (ak, i) {
    var best = null;
    Object.keys(L[ak]).forEach(function (ty) { var r = repOf(ak, ty); if (!r) return; var a = r[3] || Number(ty); if (!(a > 0)) return; var pp = r[0] / a; if (!best || pp > best.ppm || (pp === best.ppm && r[1] > best.p[1])) best = { ty: Number(ty), ar: a, p: r, mx: (M[ak] && M[ak][ty]) || r, ppm: pp }; });   /* ㎡당가는 그 거래의 면적으로 */
    if (!best) return;
    pc.push(mk(i, ak, best, { n30: ["S", "59", "84", "L"].reduce(function (q, b) { return q + (N30[ak + "|" + b] || 0); }, 0), pm: Math.round(best.ppm), ppm: best.ppm }));
  });
  pc.sort(function (a, b) { return b.ppm - a.ppm || b.p[1] - a.p[1]; });
  if (pc.length) { pc.slice(0, 5).forEach(function (c) { leadersOf.pool.push(c.dong + "|" + c.apt); }); out.P = pc.slice(0, 3).map(function (c) { delete c.ppm; return c; }); }
  leadersOf.pool = leadersOf.pool.filter(function (ak, i, a) { return a.indexOf(ak) === i; });
  return out;
}
/* 옛 기록만 남은 이름 가려내기(v14.4) — 최고가 장부(data/highs)는 봉인한 달을 다시 받지 않는다. 그 뒤에 법정동·단지명이 바뀌면
   (순천 트리마제순천1단지: 조례동 → 왕지동) 옛 이름이 '최근 1년 안에 거래가 있는 단지'로 남아 같은 단지가 대장에 두 번 올라 한 자리를 빼앗는다.
   대장 장부(data/highs/lead)는 과거 달을 지금의 응답으로 다시 훑는다 → '장부가 그 달까지 온전히 채워졌는데 그 이름의 거래가 한 건도 없다'면 옛 기록으로 보고
   대장 후보에서만 뺀다(두 장부는 지우지 않는다 — 판단이 틀려도 잃는 것이 없게). */
function phantomKeys(g, hi, sale) {
  var out = {}; if (!g || !g.t || g.from == null || !hi || !hi.l) return out;
  var live = {}; (sale || []).forEach(function (t) { if (priced(t)) live[t.dong + "|" + t.apt] = 1; });
  var part = g.part || [], reFor = g.reFor || [];
  (g.want || []).forEach(function (ak) {
    if (live[ak] || !hi.l[ak]) return;
    var last = 0; Object.keys(hi.l[ak]).forEach(function (ar) { var d = hi.l[ak][ar][1]; if (d > last) last = d; }); if (!last) return;
    var ym = Math.floor(last / 100), cov = part.indexOf(ak) < 0 ? g.from : (g.re != null && reFor.indexOf(ak) >= 0 ? g.re : null);
    if (cov == null || ym < cov) return;                       /* 그 달이 장부에 온전히 들어 있지 않으면 판단하지 않는다 */
    if (!(g.t[ak] || []).some(function (r) { return Math.floor(r[0] / 100) >= cov; })) out[ak] = 1;
  });
  return out;
}

/* 직거래는 가족 간 거래처럼 시세와 먼 값이 섞여 가격 계산(중위가·최고가·신고가)에서 뺀다. 건수에는 넣는다. */
function priced(t) { return !/직거래/.test(t.dealingGbn || ""); }
/* 짧은 지문(FNV-1a 32비트 ×2 → base36) — 거래 하나를 12자 안팎으로 */
function fp(str) { var h1 = 0x811c9dc5, h2 = 0x01000193; for (var i = 0; i < str.length; i++) { var c = str.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619) >>> 0; h2 = Math.imul(h2 ^ c, 2246822519) >>> 0; } return h1.toString(36) + h2.toString(36).slice(0, 4); }

/* 한 달치를 끝까지 (1,000건씩 쪽 넘김) 받은 뒤 아파트만 남긴다. 뺀 거래는 list.dropped 에 */
async function trades(lawd, kind, ym) {
  var all = [];
  for (var page = 1; page <= 8; page++) {
    var j = await getJson(SITE + "/api/trades?raw=1&numOfRows=1000&pageNo=" + page + "&kind=" + kind + "&lawd=" + lawd + "&ym=" + ym);
    if (j.error) throw new Error(j.error);
    var got = j.items || [];
    all = all.concat(got);
    if (!j.totalCount || page * 1000 >= j.totalCount || got.length < 1000) break;
  }
  all = all.filter(function (t) {
    t._ym = ym;
    return !t.canceled && t.area > 0 && (kind === "sale" ? t.amount > 0 : (t.deposit > 0 || t.rent > 0));
  });
  var f = aptOnly(all, kind);
  f.items.dropped = f.dropped;
  return f.items;
}

function topDeals(list, n) {
  return list.slice().sort(function (a, b) { return b.amount - a.amount; }).slice(0, n).map(function (t) {
    return { apt: t.apt, dong: t.dong, amount: t.amount, area: t.area, floor: t.floor, d: dnum(t), buildYear: t.buildYear };
  });
}
function key(t) { return t.dong + "|" + t.apt + "|" + band(t.area); }
/* v14.5 주택형(타입) 이름 — 전용면적을 반올림하되 84.5~85㎡ 는 84, 59.5~60㎡ 는 59.
   사람들은 전용 84.97㎡ 를 '84'로, 59.98㎡ 를 '59'로 부른다(국민주택규모 85㎡ · 소형 60㎡ 바로 아래로 짓는다). 반올림만 하면 85 · 60 으로 따로 보였다.
   최고가 장부(data/highs)의 칸 이름(반올림 면적)은 그대로 두고, 견주고 고를 때만 이 이름으로 묶는다 — 84 칸과 85 칸은 같은 84 타입.
   (자료에서 반올림 85 칸의 100%, 60 칸의 99.7%가 85·60 미만 — 대장 장부의 거래 42만 건) */
function tyOf(a) { var r = Math.round(Number(a)); return r === 85 ? 84 : r === 60 ? 59 : r; }
/* 신고가는 '같은 단지 · 같은 타입'끼리만 견준다 — 74㎡와 84㎡를 한 평형대로 묶으면
   넓은 집이 팔린 것만으로 신고가처럼 보인다 (v6.6) · v14.5 84.97㎡(반올림 85)와 84.4㎡ 는 같은 84 타입 */
function tkey(t) { return t.dong + "|" + t.apt + "|" + tyOf(t.area); }
function ymNext(ym) { var y = Math.floor(ym / 100), m = ym % 100 + 1; return m === 13 ? (y + 1) * 100 + 1 : y * 100 + m; }

/* ── 역대 최고가 장부 data/highs/{lawd}.json (v6.4) ──────────────────────
   '역대 신고가'를 가리려면 그 단지·평형대가 예전에 얼마까지 팔렸는지 알아야 한다.
   월별 집계 저장본은 중위값만 있어 최고가를 모른다 → 실거래를 한 번씩 훑어 최고가만 모아 둔다.
     · 봉인 구간: 최근 4개월보다 앞선 달들 (신고·해제가 거의 끝난 달). 달이 바뀌면 한 달씩 앞으로 봉인한다.
     · 과거로 넓히기: 매일 밤 지역마다 BACKFILL_MONTHS(기본 12)개월씩 2020.01까지 거슬러 올라간다.
       253곳 × 12개월 ≈ 3,000회가 더 들고, 약 7일이면 2020년까지 다 채운다. 그 뒤로는 달이 바뀔 때 1회.
   모양: { v:2, from:YYYYMM, to:YYYYMM, m:{ "동|단지": { "85": [금액, YYYYMMDD, 층] } } }
   v2(v6.6): 열쇠가 평형대 → 전용면적(㎡ 반올림), 직거래 제외. v1 장부는 버리고 다시 쌓는다. */
var HI_DIR = path.join(ROOT, "data", "highs"), HI_START = 202001;
var BACKFILL = Number(process.env.BACKFILL_MONTHS == null ? 12 : process.env.BACKFILL_MONTHS);
function loadHi(lawd) { try { var h = JSON.parse(fs.readFileSync(path.join(HI_DIR, lawd + ".json"), "utf8")); return h && h.v === 2 ? h : null; } catch (e) { return null; } }
function saveHi(lawd, h) { fs.mkdirSync(HI_DIR, { recursive: true }); fs.writeFileSync(path.join(HI_DIR, lawd + ".json"), JSON.stringify(h)); }
function foldHi(h, list) {
  list.forEach(function (t) {
    if (!priced(t)) return;
    var ak = t.dong + "|" + t.apt, b = String(Math.round(t.area));
    var row = h.m[ak] || (h.m[ak] = {}), cur = row[b];
    if (!cur || t.amount > cur[0]) row[b] = [t.amount, dnum(t), Number(t.floor) || 0];
    /* v7.1 대장아파트용 — 같은 면적의 가장 최근 거래와 준공연도 */
    if (h.l) {
      var lr = h.l[ak] || (h.l[ak] = {}), lc = lr[b];
      if (!lc || dnum(t) > lc[1]) lr[b] = [t.amount, dnum(t), Number(t.floor) || 0];
      if (t.buildYear) h.y[ak] = Number(t.buildYear);
    }
  });
}
function hiGet(h, k) {                     /* k = 동|단지|타입 — 장부의 칸(반올림 면적) 가운데 같은 타입인 칸들의 최고가 */
  if (!h) return null;
  var i = k.lastIndexOf("|"), row = h.m[k.slice(0, i)], ty = Number(k.slice(i + 1)), best = null;
  if (!row) return null;
  Object.keys(row).forEach(function (b) { if (tyOf(Number(b)) !== ty) return; var r = row[b]; if (!best || r[0] > best[0]) best = r; });
  return best;
}
var HI_CALLS = 0;
async function updateHi(lawd, sealTo, lTarget) {
  var h = loadHi(lawd) || { v: 2, from: null, to: null, m: {} }, fresh = h.to == null;
  /* 최근 거래 장부(l)가 없던 v2 장부는 봉인 끝 다음 달부터 거꾸로 13개월을 한 번 더 훑어 채운다 */
  if (!h.l) { h.l = {}; h.y = {}; h.lb = fresh ? null : ymNext(h.to); }
  try {
    if (h.to == null) { foldHi(h, await trades(lawd, "sale", sealTo)); HI_CALLS++; h.from = h.to = sealTo; h.lb = sealTo; }
    else while (h.to < sealTo) { var nx = ymNext(h.to); foldHi(h, await trades(lawd, "sale", nx)); HI_CALLS++; h.to = nx; }
    for (var i = 0; i < BACKFILL && h.from > HI_START; i++) {
      var pm = ymPrev(h.from);
      foldHi(h, await trades(lawd, "sale", pm)); HI_CALLS++; h.from = pm;
      if (fresh) h.lb = pm;
    }
    for (var j = 0; j < 13 && h.lb > lTarget; j++) {
      var lm = ymPrev(h.lb);
      foldHi(h, await trades(lawd, "sale", lm)); HI_CALLS++; h.lb = lm;
    }
  } catch (e) { /* 실패한 달은 넘기지 않는다 — 다음 밤에 거기서 다시 */ }
  saveHi(lawd, h);
  return h;
}
/* ── 대장 실거래 장부 data/highs/lead/{lawd}.json (v13.1) ──────────────────
   '대장 기준 지수'를 연 중위가가 아니라 거래 한 건 한 건으로 만들기 위한 장부. 대장(소형·59·84·대형·평단가)과 그 후보 단지의 직거래 아닌 매매를 면적 가리지 않고 모두 적어 둔다(v13.5 장부 v2).
     · 매일: 이미 받은 최근 4개월 거래에서 대장 단지 것만 골라 그 달들을 통째로 갈아 끼운다(뒤늦은 신고·해제 반영, 추가 호출 없음).
     · 과거: 매일 밤 지역마다 LEAD_BACKFILL_MONTHS(기본 12)개월씩 LEAD_START(기본 2015.01)까지 거슬러 올라간다 — 253곳 × 12 ≈ 3,000회/일, 약 11일이면 끝나고 그 뒤 추가 호출 0.
     · 처음 보는 단지가 '대장 3곳'에 오르면 그 지역만 과거를 다시 훑는다(이미 적힌 달은 갈아 끼우므로 겹치지 않는다). 후보 4~5번째만 바뀐 것으로는 다시 받지 않는다(v13.2).
     · LEAD_ONLY=1 이면 이 장부만 채우고 끝낸다(v13.2 · Actions 일부만 "lead").
     · v14.4 새 대장이 오르면 기록을 지우지 않고 '다시 훑는 자리(re)'만 최근 달에서 from 까지 거슬러 내려간다. 소형·대형 대장도 대상(updateLead 설명 참고).
   모양: { v:2, from:YYYYMM(여기까지 훑음), want:["동|단지"…최대 30], t:{ "동|단지": [[YYYYMMDD, 금액(만원), 전용㎡, 층], …] },
           part?:[옛 거래가 비어 있을 수 있는 단지], re?:YYYYMM(다시 훑는 자리), reFor?:[이번 훑기가 채워 주는 단지] } */
var LEAD_DIR = path.join(HI_DIR, "lead"), LEAD_START = Number(process.env.LEAD_START || 201501), LEAD_BACKFILL = Number(process.env.LEAD_BACKFILL_MONTHS == null ? 12 : process.env.LEAD_BACKFILL_MONTHS), LEAD_CALLS = 0, LEAD_STAT = { done: 0, n: 0, minFrom: 0, trades: 0, re: 0 };
function loadLead(lawd) { try { var g = JSON.parse(fs.readFileSync(path.join(LEAD_DIR, lawd + ".json"), "utf8")); return g && g.v === 2 ? g : null; }   /* v13.5 장부 v2 — 모든 면적을 적는다(v1 은 59·84만 있어 처음부터 다시 받는다) */ catch (e) { return null; } }
function foldLeadMonth(g, list, W, ym) {
  Object.keys(g.t).forEach(function (ak) { g.t[ak] = g.t[ak].filter(function (r) { return Math.floor(r[0] / 100) !== ym; }); });
  list.forEach(function (t) { if (!priced(t)) return; var ak = t.dong + "|" + t.apt; if (!W[ak]) return; var d = dnum(t); if (Math.floor(d / 100) !== ym) return; (g.t[ak] || (g.t[ak] = [])).push([d, t.amount, Math.round(t.area * 10) / 10, Number(t.floor) || 0]); });
}
async function updateLead(lawd, pool, sale, months, must) {
  if (!pool || !pool.length) return;
  var g = loadLead(lawd) || { v: 2, from: null, want: [], t: {} }, fresh = g.from == null;
  /* part = 과거를 훑던 도중에 후보로 들어와 옛 거래가 비어 있을 수 있는 단지.
     v14.4 다시 훑기 — 예전엔 처음 보는 단지가 대장 3곳에 오르면 장부의 시작(from)을 최근 달로 되돌려 그 지역 기록 전체를 처음부터 다시 받았다(그동안 지수가 짧아짐).
     이제는 기록을 그대로 둔 채 '다시 훑는 자리(re)'만 최근 달에서 from 까지 거슬러 내려간다 — 이미 적힌 달은 통째로 갈아 끼우므로 겹치지 않고, 다른 대장의 기록은 그동안에도 온전하다.
     reFor = 이번 훑기가 채워 주는 단지들. 훑기가 from 에 닿으면 그 단지들은 part 에서 빠진다. 소형·대형 대장도 대상이다(예전엔 59·84·평단가만이라 소형·대형 지수에 10년짜리 빈 구간이 있었다). */
  var part = (g.part || []).slice(), re = g.re != null ? g.re : null, reFor = (g.reFor || []).slice();
  if (!fresh) pool.forEach(function (ak) { if (g.want.indexOf(ak) < 0 && part.indexOf(ak) < 0) part.push(ak); });
  var want = pool.concat(g.want.filter(function (ak) { return pool.indexOf(ak) < 0; })).filter(function (ak, i, a) { return a.indexOf(ak) === i; }).slice(0, 30), W = {}; want.forEach(function (ak) { W[ak] = 1; });
  Object.keys(g.t).forEach(function (ak) { if (!W[ak]) delete g.t[ak]; }); g.want = want; part = part.filter(function (ak) { return W[ak]; }); reFor = reFor.filter(function (ak) { return W[ak]; });
  var byM = {}; months.forEach(function (m) { byM[m] = []; }); sale.forEach(function (t) { var m = Math.floor(dnum(t) / 100); if (byM[m]) byM[m].push(t); });
  months.forEach(function (m) { foldLeadMonth(g, byM[m], W, m); });
  var oldest = months.length ? Math.min.apply(null, months) : ymNext(ymOf(new Date(Date.now() + 9 * 3600000)));   /* 대장만 받는 실행(LEAD_ONLY)은 이번 달부터 거꾸로 */
  if (fresh || g.from > oldest) g.from = oldest;
  if (g.from >= oldest) { part = []; re = null; reFor = []; }     /* 장부가 최근 달들뿐이면 빈 구간이 있을 수 없다 */
  else if ((must || []).some(function (ak) { return part.indexOf(ak) >= 0 && !(re != null && reFor.indexOf(ak) >= 0); })) { re = oldest; reFor = part.slice(); }   /* 대장인데 옛 거래가 비어 있을 수 있는 단지가 있다 → (다시) 훑기 시작 */
  var budget = LEAD_BACKFILL;
  try {
    while (budget > 0 && re != null && re > g.from) { var pm = ymPrev(re); foldLeadMonth(g, await trades(lawd, "sale", pm), W, pm); LEAD_CALLS++; re = pm; budget--; }
    if (re != null && re <= g.from) { part = part.filter(function (ak) { return reFor.indexOf(ak) < 0; }); re = null; reFor = []; }
    while (budget > 0 && re == null && g.from > LEAD_START) { var pm2 = ymPrev(g.from); foldLeadMonth(g, await trades(lawd, "sale", pm2), W, pm2); LEAD_CALLS++; g.from = pm2; budget--; }
  } catch (e) { /* 실패한 달은 다음 밤에 거기서 다시 */ }
  if (part.length) g.part = part; else delete g.part;
  if (re != null) { g.re = re; g.reFor = reFor; LEAD_STAT.re++; } else { delete g.re; delete g.reFor; }
  var n = 0; Object.keys(g.t).forEach(function (ak) { g.t[ak].sort(function (a, b) { return a[0] - b[0]; }); n += g.t[ak].length; if (!g.t[ak].length) delete g.t[ak]; });
  fs.mkdirSync(LEAD_DIR, { recursive: true }); fs.writeFileSync(path.join(LEAD_DIR, lawd + ".json"), JSON.stringify(g));
  LEAD_STAT.n++; LEAD_STAT.trades += n; if (g.from <= LEAD_START) LEAD_STAT.done++; if (g.from > LEAD_STAT.minFrom) LEAD_STAT.minFrom = g.from;
}
/* ── 한 지역 요약 (최근 30일 창) ── */
async function summarize(lawd, today) {
  var d0 = dayN(shiftDay(today, -30)), d1 = dayN(shiftDay(today, -60)), d2 = dayN(shiftDay(today, -90)), d7 = dayN(shiftDay(today, -7));
  var ym = ymOf(today), months = [ym, ymPrev(ym), ymPrev(ymPrev(ym)), ymPrev(ymPrev(ymPrev(ym)))];
  var sale = [], rent = [];
  var sp = await Promise.all(months.map(function (m) { return trades(lawd, "sale", m); }));
  var drop = [];
  sp.forEach(function (a) { sale = sale.concat(a); drop = drop.concat(a.dropped || []); });
  var rp = await Promise.all(months.slice(0, 3).map(function (m) { return trades(lawd, "rent", m).catch(function () { return []; }); }));
  var rdrop = [];
  rp.forEach(function (a) { rent = rent.concat(a); rdrop = rdrop.concat(a.dropped || []); });
  /* 월별 집계 장부 — 옛 저장본 규칙 그대로(필터 없음: 뺀 거래도 합쳐서) */
  try {
    /* v9.92 확정 기준(정확 계산): 어떤 달의 마지막 계약일 + 30일(신고기한) + 1일(기한일 신고분 API 반영) 이 지나면 그 달 확정.
       예) 9월(30일) → 10.30 기한 → 11.1 확정 / 10월(31일) → 11.30 기한 → 12.2 확정 / 1월(31일) → 3.2 기한(2월 28일) → 3.4 확정 */
    var finalBefore = finalYmAsOf(today);
    saveMonthly(lawd, monthlyCells(sale.concat(drop), rent.concat(rdrop), months, months.slice(0, 3)), finalBefore, ymPrev(ymPrev(ymPrev(ymPrev(ymPrev(ym))))));
  } catch (e) { console.warn(lawd, "월별 장부 실패:", e.message); }
  var cur = sale.filter(function (t) { return dnum(t) > d0; });
  var prv = sale.filter(function (t) { var d = dnum(t); return d > d1 && d <= d0; });
  /* v9.5 정확한 '새 신고' 판정용 — 최근 60일 계약 거래의 지문(같은 값이 여러 건이면 #순번) */
  var tkSeen = {}, tk = sale.filter(function (t) { return dnum(t) > d1; }).map(function (t) {
    var base0 = t.apt + "|" + t.dong + "|" + Math.round(t.area * 100) + "|" + (t.floor || "") + "|" + t.amount + "|" + dnum(t), k2 = (tkSeen[base0] = (tkSeen[base0] || 0) + 1);
    return [fp(base0 + "#" + k2), dnum(t), t.apt, t.dong, Math.round(t.area * 100) / 100, t.floor || null, t.amount, priced(t) ? 1 : 0];
  });
  var base = sale.filter(function (t) { var d = dnum(t); return d > d2 && d <= d0; });
  var rentAll = rent.filter(function (t) { return dnum(t) > d0; });
  var rentCur = rentAll.filter(function (t) { return t.jeonse && t.deposit > 0; });   /* 전세 */
  var wolCur = rentAll.filter(function (t) { return !t.jeonse; });                    /* 월세(반전세 포함) */
  /* 많이 거래된 단지 — 전세 · 월세 (단지·평형대별) */
  function busyRent(list, wol) {
    var m = {};
    list.forEach(function (t) {
      var k = key(t), g = m[k] || (m[k] = { apt: t.apt, dong: t.dong, band: band(t.area), n: 0, dep: [], rent: [], max: 0 });
      g.n++; g.dep.push(t.deposit); if (wol) g.rent.push(t.rent); if (t.deposit > g.max) g.max = t.deposit;
    });
    return Object.keys(m).map(function (k) {
      var g = m[k], o = { apt: g.apt, dong: g.dong, band: g.band, n: g.n, med: median(g.dep) };
      if (wol) o.rentMed = median(g.rent); else o.max = g.max;
      return o;
    }).sort(function (a, b) { return b.n - a.n; }).slice(0, 30);
  }
  var week = cur.filter(function (t) { return dnum(t) > d7; }).length;
  /* 역대 최고가 장부 — 최근 4개월 바로 앞 달까지 봉인 */
  var hi = await updateHi(lawd, ymPrev(months[3]), ymOf(shiftDay(today, -396)));
  /* 많이 거래된 단지·갭 — 단지·평형대별. 건수는 전부, 가격(중위·최고)은 직거래 뺀 거래로 */
  var byK = {};
  cur.forEach(function (t) {
    var k = key(t), g = byK[k] || (byK[k] = { apt: t.apt, dong: t.dong, band: band(t.area), n: 0, max: null, prices: [], je: [] });
    g.n++;
    if (!priced(t)) return;
    g.prices.push(t.amount);
    if (!g.max || t.amount > g.max.amount) g.max = { amount: t.amount, floor: t.floor, area: t.area, d: dnum(t) };
  });
  rentCur.forEach(function (t) { var g = byK[key(t)]; if (g) g.je.push(t.deposit); });
  var groups = Object.keys(byK).map(function (k) {
    var g = byK[k];
    g.med = g.prices.length ? median(g.prices) : null; g.jeMed = g.je.length >= 2 ? median(g.je) : null; g.jeN = g.je.length;
    g.gap = (g.jeMed != null && g.med != null && g.prices.length >= 2) ? g.med - g.jeMed : null;
    delete g.prices; delete g.je;
    return g;
  }).filter(function (g) { return g.max; });
  /* 신고가 — 같은 단지·같은 전용면적, 직거래 제외 */
  var freshMax = {};                                  /* 봉인 뒤 ~ 30일 창 직전의 거래 (장부에 아직 안 들어간 부분) */
  sale.forEach(function (t) {
    if (dnum(t) > d0 || !priced(t)) return;
    var k = tkey(t); if (!freshMax[k] || t.amount > freshMax[k][0]) freshMax[k] = [t.amount, dnum(t), Number(t.floor) || 0];
  });
  var baseMax = {}, baseN = {};
  base.forEach(function (t) { if (!priced(t)) return; var k = tkey(t); baseN[k] = (baseN[k] || 0) + 1; if (!baseMax[k] || t.amount > baseMax[k]) baseMax[k] = t.amount; });
  var byT = {};
  cur.forEach(function (t) {
    if (!priced(t)) return;
    var k = tkey(t), g = byT[k] || (byT[k] = { apt: t.apt, dong: t.dong, band: band(t.area), area: tyOf(t.area), n: 0, max: null });
    g.n++;
    if (!g.max || t.amount > g.max.amount) g.max = { amount: t.amount, floor: t.floor, area: t.area, d: dnum(t) };
  });
  var highs = Object.keys(byT).map(function (k) {
    var g = byT[k];
    g.baseMax = baseMax[k] || null; g.baseN = baseN[k] || 0;
    g.up = (g.baseMax && g.baseN >= 2) ? Math.round((g.max.amount / g.baseMax - 1) * 1000) / 10 : null;
    /* 30일 창 이전의 모든 기록 중 최고 (장부 + 봉인 안 된 최근분) */
    var a = hiGet(hi, k), f = freshMax[k], pa = (a && f) ? (f[0] > a[0] ? f : a) : (a || f);
    g.allPrev = pa || null;
    g.upAll = pa ? Math.round((g.max.amount / pa[0] - 1) * 1000) / 10 : null;
    return g;
  });
  var LSKIP = {}; try { LSKIP = phantomKeys(loadLead(lawd), hi, sale); } catch (e) {}   /* v14.4 옛 기록만 남은 이름(동·단지명이 바뀐 것)은 대장 후보에서 뺀다 */
  var LDR = leadersOf(lawd, hi, sale, cur, today, LSKIP), LPOOL = (leadersOf.pool || []).slice();   /* 같은 틱에서 바로 읽는다(지역 여러 곳이 번갈아 돌아도 섞이지 않게) */
  var LMUST = []; ["59", "84", "P", "S", "L"].forEach(function (bk) { ((LDR && LDR[bk]) || []).forEach(function (x) { var ak = x.dong + "|" + x.apt; if (LMUST.indexOf(ak) < 0) LMUST.push(ak); }); });   /* v14.4 소형·대형 대장도 과거 거래를 채운다 */
  try { await updateLead(lawd, LPOOL, sale, months, LMUST); } catch (e) { console.warn(lawd, "대장 실거래 장부 실패:", e.message); }
  var curP = cur.filter(priced), prvP = prv.filter(priced);
  var thisYear = Math.floor(ym / 100);
  var oddS = dropOdd(lawd, groups.slice().sort(function (a, b) { return b.n - a.n; }), cur, "매매", thisYear);
  var oddJ = dropOdd(lawd, busyRent(rentCur, false), rentAll, "전세", thisYear);
  var oddW = dropOdd(lawd, busyRent(wolCur, true), rentAll, "월세", thisYear);
  return {
    count: cur.length, prevCount: prv.length, weekCount: week, rentCount: rentCur.length, wolCount: wolCur.length, _tk: tk,
    byDay: (function () { var m = {}; cur.forEach(function (t) { var d = dnum(t); m[d] = (m[d] || 0) + 1; }); return m; })(),   /* v9.45 계약일별 건수 — 신고 지연이 큰 최근 열흘을 뺀 신고가 비율 계산용 */
    dayOut: sale.filter(function (t) { return dnum(t) === d0; }).length,      /* v8.2: 어제 창에는 있었는데 오늘 창에서 빠진 날(30일 전)의 거래 수 — 하루 새 신고 추정용 */
    busyJ: oddJ.keep, busyW: oddW.keep, busyOdd: oddS.odd.concat(oddJ.odd, oddW.odd),
    pm: median(curP.map(function (t) { return t.amount / t.area; })),
    prevPm: median(prvP.map(function (t) { return t.amount / t.area; })),
    top: topDeals(curP, 5),
    /* 평형대별 최고가 — S 소형(55㎡ 미만) · 59 · 84 · L 대형(95㎡ 이상) */
    topB: { S: topDeals(curP.filter(function (t) { return t.area < 55; }), 3),
            59: topDeals(curP.filter(function (t) { return band(t.area) === 59; }), 3),
            84: topDeals(curP.filter(function (t) { return band(t.area) === 84; }), 3),
            L: topDeals(curP.filter(function (t) { return t.area >= 95; }), 3) },
    /* 평형대별 건수·㎡당 중위 (범위 합산용) */
    bands: (function () {
      var o = {};
      [["S", function (t) { return t.area < 55; }], ["59", function (t) { return band(t.area) === 59; }],
       ["84", function (t) { return band(t.area) === 84; }], ["L", function (t) { return t.area >= 95; }]].forEach(function (p) {
        var a = cur.filter(p[1]), b = prv.filter(p[1]);
        var ap = a.filter(priced), bp2 = b.filter(priced);
        o[p[0]] = { n: a.length, pn: b.length, pm: median(ap.map(function (t) { return t.amount / t.area; })), ppm: median(bp2.map(function (t) { return t.amount / t.area; })) };
      });
      return o;
    })(),
    busy: oddS.keep,
    /* 신고가 — 평형대별로 골라 볼 수 있게 넉넉히 20곳 */
    newHigh: highs.filter(function (g) { return g.up != null && g.up > 0; }).sort(function (a, b) { return b.up - a.up; }).slice(0, 20),
    /* 역대 신고가 — 장부가 덮는 기간(hiFrom~) 안에서 가장 높았던 값을 넘긴 단지 */
    newHighAll: highs.filter(function (g) { return g.upAll != null && g.upAll > 0; }).sort(function (a, b) { return b.upAll - a.upAll; }).slice(0, 150),   /* v15.0 20곳에서 자르던 것을 넓힘 — 신고가가 많은 구는 20에서 잘려 건수·비율이 적게 나왔다 */
    hiFrom: hi.from, hiTo: hi.to,
    leaders: LDR,
    /* 최근 30일 창에서 뺀 거래 — 도시형생활주택 추정(small) · 일괄 거래 추정(bulk) · 많이 뺀 단지 3곳(bulkApts) */
    excl: (function () {
      var w = drop.filter(function (t) { return dnum(t) > d0; }), by = {};
      w.forEach(function (t) { var a = t.dong + "|" + t.apt; by[a] = by[a] || { apt: t.apt, dong: t.dong, n: 0 }; by[a].n++; });
      return { small: w.filter(function (t) { return t.why === "small"; }).length, bulk: w.filter(function (t) { return t.why === "bulk"; }).length,
               lease: w.filter(function (t) { return t.why === "lease"; }).length,
               bulkApts: Object.keys(by).map(function (k) { return by[k]; }).sort(function (a, b) { return b.n - a.n; }).slice(0, 3) };
    })(),
    gaps: groups.filter(function (g) { return g.gap != null && g.gap > 0; }).sort(function (a, b) { return a.gap - b.gap; }).slice(0, 5)
  };
}

/* ── 기사 제목 ──
   v15.0 구글 뉴스는 자동 요청을 자주 막는다(2026.12.17·12.21 밤에는 여섯 피드가 모두 0건이라 기사 칸이 비었다).
   ① 비면 간격을 두고 두 번 더 ② 언론사 RSS(경제·부동산)도 함께 받아 부동산 기사만 고름 ③ 그래도 적으면 지난 수집분을 '언제 것인지' 적어 유지(3일까지). 제목·출처·주소·날짜만 쓴다. */
var GN = function (q) { return "https://news.google.com/rss/search?q=" + encodeURIComponent(q) + "&hl=ko&gl=KR&ceid=KR:ko"; };
var FEEDS = [GN("아파트 실거래"), GN("부동산 규제 OR 대출 OR 분양")];
var PRESS_FEEDS = String(process.env.PRESS_FEEDS || "").split(/[,\s]+/).filter(Boolean).concat([
  "https://www.segye.com/Articles/RSSList/segye_economy.xml|세계일보",
  "https://www.segyefn.com/views/rss/property.xml|세계비즈",
  "https://www.mk.co.kr/rss/50300009/|매일경제",
  "https://www.hankyung.com/feed/realestate|한국경제",
  "https://www.yna.co.kr/rss/economy.xml|연합뉴스",
  "https://www.korea.kr/rss/dept_molit.xml|국토교통부",
  "https://www.korea.kr/rss/dept_fsc.xml|금융위원회"]);
var ESTATE_RE = /아파트|부동산|주택|집값|전세|월세|분양|청약|재건축|재개발|토지거래|토허|주담대|LTV|DSR|기준금리|금통위|임대차|미분양|공시가|양도세|종부세|보유세|규제지역|매매가|전셋값/;
/* v9.34 주제별 제목(인사이트 '상승론 vs 하락론'·'속사정' 재료) — 제목만, 내용은 확인하지 않음 */
var TOPIC_FEEDS = { bull: "집값 상승 전망 OR 더 오른다 OR 상승세 OR 신고가", bear: "집값 하락 전망 OR 고점 OR 거품 OR 하락 전환 OR 경매 급증", policy: "토지거래허가 OR 대출 규제 OR 양도세 OR 보유세 OR 장기보유특별공제 OR 실거주 의무", rate: "기준금리 OR 주담대 금리 OR 금통위" };
/* 주제 피드가 막힌 날 — 받은 제목을 낱말로 나눈다(앞에서부터 먼저 맞는 곳 하나) */
var TOPIC_RE = [["rate", /기준금리|주담대|금통위|대출 ?금리|가산금리|코픽스/], ["policy", /토지거래|토허|규제|대책|LTV|DSR|양도세|보유세|종부세|공시가|실거주 의무|공급 ?대책|국토부|금융위/], ["bear", /하락|급락|꺾|약세|한파|경매|미분양|급매|침체|마이너스|거래절벽|내림/], ["bull", /상승|신고가|오른|올라|급등|강세|반등|껑충|최고가/]];
var STOP = ["아파트", "부동산", "서울", "기자", "뉴스", "오늘", "이번", "지난", "관련", "위해", "대한", "통해", "것으로", "있다", "했다", "한다", "된다",
  "등", "및", "더", "vs", "속", "중", "전", "후", "년", "월", "일", "억", "만", "곳", "명"];
function unesc(s) {
  return String(s || "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/<[^>]+>/g, "").trim();
}
var FEED_LOG = [];
async function feedItems(url, name) {
  var out = [], host = (url.match(/^https?:\/\/([^\/]+)/) || [])[1] || "";
  for (var k = 0; k < 3; k++) {
    var ac = new AbortController(), t = setTimeout(function () { ac.abort(); }, 15000), st = 0, xml = "";
    try { var r = await fetch(url, { signal: ac.signal, headers: { "user-agent": "Mozilla/5.0 (compatible; TrackApt/15; +https://track-apt.vercel.app)", accept: "application/rss+xml, application/xml, text/xml, */*" } }); st = r.status; xml = r.ok ? await r.text() : ""; } catch (e) { st = e.name === "AbortError" ? "시간 초과" : (e.message || "오류"); } finally { clearTimeout(t); }
    var re = /<item[ >]([\s\S]*?)<\/item>/g, m;
    while ((m = re.exec(xml))) {
      var it = m[1], g = function (tag) { return unesc((it.match(new RegExp("<" + tag + "[^>]*>([\\s\\S]*?)<\\/" + tag + ">")) || [])[1]); };
      var title = g("title"); if (!name) title = title.replace(/\s*-\s*[^-]+$/, ""); if (!title) continue;
      out.push({ t: title, u: g("link"), d: g("pubDate") || g("dc:date"), s: name || g("source") });
    }
    if (out.length || name) { FEED_LOG.push(host + " " + out.length); return out; }      /* 언론사 피드는 한 번만 */
    if (k < 2) await sleep(4000 * (k + 1)); else FEED_LOG.push(host + " 0(" + st + ")");
  }
  return out;
}
/* 국내 주택시장과 무관한 제목(해외 통계 · 정당 논평 · 광고성 순위)은 뺀다 */
var NEWS_NO = /카타르|두바이|사우디|베트남|일본|도쿄|중국|홍콩|싱가포르|런던|영국|뉴욕|캐나다|호주|독일|IndexBox|뉴스 및 통계|대변인|논평|\[부고\]|\[인사\]|분양가 상담|선착순|잔여세대 특별/;
function newsKey(t) { return String(t || "").replace(/[^가-힣A-Za-z0-9]/g, "").slice(0, 40); }
function newsDay(d) { var x = new Date(d); return isFinite(x) ? new Date(x.getTime() + 9 * 3600000).toISOString().slice(0, 10) : ""; }
async function news() {
  var all = [], seen = {}, push = function (L) { L.forEach(function (it) { var k = newsKey(it.t); if (!k || seen[k] || NEWS_NO.test(it.t + " " + (it.s || ""))) return; seen[k] = 1; all.push(it); }); };
  for (var i = 0; i < FEEDS.length; i++) { try { push(await feedItems(FEEDS[i])); } catch (e) { console.warn("기사 피드 실패:", e.message); } }
  for (var p = 0; p < PRESS_FEEDS.length; p++) { var q = PRESS_FEEDS[p].split("|"); try { push((await feedItems(q[0], q[1] || "언론사")).filter(function (it) { return ESTATE_RE.test(it.t); })); } catch (e) { console.warn("언론사 피드 실패:", q[0], e.message); } }
  all.sort(function (a, b) { return new Date(b.d) - new Date(a.d); });
  var now = Date.now(), fresh = function (it, days) { var d = new Date(it.d); return isFinite(d) && d >= now - days * 86400000 && d <= now + 86400000; };
  var recent = all.filter(function (it) { return fresh(it, 7); });
  var topics = {}, keys = Object.keys(TOPIC_FEEDS);
  for (var j = 0; j < keys.length; j++) {
    var L = []; try { L = await feedItems(GN("아파트 " + TOPIC_FEEDS[keys[j]])); } catch (e) { console.warn("주제 피드 실패(" + keys[j] + "):", e.message); }
    var s2 = {}; topics[keys[j]] = L.filter(function (it) { var k = newsKey(it.t); if (!k || s2[k] || !fresh(it, 14) || NEWS_NO.test(it.t + " " + (it.s || ""))) return false; s2[k] = 1; return true; }).sort(function (a, b) { return new Date(b.d) - new Date(a.d); }).slice(0, 10).map(function (it) { return { t: it.t, u: it.u, d: newsDay(it.d), s: it.s }; });
  }
  /* 주제 피드가 비면 받은 제목에서 채운다 */
  recent.forEach(function (it) { for (var k = 0; k < TOPIC_RE.length; k++) if (TOPIC_RE[k][1].test(it.t)) { var T = topics[TOPIC_RE[k][0]]; if (T.length < 6 && !T.some(function (x) { return newsKey(x.t) === newsKey(it.t); })) T.push({ t: it.t, u: it.u, d: newsDay(it.d), s: it.s }); break; } });
  var cnt = {};
  recent.forEach(function (it) {
    var seenW = {};
    it.t.replace(/[^가-힣A-Za-z0-9 ]/g, " ").split(/\s+/).forEach(function (w) {
      w = w.replace(/(은|는|이|가|을|를|의|에|에서|으로|로|도|만|까지|부터|보다|와|과)$/, "");
      if (w.length < 2 || /^\d+$/.test(w) || STOP.indexOf(w) >= 0 || seenW[w]) return;
      seenW[w] = 1; cnt[w] = (cnt[w] || 0) + 1;
    });
  });
  var out = { items: recent.slice(0, 40), keywords: Object.keys(cnt).map(function (k) { return [k, cnt[k]]; })
    .sort(function (a, b) { return b[1] - a[1]; }).slice(0, 14), topics: topics, topicsAt: new Date().toISOString().slice(0, 10), at: new Date().toISOString() };
  console.log("기사 " + out.items.length + "건 · 피드 " + FEED_LOG.join(" / "));
  /* 거의 못 받은 날 — 지난 수집분을 3일까지 유지(언제 것인지 kept 에 적어 화면이 그대로 밝힌다) */
  if (out.items.length < 5) {
    try { var old = (PREV_BRIEF || {}).news, at = old && (old.at || (old.topicsAt ? old.topicsAt + "T00:00:00Z" : "")); if (old && (old.items || []).length >= 5 && now - new Date(old.kept || at) < 3 * 86400000) { old.kept = old.kept || at; old.at = old.at || at; console.warn("기사를 거의 받지 못해 지난 수집분(" + String(old.kept).slice(0, 10) + ")을 유지합니다"); return old; } } catch (e) {}
  }
  return out;
}
/* 어제 결과 — 기사·지역 수집이 실패했을 때 되돌아갈 자리 */
var PREV_BRIEF = null; try { PREV_BRIEF = JSON.parse(fs.readFileSync(path.join(ROOT, "brief_data.json"), "utf8")); } catch (e) {}

/* ── 실행 ── */
(async function main() {
  var today = new Date(Date.now() + 9 * 3600000);        /* KST 기준 날짜 */
  today = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  var codes = regionCodes(), t0 = Date.now();
  console.log("지역 " + codes.length + "곳 · 기준일 " + dayN(today) + " · " + SITE);
  /* v13.2 LEAD_ONLY=1 — 대장 실거래 장부만 과거로 채우고 끝낸다(30일 요약·뉴스·brief_data.json 은 건드리지 않음). Actions → Run workflow → 일부만 "lead".
     LEAD_CODES="11,41" 처럼 시군구 코드 앞자리를 주면 그 지역만(서울 11 · 경기 41 · 인천 28 …). 대장 후보는 이미 있는 장부의 명단, 없으면 최고가 장부(data/highs)의 최근 거래로 같은 규칙에 따라 고른다. */
  if (process.env.LEAD_ONLY) {
    var pre = String(process.env.LEAD_CODES || "").split(/[,\s]+/).filter(Boolean), LC = codes.filter(function (c) { return !pre.length || pre.some(function (p) { return c.indexOf(p) === 0; }); }), dn = 0, skip = 0;
    var PREVL = {}; try { var pb = JSON.parse(fs.readFileSync(path.join(ROOT, "brief_data.json"), "utf8")).regions || {}; Object.keys(pb).forEach(function (c) { if (pb[c] && pb[c].leaders) PREVL[c] = pb[c].leaders; }); } catch (e) {}
    console.log("대장 실거래 장부만 채우기 — 지역 " + LC.length + "곳" + (pre.length ? "(" + pre.join(",") + ")" : "") + " · 지역마다 " + LEAD_BACKFILL + "개월 · " + LEAD_START + "까지");
    await Promise.all(LC.map(async function (c) {
      try { var g0 = loadLead(c), pool = [], add = function (ak) { if (ak && pool.indexOf(ak) < 0) pool.push(ak); };
        /* 후보 순서: ① 어젯밤 요약(brief_data.json)에 적힌 대장 3곳 — 밤 실행과 같은 단지여야 다시 훑는 일이 없다 ② 이미 있는 장부의 명단 ③ 최고가 장부로 같은 규칙에 따라 고른 후보 */
        var pl = PREVL[c] || {}; ["59", "84", "P", "S", "L"].forEach(function (bk) { (pl[bk] || []).forEach(function (x) { add(x.dong + "|" + x.apt); }); });
        ((g0 && g0.want) || []).forEach(add);
        var mustL = []; ["59", "84", "P", "S", "L"].forEach(function (bk) { (pl[bk] || []).slice(0, 3).forEach(function (x) { var ak = x.dong + "|" + x.apt; if (mustL.indexOf(ak) < 0) mustL.push(ak); }); });
        if (pool.length < 16) { var hi0 = loadHi(c); if (hi0 && hi0.l) { leadersOf(c, hi0, [], [], today, phantomKeys(g0, hi0, [])); (leadersOf.pool || []).forEach(add); } }
        if (!pool.length) { skip++; return; } await updateLead(c, pool, [], [], mustL); } catch (e) { console.warn(c, "실패:", e.message); }
      dn++; if (dn % 25 === 0) console.log(dn + "/" + LC.length + " · 호출 " + CALLS + " · " + Math.round((Date.now() - t0) / 1000) + "초");
    }));
    console.log("대장 실거래 장부 — " + LEAD_STAT.n + "곳 · 거래 " + LEAD_STAT.trades + "건 · " + LEAD_START + "까지 채운 지역 " + LEAD_STAT.done + "/" + LEAD_STAT.n + " · 가장 덜 채운 곳 " + LEAD_STAT.minFrom + "부터" + (LEAD_STAT.re ? " · 새 대장의 과거를 다시 훑는 중 " + LEAD_STAT.re + "곳" : "") + " · 대장 후보를 못 고른 지역 " + skip + " · 호출 " + CALLS + " · 실패호출 " + FAILS + " · " + Math.round((Date.now() - t0) / 1000) + "초");
    return;
  }
  /* v15.0 국토부 응답 점검 — 어제 자료에서 거래가 가장 많은 세 곳의 지난달이 비어 있으면 API 쪽 문제다. 5분 간격으로 세 번 기다려 보고, 그래도 비면 아무것도 쓰지 않고 끝낸다(어제 자료 유지) */
  for (var hc = 0; hc < 4 && !process.env.SKIP_HEALTH; hc++) {
    var HN = 0, pm = ymPrev(ymOf(today)), HC = PREV_BRIEF && PREV_BRIEF.regions ? Object.keys(PREV_BRIEF.regions).sort(function (x, y) { return ((PREV_BRIEF.regions[y] || {}).count || 0) - ((PREV_BRIEF.regions[x] || {}).count || 0); }).slice(0, 3) : ["11710", "11680", "11350"];
    for (var hi2 = 0; hi2 < HC.length; hi2++) { try { HN += (await trades(HC[hi2], "sale", pm)).length; } catch (e) {} }
    if (HN >= 20) break;
    if (hc === 3) { console.error("국토부 실거래가 비어 있습니다(거래가 가장 많던 세 곳 " + HC.join("·") + " 의 " + pm + " 합계 " + HN + "건) — 어제 자료를 그대로 둡니다"); process.exit(3); }
    console.warn("국토부 실거래 응답이 비어 있어 5분 뒤 다시 확인합니다(" + (hc + 1) + "/3)"); await sleep(Number(process.env.HEALTH_WAIT || 300000));
  }
  var out = { v: 1, asOf: dayN(today), builtAt: new Date().toISOString(), window: [dayN(shiftDay(today, -30)), dayN(today)],
              leadRule: LEAD_RULE_V, leadWin: LEAD_WIN,   /* v14.4 대장 값 = 최근 leadWin 일 최고가 거래(없으면 1년 안 가장 최근 거래) */
              regions: {}, failed: [], news: null };
  var done = 0;
  await Promise.all(codes.map(async function (c) {
    try { out.regions[c] = await summarize(c, today); }
    catch (e) { out.failed.push(c); console.warn(c, "실패:", e.message); }
    /* v15.0 받지 못한 지역은 어제 것을 남긴다(최대 5일, kept 에 그 날짜) */
    if (!out.regions[c] || out.regions[c].error) { var pr = PREV_BRIEF && PREV_BRIEF.regions && PREV_BRIEF.regions[c], kd = pr && (pr.kept || PREV_BRIEF.asOf); if (pr && !pr.error && kd >= dayN(shiftDay(today, -5))) { pr.kept = kd; out.regions[c] = pr; } }
    done++;
    if (done % 25 === 0) console.log(done + "/" + codes.length + " · 호출 " + CALLS + " · " + Math.round((Date.now() - t0) / 1000) + "초");
  }));
  /* v15.0 총량 점검 — 전국 30일 건수가 어제의 절반도 안 되면 응답이 빠진 날이다. 덮어쓰지 않는다 */
  (function () { var sum = function (R) { return Object.keys(R || {}).reduce(function (a, c) { return a + ((R[c] && R[c].count) || 0); }, 0); }, nw = sum(out.regions), od = PREV_BRIEF ? sum(PREV_BRIEF.regions) : 0;
    if (od > 5000 && nw < od * 0.5) { console.error("전국 30일 매매가 " + od + "건 → " + nw + "건으로 줄었습니다 — 응답 누락으로 보고 어제 자료를 그대로 둡니다"); process.exit(3); } })();
  if (KEPT_CELLS) console.warn("월별 장부 — 빈 응답이라 있던 값을 지킨 칸 " + KEPT_CELLS + "개");
  out.news = await news();
  /* v9.5 '새로 들어온 신고' — 지난 실행까지 본 적 없는 거래만 센다(data/seen.json, 지문 + 처음 본 날).
     건수 차이로 추정하던 v8.2 방식은 해제 거래·하루 두 번 실행·규칙 변경에 흔들려 틀린 값을 냈다(예: 10.6 44건, 10.7 3,060건). */
  (function () {
    var SP = path.join(ROOT, "data", "seen.json"), seen = null;
    try { seen = JSON.parse(fs.readFileSync(SP, "utf8")); } catch (e) {}
    var first = !seen || !seen.ks, today0 = out.asOf, keep = dayN(shiftDay(today, -75));
    if (first) seen = { v: 1, ks: {}, since: today0 };
    if (!first && seen.since === today0) first = true;     /* 시작한 날 다시 돌려도 여전히 기준선 */
    var D = { method: "seen", since: seen.since || today0, regions: {} }, nSum = 0, hiN = 0, ran = seen.lastRun === today0;
    Object.keys(out.regions).forEach(function (c) {
      var r = out.regions[c], tk = r._tk || []; delete r._tk; delete r.dayOut;
      if (!r || r.error) return;
      var K = seen.ks[c] || (seen.ks[c] = {}), fresh = [];
      /* 같은 날 다시 돌리면 '오늘 처음 본' 지문을 다시 센다(값이 바뀌지 않게). 단 장부를 시작한 날은 기준선이라 세지 않는다 */
      tk.forEach(function (t) { var f = K[t[0]]; if (f == null) { K[t[0]] = today0; if (!first) fresh.push(t); } else if (f === today0 && ran && today0 !== seen.since) fresh.push(t); });
      /* 오래된 지문 정리 — 계약일이 75일 넘은 것 */
      Object.keys(K).forEach(function (k) { if (K[k] < keep) delete K[k]; });
      if (first) return;
      var newKey = {}; fresh.forEach(function (t) { newKey[t[2] + "|" + t[4] + "|" + t[6] + "|" + t[1]] = 1; });
      var hi = (r.newHighAll || []).filter(function (h) { return newKey[h.apt + "|" + Math.round(h.max.area * 100) / 100 + "|" + h.max.amount + "|" + h.max.d]; }).slice(0, 8)
        .map(function (h) { return { apt: h.apt, dong: h.dong, area: h.area, band: h.band, amount: h.max.amount, floor: h.max.floor, d: h.max.d, up: h.upAll, prev: h.allPrev ? h.allPrev[0] : null, n: h.n }; });
      var top = fresh.filter(function (t) { return t[7]; }).sort(function (a, b) { return b[6] - a[6]; }).slice(0, 4)
        .map(function (t) { return { apt: t[2], dong: t[3], area: t[4], amount: t[6], floor: t[5], d: t[1] }; });
      nSum += fresh.length; hiN += hi.length;
      D.regions[c] = { n: fresh.length, hi: hi, top: top };
    });
    seen.lastRun = today0; if (!seen.since) seen.since = today0;
    fs.mkdirSync(path.dirname(SP), { recursive: true });
    fs.writeFileSync(SP, JSON.stringify(seen));
    if (first) { console.log("새 신고 장부(data/seen.json) 시작 — 오늘은 기준만 잡고, 내일부터 '어제 새로 들어온 신고' 를 셉니다"); return; }
    out.delta = D;
    console.log("어제 이후 새 신고 " + nSum + "건 · 그중 신고가 " + hiN + "곳 (지문 대조)");
  })();
  /* 하루치 요약 기록 data/brief_hist.json (v6.52) — 최근 30일은 신고 기한(30일)이 남아 늘 적게 잡힌다.
     '직전 30일'과 견주면 거래가 줄어든 것처럼 보이므로, 30일 전에 같은 방식으로 잰 값을 꺼내
     같은 신고 지연끼리 비교할 수 있게 한다. { "YYYYMMDD": { 코드: [건수, ㎡당 중위] } }, 120일 보관 */
  (function () {
    var HP = path.join(ROOT, "data", "brief_hist.json"), hist = {};
    try { hist = JSON.parse(fs.readFileSync(HP, "utf8")); } catch (e) {}
    var row = {};
    Object.keys(out.regions).forEach(function (c) { var r = out.regions[c], dl = out.delta && out.delta.regions[c]; row[c] = [r.count, r.pm == null ? null : Math.round(r.pm * 10) / 10, r.weekCount || 0, dl ? dl.n : (out.delta ? 0 : null)]; });
    if (out.delta && out.delta.method === "seen") row._exact = 1;
    hist[String(out.asOf)] = row;
    var keep = dayN(shiftDay(today, -120));
    Object.keys(hist).forEach(function (k) { if (Number(k) < keep) delete hist[k]; });
    fs.mkdirSync(path.dirname(HP), { recursive: true });
    fs.writeFileSync(HP, JSON.stringify(hist));
    var want = shiftDay(today, -30), snap = null;
    [0, -1, 1, -2, 2, -3, 3].some(function (o) { var k = String(dayN(shiftDay(want, o))); if (hist[k]) { snap = k; return true; } return false; });
    out.snap30 = snap ? Number(snap) : null;
    if (snap) Object.keys(out.regions).forEach(function (c) { var v = hist[snap][c]; if (v) out.regions[c].snap = { n: v[0], pm: v[1] }; });
    /* v8.2: 일주일 전 같은 시점의 7일 건수(한주 정리용) */
    var want7 = shiftDay(today, -7), snap7 = null;
    [0, -1, 1].some(function (o) { var k = String(dayN(shiftDay(want7, o))); if (hist[k]) { snap7 = k; return true; } return false; });
    out.snap7 = snap7 ? Number(snap7) : null;
    if (snap7) Object.keys(out.regions).forEach(function (c) { var v = hist[snap7][c]; if (v && v[2] != null) out.regions[c].week7 = v[2]; });
    /* v8.3 날짜별 신고 반영 건수(전국·서울·경기인천) — 한주·한달 정리의 '이번 주/이달에 신고된 건수' 는 이 합계로 센다(확정 숫자) */
    out.dailyNew = {};
    Object.keys(hist).sort().forEach(function (k) {
      if (Number(k) < dayN(shiftDay(today, -45))) return;
      var row2 = hist[k], o = { all: 0, se: 0, gi: 0, ok: false };
      if (!row2._exact) return;          /* v9.5: 지문 대조로 센 날만 (그 전 추정치는 버림) */
      Object.keys(row2).forEach(function (c) { if (c[0] === "_") return; var v = row2[c][3]; if (v == null) return; o.ok = true; o.all += v; if (/^11/.test(c)) o.se += v; if (/^(41|28)/.test(c)) o.gi += v; });
      if (o.ok) out.dailyNew[k] = [o.all, o.se, o.gi];
    });
    console.log("하루 기록 " + Object.keys(hist).length + "일치 · 30일 전 비교 기준 " + (snap || "아직 없음") + " · 7일 전 " + (snap7 || "아직 없음") + " · 날짜별 신고 " + Object.keys(out.dailyNew).length + "일");
  })();
  var froms = Object.keys(out.regions).map(function (c) { return out.regions[c].hiFrom || 999999; });
  out.hiFrom = Math.max.apply(null, froms.length ? froms : [0]);     /* 가장 덜 채운 지역 기준 */
  out.hiStart = HI_START;
  out.hiCap = 150;                                                    /* 지역마다 담는 신고가 상한 — 이 값이 없으면 예전 자료(20건 상한) */
  console.log("몰림 단지 제외 " + ODD_LOG.length + "건" + (ODD_LOG.length ? " — " + ODD_LOG.slice(0, 15).join(" / ") : ""));
  out.hiDone = froms.filter(function (f) { return f <= HI_START; }).length;
  fs.writeFileSync(path.join(ROOT, "brief_data.json"), JSON.stringify(out));
  var size = fs.statSync(path.join(ROOT, "brief_data.json")).size;
  console.log("역대 장부 — 2020.01까지 채운 지역 " + out.hiDone + "/" + froms.length + "곳 · 가장 덜 채운 곳 " + out.hiFrom + "부터 · 장부 호출 " + HI_CALLS);
  console.log("대장 실거래 장부 — " + LEAD_STAT.n + "곳 · 거래 " + LEAD_STAT.trades + "건 · " + LEAD_START + "까지 채운 지역 " + LEAD_STAT.done + "/" + LEAD_STAT.n + " · 가장 덜 채운 곳 " + LEAD_STAT.minFrom + "부터" + (LEAD_STAT.re ? " · 새 대장의 과거를 다시 훑는 중 " + LEAD_STAT.re + "곳" : "") + " · 장부 호출 " + LEAD_CALLS);
  console.log("완료 — 지역 " + Object.keys(out.regions).length + "곳 · 실패 " + out.failed.length + "곳 · 호출 " + CALLS +
    " · 실패호출 " + FAILS + " · " + Math.round(size / 1024) + "KB · " + Math.round((Date.now() - t0) / 1000) + "초");
  /* 절반 넘게 실패했으면 어제 파일을 덮어쓰지 않는다 */
  if (out.failed.length > codes.length / 2) { console.error("실패가 너무 많아 커밋하지 않습니다"); process.exit(2); }
})().catch(function (e) { console.error(e); process.exit(1); });
