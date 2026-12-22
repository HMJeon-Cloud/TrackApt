/* scripts/daily_build.js — '오늘 한 장' 카드에 들어갈 보조 지표를 매일 새벽에 모은다 (v9.19)
   GitHub Actions 가 macro_build.js 다음에 돌려 daily_data.json 을 커밋한다. 앱의 '오늘 한 장' 카드가 읽는다. 없는 항목은 카드에서 그 줄만 빠진다.

   ① 미분양      — 통계청 KOSIS Open API (KOSIS_KEY) · 국토부 '미분양주택현황보고' 월별 (전국·수도권·서울 + 준공 후 미분양)
   ② 가격지수    — KOSIS 에 올라오는 한국부동산원 '전국주택가격동향조사' 아파트 매매·전세가격지수 월별 (전국·수도권·서울)
                   주간 지수는 부동산원 R-ONE Open API 키(RONE_KEY, 선택)가 있을 때만 (data/daily_codes.json 의 roneWeekly 표 ID 사용)
   ③ 청약        — 공공데이터포털 청약홈 분양정보 API (DATA_GO_KEY, 선택). 접수 중·예정 단지와 최근 경쟁률.
                   국토부 실거래 키와 같은 data.go.kr 계정이면 '한국부동산원_청약홈 분양정보 조회 서비스' 활용신청 후 같은 키를 GitHub Secret 으로 넣으면 된다.
   통계표 코드는 기본값을 먼저 쓰고, 안 맞으면 이름으로 찾아 data/daily_codes.json 에 기억한다. 무엇을 받았고 어디서 막혔는지는 data/daily_debug.json.
   node 18+ */
var fs = require("fs"), path = require("path");
var ROOT = path.join(__dirname, "..");
var KOSIS = process.env.KOSIS_KEY || "", RONE = process.env.RONE_KEY || "", DATAGO = process.env.DATA_GO_KEY || "", FSS = process.env.FSS_KEY || "";
var FSS_BASE = process.env.FSS_BASE || "https://finlife.fss.or.kr/finlifeapi/";
var KOSIS_BASE = process.env.KOSIS_BASE || "https://kosis.kr/openapi/", RONE_BASE = process.env.RONE_BASE || "https://www.reb.or.kr/r-one/openapi/", ODC_BASE = process.env.ODC_BASE || "https://api.odcloud.kr/api/";
var CODES_P = path.join(ROOT, "data", "daily_codes.json"), DEBUG_P = path.join(ROOT, "data", "daily_debug.json"), OUT_P = path.join(ROOT, "daily_data.json");
var DBG = { builtAt: new Date().toISOString(), steps: [] }, CALLS = 0;
function log(s) { console.log(s); DBG.steps.push(String(s)); }
function readJson(p, d) { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch (e) { return d; } }
function num(v) { var n = Number(String(v == null ? "" : v).replace(/,/g, "")); return isFinite(n) ? n : null; }
function kst() { var d = new Date(Date.now() + 9 * 3600000); return d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate(); }
function ymd(n) { return String(n).replace(/(\d{4})(\d\d)(\d\d)/, "$1-$2-$3"); }
var CODES = readJson(CODES_P, {});
if (CODES.unsoldDone && CODES.unsoldDone.tblId === "DT_MLTM_2082") delete CODES.unsoldDone;   /* v12.0 잘못 기억된 표 */
var DEF = {
  unsold: { orgId: "116", tblId: "DT_MLTM_2080", nm: "미분양주택현황보고" },
  unsoldDone: { orgId: "116", tblId: "DT_MLTM_5328", nm: "공사완료후 미분양현황" },   /* v12.0 2082 는 시군구별 전체 미분양(준공 후 아님) */
  /* v9.45.4 10.19 4차 실행에서 확인한 진짜 표: 전국주택가격동향(기준월 2026.06) 유형별 매매가격지수 C012 · 유형별 전세가격지수 C013 (C004 는 '준전세'라 틀림). 유형 칸(종합/아파트/…)에서 아파트 행만 쓴다 */
  idxSale: { orgId: "408", tblId: "DT_30404_C012", nm: "유형별 매매가격지수" },
  idxRent: { orgId: "408", tblId: "DT_30404_C013", nm: "유형별 전세가격지수" },
  roneWeekly: { sale: "T244183132827305", nm: "(주) 매매가격지수" },
  /* v9.44 공급 파이프라인 — 국토부 주택건설실적(인허가·착공·준공). 표 번호는 바뀔 수 있어 이름 검색으로 다시 찾는다 */
  permits: { orgId: "116", tblId: "DT_MLTM_5403", nm: "주택건설인허가실적" },
  starts: { orgId: "116", tblId: "DT_MLTM_5407", nm: "주택착공실적" },
  completes: { orgId: "116", tblId: "DT_MLTM_5409", nm: "주택준공실적" }
};
/* 표가 '살아 있는지' — 최신 달이 지금부터 maxAge 개월 안이어야 한다(e-나라지표처럼 늦게 갱신되는 표를 걸러 낸다) */
function kLatest(rows) { var mx = 0; (rows || []).forEach(function (r) { var t = Number(r.PRD_DE); if (t > mx) mx = t; }); return mx; }
function kMonthsAgo(prd) { if (!prd || String(prd).length !== 6) return null; var k = kst(), y = Math.floor(k / 10000), m = Math.floor(k / 100) % 100; return (y * 12 + m) - (Math.floor(prd / 100) * 12 + prd % 100); }
function kFresh(rows, maxAge) { var a = kMonthsAgo(kLatest(rows)); return a != null && a <= maxAge; }
function sidoNm(s) { return String(s || "").trim().replace(/특별자치시|특별자치도|특별시|광역시|도$/g, "").replace(/^(충청북|충청남|전라북|전라남|경상북|경상남)$/, function (x) { return x[0] + x[2]; }); }
/* v12.1 일시적인 연결 실패(fetch failed·시간 초과)는 두 번까지 다시 시도한다 — 11.10 실행에서 인허가·착공이 한 번의 연결 실패로 통째로 빠졌다 */
async function getText(url) {
  CALLS++; var lastErr = null;
  for (var k = 0; k < 3; k++) {
    var ac = new AbortController(), t = setTimeout(function () { ac.abort(); }, 25000);
    try { var r = await fetch(url, { signal: ac.signal, headers: { "user-agent": "Mozilla/5.0 (TrackApt-daily-build)" } }); return await r.text(); }
    catch (e) { lastErr = e; if (k < 2) await new Promise(function (res) { setTimeout(res, 2000 * (k + 1)); }); }
    finally { clearTimeout(t); }
  }
  throw lastErr;
}
async function getJson(url) { var t = await getText(url); try { return JSON.parse(t); } catch (e) { return { _raw: t.slice(0, 300) }; } }

/* ── KOSIS ──────────────────────────────────────────────────────────── */
function kosisUrl(svc, q) { var s = KOSIS_BASE + svc + "?method=" + q.method + "&apiKey=" + encodeURIComponent(KOSIS) + "&format=json&jsonVD=Y"; Object.keys(q).forEach(function (k) { if (k !== "method") s += "&" + k + "=" + encodeURIComponent(q[k]); }); return s; }
function kArr(j) { return Array.isArray(j) ? j : (j && Array.isArray(j.list) ? j.list : null); }
function kErr(j) { return j ? (j.errMsg || j.err || (j._raw ? j._raw.slice(0, 120) : JSON.stringify(j).slice(0, 120))) : "빈 응답"; }
function kNames(r) { return [r.C1_NM, r.C2_NM, r.C3_NM, r.C4_NM].filter(Boolean).join(" "); }
/* v12.0 40,000셀을 넘는 큰 표(예: 116/DT_MLTM_5328 공사완료후 미분양현황 = 시도 × 시군구 × 부문 × 규모) — 통계표 설명(getMeta)으로 분류 코드를 읽어
   '시도' 단만 전부, 나머지 단은 합계(계·소계·총합) 코드만 청한다. 이름을 못 알아보는 단은 맨 앞 코드 하나. 행 고르기(kRowIs·isTotalRow)가 이름을 다시 확인하므로 틀린 값이 들어가진 않는다. */
async function kosisMetaNarrow(c) {
  var j = await getJson(KOSIS_BASE + "statisticsData.do?method=getMeta&type=ITM&apiKey=" + encodeURIComponent(KOSIS) + "&format=json&jsonVD=Y&orgId=" + encodeURIComponent(c.orgId) + "&tblId=" + encodeURIComponent(c.tblId)), a = kArr(j);
  if (!a || !a.length) { log("KOSIS " + c.tblId + " 표 설명 실패: " + kErr(j)); return null; }
  var objs = {}, ord = []; a.forEach(function (r) { var id = String(r.OBJ_ID || ""); if (!id || /^ITEM$/i.test(id)) return; if (!objs[id]) { objs[id] = { sn: Number(r.OBJ_ID_SN || ord.length + 1), nm: r.OBJ_NM, items: [] }; ord.push(id); } objs[id].items.push([String(r.ITM_ID), String(r.ITM_NM || "").trim()]); });
  ord.sort(function (x, y) { return objs[x].sn - objs[y].sn; });
  var over = {}, desc = [];
  ord.forEach(function (id, i) { var o = objs[id], k = "objL" + (i + 1), isSido = o.items.filter(function (it) { return K_SIDO.indexOf(sidoNm(it[1])) >= 0 || /^전남광주$/.test(it[1]); }).length >= 10 && o.items.length <= 40;
    if (isSido) { over[k] = "ALL"; desc.push(o.nm + "=전부(" + o.items.length + ")"); return; }
    var tot = o.items.filter(function (it) { return kTot(it[1]) || /^(전국|전\s*국)$/.test(it[1]); }); if (!tot.length) tot = o.items.slice(0, 1);
    over[k] = tot.slice(0, 20).map(function (it) { return it[0]; }).join("+"); desc.push(o.nm + "=" + tot.slice(0, 3).map(function (it) { return it[1]; }).join("/")); });
  DBG["meta_" + c.tblId] = desc; log("KOSIS " + c.tblId + " 큰 표 — 분류 좁힘: " + desc.join(" · "));
  return { n: ord.length, over: over };
}
async function kosisProbe(c, months) {
  function q(n, over) { var o = { method: "getList", orgId: c.orgId, tblId: c.tblId, itmId: "ALL", prdSe: c.prdSe || "M", newEstPrdCnt: String(months || 1) }; for (var k = 1; k <= n; k++) o["objL" + k] = "ALL"; Object.keys(over || {}).forEach(function (k) { o[k] = over[k]; }); return o; }
  /* v12.0 분류 단수를 기억해 두고(daily_codes.json 의 nLev) 그 단수부터 청한다 — 매일 1→n 을 더듬던 호출을 없앰 */
  if (c.nLev) { var j0 = await getJson(kosisUrl("Param/statisticsParameterData.do", q(c.nLev))), a0 = kArr(j0); if (a0 && a0.length) return { rows: a0, nLev: c.nLev, q: q }; if (!/40,000|셀을 초과/.test(kErr(j0))) delete c.nLev; }
  for (var n = (c.nLev || 1); n <= 5; n++) { var j = await getJson(kosisUrl("Param/statisticsParameterData.do", q(n))); var a = kArr(j); if (a && a.length) { c.nLev = n; return { rows: a, nLev: n, q: q }; }
    if (/40,000|셀을 초과/.test(kErr(j))) { try { var mn = await kosisMetaNarrow(c); if (mn) { var q2 = function (n2, over) { var o = q(mn.n, mn.over); Object.keys(over || {}).forEach(function (k) { if (k === "newEstPrdCnt" || mn.over[k] === "ALL" || mn.over[k] == null) o[k] = over[k]; }); return o; }; var j2 = await getJson(kosisUrl("Param/statisticsParameterData.do", q2(mn.n))), a2 = kArr(j2); if (a2 && a2.length) return { rows: a2, nLev: mn.n, q: q2, big: true }; log("KOSIS " + c.nm + " 좁혀도 실패: " + kErr(j2)); } } catch (e) { log("KOSIS 표 설명 읽기 실패: " + e.message); } return null; }
    if (!/objL/.test(kErr(j))) log("KOSIS " + c.nm + " 탐색 " + n + "단계: " + kErr(j)); }   /* objL 누락은 분류 단수를 더듬는 정상 과정 */
  return null;
}
/* 표 찾기: 기억한 코드 → 기본 코드 → 이름 검색 후보 순으로 1개월치를 받아 보고, validate 를 통과하는 첫 표를 쓴다 */
/* v9.45 검색어는 여러 개(합쳐서 후보 20개까지) — 10.19 실행 로그: 408 기관 표는 '주간(WEEK)'·'전월세전환율'만 잡혔고 월간 시도별 표는 검색어 하나로는 안 나왔다 */
var DEF_SEARCH = { unsold: [["미분양주택현황"], /미분양주택현황/], unsoldDone: [["공사완료후 미분양"], /공사완료후.*미분양|준공.*미분양/],
  /* v9.45.3 10.19 3차 로그: 전국주택가격동향(월간) 폴더의 표 이름은 '유형별 매매가격지수'·'유형별 전세가격지수'(아파트 행은 유형 칸에) — '아파트'가 이름에 없어 검색에 안 잡혔다 */
  idxSale: [["유형별 매매가격지수", "매매가격지수", "아파트 매매가격지수", "아파트매매가격지수"], /매매가격지수/],
  idxRent: [["유형별 전세가격지수", "전세가격지수", "아파트 전세가격지수", "아파트전세가격지수"], /(^|[^준])전세가격지수/],
  permits: [["주택건설인허가실적", "주택 인허가실적", "인허가실적 월별"], /인허가/], starts: [["주택착공실적", "주택 착공실적", "착공실적 월별"], /착공/], completes: [["주택준공실적", "주택 준공실적", "준공실적 월별"], /준공/] };
