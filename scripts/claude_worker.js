/* scripts/claude_worker.js — '내 클로드' 일꾼 (v15.1)  ← .github/workflows/claude.yml
   앱에서 누른 AI 버튼은 서버 대기열(api/_jobs.js)에 쌓인다. 이 일꾼이 하나씩 꺼내 Claude Code(내 구독)로 하고 결과를 돌려준다.
   마지막 일이 끝난 뒤 4분 동안은 켜 둔다 → 이어서 누르는 버튼은 기다림 없이 바로 시작한다.
   기록에는 일 이름과 걸린 시간만 남긴다(공개 저장소의 실행 기록은 누구나 볼 수 있다).
   환경변수: SITE · CLAUDE_CODE_OAUTH_TOKEN(Secrets) · IDLE_MS · FIRST_MS */
var LLM = require("./claude_llm"), AI = require("../api/ai.js");
var SITE = (process.env.SITE || "https://track-apt.vercel.app").replace(/\/$/, ""), SLOTS = 3, IDLE = Number(process.env.IDLE_MS || 240000), FIRST = Number(process.env.FIRST_MS || 90000), LIFE = 3 * 3600000;
var NAME = { caption: "카드 글", verify: "카드 검사", weekly: "주간 정리", today: "오늘 할 일", research: "조사", valexplain: "가치 풀이", subsread: "공고 읽기", gather: "자료 모으기", mix: "섞기", daily: "하루 정리", market: "시장 정리", extract: "공고 뽑기", plan: "카드 구상", fill: "칸 채우기", insight: "인사이트", read: "이미지 읽기", draw: "그림" };
function log(t) { console.log("[" + new Date(Date.now() + 9 * 3600000).toISOString().slice(11, 19) + "] " + t); }
function nap(ms) { return new Promise(function (ok) { setTimeout(ok, ms); }); }
var TOK = null, TOK_AT = 0;
async function tok() { if (!TOK || Date.now() - TOK_AT > 38 * 60000) { TOK = await LLM.siteToken(SITE, true); TOK_AT = Date.now(); } return TOK; }
async function post(b) {
  var last = ""; for (var i = 0; i < 4; i++) {
    try { var r = await fetch(SITE + "/api/ai", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(Object.assign({ t: await tok() }, b)), signal: AbortSignal.timeout(40000) }), j = await r.json().catch(function () { return {}; }); if (r.ok && j.ok) return j; last = j.error || "응답 " + r.status; if (r.status === 401) TOK = null; if (r.status === 403) break; } catch (e) { last = e.message; }
    await nap(2000 * (i + 1));
  } throw new Error(last);
}
(async function () {
  LLM.install(); log("일꾼 시작 · 내 클로드 " + (LLM.ready() ? "연결됨" : "연결 안 됨(CLAUDE_CODE_OAUTH_TOKEN 없음)"));
  var t0 = Date.now(), lastAt = Date.now(), did = 0, run = 0, stop = false;
  async function work(x) {
    var s = Date.now(), nm = NAME[x.body && x.body.mode] || "일"; run++; log(nm + " 시작");
    try { var out = await AI.run(x.body); await post({ mode: "jobdone", id: x.id, out: out }); log(nm + " 끝 " + Math.round((Date.now() - s) / 1000) + "초" + (out && out.usage && out.usage.model ? " · " + out.usage.model : "")); }
    catch (e) { log(nm + " 안 됨 · " + (e.kind || "검사") + " " + Math.round((Date.now() - s) / 1000) + "초"); await post({ mode: "jobdone", id: x.id, error: e.message || "실패" }).catch(function () {}); }
    run--; did++; lastAt = Date.now();
  }
  while (!stop) {
    var g = await post({ mode: "jobtake", n: SLOTS - run }); g.jobs.forEach(function (x) { lastAt = Date.now(); work(x); });
    if (!run && !g.jobs.length && (Date.now() - lastAt > (did ? IDLE : FIRST) || Date.now() - t0 > LIFE)) {
      await post({ mode: "jobbye" }); g = await post({ mode: "jobtake", n: SLOTS }); if (g.jobs.length) { lastAt = Date.now(); g.jobs.forEach(work); } else { await post({ mode: "jobbye" }); stop = true; }   /* 끄는 순간 들어온 일을 놓치지 않게 한 번 더 본다 */
      continue;
    }
    await nap(run || Date.now() - lastAt < 60000 ? 3000 : 6000);
  }
  log("일꾼 끝 · 한 일 " + did + "건" + (did ? "" : " — 앱에서 맡긴 일이 없어 기다리다 끝냈습니다")); process.exit(0);
})().catch(function (e) { log("멈춤: " + e.message); process.exit(1); });
