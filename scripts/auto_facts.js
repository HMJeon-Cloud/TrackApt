/* scripts/auto_facts.js — 손으로 고치던 자료를 매일 대신 살핀다 (v16.0)
   auto_run.js 가 앱을 띄우기 전에 부른다. 결과는 data/daily/auto_facts.json 한 곳에만 쓰고, data/manual/*.json 은 건드리지 않는다.
   앱(index.html 의 afMerge)은 손으로 적은 파일 위에 이 파일을 얹어 보여 준다. 손으로 적은 것과 겹치면 손으로 적은 쪽을 쓴다.

   들어가는 조건 (모두 통과해야 한다)
     1) 숫자·날짜가 검색·원문 인용에 그대로 있다(api/ai.js cFresh)   2) 주소가 실제로 열어 본 것이다
     3) 다른 대화에서 원문을 다시 열어 '맞음'(cFreshCheck)            4) 공식 기관 주소이거나 서로 다른 매체 두 곳 (속사정 메모는 한 곳도 됨 — 출처와 날짜를 같이 보여 준다)
     5) 날짜·상태가 말이 된다(아래 sane)
   돌아가는 차례: 정책은 매일, 나머지는 오래된 것부터 하루 최대 PER 개. 처음에는 모두 한 번에. */
var fs = require("fs"), path = require("path");
var EVERY = { policy: 1, context: 2, calendar: 7, loans: 5, transit: 6 }, NM = { policy: "정책", loans: "정책대출", calendar: "일정", transit: "교통", context: "속사정" }, PER = Number(process.env.FRESH_PER || 3);
function J(p, d) { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch (e) { return d; } }
function norm(x) { return String(x || "").toLowerCase().replace(/[\s·ㆍ,.()\[\]「」『』'"‘’“”\-~]/g, ""); }
function dn(s) { var t = Date.parse(String(s || "") + "T00:00:00Z"); return isFinite(t) ? Math.round(t / 864e5) : null; }
function bi(s) { s = norm(s); var o = {}; for (var i = 0; i < s.length - 1; i++) o[s.slice(i, i + 2)] = 1; return o; }
function like(a, b) { var A = bi(a), B = bi(b), ka = Object.keys(A), kb = Object.keys(B), n = ka.filter(function (k) { return B[k]; }).length; return ka.length && kb.length ? 2 * n / (ka.length + kb.length) : 0; }
function known(part, R) {
  var M = function (f) { return J(path.join(R, "data", "manual", f), {}); };
  if (part === "policy") return (M("policy.json").items || []).slice(0, 14).map(function (x) { return "- " + x.date + " 발표 · " + (x.effective || "?") + " 시행 · [" + x.tag + "] " + x.title + " — " + (x.points || []).slice(0, 2).join(" / "); }).join("\n");
  if (part === "loans") return (M("loans.json").programs || []).map(function (p) { return "- " + p.name + ": 금리 연 " + p.rate + "% · 소득 " + p.income + "만 · 집값 " + p.price + "만 · 한도 " + p.limit + "만 · " + (p.note || "") + (p.src ? " · 안내 " + p.src : ""); }).join("\n") + "\n(확인한 날 " + (M("loans.json").asOf || "?") + ")";
  if (part === "calendar") { var C = M("calendar.json"); return (C.events || []).map(function (e) { return "- " + e.date + " [" + e.kind + "] " + e.title; }).concat((C.recurring || []).map(function (e) { return "- 반복(" + e.rule + ") [" + e.kind + "] " + e.title; })).join("\n"); }
  if (part === "transit") return (M("transit.json").lines || []).map(function (l) { return "- " + l.name + " | " + l.status + " | " + (l.open || "미정") + " | " + (l.note || ""); }).join("\n");
  return (M("context.json").items || []).map(function (x) { return "- [" + x.kind + "] " + x.title + " (" + (x.src || "") + ")"; }).join("\n");
}
function hints(part, R) {
  var K = { policy: "policy", transit: "transit", loans: "loan" }[part], D = J(path.join(R, "macro_data.json"), {}), I = (J(path.join(R, "data", "manual", "_inbox.json"), {}).items || []).filter(function (x) { return x.kind === K; });
  var N = ((D[part] || {}).news || []).slice(0, 8); return I.map(function (x) { return "- " + x.title + " (" + x.src + " " + x.date + ")"; }).concat(N.map(function (n) { return "- " + n.t + " (" + (n.s || "") + " " + (n.d || "") + ")"; })).filter(function (x, i, a) { return a.indexOf(x) === i; }).join("\n");
}
function claim(part, x) {
  if (part === "policy") return "[정책] " + x.title + " — 발표 " + (x.date || "?") + (x.effective ? " · 시행 " + x.effective : "") + ". 내용: " + x.points.join(" / ") + ". 이미 확정된 정책이다(검토·계류가 아님).";
  if (part === "loans") return "[정책대출] " + x.name + " 신규 신청 금리는 지금 연 " + x.rate + "% 범위다" + (x.since ? "(" + x.since + " 적용)" : "") + (x.change ? ". " + x.change : "");
  if (part === "calendar") return "[일정] " + x.date + " " + x.title + (x.note ? " (" + x.note + ")" : "") + " — 날짜가 공식적으로 정해졌다.";
  if (part === "transit") return "[교통] " + x.name + ": 상태 " + x.status + (x.open ? ", 개통(목표) " + x.open.replace("-00", "년") : "") + ". " + x.note;
  return "[시장] " + x.title + ". " + x.body + " (" + x.src + " " + x.date + ")";
}
function sane(part, x, day, R) {
  var t = dn(day), d = dn(x.date), two = !!(x.url && x.url2), sure = x.official || two;
  if (part === "policy") { if (!sure) return "출처 한 곳"; if (d == null || d > t || t - d > 45) return "발표일"; if (x.effective && Math.abs(dn(x.effective) - d) > 900) return "시행일"; if (["규제", "공급", "세제", "대출", "금융"].indexOf(x.tag) < 0) return "분류"; if (!x.points.length) return "내용 없음"; if ((J(path.join(R, "data", "manual", "policy.json"), {}).items || []).some(function (p) { return Math.abs((dn(p.date) || 0) - d) <= 12 && like(p.title, x.title) > .42 || like(p.title, x.title) > .72; })) return "이미 있음"; return ""; }
  if (part === "loans") { var P = (J(path.join(R, "data", "manual", "loans.json"), {}).programs || []).filter(function (p) { return p.name === x.name; })[0], m = /^(\d{1,2}(?:\.\d{1,2})?)\s*[~\-–]\s*(\d{1,2}(?:\.\d{1,2})?)$/.exec(x.rate.replace(/%|연/g, "").trim()); if (!P) return "모르는 상품"; if (!sure) return "출처 한 곳"; if (!m || +m[1] >= +m[2] || +m[1] < .5 || +m[2] > 9) return "금리 범위"; var o = String(P.rate).split("~").map(Number); if (Math.abs(o[0] - m[1]) > 1 || Math.abs(o[1] - m[2]) > 1.2) return "앱 값과 너무 다름"; x.rate = Number(m[1]).toFixed(2) + "~" + Number(m[2]).toFixed(2); x.sameRate = o[0] === Number(m[1]) && o[1] === Number(m[2]); return ""; }
  if (part === "calendar") { if (!sure) return "출처 한 곳"; if (d == null || d < t || d - t > 150) return "날짜"; if (["금리", "통계", "정책", "세금"].indexOf(x.kind) < 0) return "분류"; var C = J(path.join(R, "data", "manual", "calendar.json"), {}); if ((C.events || []).some(function (e) { return e.date === x.date && (e.kind === x.kind || like(e.title, x.title) > .4); })) return "이미 있음"; if ((C.recurring || []).some(function (e) { return like(e.title, x.title) > .5; })) return "이미 있음"; return ""; }
  if (part === "transit") { var L = (J(path.join(R, "data", "manual", "transit.json"), {}).lines || []).filter(function (l) { return l.name === x.name; })[0]; if (!L) return "모르는 노선"; if (!sure) return "출처 한 곳"; if (["계획", "착공예정", "공사중", "개통"].indexOf(x.status) < 0) return "상태"; if (d == null || d > t || t - d > 90) return "발표일"; if (x.status === "개통" && L.status !== "개통" && (!x.open || dn(x.open.replace("-00", "-01") + "-01") > t)) return "개통일"; if (L.status === "개통" && x.status !== "개통") return "거꾸로 감"; if (x.open && x.status !== "개통" && Number(x.open.slice(0, 4)) < Number(day.slice(0, 4))) return "지난 목표"; return ""; }
  if (["fact", "rule", "bull", "bear"].indexOf(x.kind) < 0) return "분류"; if (d == null || d > t || t - d > 21) return "보도일"; if (x.title.length < 12) return "짧음"; return "";
}
/* 원문을 이 컴퓨터가 직접 받아 숫자가 있는지 본다 — "ok" 있음 · "no" 받았는데 숫자가 거의 없음 · "" 받지 못함(판단 보류) */
async function page(url) {
  try { var r = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(15000), headers: { "User-Agent": "Mozilla/5.0 (compatible; TrackAptBot/1.0; +https://track-apt.vercel.app)", "Accept-Language": "ko" } }); if (!r.ok) return ""; var b = Buffer.from(await r.arrayBuffer()), h = b.toString("utf8"), cs = /charset=["']?\s*([\w-]+)/i.exec((r.headers.get("content-type") || "") + " " + h.slice(0, 2000)); if (cs && /euc-kr|ks_c|cp949/i.test(cs[1])) h = new TextDecoder("euc-kr").decode(b); return h.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/,/g, "").replace(/\s+/g, " "); } catch (e) { return ""; }
}
function numsOf(t) { var o = {}; (String(t).replace(/,/g, "").match(/\d+(?:\.\d+)?/g) || []).forEach(function (n) { if (n.replace(".", "").length >= 2 && !/^20\d\d$/.test(n)) o[n] = 1; }); return Object.keys(o); }
async function seen(x, text) {
  var N = numsOf(text), got = 0, best = 0, L = [x.url, x.url2].filter(Boolean); if (N.length < 2) return "";
  for (var i = 0; i < L.length; i++) { var h = await page(L[i]); if (h.length < 400) continue; got++; var n = N.filter(function (k) { return h.indexOf(k) >= 0; }).length / N.length; if (n > best) best = n; }
  return !got ? "" : best >= .5 ? "ok" : "no";
}
/* AI(b) → 결과. 실패해도 멈추지 않는다 */
async function run(o) {
  var R = o.root, OUT = path.join(R, "data", "daily", "auto_facts.json"), F = J(OUT, null) || { v: 1, parts: {}, policy: [], loans: {}, calendar: [], transit: {}, context: [], inbox: {}, log: [] }, day = o.day, log = o.log || function () {}, t0 = Date.now();
  var age = function (p) { var a = (F.parts[p] || {}).day; return a ? dn(day) - dn(a) : 999; }, due = Object.keys(EVERY).filter(function (p) { return age(p) >= EVERY[p]; }).sort(function (a, b) { return (a === "policy" ? -1 : 0) - (b === "policy" ? -1 : 0) || age(b) / EVERY[b] - age(a) / EVERY[a]; }), first = due.filter(function (p) { return age(p) === 999; });
  if (process.env.FRESH_ONLY) due = process.env.FRESH_ONLY.split(","); else if (first.length < 3) due = due.slice(0, PER);
  if (!due.length) return { st: "ok", msg: "오늘 살필 것 없음", sec: 0 };
  var got = {}, bad = [];
  await Promise.all(due.map(function (p) { return o.ai({ mode: "fresh", part: p, today: day, known: known(p, R), hints: hints(p, R) }).then(function (j) { got[p] = j; }, function (e) { bad.push(NM[p]); log("살피기 실패 " + NM[p] + ": " + e.message); }); }));
  var Q = [], drop = {}; Object.keys(got).forEach(function (p) { drop[p] = (got[p].dropped || []).length; got[p].items.forEach(function (x) { var w = sane(p, x, day, R); if (w) { if (w !== "이미 있음") drop[p]++; x._no = w; return; } x._id = "C" + (Q.length + 1); Q.push([p, x]); }); });
  var V = {}, chk = true;
  for (var i = 0; i < Q.length; i += 12) { var part = Q.slice(i, i + 12); try { Object.assign(V, (await o.ai({ mode: "freshcheck", today: day, items: part.map(function (q) { return { id: q[1]._id, text: claim(q[0], q[1]), url: q[1].url, url2: q[1].url2 }; }) })).r); } catch (e) { chk = false; log("원문 확인 실패: " + e.message); } }
  /* 두 번째 확인을 통과한 것만 원문을 직접 받아 숫자를 대조한다 */
  var W = {}; await Promise.all(Q.filter(function (q) { return (V[q[1]._id] || {}).ok; }).map(function (q) { var x = q[1]; return seen(x, [x.title, x.rate, x.note, x.body].concat(x.points || []).join(" ")).then(function (r) { W[x._id] = r; }, function () {}); }));
  var add = {}, put = function (p, x) { add[p] = (add[p] || 0) + 1; return x; };
  Q.forEach(function (q) {
    var p = q[0], x = q[1], v = V[x._id]; if (!v || !v.ok || W[x._id] === "no") { drop[p]++; return; } var C = { src: x.src, url: x.url, at: day, official: !!x.official }; if (W[x._id] === "ok") C.seen = 1; if (x.url2) C.url2 = x.url2;
    if (p === "policy") { if (F.policy.some(function (y) { return like(y.title, x.title) > .6 && Math.abs(dn(y.date) - dn(x.date)) <= 12; })) return; F.policy.push(put(p, Object.assign({ date: x.date, effective: x.effective, tag: x.tag, title: x.title, points: x.points, who: x.who, tags: [], tagNote: "자동으로 찾은 정책이라 과거 대책과 짝짓지 않음", auto: 1 }, C))); }
    else if (p === "loans") { F.loans[x.name] = put(p, Object.assign({ rate: x.rate, since: x.since, change: x.sameRate ? "" : x.change, same: !!x.sameRate }, C)); }
    else if (p === "calendar") { if (F.calendar.some(function (y) { return y.date === x.date && like(y.title, x.title) > .4; })) return; F.calendar.push(put(p, Object.assign({ date: x.date, kind: x.kind, title: x.title, note: x.note, auto: 1 }, C))); }
    else if (p === "transit") { F.transit[x.name] = put(p, Object.assign({ status: x.status, open: x.open, note: x.note, date: x.date }, C)); }
    else { if (F.context.some(function (y) { return like(y.title, x.title) > .7; })) return; F.context.push(put(p, Object.assign({ id: "a-" + norm(x.title).slice(0, 14) + "-" + x.date.slice(5).replace("-", ""), kind: x.kind, title: x.title, body: x.body, tags: x.tags.filter(function (t) { return /^(volume|price|buy|move|gap|subs|sell|rent|rate)$/.test(t); }), until: x.until, asOf: x.date, auto: 1 }, C, { src: x.src + " " + x.date.replace(/-/g, ".") }))); }
  });
  Object.keys(got).forEach(function (p) {
    if (chk || !Q.some(function (q) { return q[0] === p; })) F.parts[p] = { day: day, at: new Date().toISOString(), add: add[p] || 0, drop: drop[p] || 0, note: got[p].note || "", same: got[p].same || [] }; else bad.push(NM[p] + " 확인");
    if (p === "loans") (got[p].same || []).forEach(function (n) { var P = (J(path.join(R, "data", "manual", "loans.json"), {}).programs || []).filter(function (y) { return y.name === n; })[0]; if (P && F.loans[n]) F.loans[n].at = day; });
    (got[p].hints || []).forEach(function (h) { if (/반영|해당 없음/.test(h.v)) F.inbox[norm(h.t.replace(/\s*\([^()]*\)\s*$/, "").replace(/^-\s*/, ""))] = { v: h.v, why: h.why, at: day }; });
  });
  var t = dn(day); F.policy = F.policy.filter(function (x) { return t - dn(x.date) <= 200; }).sort(function (a, b) { return b.date.localeCompare(a.date); }).slice(0, 30); F.calendar = F.calendar.filter(function (x) { return t - dn(x.date) <= 14; }).sort(function (a, b) { return a.date.localeCompare(b.date); }).slice(0, 40);
  F.context = F.context.filter(function (x) { return x.until ? dn(x.until) >= t : t - dn(x.asOf) <= (x.kind === "fact" ? 21 : x.kind === "rule" ? 180 : 45); }).sort(function (a, b) { return b.asOf.localeCompare(a.asOf); }).slice(0, 24);
  Object.keys(F.inbox).forEach(function (k) { if (t - dn(F.inbox[k].at) > 40) delete F.inbox[k]; });
  var nAdd = Object.keys(add).reduce(function (a, k) { return a + add[k]; }, 0); F.day = day; F.at = new Date().toISOString();
  F.log = [{ day: day, parts: Object.keys(got), add: add, drop: drop }].concat((F.log || []).filter(function (l) { return l.day !== day; })).slice(0, 30);
  fs.writeFileSync(OUT, JSON.stringify(F));
  var msg = Object.keys(got).map(function (p) { return NM[p] + (add[p] ? " 새로 " + add[p] : " 바뀐 것 없음"); }).join(" · ") + (bad.length ? " · 실패 " + bad.join(", ") : "");
  return { st: !Object.keys(got).length ? "bad" : bad.length ? "warn" : "ok", msg: msg || "살피지 못함", sec: Math.round((Date.now() - t0) / 1000), add: nAdd, debug: { got: got, V: V, Q: Q, W: W } };
}
module.exports = { run: run, sane: sane, like: like, known: known, EVERY: EVERY };