var K_BAD_NM = /주간|연령|규모|변동률|증감률|월세|준전세|전환율|통합|평균가격|중위/;
/* ── 표 모양에 기대지 않는 행 고르기(v9.45) ──
   10.19 로그에서 본 것: 지역이 C1 이 아니라 C3 에 있는 표(착공실적/총계·총계·전국), 주택유형이 ITM 에 있는 표(계/전국, 아파트/전국), '총 계'처럼 띄어 쓴 합계.
   그래서 행의 모든 분류(ITM_NM·C1~C4)를 훑어 ① 지역 칸 하나를 찾고 ② 나머지 칸은 합계(또는 want='아파트' 한 칸)여야 한다. ITM 값이 표 전체에서 하나뿐이면(지표 이름) 무시. */
/* v9.45.2 '합계(가구수기준)'·'계(다가구구수기준)' 처럼 괄호가 붙은 합계도 인정. 단 '동수' 기준(건물 수)은 호수가 아니므로 제외 */
var K_TOT = /^(총\s*합\s*계?|총\s*계|계|합\s*계|소\s*계|전\s*체|종\s*합|주택\s*계|전\s*주택|총\s*주택|주택\s*합계|총\s*호수)\s*(\([^)]*\))?$/;
function kTot(v) { return K_TOT.test(v) && !/동수/.test(v); }
function kDims(r) { return [["ITM", r.ITM_NM], ["C1", r.C1_NM], ["C2", r.C2_NM], ["C3", r.C3_NM], ["C4", r.C4_NM]].filter(function (d) { return d[1] != null && String(d[1]).trim() !== ""; }).map(function (d) { return [d[0], String(d[1]).trim()]; }); }
function kItmSingle(rows) { var m = {}; rows.forEach(function (r) { m[String(r.ITM_NM || "")] = 1; }); return Object.keys(m).length <= 1; }
function kIsRegion(v, region) { return region === "전국" ? /^(전국|전\s*국)$/.test(v) : sidoNm(v) === region; }
function kRowIs(r, region, want, itmSingle) {
  var D = kDims(r).filter(function (d) { return !(itmSingle && d[0] === "ITM"); });
  var ri = -1; D.forEach(function (d, i) { if (ri < 0 && kIsRegion(d[1], region)) ri = i; });
  /* '전국' 칸이 없으면 '첫 분류 칸'(지역 단)이 계/총계인 행만 전국으로 — v9.45.3: 아무 단의 '계'나 잡으면 (제주, 계, 계, 계) 같은 행이 전국으로 둔갑한다(3차 실행에서 전국 착공이 239호로 나온 원인) */
  if (ri < 0 && region === "전국") { var c0 = -1; D.forEach(function (d, i) { if (c0 < 0 && d[0] !== "ITM") c0 = i; }); if (c0 >= 0 && kTot(D[c0][1])) ri = c0; }
  if (ri < 0) return false;
  var hitWant = false;
  for (var i = 0; i < D.length; i++) { if (i === ri) continue; var v = D[i][1];
    if (want && v === want) { hitWant = true; continue; }      /* 아파트/아파트/아파트 처럼 같은 값이 여러 단에 반복돼도 됨 — 지역 칸 앞에 있어도 먼저 본다 */
    if (i < ri && D[i][0] !== "ITM" && kRegionish(v)) continue;   /* 지역 칸 앞의 '상위 권역' 칸(수도권 > 서울 > 소계)만 무시 — 유형(종합·연립)은 무시하지 않는다 */   /* 지역 칸 앞의 분류 칸은 상위 권역(수도권 > 서울 > 소계) — 무시. 단 want 가 있는데 그 자리에 '종합'이 오면 다른 유형이므로 탈락 */
    if (kTot(v)) continue; return false; }
  return !want || hitWant;
}
var K_SIDO = ["서울", "부산", "대구", "인천", "광주", "대전", "울산", "세종", "경기", "강원", "충북", "충남", "전북", "전남", "경북", "경남", "제주"];
function kRegionish(v) { v = String(v || "").trim(); return /전국|수도권|지방|권역|광역시|개도|소계|총계$/.test(v) || K_SIDO.indexOf(sidoNm(v)) >= 0 || /(시|군|구|도)$/.test(v) && v.length <= 6; }
function kHasRegion(rows, region) { return rows.some(function (r) { return kDims(r).some(function (d) { return kIsRegion(d[1], region); }); }); }
function kSer(rows, region, want) { var single = kItmSingle(rows); var a = seriesOf(rows, function (r) { return kRowIs(r, region, want, single); }); return a.length ? a : null; }
/* 40,000셀 제한 — 지역이 아닌 분류 단은 '계'(와 '아파트') 코드만 청한다. objL 은 code1+code2 로 여러 개 가능 */
function kNarrow(rows) {
  var over = {};
  [1, 2, 3, 4].forEach(function (k) { var nmK = "C" + k + "_NM", cdK = "C" + k, vals = {}; rows.forEach(function (r) { if (r[nmK] != null && r[cdK] != null) vals[String(r[nmK]).trim()] = String(r[cdK]); }); var names = Object.keys(vals); if (!names.length) return;
    if (names.some(function (v) { return sidoNm(v) === "서울"; })) return;   /* 지역 단은 전부 */
    var pick = names.filter(function (v) { return kTot(v) || /^(전국|전\s*국)$/.test(v) || v === "아파트"; }).map(function (v) { return vals[v]; });
    /* v9.45.1 합계 이름을 못 알아보면 그 단의 가장 앞 코드(KOSIS 는 '계'를 보통 맨 앞에 둔다)도 같이 청한다 — 행 고르기(kRowIs)가 이름을 다시 보므로 틀린 값이 들어가진 않는다 */
    if (!names.some(function (v) { return kTot(v) || /^(전국|전\s*국)$/.test(v); })) { var first = names.map(function (v) { return vals[v]; }).sort()[0]; if (first && pick.indexOf(first) < 0) pick.push(first); }
    if (pick.length && pick.length < names.length) over["objL" + k] = pick.join("+"); });
  return Object.keys(over).length ? over : null;
}
/* 표의 분류 단마다 어떤 이름들이 있는지 — 로그·debug 로 남겨 다음에 규칙을 맞출 수 있게 */
function kLevels(rows) { var out = {}; ["ITM_NM", "C1_NM", "C2_NM", "C3_NM", "C4_NM"].forEach(function (k) { var m = {}; rows.forEach(function (r) { if (r[k] != null && String(r[k]).trim()) m[String(r[k]).trim()] = 1; }); var L = Object.keys(m); if (L.length) out[k] = L.slice(0, 14).join("/") + (L.length > 14 ? " …" + L.length : ""); }); return out; }
/* 누계 표 → 월값. 한 해 안에서 거의 늘기만 하고 1월에 뚝 떨어지면 누계로 보고 차분한다 */
function deCum(ser) {
  if (!ser || ser.length < 14) return { ser: ser, cum: false };
  var inc = 0, dec = 0, janDrop = 0, jan = 0;
  for (var i = 1; i < ser.length; i++) { var m = ser[i][0] % 100; if (m === 1) { jan++; if (ser[i][1] < ser[i - 1][1] * 0.5) janDrop++; } else if (ser[i][1] >= ser[i - 1][1]) inc++; else dec++; }
  if (!(jan && janDrop === jan && inc >= (inc + dec) * 0.9)) return { ser: ser, cum: false };
  var out = ser.map(function (p, i) { return [p[0], p[0] % 100 === 1 || i === 0 ? p[1] : Math.max(0, p[1] - ser[i - 1][1])]; });
  return { ser: out, cum: true };
}
async function kosisFind(key, validate) {
  var cands = []; if (CODES[key]) cands.push(CODES[key]); cands.push(DEF[key]);
  /* v9.45.2 전국주택가격동향조사 표는 408/DT_30404_N00xx 번호대(N0010 전환율·N0012 전월세통합지수가 거기 있었다) — 검색이 못 찾으면 번호를 훑는다 */
  var tried = {};
  for (var pass = 0; pass < 2; pass++) {
    if (pass === 1) {
      var sr = DEF_SEARCH[key], list = [], seen = {}, lastErr = "";
      for (var qi = 0; qi < sr[0].length; qi++) { var found = await getJson(kosisUrl("statisticsSearch.do", { method: "getList", searchNm: sr[0][qi] })); var arr = kArr(found); if (!arr) { lastErr = kErr(found); continue; } if (!DBG.searchKeys && arr[0]) DBG.searchKeys = Object.keys(arr[0]); arr.forEach(function (x) { var id = x.ORG_ID + "/" + x.TBL_ID; x._path = [x.MT_ATITLE, x.STAT_NM, x.VW_NM].filter(Boolean).join(" > "); if (seen[id] || !sr[1].test(x.TBL_NM || "")) return; if (/오피스텔|상업용|임대|지가|토지|공동주택실거래/.test(x._path + " " + x.TBL_NM)) return;
          var end = String(x.END_PRD_DE || ""); if (end.length === 6 && kMonthsAgo(Number(end)) > 6) { DBG[key + "Old"] = (DBG[key + "Old"] || []).concat([id + " ~" + end]); return; }   /* 검색 결과의 마지막 수록 달이 6개월 넘게 지난 표는 열어 보지 않는다(호출 절약) */
          seen[id] = 1; list.push(x); }); }
      var score = function (x) { var nm = x.TBL_NM || "", id = String(x.TBL_ID || ""), pt = x._path || ""; return (String(x.ORG_ID) === String(DEF[key].orgId) ? 4 : 0) + (/아파트|유형별/.test(nm) ? 2 : 0) + (/시도|시·도|지역별|월간|월별/.test(nm) ? 2 : 0) + (/전국주택가격동향|주택건설실적/.test(pt) ? 3 : 0) - (K_BAD_NM.test(nm) ? 8 : 0) - (/누계/.test(nm) ? 3 : 0) - (/WEEK|_W_|주간/i.test(id + pt) ? 8 : 0); };
      list.sort(function (a, b) { return score(b) - score(a); });
      DBG[key + "Search"] = list.slice(0, 30).map(function (x) { return x.ORG_ID + "/" + x.TBL_ID + " " + x.TBL_NM; });
      log("KOSIS " + key + " 검색 후보 " + list.length + "개: " + list.slice(0, 12).map(function (x) { return x.ORG_ID + "/" + x.TBL_ID + " " + (x.TBL_NM || "").slice(0, 28) + (x._path ? " [" + x._path.slice(0, 40) + "]" : ""); }).join(" | "));
      if (!list.length) log("KOSIS 검색 결과 없음 " + sr[0].join(",") + ": " + lastErr);
      cands = list.filter(function (x) { return score(x) > -4; }).slice(0, 12).map(function (x) { return { orgId: x.ORG_ID, tblId: x.TBL_ID, nm: x.TBL_NM, path: x._path }; });
    }
    for (var i = 0; i < cands.length; i++) {
      var c = cands[i], id = c.orgId + "/" + c.tblId; if (tried[id]) continue; tried[id] = 1;
      var p = await kosisProbe(c, 1); if (!p) continue;
      if (c.scan) c.nm = p.rows[0].TBL_NM || c.nm;
      if (validate && !validate(p.rows, c)) { log("KOSIS " + key + " 표 " + id + " " + (c.nm || "") + " 는 모양이 다름 — " + p.rows.slice(0, 4).map(function (r) { return r.ITM_NM + "/" + kNames(r); }).join(", ")); continue; }
      if (!CODES[key] || CODES[key].tblId !== c.tblId) log("KOSIS 표 선택 " + key + ": " + id + " " + c.nm);
      CODES[key] = c; return { c: c, p: p };
    }
  }
  return null;
}
function seriesOf(rows, filt) {
  var m = {}; rows.filter(filt).forEach(function (r) { var t = Number(r.PRD_DE), v = num(r.DT); if (t && v != null) m[t] = v; });
  return Object.keys(m).map(Number).sort().map(function (t) { return [t, m[t]]; });
}
async function kosisSeries(key, validate, months, narrow) {
  var f = await kosisFind(key, validate); if (!f) { log("KOSIS " + key + " 쓸 수 있는 표를 못 찾음"); return null; }
  var over = { newEstPrdCnt: String(months) }, nr = narrow ? narrow(f.p.rows) : kNarrow(f.p.rows); DBG[key + "Levels"] = kLevels(f.p.rows); log("KOSIS " + key + " 분류 단: " + JSON.stringify(DBG[key + "Levels"])); if (nr) { Object.keys(nr).forEach(function (k) { over[k] = nr[k]; }); log("KOSIS " + key + " 좁혀 받기: " + JSON.stringify(nr)); }
  var rows = null, tries = [months, 12, 6];
  for (var ti = 0; ti < tries.length && !rows; ti++) {
    over.newEstPrdCnt = String(tries[ti]);
    var j = await getJson(kosisUrl("Param/statisticsParameterData.do", f.p.q(f.p.nLev, over)));
    rows = kArr(j); if (!rows) { log("KOSIS " + key + " 2차(" + tries[ti] + "개월) 실패: " + kErr(j)); if (!/40,000|셀/.test(kErr(j))) break; }
  }
  if (!rows) return null;
  DBG[key + "Sample"] = rows.slice(0, 3);
  return { rows: rows, nm: f.c.nm };
}
/* 행 고르기: C1 = 지역, 나머지 분류(부문·규모·주택유형 등)는 '총합·계·소계·종합·아파트' 같은 전체 행만 */
function c1(r) { return String(r.C1_NM || "").trim(); }
function restAll(r) { return [r.C2_NM, r.C3_NM, r.C4_NM].filter(Boolean).every(function (x) { return /^(총합|계|합계|소계|전체|종합|아파트)$/.test(String(x).trim()); }); }
function isTotalRow(r) { return /^(전국|계|합계|총계)$/.test(c1(r)) && restAll(r); }
function levelRow(r, nm) { return c1(r) === nm && restAll(r); }
function sumSeries(list) { var m = {}, cnt = {}; list.forEach(function (s) { (s || []).forEach(function (p) { m[p[0]] = (m[p[0]] || 0) + p[1]; cnt[p[0]] = (cnt[p[0]] || 0) + 1; }); }); var need = Math.max.apply(null, Object.keys(cnt).map(function (t) { return cnt[t]; }).concat([0])); return Object.keys(m).filter(function (t) { return cnt[t] === need && need >= Math.max(1, list.filter(Boolean).length - 1); }).map(Number).sort().map(function (t) { return [t, m[t]]; }); }

async function unsold() {
  if (!KOSIS) { log("KOSIS_KEY 없음 → 미분양 건너뜀"); return null; }
  var out = {};
  var tot = await kosisSeries("unsold", function (rows) { return rows.some(isTotalRow) && !rows.some(function (r) { return /준공|완료/.test(r.ITM_NM || ""); }); }, 25);
  if (tot) {
    var R = tot.rows, g = function (f) { var s = seriesOf(R, f); return s.length ? s : null; };
    out.all = g(isTotalRow); out.seoul = g(function (r) { return levelRow(r, "서울") || levelRow(r, "서울특별시"); }); out.gg = g(function (r) { return levelRow(r, "경기") || levelRow(r, "경기도"); });
    var ic = g(function (r) { return levelRow(r, "인천") || levelRow(r, "인천광역시"); });
    out.cap = g(function (r) { return levelRow(r, "수도권"); }) || (out.seoul && out.gg && ic ? sumSeries([out.seoul, out.gg, ic]) : null);
    out.src = tot.nm;
  }
  var SIDO = /^(서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|전북|전남|경북|경남|제주)/;
  var sidoTot = function (r) { return SIDO.test(c1(r)) && !/\s(계|합계|소계)$/.test(c1(r)) ? (r.C2_NM != null && restAll(r)) : (SIDO.test(c1(r)) && /\s(계|합계|소계)$/.test(c1(r)) && restAll(r)); };
  /* v9.53 '준공 후' 표가 맞는지 이름으로 확인 — 그동안 기억된 DT_MLTM_2082 는 '시·군·구별 미분양현황'(전체 미분양)이라 준공 후 값이 전체 미분양과 같았다 */
  var done = await kosisSeries("unsoldDone", function (rows) { var nm = String(rows[0].TBL_NM || "") + " " + String(rows[0].ITM_NM || ""); if (!/공사완료|준공/.test(nm)) { log("KOSIS unsoldDone 후보 " + rows[0].TBL_ID + " " + rows[0].TBL_NM + " 는 준공 후 표가 아님"); return false; } return rows.some(isTotalRow) || rows.some(sidoTot); }, 25, function (rows) {
    var r = rows.filter(function (x) { return x.C2 && /^(계|합계|소계|총합)$/.test(String(x.C2_NM || "").trim()); })[0];
    return r ? { objL2: r.C2 } : null;   /* 시군구 표: 2단은 '계' 코드만 받아 40,000셀 제한을 피한다 */
  });
  if (done) {
    var ds = seriesOf(done.rows, isTotalRow);
    if (!ds.length) { var by = {}; done.rows.filter(sidoTot).forEach(function (r) { by[c1(r)] = 1; }); ds = sumSeries(Object.keys(by).map(function (nm) { return seriesOf(done.rows, function (r) { return c1(r) === nm && restAll(r); }); })); log("준공 후 미분양: 시도 " + Object.keys(by).length + "곳 합산"); }
    if (ds.length) out.done = ds;
    var sd = seriesOf(done.rows, function (r) { return /^서울/.test(c1(r)) && (isTotalRow(r) || sidoTot(r)); }); if (sd.length) out.doneSeoul = sd;
    /* 안전장치: 준공 후가 전체 미분양과 같은 달이 있으면 표를 잘못 고른 것 — 버린다 */
    if (out.done && out.all) { var lastD = out.done[out.done.length - 1], lastA = out.all.filter(function (x) { return x[0] === lastD[0]; })[0]; if (lastA && lastD[1] > lastA[1]) { log("준공 후 미분양(" + lastD[1] + ")이 전체 미분양(" + lastA[1] + ")보다 큼 — 합산이 틀림, 버림"); delete out.done; delete out.doneSeoul; } }
    if (out.done && out.all) { var same = out.done.filter(function (p) { var q = out.all.filter(function (x) { return x[0] === p[0]; })[0]; return q && Math.abs(q[1] - p[1]) / Math.max(1, q[1]) < 0.02; }).length; if (same) { log("KOSIS 준공 후 미분양이 전체 미분양과 같은 달 " + same + "개 — 표가 틀림, 준공 후 값 버림"); delete out.done; delete out.doneSeoul; } }
  }
  try { var PU = (readJson(OUT_P, {}) || {}).unsold || {}; if (out.all && !out.done && PU.done) { out.done = PU.done; if (PU.doneSeoul) out.doneSeoul = PU.doneSeoul; out.doneKept = kst(); log("준공 후 미분양: 이번 수집 실패 → 지난 수집분 유지"); } } catch (e) {}   /* v12.1 */
  return Object.keys(out).length ? out : null;
}
async function priceIndex() {
  if (!KOSIS) return null;
  var out = {};
  for (var kk = 0; kk < 2; kk++) {
    var key = kk ? "idxRent" : "idxSale", re = kk ? /(^|[^준])전세가격(지수)?/ : /매매가격(지수)?/;
    var s = await kosisSeries(key, function (rows, c) {
      if (String(rows[0].PRD_DE || "").length !== 6) return false;
      var tb = String(rows[0].TBL_ID || ""), nm = String(rows[0].TBL_NM || ""), path = (c && c.path) || "";
      /* v9.45.2 10.19 실행이 고른 DT_08002_01_001A 는 '오피스텔가격동향조사'였다(KOSIS 화면으로 확인). 오피스텔 번호대와 경로는 거부 */
      if (/^DT_08002/.test(tb) || /오피스텔/.test(path + nm)) { log("KOSIS " + key + " 후보 " + tb + " 는 오피스텔 표 — 제외"); return false; }
      /* 아파트라는 증거: 표 이름·경로에 '아파트' 가 있거나, 분류 칸에 '아파트' 값이 있어야 한다(없으면 주택종합일 수 있어 제외) */
      if (!/아파트/.test(nm + path) && !rows.some(function (r) { return kDims(r).some(function (d) { return d[1] === "아파트"; }); })) { log("KOSIS " + key + " 후보 " + tb + " " + nm + " 는 아파트 표인지 알 수 없음(주택종합 가능성) — 제외"); return false; }
      if (K_BAD_NM.test(nm) || /WEEK/i.test(tb)) { log("KOSIS " + key + " 후보 " + tb + " 는 주간·규모별·전환율 표"); return false; }
      if (!rows.some(function (r) { return re.test((r.ITM_NM || "") + (r.TBL_NM || "")) && !/증감|변동|평균|중위/.test(r.ITM_NM || ""); })) return false;
      if (!kHasRegion(rows, "서울")) { log("KOSIS " + key + " 후보 " + rows[0].TBL_ID + " 에 서울 행 없음"); return false; }
      if (!kFresh(rows, 4)) { log("KOSIS " + key + " 후보 " + rows[0].TBL_ID + " 최신 달 " + kLatest(rows) + " — 너무 오래됨"); return false; }
      return true; }, 25);
    if (!s) continue;
    var R = s.rows.filter(function (r) { return !/증감|변동|평균|중위/.test(r.ITM_NM || ""); });
    /* 아파트 행을 먼저(유형 칸이 있는 표). 없을 때만 전체 행 — 그때는 kind 를 "all" 로 적어 앱이 아파트 지수로 쓰지 않게 */
    var hasApt = R.some(function (r) { return kDims(r).some(function (d) { return d[1] === "아파트"; }); });
    var g = function (nm) { return hasApt ? kSer(R, nm, "아파트") : kSer(R, nm, null); };
    var tb = (CODES[key] || {}).tblId || "", un = (R[0] && R[0].UNIT_NM) || "";
    out[kk ? "rent" : "sale"] = { all: g("전국"), cap: g("수도권"), seoul: g("서울"), gg: g("경기"), ic: g("인천"), busan: g("부산"), daegu: g("대구"), daejeon: g("대전"), ulsan: g("울산"), sejong: g("세종"), gwangju: g("광주"), src: "한국부동산원 " + s.nm + (hasApt ? " 아파트" : "") + (tb ? " (KOSIS " + tb + ")" : "") + (un ? " · 기준 " + un.replace(/＝/g, "=") : ""), tbl: tb, kind: hasApt ? "apt" : "all" };
    if (!out[kk ? "rent" : "sale"].seoul) log("KOSIS " + key + " 서울 행을 못 골라냄 — 표본: " + R.slice(0, 3).map(function (r) { return r.ITM_NM + "/" + kNames(r); }).join(", "));
  }
  return Object.keys(out).length ? out : null;
}
/* v9.44 공급 파이프라인 — 인허가·착공·준공(월, 호). v9.45: 표 모양에 기대지 않는 행 고르기(kRowIs) · 40,000셀은 '계' 코드로 좁혀 받기 · 누계 표는 차분해서 월값으로 */
async function supply() {
  if (!KOSIS) return null;
  var out = {}, keys = ["permits", "starts", "completes"];
  for (var ki = 0; ki < keys.length; ki++) {
    var key = keys[ki];
    try {
      var s = await kosisSeries(key, function (rows) { return String(rows[0].PRD_DE || "").length === 6 && kHasRegion(rows, "서울") && (kHasRegion(rows, "전국") || rows.some(function (r) { return kDims(r).some(function (d) { return d[0] !== "ITM" && kTot(d[1]); }); })) && kFresh(rows, 5); }, 37);
      if (!s) continue;
      var R = s.rows, cum = false, g = function (nm, want) { var a = kSer(R, nm, want); if (!a) return null; var d = deCum(a); if (d.cum) cum = true; return d.ser; };
      var o = { all: g("전국"), seoul: g("서울"), gg: g("경기"), ic: g("인천") };
      if (o.all && o.seoul) { var bad = o.all.filter(function (p) { var q = o.seoul.filter(function (x) { return x[0] === p[0]; })[0]; return q && q[1] > p[1]; }).length; if (bad) { log("KOSIS " + key + " 전국 < 서울 인 달이 " + bad + "개 — 전국 행을 잘못 고른 것, 전국 값 버림"); o.all = null; } }
      if (o.seoul && o.gg && o.ic) o.cap = sumSeries([o.seoul, o.gg, o.ic]);
      var aa = g("전국", "아파트"), as = g("서울", "아파트"); if (aa || as) o.apt = { all: aa, seoul: as, gg: g("경기", "아파트") };
      o.src = s.nm + (cum ? "(누계→월)" : ""); if (cum) log("KOSIS " + key + " 는 누계 표 → 월값으로 차분");
      if (o.all || o.seoul) out[key] = o; else log("KOSIS " + key + " 행을 못 골라냄 — 표본: " + R.slice(0, 4).map(function (r) { return r.ITM_NM + "/" + kNames(r); }).join(", "));
    } catch (e) { log("KOSIS " + key + " 실패: " + e.message); }
  }
  /* v12.1 이번에 못 받은 항목은 지난 수집분을 그대로 둔다(kept 에 그 날짜) — 한 번의 연결 실패로 인허가·착공이 화면에서 사라지지 않게 */
  try { var PS = (readJson(OUT_P, {}) || {}).supply || {}; keys.forEach(function (k2) { if (!out[k2] && PS[k2]) { out[k2] = PS[k2]; out[k2].kept = out[k2].kept || kst(); log("supply " + k2 + ": 이번 수집 실패 → 지난 수집분 유지"); } else if (out[k2]) delete out[k2].kept; }); } catch (e) {}
  return Object.keys(out).length ? out : null;
}
/* v9.44 자료 경고 — 앱 '데이터 상태' 띠가 그대로 보여 준다. 틀린 자료를 조용히 쓰지 않도록 오래된 것·빠진 것을 적는다 */
function warnings(out) {
  var W = [], last = function (a) { return a && a.length ? a[a.length - 1][0] : null; }, chk = function (nm, prd, maxAge, note) { if (!prd) { W.push({ src: nm, at: null, msg: nm + " 자료 없음" + (note ? " — " + note : "") }); return; } var age = kMonthsAgo(prd); W.push({ src: nm, at: prd, age: age, stale: age != null && age > maxAge, msg: age != null && age > maxAge ? nm + " 최신 달 " + prd + " (" + age + "개월 전) — 오래돼 신호에서 뺌" : "" }); };
  chk("미분양", last(out.unsold && out.unsold.all), 4, "KOSIS 미분양주택현황");
  chk("준공 후 미분양(전국)", last(out.unsold && out.unsold.done), 4, "시도 합산 실패");
  chk("부동산원 매매지수", last(out.index && out.index.sale && (out.index.sale.seoul || out.index.sale.all)), 4, "KOSIS 표 없음");
  chk("부동산원 전세지수", last(out.index && out.index.rent && (out.index.rent.seoul || out.index.rent.all)), 4, "KOSIS 표 없음");
  chk("인허가", last(out.supply && out.supply.permits && out.supply.permits.all), 5, "KOSIS 주택건설실적 표 못 찾음 → 외부 조사");
  chk("착공", last(out.supply && out.supply.starts && out.supply.starts.all), 5, "KOSIS 주택건설실적 표 못 찾음 → 외부 조사");
  chk("준공", last(out.supply && out.supply.completes && out.supply.completes.all), 5, "KOSIS 주택건설실적 표 못 찾음 → 외부 조사");
  if (out.index && out.index.sale && !out.index.sale.seoul) W.push({ src: "부동산원 매매지수", msg: "서울 값 없음(전국만) — 서울 신호 F5 제외" });
  return W.filter(function (w) { return w.msg || w.at; });
}
/* v9.45.3 주간 아파트 매매가격지수 — R-ONE 이 안 되면 KOSIS(408/DT_304004_WEEK_002_*, 주기 '일'로 등록돼 있어 prdSe=D)로. 3차 실행 검색 결과에서 확인한 표 */
async function weeklyKosis() {
  if (!KOSIS) return null;
  try {
    var found = await getJson(kosisUrl("statisticsSearch.do", { method: "getList", searchNm: "주간 아파트 매매가격지수" })), arr = kArr(found) || [];
    var cands = arr.filter(function (x) { return /^주간 아파트 매매가격지수$/.test(String(x.TBL_NM || "").trim()) && String(x.ORG_ID) === "408"; }).sort(function (a, b) { return String(b.END_PRD_DE || "").localeCompare(String(a.END_PRD_DE || "")); });
    if (!cands.length) { log("KOSIS 주간 표 없음"); return null; }
    var today = kst(), lim = Number(new Date(Date.UTC(Math.floor(today / 10000), Math.floor(today / 100) % 100 - 1, today % 100) - 21 * 86400000).toISOString().slice(0, 10).replace(/-/g, ""));
    for (var i = 0; i < Math.min(3, cands.length); i++) {
      var c = { orgId: "408", tblId: cands[i].TBL_ID, nm: cands[i].TBL_NM, prdSe: "D" }, p = await kosisProbe(c, 1); if (!p) continue;
      var latest = kLatest(p.rows); if (String(latest).length !== 8 || latest < lim) { log("KOSIS 주간 " + c.tblId + " 최신 " + latest + " — 오래됨"); continue; }
      if (!kHasRegion(p.rows, "서울")) continue;
      var j = await getJson(kosisUrl("Param/statisticsParameterData.do", p.q(p.nLev, { newEstPrdCnt: "104" }))), rows = kArr(j); if (!rows) { log("KOSIS 주간 2차 실패: " + kErr(j)); continue; }   /* v9.59 100주 색칸 카드용으로 104주 */
      var R = rows.filter(function (r) { return !/변동률|증감/.test(r.ITM_NM || ""); }), g = function (nm) { return kSer(R, nm, null); };
      var out = { all: g("전국"), cap: g("수도권"), seoul: g("서울"), gg: g("경기"), src: "한국부동산원 주간아파트가격동향 (KOSIS " + c.tblId + ")" + (R[0] && R[0].UNIT_NM ? " · 기준 " + String(R[0].UNIT_NM).replace(/＝/g, "=") : ""), tbl: c.tblId };
      if (out.seoul) { CODES.weeklyKosis = c; log("KOSIS 주간 표 선택: " + c.tblId + " ~" + latest); return out; }
    }
  } catch (e) { log("KOSIS 주간 실패: " + e.message); }
  return null;
}
/* R-ONE 주간 지수 (선택) — v11.2 확인된 표: T244183132827305 "(주) 매매가격지수" (주기 WK). 시점 식별자 WRTTIME_IDTFR_ID 는 YYYYWW(연도+ISO 주차), WRTTIME_DESC 가 그 주 월요일(YYYY-MM-DD).
   DTA_VAL 은 지수(2026.7.6=100) — KOSIS 주간 표와 같은 값. 전국·수도권·서울·경기 + 서울 25개 구(CLS_FULLNM 이 '서울'로 시작)까지 받는다. 연도별로 나눠 받고(pSize 1000, pIndex 증가) 최근 104주만 남긴다. */
var SEOUL_GUS = ["강남구", "강동구", "강북구", "강서구", "관악구", "광진구", "구로구", "금천구", "노원구", "도봉구", "동대문구", "동작구", "마포구", "서대문구", "서초구", "성동구", "성북구", "송파구", "양천구", "영등포구", "용산구", "은평구", "종로구", "중구", "중랑구"];
async function roneTables() { var all = [], p = 1, total = null; while (p <= 10) { var j = await getJson(RONE_BASE + "SttsApiTbl.do?KEY=" + encodeURIComponent(RONE) + "&Type=json&pIndex=" + p + "&pSize=1000"); var blk = j.SttsApiTbl; if (!blk) throw new Error("R-ONE 표 목록 " + JSON.stringify(j).slice(0, 120)); blk.forEach(function (part) { if (part.head) part.head.forEach(function (h) { if (h && h.list_total_count != null) total = Number(h.list_total_count); }); if (part.row) all = all.concat(part.row); }); if (!blk.some(function (x) { return x.row && x.row.length; }) || (total != null && all.length >= total)) break; p++; } return all; }
async function roneRows(params) {
  var all = [], p = 1, total = null;
  while (p <= 40) {
    var j = await getJson(RONE_BASE + "SttsApiTblData.do?KEY=" + encodeURIComponent(RONE) + "&Type=json&pIndex=" + p + "&pSize=1000&" + params);
    var blk = j.SttsApiTblData; if (!blk) { var msg = (j.RESULT && (j.RESULT.CODE + " " + j.RESULT.MESSAGE)) || JSON.stringify(j).slice(0, 160); if (/INFO-200/.test(msg)) return all; throw new Error("R-ONE " + msg); }
    blk.forEach(function (part) { if (part.head) part.head.forEach(function (h) { if (h && h.list_total_count != null) total = Number(h.list_total_count); }); if (part.row) all = all.concat(part.row); });
    if (!blk.some(function (x) { return x.row && x.row.length; }) || (total != null && all.length >= total)) break; p++;
  }
  return all;
}
/* v12.0 이어 받기 — 지난 수집분(daily_data.json 의 weekly, 같은 표·100주 이상)이 있으면 최근 8주만 새로 받아 날짜로 겹쳐 쓴다(호출 약 76회 → 4~6회).
   월요일 전체 수집과 '이어 붙인 자리에서 값이 튀는 경우(기준 개편 등)'에는 3년치를 통째로 다시 받는다. 시점 식별자는 YYYYWW(ISO 주차). */
function isoWk(d) { var t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())), dn = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - dn); var y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1)); return [t.getUTCFullYear(), Math.ceil(((t - y0) / 86400000 + 1) / 7)]; }
async function roneWk(tbl, full) {
  var now = new Date(Date.now() + 9 * 3600000), y = now.getUTCFullYear(), rows = [];
  if (full) { for (var yy = y - 2; yy <= y; yy++) rows = rows.concat(await roneRows("STATBL_ID=" + tbl + "&DTACYCLE_CD=WK&START_WRTTIME=" + yy + "01&END_WRTTIME=" + yy + "53")); return rows; }
  var w0 = isoWk(new Date(now.getTime() - 56 * 86400000));
  for (var y1 = w0[0]; y1 <= y; y1++) rows = rows.concat(await roneRows("STATBL_ID=" + tbl + "&DTACYCLE_CD=WK&START_WRTTIME=" + y1 + (y1 === w0[0] ? ("0" + w0[1]).slice(-2) : "01") + "&END_WRTTIME=" + y1 + "53"));
  return rows;
}
function seedMap(a) { var m = {}; (a || []).forEach(function (p) { if (p && p[1] != null) m[p[0]] = p[1]; }); return m; }
async function weekly(forceFull) {
  if (!RONE) return null;
  var c = CODES.roneWeekly || DEF.roneWeekly;
  try {
    var today = kst(), y = Math.floor(today / 10000), rows = [];
    var PW = (readJson(OUT_P, {}) || {}).weekly || null, prevOk = !!(PW && PW.tbl === c.sale && PW.seoul && PW.seoul.length >= 100 && PW.all && PW.gu && Object.keys(PW.gu).length >= 25);
    var full = forceFull || !prevOk || !(PW.reg && PW.reg.y) || (!process.env.ONLY && new Date(Date.now() + 9 * 3600000).getUTCDay() === 1);
    rows = await roneWk(c.sale, full); log("R-ONE 주간 " + (full ? "전체(3년)" : "이어 받기(최근 8주)") + " · " + rows.length + "행");
    if (!rows.length) { log("R-ONE 주간: 행 0 (표 " + c.sale + ")"); return null; }
    DBG.roneSample = rows.slice(0, 3);
    var items = {}; rows.forEach(function (r) { items[String(r.ITM_NM || "")] = 1; }); var itm = Object.keys(items).filter(function (k) { return !/변동|증감/.test(k); })[0] || Object.keys(items)[0];
    var ser = {}; if (!full) { ["all", "cap", "seoul", "gg"].forEach(function (k) { if (PW[k]) ser[k] = seedMap(PW[k]); }); Object.keys(PW.gu).forEach(function (g) { ser["gu:" + g] = seedMap(PW.gu[g]); }); }
    rows.forEach(function (r) { if (String(r.ITM_NM || "") !== itm) return; var m = String(r.WRTTIME_DESC || "").match(/(\d{4})-(\d\d)-(\d\d)/); if (!m) return; var t = Number(m[1] + m[2] + m[3]), v = num(r.DTA_VAL); if (v == null) return; var nm = String(r.CLS_NM || "").trim(), full = String(r.CLS_FULLNM || nm); var key = /^서울$|^서울특별시$/.test(nm) ? "seoul" : /^전국$/.test(nm) ? "all" : /^수도권$/.test(nm) ? "cap" : /^경기$|^경기도$/.test(nm) ? "gg" : (SEOUL_GUS.indexOf(nm) >= 0 && /^서울/.test(full)) ? "gu:" + nm : null; if (!key) return; (ser[key] = ser[key] || {})[t] = v; });
    var arr = function (m) { if (!m) return null; var a = Object.keys(m).map(Number).sort().map(function (t) { return [t, m[t]]; }); return a.length ? a.slice(-104) : null; };
    var out = { src: "한국부동산원 주간아파트가격동향 (R-ONE " + c.sale + ") · 기준 2026.7.6=100.0", tbl: c.sale, all: arr(ser.all), cap: arr(ser.cap), seoul: arr(ser.seoul), gg: arr(ser.gg), gu: {} };
    SEOUL_GUS.forEach(function (g) { var a = arr(ser["gu:" + g]); if (a) out.gu[g] = a; });
    if (!out.seoul || out.seoul.length < 60 || !out.all) { log("R-ONE 주간: 서울 " + (out.seoul ? out.seoul.length : 0) + "주 — 부족해 KOSIS 로"); return null; }
    log("R-ONE 주간 " + itm + " 서울 " + out.seoul.length + "주 ~" + out.seoul[out.seoul.length - 1][0] + " · 자치구 " + Object.keys(out.gu).length + "개");
    /* v12.0 모든 지역(CLS_FULLNM 그대로)의 최근 5주만 weekly.reg 에 같이 담는다(전주 대비·4주 변동 지도용, 약 15KB) — 별도 파일(weekly_reg.json)·추가 요청 없음 */
    try { var full = {}; rows.forEach(function (r) { if (String(r.ITM_NM || "") !== itm) return; var m = String(r.WRTTIME_DESC || "").match(/(\d{4})-(\d\d)-(\d\d)/), v = num(r.DTA_VAL); if (!m || v == null) return; var f = String(r.CLS_FULLNM || r.CLS_NM || "").replace(/\s+/g, " ").trim(); if (!f) return; (full[f] = full[f] || {})[Number(m[1] + m[2] + m[3])] = v; });
      var weeks = out.seoul.slice(-5).map(function (p) { return p[0]; }), reg = {}; Object.keys(full).forEach(function (f) { var a5 = weeks.map(function (t) { return full[f][t] != null ? Math.round(full[f][t] * 1000) / 1000 : null; }); if (a5[a5.length - 1] != null) reg[f] = a5; });
      out.reg = { weeks: weeks, r: reg };
      /* v15.0 1년 전 언저리(앞뒤 5주) 값도 같이 — 지역별 '1년 변화'를 거래 몇 건의 중위값 대신 공식 지수로 낸다.
         이어 받기(최근 8주)인 날은 1년 전 값이 없으므로 지난번 것을 그대로 옮긴다(앱이 마지막 주의 364일 전과 맞는 주를 고른다) */
      (function () { var dt = function (n) { return Date.UTC(Math.floor(n / 10000), Math.floor(n / 100) % 100 - 1, n % 100); }, want = dt(weeks[weeks.length - 1]) - 364 * 86400000, ws = {};
        Object.keys(full).forEach(function (f) { Object.keys(full[f]).forEach(function (t) { if (Math.abs(dt(Number(t)) - want) <= 36 * 86400000) ws[t] = 1; }); }); ws = Object.keys(ws).map(Number).sort();
        if (ws.length < 5) { if (PW && PW.reg && PW.reg.y) out.reg.y = PW.reg.y; return; }
        var y = {}; Object.keys(reg).forEach(function (f) { var a = ws.map(function (t) { return full[f][t] != null ? Math.round(full[f][t] * 1000) / 1000 : null; }); if (a.some(function (v) { return v != null; })) y[f] = a; }); out.reg.y = { w: ws, r: y }; log("R-ONE 주간 지역 1년 전 값 " + Object.keys(y).length + "개 · " + ws[0] + "~" + ws[ws.length - 1]); })(); log("R-ONE 주간 지역 " + Object.keys(reg).length + "개 · 최근 5주"); } catch (e) { log("R-ONE 지역 저장 실패: " + e.message); }
    /* v12.0 자체 점검 — 주간 지수는 한 주에 1% 넘게 움직인 적이 없다. 서울·전국에서 그런 주가 보이면 받은 값이 틀린 것이므로 버리고 KOSIS 로 */
    var jump = [out.seoul, out.all].some(function (A) { for (var i = 1; i < A.length; i++) if (Math.abs(A[i][1] / A[i - 1][1] - 1) > 0.015 || A[i][1] < 40 || A[i][1] > 250) return true; return false; }); if (jump) { if (!full) { log("R-ONE 주간: 이어 붙인 값이 튐 — 3년치를 통째로 다시 받는다"); return await weekly(true); } log("R-ONE 주간: 한 주 1.5% 넘는 변동 또는 범위 밖 값 — 버리고 KOSIS 로"); return null; }
    /* v11.3 주간 전세가격지수 — 표 ID 를 짐작하지 않고 R-ONE 표 목록(SttsApiTbl)에서 이름으로 찾아 daily_codes.json 에 적어 둔다 */
    try { var rc = CODES.roneWeeklyRent; if (!rc) { var tl = await roneTables(); DBG.roneWkTables = tl.filter(function (t) { return /WK/i.test(t.DTACYCLE_CD || ""); }).map(function (t) { return t.STATBL_ID + " " + t.STATBL_NM; }); log("R-ONE 주간 표 " + DBG.roneWkTables.length + "개: " + DBG.roneWkTables.slice(0, 30).join(" | ")); var cand = tl.filter(function (t) { return /WK/i.test(t.DTACYCLE_CD || "") && /전세가격지수/.test(t.STATBL_NM || "") && !/규모|연령|월세|수급/.test(t.STATBL_NM || ""); }).sort(function (a, b) { return String(a.STATBL_NM).length - String(b.STATBL_NM).length; }); if (cand.length) { rc = CODES.roneWeeklyRent = { sale: cand[0].STATBL_ID, nm: cand[0].STATBL_NM }; log("R-ONE 주간 전세 표 선택: " + rc.sale + " " + rc.nm); } else log("R-ONE 주간 전세 표 못 찾음"); }
      if (rc) { var PR = PW && PW.rent, rFull = full || !(PR && String(PR.src || "").indexOf(rc.sale) >= 0 && PR.seoul && PR.seoul.length >= 100), rr = await roneWk(rc.sale, rFull); var it2 = {}; rr.forEach(function (r) { it2[String(r.ITM_NM || "")] = 1; }); var itm2 = Object.keys(it2).filter(function (k) { return !/변동|증감/.test(k); })[0] || Object.keys(it2)[0]; var s2 = {}; if (!rFull) ["all", "cap", "seoul", "gg"].forEach(function (k) { if (PR[k]) s2[k] = seedMap(PR[k]); }); rr.forEach(function (r) { if (String(r.ITM_NM || "") !== itm2) return; var m = String(r.WRTTIME_DESC || "").match(/(\d{4})-(\d\d)-(\d\d)/), v = num(r.DTA_VAL); if (!m || v == null) return; var nm = String(r.CLS_NM || "").trim(), key = /^서울$|^서울특별시$/.test(nm) ? "seoul" : /^전국$/.test(nm) ? "all" : /^수도권$/.test(nm) ? "cap" : /^경기$|^경기도$/.test(nm) ? "gg" : null; if (key) (s2[key] = s2[key] || {})[Number(m[1] + m[2] + m[3])] = v; });
        var rent = { src: "한국부동산원 주간아파트가격동향 전세 (R-ONE " + rc.sale + ")", all: arr(s2.all), cap: arr(s2.cap), seoul: arr(s2.seoul), gg: arr(s2.gg) }; var rj = false; if (rent.seoul) for (var ri = 1; ri < rent.seoul.length; ri++) if (Math.abs(rent.seoul[ri][1] / rent.seoul[ri - 1][1] - 1) > 0.015) rj = true; if (rj) log("R-ONE 주간 전세: 값이 튐 — 이번엔 쓰지 않음(월요일 전체 수집 때 다시 받음)"); else if (rent.seoul && rent.seoul.length >= 60) { out.rent = rent; log("R-ONE 주간 전세 서울 " + rent.seoul.length + "주 ~" + rent.seoul[rent.seoul.length - 1][0]); } else log("R-ONE 주간 전세: 서울 " + (rent.seoul ? rent.seoul.length : 0) + "주 — 쓰지 않음"); } } catch (e) { log("R-ONE 전세 실패: " + e.message); }
    return out;
  } catch (e) { log("R-ONE 실패: " + e.message); return null; }
}
/* v12.0 주간 지수는 R-ONE 하나만 받는다(발표 당일 반영 · 11.9~11.10 실행에서 KOSIS 와 3주 일치 확인). KOSIS 주간 표는 1~2주 늦고 같은 값이라
   R-ONE 이 실패했을 때만 대신 받는다 — 매일 두 곳에서 같은 자료를 받던 호출(약 10회)을 없앰. R-ONE 값은 위 자체 점검(주간 변동 범위)으로 거른다. */
async function weeklyBest() { var r = await weekly(); if (r) return r; log("R-ONE 주간 실패 → KOSIS 주간으로"); return await weeklyKosis(); }
/* 청약홈 (선택) — APT 분양 + 무순위·잔여세대 + 주택형별 분양가 + 경쟁률. 일정은 '미리' 알아야 하므로 공고일 기준 과거 45일 ~ 앞으로의 것을 모두 담는다 */
function dn(v) { var n = num(String(v || "").replace(/-/g, "").slice(0, 8)); return n && n > 19000000 ? n : null; }
function dateIn(s) { var m = String(s || "").match(/(\d{4})-?(\d{2})-?(\d{2})/); return m ? Number(m[1] + m[2] + m[3]) : null; }
async function odc(path, q) {
  var all = [], page = 1;
  while (page <= 4) {
    var j = await getJson(ODC_BASE + path + "?page=" + page + "&perPage=500&serviceKey=" + encodeURIComponent(DATAGO) + "&returnType=JSON" + (q || ""));
    var d = j.data || []; if (!d.length) { if (page === 1) { log("청약 " + path.split("/").pop() + ": " + JSON.stringify(j).slice(0, 160)); DBG["odc_" + path.split("/").pop()] = j; } break; }
    all = all.concat(d); if (d.length < 500) break; page++;
  }
  return all;
}
/* 최근 것 위주로 받기 — 첫 쪽으로 전체 건수를 보고, 2,000건이 넘으면 마지막 쪽(최근일 가능성)도 받는다. 최대 4회 */
async function odcRecent(path) {
  var url = function (pg) { return ODC_BASE + path + "?page=" + pg + "&perPage=500&serviceKey=" + encodeURIComponent(DATAGO) + "&returnType=JSON"; };
  var j = await getJson(url(1)), d = j.data || [], nm = path.split("/").pop();
  if (!d.length) { log("청약 " + nm + ": " + JSON.stringify(j).slice(0, 160)); DBG["odc_" + nm] = j; return []; }
  var total = Number(j.totalCount || j.matchCount || d.length), last = Math.ceil(total / 500), pages = [];
  if (last <= 4) for (var p = 2; p <= last; p++) pages.push(p); else pages = [2, last - 1, last];
  for (var i = 0; i < pages.length; i++) { var k = await getJson(url(pages[i])); d = d.concat(k.data || []); }
  DBG["odcTotal_" + nm] = total;
  return d;
}
async function subs() {
  if (!DATAGO) { log("DATA_GO_KEY 없음 → 청약 건너뜀"); return null; }
  var today = kst(), from = today - 0; var fromD = new Date(Date.UTC(Math.floor(today / 10000), Math.floor(today / 100) % 100 - 1, today % 100) - 45 * 86400000); var since = fromD.getUTCFullYear() * 10000 + (fromD.getUTCMonth() + 1) * 100 + fromD.getUTCDate();
  var out = { asOf: today, items: [], results: [], src: "청약홈(공공데이터포털)" };
  try {
    /* 1 APT 분양 공고 */
    var apt = await odc("ApplyhomeInfoDetailSvc/v1/getAPTLttotPblancDetail");
    DBG.subsSample = apt.slice(0, 1);
    var NAME = {};   /* 경쟁률 API 에는 단지명이 없어 공고 전체(기간 무관)에서 관리번호 → 이름·지역을 만든다 */
    apt.forEach(function (r) { NAME[String(r.HOUSE_MANAGE_NO)] = { nm: r.HOUSE_NM, area: r.SUBSCRPT_AREA_CODE_NM, notice: dn(r.RCRIT_PBLANC_DE), win: dn(r.PRZWNER_PRESNATN_DE), b: dn(r.RCEPT_BGNDE) }; });
    apt.forEach(function (r) {
      var it = { kind: "apt", no: r.HOUSE_MANAGE_NO, pno: r.PBLANC_NO, nm: r.HOUSE_NM, type: r.HOUSE_SECD_NM || r.HOUSE_DTL_SECD_NM, rent: r.RENT_SECD_NM, area: r.SUBSCRPT_AREA_CODE_NM, addr: r.HSSPLY_ADRES, zip: r.HSSPLY_ZIP, n: num(r.TOT_SUPLY_HSHLDCO),
        notice: dn(r.RCRIT_PBLANC_DE), spB: dn(r.SPSPLY_RCEPT_BGNDE), spE: dn(r.SPSPLY_RCEPT_ENDDE), r1: dateIn(r.GNRL_RNK1_CRSPAREA_RCPTDE || r.GNRL_RNK1_CRSPAREA_RCEPT_PD), r1x: dateIn(r.GNRL_RNK1_ETC_AREA_RCPTDE), r1g: dateIn(r.GNRL_RNK1_ETC_GG_RCPTDE), r2g: dateIn(r.GNRL_RNK2_ETC_GG_RCPTDE), r2: dateIn(r.GNRL_RNK2_CRSPAREA_RCPTDE || r.GNRL_RNK2_CRSPAREA_RCEPT_PD), r2x: dateIn(r.GNRL_RNK2_ETC_AREA_RCPTDE),
        b: dn(r.RCEPT_BGNDE), e: dn(r.RCEPT_ENDDE), win: dn(r.PRZWNER_PRESNATN_DE), cB: dn(r.CNTRCT_CNCLS_BGNDE), cE: dn(r.CNTRCT_CNCLS_ENDDE), move: r.MVN_PREARNGE_YM,
        cap: r.PARCPRC_ULS_AT === "Y", hot: r.SPECLT_RDN_EARTH_AT === "Y", adj: r.MDAT_TRGET_AREA_SECD === "Y", pub: r.PUBLIC_HOUSE_EARTH_AT === "Y", big: r.LRSCL_BLDLND_AT === "Y", redev: r.IMPRMN_BSNS_AT === "Y", pubLaw: r.PUBLIC_HOUSE_SPCLW_APPLC_AT === "Y", npln: r.NPLN_PRVOPR_PUBLIC_HOUSE_AT === "Y", dtl: r.HOUSE_DTL_SECD_NM, builder: r.CNSTRCT_ENTRPS_NM, owner: r.BSNS_MBY_NM, tel: r.MDHS_TELNO, url: r.PBLANC_URL, home: r.HMPG_ADRES };
      var last = Math.max(it.win || 0, it.e || 0, it.cE || 0, it.notice || 0);
      if (last >= since) out.items.push(it);
    });
    /* 2 무순위·잔여세대 */
    try {
      var rem = await odc("ApplyhomeInfoDetailSvc/v1/getRemndrLttotPblancDetail");
      DBG.remSample = rem.slice(0, 1);
      rem.forEach(function (r) {
        var it = { kind: "rem", no: r.HOUSE_MANAGE_NO, pno: r.PBLANC_NO, nm: r.HOUSE_NM, type: r.HOUSE_SECD_NM || "무순위", sub: r.HOUSE_DTL_SECD_NM, area: r.SUBSCRPT_AREA_CODE_NM, addr: r.HSSPLY_ADRES, n: num(r.TOT_SUPLY_HSHLDCO), notice: dn(r.RCRIT_PBLANC_DE), b: dn(r.SUBSCRPT_RCEPT_BGNDE || r.RCEPT_BGNDE), e: dn(r.SUBSCRPT_RCEPT_ENDDE || r.RCEPT_ENDDE), win: dn(r.PRZWNER_PRESNATN_DE), cB: dn(r.CNTRCT_CNCLS_BGNDE), cE: dn(r.CNTRCT_CNCLS_ENDDE), move: String(r.MVN_PREARNGE_YM || "").replace(/\D/g, "") || null, builder: r.BSNS_MBY_NM || null, url: r.PBLANC_URL, home: r.HMPG_ADRES, tel: r.MDHS_TELNO };
        var last = Math.max(it.win || 0, it.e || 0, it.notice || 0);
        if (last >= since) out.items.push(it);
      });
    } catch (e) { log("무순위 실패: " + e.message); }
    /* 3 주택형별 분양가·공급 수 (APT) — 담은 단지만 */
    try {
      var mdl = await odc("ApplyhomeInfoDetailSvc/v1/getAPTLttotPblancMdl");
      DBG.mdlSample = mdl.slice(0, 1);
      var byNo = {}; mdl.forEach(function (m) { var k = String(m.HOUSE_MANAGE_NO); (byNo[k] = byNo[k] || []).push(m); });
      out.items.forEach(function (it) {
        if (it.kind !== "apt") return;
        var L = byNo[String(it.no)] || []; if (!L.length) return;
        it.types = L.map(function (m) { return { ty: m.HOUSE_TY, n: num(m.SUPLY_HSHLDCO), sp: num(m.SPSPLY_HSHLDCO), top: num(m.LTTOT_TOP_AMOUNT), area: num(m.SUPLY_AR),
          spd: (function () { var g = function (a, b) { var v = num(m[a]); return v != null ? v : num(m[b]); }; return { 다자녀: g("MNYCH_HSHLDCO", "MNYCH_SPSPLY_HSHLDCO"), 신혼부부: g("NWWDS_HSHLDCO", "NWWDS_SPSPLY_HSHLDCO"), 생애최초: g("LFE_FRST_HSHLDCO", "LFE_FRST_SPSPLY_HSHLDCO"), 노부모: g("OLD_PARNTS_SUPORT_HSHLDCO", "OLD_PARNTS_SUPORT_SPSPLY_HSHLDCO"), 기관추천: g("INSTT_RECOMEND_HSHLDCO", "INSTT_RECOMEND_SPSPLY_HSHLDCO"), 청년: g("YGMN_HSHLDCO", "YGMN_SPSPLY_HSHLDCO"), 신생아: g("NWBB_HSHLDCO", "NWBB_SPSPLY_HSHLDCO"), 이전기관: g("TRANSR_INSTT_ENFSN_HSHLDCO", "TRANSR_INSTT_ENFSN_SPSPLY_HSHLDCO"), 기타: g("ETC_HSHLDCO", "ETC_SPSPLY_HSHLDCO") }; })() }; }).filter(function (t) { return t.ty; }).sort(function (a, b) { return (a.area || 0) - (b.area || 0); }).slice(0, 12);
        var tops = it.types.filter(function (t) { return t.top; });
        if (tops.length) { it.pMin = Math.min.apply(null, tops.map(function (t) { return t.top; })); it.pMax = Math.max.apply(null, tops.map(function (t) { return t.top; })); var t84 = tops.filter(function (t) { return t.area && t.area >= 80 && t.area <= 86; })[0]; if (t84) it.p84 = t84.top; }
      });
    } catch (e) { log("주택형별 분양가 실패: " + e.message); }
    /* 3-2 v11.1 무순위·잔여세대 주택형별 분양가·공급 수 — getRemndrLttotPblancMdl (같은 서비스, 무순위용 표). 없으면 조용히 넘어간다 */
    try {
      var rmdl = await odc("ApplyhomeInfoDetailSvc/v1/getRemndrLttotPblancMdl");
      DBG.remMdlSample = rmdl.slice(0, 1);
      var rByNo = {}; rmdl.forEach(function (m) { var k = String(m.HOUSE_MANAGE_NO); (rByNo[k] = rByNo[k] || []).push(m); });
      var nr = 0;
      out.items.forEach(function (it) {
        if (it.kind !== "rem") return;
        var L = rByNo[String(it.no)] || []; if (!L.length) return;
        it.types = L.map(function (m) { return { ty: m.HOUSE_TY, n: num(m.SUPLY_HSHLDCO), sp: num(m.SPSPLY_HSHLDCO), top: num(m.LTTOT_TOP_AMOUNT), area: num(m.SUPLY_AR) }; });
        var tops = it.types.filter(function (t) { return t.top; });
        if (tops.length) { it.pMin = Math.min.apply(null, tops.map(function (t) { return t.top; })); it.pMax = Math.max.apply(null, tops.map(function (t) { return t.top; })); var t84 = tops.filter(function (t) { return t.area && t.area >= 80 && t.area <= 86; })[0]; if (t84) it.p84 = t84.top; }
        var sumN = it.types.reduce(function (a, t) { return a + (t.n || 0); }, 0); if (!it.n && sumN) it.n = sumN; nr++;
      });
      log("무순위 주택형 " + nr + "단지");
    } catch (e) { log("무순위 주택형별 분양가 실패(표가 없을 수 있음): " + e.message); }
    /* 4 경쟁률 (최근 공고 기준) */
    try {
      var cr = await odcRecent("ApplyhomeInfoCmpetRtSvc/v1/getAPTLttotPblancCmpet");
      DBG.cmpetSample = cr.slice(0, 1);
      /* 행 = 주택형 × 순위(1·2) × 거주구분(해당·기타·경기). 공급 세대수(SUPLY_HSHLDCO)는 주택형마다 같은 값이 행마다 반복되므로 한 번만 센다.
         1순위 경쟁률 = 주택형 1순위 신청 합(해당+기타) ÷ 주택형 일반공급. CMPET_RATE 의 "(△n)" 은 n세대 미달. */
      var H = {};
      cr.forEach(function (r) {
        var k = String(r.HOUSE_MANAGE_NO || ""); if (!k) return;
        var h = H[k] || (H[k] = { no: k, ty: {} });
        var tk = String(r.MODEL_NO || r.HOUSE_TY), t = h.ty[tk] || (h.ty[tk] = { ty: r.HOUSE_TY, sup: 0, r1: 0, r2: 0, r1here: 0, r1rate: null, short: false });
        var sup = num(r.SUPLY_HSHLDCO) || 0, req = num(r.REQ_CNT) || 0, rank = Number(r.SUBSCRPT_RANK_CODE), here = /해당/.test(String(r.RESIDE_SENM || "")) || String(r.RESIDE_SECD) === "01";
        if (sup > t.sup) t.sup = sup;
        if (rank === 2) t.r2 += req; else { t.r1 += req; if (here) t.r1here += req; }
        if (/△/.test(String(r.CMPET_RATE || ""))) t.short = true;
      });
      var R = Object.keys(H).map(function (k) {
        var h = H[k], T = Object.keys(h.ty).map(function (x) { return h.ty[x]; }).filter(function (t) { return t.sup > 0; });
        if (!T.length) return null;
        var sup = 0, r1 = 0, r1h = 0, r2 = 0, max = null, maxTy = "", shortN = 0;
        T.forEach(function (t) { sup += t.sup; r1 += t.r1; r1h += t.r1here; r2 += t.r2; var rt = t.r1 / t.sup; if (max == null || rt > max) { max = rt; maxTy = t.ty; } if (t.r1 + t.r2 < t.sup) shortN++; });
        var nm = NAME[k] || {};
        return { no: k, nm: nm.nm || null, area: nm.area || "", notice: nm.notice || null, win: nm.win || null, b: nm.b || null,
          sup: sup, req: r1, reqHere: r1h, req2: r2, rate: Math.round(r1 / sup * 100) / 100, rateHere: Math.round(r1h / sup * 100) / 100, max: Math.round(max * 100) / 100, maxTy: maxTy,
          types: T.length, shortTypes: shortN, status: r1 >= sup && !T.some(function (t) { return t.r1 < t.sup; }) ? "1순위 마감" : (r1 + r2 >= sup && shortN === 0 ? "2순위 마감" : "미달 " + shortN + "개 주택형") };
      }).filter(Boolean);
      R.sort(function (a, b) { return (b.b || b.notice || 0) - (a.b || a.notice || 0) || b.rate - a.rate; });
      /* 4-1 당첨 가점 (v9.29) — 주택형 × 거주구분별 최저·평균·최고. 가점제 물량(주로 민영 85㎡ 이하)에만 있다 */
      try {
        var sc = await odcRecent("ApplyhomeInfoCmpetRtSvc/v1/getAptLttotPblancScore");
        DBG.scoreSample = sc.slice(0, 2);
        var S = {};
        sc.forEach(function (r) {
          var k = String(r.HOUSE_MANAGE_NO || ""), lo = num(r.LWET_SCORE), av = num(r.AVRG_SCORE), hi = num(r.TOP_SCORE); if (!k || !(lo > 0)) return;   /* 0점 행 = 그 거주구분에 가점 당첨자가 없음(추첨·미달 등) → 빼고 센다 */
          (S[k] = S[k] || []).push({ ty: r.HOUSE_TY, rs: String(r.RESIDE_SENM || "").replace(/지역$/, "") || "", lo: lo, avg: av, hi: hi });
        });
        R.forEach(function (x) { var L = S[x.no]; if (!L) return; x.sc = L.slice(0, 30); var here = L.filter(function (t) { return /해당/.test(t.rs); }); var B = here.length ? here : L; x.scLo = Math.min.apply(null, B.map(function (t) { return t.lo; })); x.scHi = Math.max.apply(null, B.map(function (t) { return t.hi != null ? t.hi : t.lo; })); x.scRs = here.length ? "해당지역" : (B[0].rs || ""); });
        log("당첨 가점 행 " + sc.length + " → 단지 " + Object.keys(S).length + " (경쟁률 단지와 겹침 " + R.filter(function (x) { return x.sc; }).length + ")");
      } catch (e) { log("당첨 가점 실패: " + e.message); }
      /* 4-2 보관 — API 에서 빠진 지난 단지도 '최근 경쟁률·가점'에 남게 data/subs_hist.json 에 쌓는다(최근 200) */
      try {
        var HP = path.join(ROOT, "data", "subs_hist.json"), HS = readJson(HP, { v: 1, items: {} });
        R.forEach(function (x) { if (x.nm) HS.items[x.no] = Object.assign({}, HS.items[x.no] || {}, x, { at: today }); });
        var keys = Object.keys(HS.items).sort(function (a, b) { var A = HS.items[a], B = HS.items[b]; return (B.win || B.b || B.notice || 0) - (A.win || A.b || A.notice || 0); });
        keys.slice(200).forEach(function (k) { delete HS.items[k]; });
        fs.mkdirSync(path.join(ROOT, "data"), { recursive: true }); fs.writeFileSync(HP, JSON.stringify(HS));
        var have = {}; R.forEach(function (x) { have[x.no] = 1; });
        keys.slice(0, 200).forEach(function (k) { if (!have[k] && HS.items[k] && HS.items[k].nm) R.push(HS.items[k]); });
        R.sort(function (a, b) { return (b.win || b.b || b.notice || 0) - (a.win || a.b || a.notice || 0) || b.rate - a.rate; });
      } catch (e) { log("청약 보관 실패: " + e.message); }
      out.results = R.slice(0, 80);
      log("경쟁률 행 " + cr.length + " → 단지 " + R.length + " (이름 붙은 곳 " + R.filter(function (x) { return x.nm; }).length + ")");
      var RB = {}; R.forEach(function (x) { RB[x.no] = x; });
      out.items.forEach(function (it) { var o = RB[String(it.no)]; if (o) { it.rate = o.rate; it.req = o.req; it.maxRate = o.max; it.maxTy = o.maxTy; it.rstat = o.status; it.rateHere = o.rateHere; } });
    } catch (e) { log("경쟁률 실패: " + e.message); }
    /* 5 분양가 vs 주변 실거래 (v9.29) — 추가 호출 없음. 공급 주소의 시군구 → brief_data(최근 30일 84㎡대 ㎡당 중위) · market_core(3개월 이동 중위 평당가) */
    try { subsCompare(out.items); } catch (e) { log("분양가 비교 실패: " + e.message); }
    out.items.sort(function (a, b) { return (a.b || a.notice || 0) - (b.b || b.notice || 0); });
    /* 요약(카드용) */
    var openN = out.items.filter(function (i) { return i.b && i.e && i.b <= today && today <= i.e; }).length, soonN = out.items.filter(function (i) { return i.b && i.b > today; }).length;
    out.open = out.items.filter(function (i) { return i.kind === "apt" && i.b && i.e && i.b <= today && today <= i.e; }).slice(0, 10);
    out.soon = out.items.filter(function (i) { return i.kind === "apt" && i.b && i.b > today; }).slice(0, 10);
    log("청약 공고 " + out.items.length + "건(접수 중 " + openN + " · 예정 " + soonN + ") · 경쟁률 " + out.results.length + " · 분양가 있는 단지 " + out.items.filter(function (i) { return i.pMax; }).length);
  } catch (e) { log("청약 실패: " + e.message); }
  return out;
}

var SIDO = { "서울특별시": "서울", "부산광역시": "부산", "대구광역시": "대구", "인천광역시": "인천", "광주광역시": "광주", "대전광역시": "대전", "울산광역시": "울산", "세종특별자치시": "세종", "경기도": "경기", "강원도": "강원", "강원특별자치도": "강원", "충청북도": "충북", "충청남도": "충남", "전라북도": "전북", "전북특별자치도": "전북", "전라남도": "전남", "경상북도": "경북", "경상남도": "경남", "제주특별자치도": "제주" };
/* 주소 → 시군구 코드. 이름이 정확히 맞을 때만(애매하면 null — 틀린 비교를 하지 않는다) */
function subsCode(addr, byName) {
  var t = String(addr || "").trim().split(/\s+/), sd = SIDO[t[0]] || (Object.keys(SIDO).map(function (k) { return SIDO[k]; }).indexOf(t[0]) >= 0 ? t[0] : null); if (!sd) return null;
  if (sd === "세종") return byName["세종 세종특별자치시"] || null;
  var a = t[1] || "", b = t[2] || "";
  if (/[시군]$/.test(a) && /구$/.test(b) && byName[sd + " " + a + " " + b]) return byName[sd + " " + a + " " + b];
  return byName[sd + " " + a] || null;
}
function subsCompare(items) {
  var MC = readJson(path.join(ROOT, "market_core.json"), null), BD = readJson(path.join(ROOT, "brief_data.json"), null);
  if (!MC || !MC.regions) { log("분양가 비교: market_core.json 없음"); return; }
  var byName = {}; Object.keys(MC.regions).forEach(function (k) { byName[MC.regions[k].nm] = k; });
  var ym = function (i) { var m = Number(MC.m0), y = Math.floor(m / 100), mo = m % 100 - 1 + i; return (y + Math.floor(mo / 12)) * 100 + (mo % 12) + 1; };
  var n = 0, miss = [];
  items.forEach(function (it) {
    if ((it.kind !== "apt" && it.kind !== "rem") || !it.types || !it.types.length) return;   /* v11.1 무순위도 주택형이 있으면 주변 실거래와 비교 */
    if (/임대/.test(String(it.rent || "") + String(it.type || "") + String(it.nm || ""))) return;   /* 임대·분양전환은 분양가가 아니라서 비교하지 않는다 */
    var T = it.types.filter(function (t) { return t.top && parseFloat(t.ty) > 0; }); if (!T.length) return;
    var t84 = T.slice().sort(function (a, b) { return Math.abs(parseFloat(a.ty) - 84) - Math.abs(parseFloat(b.ty) - 84); })[0], ex = parseFloat(t84.ty);
    var code = subsCode(it.addr, byName); if (!code) { miss.push(it.nm); return; }
    var R = MC.regions[code], c = { code: code, gu: R.nm, ty: t84.ty, ex: Math.round(ex * 100) / 100, sale: t84.top, saleM2: Math.round(t84.top / ex * 10) / 10 };
    /* ① 최근 30일 같은 면적대(59·84) ㎡당 중위(brief_data · 10건 이상일 때만). 다른 면적대면 ②만 쓴다 */
    var band = ex >= 80 && ex <= 88 ? "84" : ex >= 55 && ex <= 63 ? "59" : null; c.band = band;
    var B = band && BD && BD.regions && BD.regions[code] && BD.regions[code].bands && BD.regions[code].bands[band];
    if (B && B.n >= 10 && B.pm) { c.m30 = Math.round(B.pm * 10) / 10; c.m30n = B.n; c.m30w = BD.window; }
    /* ② 3개월 이동 중위 평당가(market_core) — 마지막으로 값이 있는 달 */
    var p3 = R.s && R.s.p3 || [], nn = R.s && R.s.n || [];
    for (var i = p3.length - 1; i >= 0; i--) if (p3[i]) { var cnt = (nn[i] || 0) + (nn[i - 1] || 0) + (nn[i - 2] || 0); if (cnt >= 10) { c.p3 = p3[i]; c.p3ym = ym(i); c.p3n = cnt; } break; }
    if (c.m30 == null && c.p3 == null) { miss.push(it.nm + "(거래 적음)"); return; }
    var base = c.m30 != null ? c.m30 : c.p3 / 3.3058;   /* ㎡당(전용) */
    c.diff = Math.round((c.saleM2 / base - 1) * 1000) / 10; c.basis = c.m30 != null ? "m30" : "p3";
    /* ③ 같은 시군구 84㎡ 대장(최근 거래가) — 신축 비교용 참고 */
    var L = band && BD && BD.regions && BD.regions[code] && BD.regions[code].leaders && BD.regions[code].leaders[band];
    if (L && L[0] && L[0].p) c.lead = { apt: L[0].apt, dong: L[0].dong, by: L[0].by, ar: L[0].ar, price: L[0].p[0], d: L[0].p[1] };
    it.cmp = c; n++;
  });
  log("분양가 비교 " + n + "단지" + (miss.length ? " · 못 맞춘 곳 " + miss.length + " (" + miss.slice(0, 5).join(", ") + ")" : ""));
}
/* ── ④ 금리 비교 (v9.30) — 금감원 금융상품한눈에 오픈API (FSS_KEY). 주 1회(월요일 새벽, 또는 지난 수집이 6일 넘었을 때)만 부른다.
   주담대(아파트 담보, 은행·보험) · 전세대출(은행) · 정기예금·적금 12개월(은행·저축은행). 금융사별 최저·최고, 지난주 대비 변화. 공시 금리라 회사가 바꿔 올려야 바뀐다. */
var RATES_P = path.join(ROOT, "data", "rates_hist.json");
function rnum(v) { var n = num(v); return n != null && n > 0 && n < 30 ? n : null; }
async function fssAll(svc, grp) {
  var base = [], opt = [], page = 1, max = 1;
  do {
    var j = await getJson(FSS_BASE + svc + ".json?auth=" + encodeURIComponent(FSS) + "&topFinGrpNo=" + grp + "&pageNo=" + page);
    var r = j && j.result; if (!r || (r.err_cd && r.err_cd !== "000")) { log("금리 " + svc + "/" + grp + ": " + JSON.stringify(r || j).slice(0, 160)); DBG["fss_" + svc + grp] = r || j; break; }
    base = base.concat(r.baseList || []); opt = opt.concat(r.optionList || []); max = Number(r.max_page_no) || 1; page++;
  } while (page <= max && page <= 15);
  DBG["fssPages_" + svc + grp] = { pages: page - 1, max: max, base: base.length, opt: opt.length };
  return { base: base, opt: opt };
}
function fssByCo(D, pick) {   /* pick(option, base) → {lo, hi} 또는 null. 금융사별로 모은다 */
  var B = {}; D.base.forEach(function (b) { B[b.fin_co_no + "|" + b.fin_prdt_cd] = b; });
  var C = {};
  D.opt.forEach(function (o) {
    var b = B[o.fin_co_no + "|" + o.fin_prdt_cd]; if (!b) return; var v = pick(o, b); if (!v) return;
    var k = String(o.fin_co_no), c = C[k] || (C[k] = { co: b.kor_co_nm, no: k, lo: null, hi: null, n: 0, prd: {}, dcls: b.dcls_month });
    if (v.lo != null && (c.lo == null || v.lo < c.lo)) { c.lo = v.lo; c.loPrd = b.fin_prdt_nm; c.loT = v.t || ""; }
    if (v.hi != null && (c.hi == null || v.hi > c.hi)) { c.hi = v.hi; c.hiPrd = b.fin_prdt_nm; c.hiT = v.t || ""; }
    c.prd[b.fin_prdt_cd] = 1; if (b.dcls_month > (c.dcls || "")) c.dcls = b.dcls_month;
  });
  return Object.keys(C).map(function (k) { var c = C[k]; c.n = Object.keys(c.prd).length; delete c.prd; return c; }).filter(function (c) { return c.lo != null || c.hi != null; });
}
async function rates() {
  if (!FSS) { log("FSS_KEY 없음 → 금리 비교 건너뜀"); return null; }
  var H = readJson(RATES_P, { v: 1, snaps: [] }), today = kst(), last = H.snaps.length ? H.snaps[H.snaps.length - 1] : null;
  var dDiff = function (a, b) { var f = function (n) { return Date.UTC(Math.floor(n / 10000), Math.floor(n / 100) % 100 - 1, n % 100); }; return Math.round((f(a) - f(b)) / 86400000); };
  var wd = new Date(Date.now() + 9 * 3600000).getUTCDay();
  var stale = last && !(last.v >= 2);   /* v9.30.1 이전 수집분(5쪽 한도로 잘렸을 수 있음)은 한 번 다시 받는다 */
  if (last && !stale && last.at !== today && !(wd === 1 || dDiff(today, last.at) >= 7) && !process.env.RATES_FORCE) { log("금리 비교: 이번 주 수집분 유지(" + last.at + ")"); return rSummary(H); }
  if (last && !stale && last.at === today && !process.env.RATES_FORCE) return rSummary(H);
  var snap = { at: today, v: 2, src: "금융감독원 금융상품한눈에" };
  try {
    var mg = [await fssAll("mortgageLoanProductsSearch", "020000"), await fssAll("mortgageLoanProductsSearch", "050000")];
    DBG.fssMortgageSample = { base: mg[0].base.slice(0, 1), opt: mg[0].opt.slice(0, 2) };
    var apt = function (o) { return /아파트/.test(o.mrtg_type_nm || "") && !/외/.test(o.mrtg_type_nm || "") ? { lo: rnum(o.lend_rate_min), hi: rnum(o.lend_rate_max), t: (o.lend_rate_type_nm || "") + (o.rpay_type_nm ? "·" + o.rpay_type_nm : "") } : null; };
    snap.mortgage = fssByCo(mg[0], apt).map(function (c) { c.grp = "은행"; return c; }).concat(fssByCo(mg[1], apt).map(function (c) { c.grp = "보험"; return c; }));
    var rh = await fssAll("rentHouseLoanProductsSearch", "020000");
    DBG.fssRentSample = { base: rh.base.slice(0, 1), opt: rh.opt.slice(0, 2) };
    snap.jeonse = fssByCo(rh, function (o) { return { lo: rnum(o.lend_rate_min), hi: rnum(o.lend_rate_max), t: (o.lend_rate_type_nm || "") + (o.rpay_type_nm ? "·" + o.rpay_type_nm : "") }; }).map(function (c) { c.grp = "은행"; return c; });
    var dep = function (o) { return Number(o.save_trm) === 12 ? { lo: rnum(o.intr_rate), hi: rnum(o.intr_rate2) || rnum(o.intr_rate), t: o.intr_rate_type_nm || "" } : null; };
    var dp = [await fssAll("depositProductsSearch", "020000"), await fssAll("depositProductsSearch", "030300")];
    DBG.fssDepositSample = { base: dp[0].base.slice(0, 1), opt: dp[0].opt.slice(0, 2) };
    snap.deposit = fssByCo(dp[0], dep).map(function (c) { c.grp = "은행"; return c; }).concat(fssByCo(dp[1], dep).map(function (c) { c.grp = "저축은행"; return c; }));
    var sv = [await fssAll("savingProductsSearch", "020000"), await fssAll("savingProductsSearch", "030300")];
    snap.saving = fssByCo(sv[0], dep).map(function (c) { c.grp = "은행"; return c; }).concat(fssByCo(sv[1], dep).map(function (c) { c.grp = "저축은행"; return c; }));
  } catch (e) { log("금리 수집 실패: " + e.message); }
  var ok = ["mortgage", "jeonse", "deposit", "saving"].filter(function (k) { return snap[k] && snap[k].length; });
  log("금리 비교: " + ok.map(function (k) { return k + " " + snap[k].length + "곳"; }).join(" · "));
  if (!ok.length) return last ? rSummary(H) : null;   /* 실패하면 지난 수집분을 그대로 쓴다 */
  H.snaps = H.snaps.filter(function (x) { return x.at !== today; }); H.snaps.push(snap); H.snaps = H.snaps.slice(-13);
  fs.mkdirSync(path.join(ROOT, "data"), { recursive: true }); fs.writeFileSync(RATES_P, JSON.stringify(H));
  return rSummary(H);
}
/* 최신 수집 + 6일 이상 앞선 수집과 금융사별 비교 → 앱·카드용 요약 */
function rSummary(H) {
  var S = H.snaps, cur = S[S.length - 1]; if (!cur) return null;
  var prev = null; for (var i = S.length - 2; i >= 0; i--) { if ((S[i].v || 1) !== (cur.v || 1)) continue;   /* 수집 방식이 다른 회차끼리는 비교하지 않는다(잘못된 변화 방지) */ var a = cur.at, b = S[i].at, d = (Date.UTC(Math.floor(a / 10000), Math.floor(a / 100) % 100 - 1, a % 100) - Date.UTC(Math.floor(b / 10000), Math.floor(b / 100) % 100 - 1, b % 100)) / 86400000; if (d >= 6) { prev = S[i]; break; } }
  var out = { asOf: cur.at, prevAt: prev ? prev.at : null, src: cur.src };
  ["mortgage", "jeonse", "deposit", "saving"].forEach(function (k) {
    var L = (cur[k] || []).map(function (c) { var o = Object.assign({}, c); return o; }), P = {}; ((prev && prev[k]) || []).forEach(function (c) { P[c.no] = c; });
    L.forEach(function (c) { var p = P[c.no]; if (!p) return; if (c.lo != null && p.lo != null) c.dLo = Math.round((c.lo - p.lo) * 100) / 100; if (c.hi != null && p.hi != null) c.dHi = Math.round((c.hi - p.hi) * 100) / 100; });
    out[k] = L;
  });
  return out;
}
if (require.main !== module) module.exports = { subsCompare: subsCompare, subsCode: subsCode, rSummary: rSummary, fssByCo: fssByCo, warnings: warnings, sumSeries: sumSeries, sidoNm: sidoNm, kMonthsAgo: kMonthsAgo, kRowIs: kRowIs, kSer: kSer, kNarrow: kNarrow, deCum: deCum, kHasRegion: kHasRegion };

if (require.main === module) (async function () {
  /* v9.37 ONLY=subs — 오후 추가 실행: 청약만 새로 받고 나머지(미분양·지수·금리)는 새벽 수집분을 그대로 둔다(호출 최소) */
  var ONLY = String(process.env.ONLY || "").trim(); if (ONLY === "subs" && new Date(Date.now() + 9 * 3600000).getUTCDay() === 4) { ONLY = "subs,weekly"; log("목요일 오후 실행 — 부동산원 주간 발표(14시) 뒤라 주간 지수도 같이 받는다"); }   /* v12.0 워크플로를 바꾸지 않고 발표 당일 반영 */
  var prevOut = ONLY ? readJson(OUT_P, null) : null;
  /* v14.7 전체 실행에서도 지난 수집분을 읽어 둔다 — 한 단계가 실패하면(KOSIS 가 느린 날 등) 그 단계의 지난 값을 지운 채 내보내지 않는다.
     2026.11.26 09:52 실행에서 부동산원 월간 매매·전세지수(index)가 시간 초과 한 번으로 통째로 빠졌다. 실패 사유는 fail · errors 에 그대로 남고,
     유지한 단계는 kept 에 마지막 성공 시각을 적는다(데이터 운영 화면이 '지난 수집분 유지'로 보여 준다). 실패가 30일 넘게 이어지면 내린다 */
  var prevAll = prevOut || readJson(OUT_P, null);
  var out = ONLY && prevOut ? Object.assign({}, prevOut, { builtAt: new Date().toISOString(), errors: [] }) : { v: 1, builtAt: new Date().toISOString(), asOf: kst(), errors: [] };
  function keepPrev(nm) {
    if (!prevAll || prevAll[nm] == null || (out[nm] != null && out[nm] !== prevAll[nm])) return;   /* 오후(ONLY) 실행은 이미 지난 값을 들고 있다 — 그때도 '유지' 표시 */
    var lastOk = (prevAll.at && prevAll.at[nm]) || (prevAll.kept && prevAll.kept[nm]) || prevAll.builtAt || null, age = lastOk ? (Date.now() - Date.parse(lastOk)) / 86400000 : null;
    if (age != null && age > 30) { log(nm + ": 지난 수집분이 " + Math.round(age) + "일 전 것이라 유지하지 않음"); return; }
    out[nm] = prevAll[nm]; out.kept = out.kept || {}; out.kept[nm] = lastOk || ""; if (lastOk) out.at[nm] = lastOk;
    log(nm + ": 이번 수집 실패 — 지난 수집분 유지(마지막 성공 " + (lastOk || "?") + ")");
  }
  async function step(nm, fn) { if (ONLY && ONLY.split(",").indexOf(nm) < 0) { log(nm + " 건너뜀(ONLY=" + ONLY + ")"); return; } out.at = out.at || {}; out.fail = out.fail || {};   /* v12.0 단계별 마지막 성공 시각·마지막 실패(데이터 운영 화면의 '카테고리별 최신화'가 읽는다) */
    try { var r = await fn(); if (r) { out[nm] = r; out.at[nm] = new Date().toISOString(); delete out.fail[nm]; if (out.kept) delete out.kept[nm]; } else { out.fail[nm] = { t: new Date().toISOString(), msg: "자료 없음(키 없음 또는 응답 비어 있음)" }; keepPrev(nm); } log(nm + (r ? " OK" : " 없음")); } catch (e) { out.errors.push(nm + ": " + e.message); out.fail[nm] = { t: new Date().toISOString(), msg: String(e.message).slice(0, 160) }; log(nm + " 실패: " + e.message); keepPrev(nm); } }
  await step("unsold", unsold);
  await step("index", priceIndex);
  await step("supply", supply);
  await step("weekly", weeklyBest);
  await step("subs", subs);
  await step("rates", rates);
  if (ONLY) { out.calls = (prevOut && prevOut.calls || 0) + CALLS; out.subsAt = new Date().toISOString(); } else out.calls = CALLS;
  try { out.warn = warnings(out); out.warn.filter(function (w) { return w.msg; }).forEach(function (w) { log("경고: " + w.msg); }); } catch (e) { log("경고 계산 실패: " + e.message); }
  fs.writeFileSync(OUT_P, JSON.stringify(out));
  fs.mkdirSync(path.join(ROOT, "data"), { recursive: true });
  fs.writeFileSync(CODES_P, JSON.stringify(CODES, null, 1));
  DBG.errors = out.errors; fs.writeFileSync(DEBUG_P, JSON.stringify(DBG, null, 1));
  log("완료 — 호출 " + CALLS + "회 · 오류 " + out.errors.length + "건");
})().catch(function (e) { console.error(e); process.exit(1); });
