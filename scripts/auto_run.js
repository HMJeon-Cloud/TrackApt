/* scripts/auto_run.js — 매일 자동 작업 (v15.1)
   수집이 끝난 저장소를 이 컴퓨터(GitHub Actions)에서 띄우고, 화면 없는 크롬으로 앱을 열어 앱 안의 autoRun('auto') 을 돌린다.
   앱이 쓰는 계산·글쓰기·검사를 그대로 쓰므로 화면과 결과가 어긋나지 않는다.

   남기는 것
     data/daily/market.json       오늘의 시장(공개) — 숫자는 규칙 계산, 이슈 풀이만 Claude
     data/daily/market_hist.json  지난 정리 60일
     data/daily/auto_facts.json   v16.0 손으로 고치던 자료(정책 · 정책대출 · 일정 · 교통 · 속사정)를 대신 살핀 결과 — scripts/auto_facts.js
     data/daily/auto.json         자동 작업 기록(단계별 됨/안 됨 — 비용·글 내용은 넣지 않는다)
     나머지(글·브리핑·검사 결과)는 주인 보관함(Upstash)에만 들어간다.

   AI: v15.1 부터 API 요금이 아니라 주인의 Claude 구독으로 돈다. 이 컴퓨터의 Claude Code 가 일하고(scripts/claude_llm.js),
       지시문과 숫자 검사는 api/ai.js 의 것을 그대로 불러 쓴다. 로그인 표는 GitHub Secrets 의 CLAUDE_CODE_OAUTH_TOKEN 하나뿐이다.
   보관함: Actions 가 스스로 받는 신분증(OIDC)을 /api/owner 에 보내 50분짜리 표를 받아 쓴다(api/_auth.js).
       표나 Claude 로그인이 없으면(AUTO_AI=off · 아직 배포 전 등) Claude 단계는 건너뛰고 숫자 정리만 올린다.
   준비: npm i --no-save playwright-core html2canvas@1.4.1 chart.js@4.4.1  ·  크롬은 Actions 기본 설치본을 쓴다.
   환경변수: SITE · CLAUDE_CODE_OAUTH_TOKEN · AUTO_MAX_CALLS(하루 Claude 호출 한도, 기본 45) · CHROME(크롬 경로) · DRY=1(파일만 쓰고 AI 안 부름)
             PART=pm(오후 실행 — 새 소식과 '오늘의 시장'만 새로 고침. 아침에 만든 글·검사는 그대로) */
var PM = process.env.PART === "pm";
var LLM = require("./claude_llm"), AI = require("../api/ai.js"), FACTS = require("./auto_facts");
var fs = require("fs"), path = require("path"), http = require("http");
var ROOT = process.env.TA_ROOT || path.join(__dirname, ".."), SITE = (process.env.SITE || "https://track-apt.vercel.app").replace(/\/$/, ""), OUT = path.join(ROOT, "data", "daily");
var TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".png": "image/png", ".webmanifest": "application/manifest+json" };
function readJson(p, d) { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch (e) { return d; } }
function kstKey() { return new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10); }
function log() { console.log.apply(console, ["[" + new Date(Date.now() + 9 * 3600000).toISOString().slice(11, 19) + "]"].concat([].slice.call(arguments))); }

/* ── 자동 작업 표(보관함용) — 오래 걸려도 끊기지 않게 35분마다 새로 받는다 ── */
var TOK = "", TOK_AT = 0;
async function getToken() { if (!TOK || Date.now() - TOK_AT > 35 * 60000) { TOK = await LLM.siteToken(SITE); TOK_AT = Date.now(); } return TOK; }
/* ── AI 요청은 이 컴퓨터의 Claude Code 로 ── */
var AI_N = 0, AI_MAX = Number(process.env.AUTO_MAX_CALLS || 45);
async function runAi(b) {
  if (++AI_N > AI_MAX) return [429, { ok: false, error: "오늘 자동 작업 한도(" + AI_MAX + "번)에 닿았습니다" }];
  try { return [200, await AI.run(b)]; } catch (e) { return [502, { ok: false, error: String(e && e.message || e).slice(0, 300) }]; }
}
/* ── 이 컴퓨터에서 앱 띄우기 — 파일은 저장소에서, AI(/api/ai)는 이 컴퓨터의 Claude Code 로, 보관함(/api/img)은 실제 사이트로 ── */
function serve(token) {
  return new Promise(function (ok) {
    var srv = http.createServer(function (req, res) {
      var u = new URL(req.url, "http://x"), p = decodeURIComponent(u.pathname);
      if (p.indexOf("/api/") === 0) {
        if (p === "/api/owner") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ok: true })); return; }
        if (!token) { res.writeHead(503, { "content-type": "application/json" }); res.end(JSON.stringify({ ok: false, error: "자동 작업 표 없음" })); return; }
        var send = function (st, o) { res.writeHead(st, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
        if (p === "/api/ai" && req.method === "GET") { send(200, { ok: true, via: "my", claude: true, textEngine: "claude", vault: true, wake: true, claudeModel: "내 클로드(구독)" }); return; }
        var B = []; req.on("data", function (c) { B.push(c); }); req.on("end", async function () {
          var body = null; try { body = JSON.parse(Buffer.concat(B).toString() || "null"); } catch (e) {}
          if (p === "/api/ai") { var A = await runAi(body || {}); send(A[0], A[1]); return; }
          if (body && body.t) { try { body.t = await getToken(); } catch (e) {} B = [Buffer.from(JSON.stringify(body))]; }
          try { var r = await fetch(SITE + p + u.search, { method: req.method, headers: { "content-type": "application/json" }, body: req.method === "POST" ? Buffer.concat(B) : undefined, signal: AbortSignal.timeout(75000) }), t = Buffer.from(await r.arrayBuffer()); res.writeHead(r.status, { "content-type": r.headers.get("content-type") || "application/json" }); res.end(t); }
          catch (e) { res.writeHead(504, { "content-type": "application/json" }); res.end(JSON.stringify({ ok: false, error: "사이트 응답 없음: " + e.message })); } });
        return;
      }
      var f = path.normalize(path.join(ROOT, p === "/" ? "index.html" : p)); if (f.indexOf(path.normalize(ROOT)) !== 0 || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { "content-type": TYPES[path.extname(f)] || "application/octet-stream", "cache-control": "no-store" }); fs.createReadStream(f).pipe(res);
    }); srv.listen(0, "127.0.0.1", function () { ok(srv); });
  });
}
async function openBrowser() {
  var pw; try { pw = require("playwright-core"); } catch (e) { pw = require("playwright"); }
  var tries = [process.env.CHROME ? { executablePath: process.env.CHROME } : null, { channel: "chrome" }, {}].filter(Boolean), err = null;
  for (var i = 0; i < tries.length; i++) { try { return await pw.chromium.launch(Object.assign({ args: ["--no-sandbox"] }, tries[i])); } catch (e) { err = e; } }
  throw err;
}
(async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  var day = kstKey(), token = null, why = "", REC = { v: 1, day: day, at: new Date().toISOString(), ok: false, steps: [], run: process.env.GITHUB_RUN_ID || "" };
  if (process.env.DRY) why = "시험 실행"; else if (!LLM.install()) { why = "내 클로드 연결 필요 — GitHub Secrets 에 CLAUDE_CODE_OAUTH_TOKEN 이 없습니다"; log("Claude 단계는 건너뜁니다 — " + why); } else try { token = await getToken(); log("자동 작업 표 받음 · 내 클로드로 일합니다"); } catch (e) { why = e.message; log("Claude 단계는 건너뜁니다 — " + why); }
  /* v16.0 앱을 띄우기 전에 자료부터 — 아래 단계(시장 정리 · 판단 · 글)가 새로 확인한 정책과 속사정을 읽고 쓰게 */
  var FR = null; if (token && (!PM || !fs.existsSync(path.join(OUT, "auto_facts.json")))) { try { FR = await FACTS.run({ root: ROOT, day: day, log: log, ai: async function (b) { var A = await runAi(b); if (A[0] !== 200) throw new Error((A[1] || {}).error || "실패"); return A[1]; } }); delete FR.debug; } catch (e) { FR = { st: "bad", msg: String(e.message || e).slice(0, 140), sec: 0 }; } log("자료 살피기 " + FR.st + " " + FR.sec + "초 " + FR.msg); }
  var srv = await serve(token), port = srv.address().port, br = null, M = null, LOG = null, note = "";
  try {
    br = await openBrowser(); var ctx = await br.newContext({ viewport: { width: 1440, height: 1200 }, deviceScaleFactor: 1, locale: "ko-KR", timezoneId: "Asia/Seoul" }), pg = await ctx.newPage(), jserr = [];
    await ctx.route(/clarity\.ms/, function (r) { return r.abort(); });
    /* 그래프·이미지 도구는 npm 으로 받은 사본을 쓴다(CDN 이 느리거나 막혀도 돌게) */
    [[/Chart\.js\/|chart\.umd/, "chart.js/dist/chart.umd.js"], [/html2canvas/, "html2canvas/dist/html2canvas.min.js"]].forEach(function (x) { var f = null; try { f = path.join(path.dirname(require.resolve(x[1].split("/")[0] + "/package.json")), x[1].split("/").slice(1).join("/")); } catch (e) {} if (f && fs.existsSync(f)) ctx.route(function (u) { return /cdnjs/.test(u.hostname) && x[0].test(u.href); }, function (r) { return r.fulfill({ contentType: "text/javascript", body: fs.readFileSync(f) }); }); });
    pg.on("pageerror", function (e) { jserr.push(e.message); }); pg.on("console", function (m) { var t = m.text(); if (/^\[자동 작업\]/.test(t)) log(t.replace(/^\[자동 작업\] /, "")); });
    pg.on("dialog", function (d) { d.dismiss().catch(function () {}); });
    await pg.addInitScript(function (t) { try { localStorage.setItem("trackapt_owner_v1", t || "none"); } catch (e) {} }, token);
    await pg.goto("http://127.0.0.1:" + port + "/#today", { waitUntil: "domcontentloaded", timeout: 60000 });
    await pg.waitForFunction(function () { return typeof autoRun === "function" && typeof mrBuild === "function" && document.getElementById("tab-today"); }, null, { timeout: 60000 });
    await pg.evaluate(function (fr) { try { OWNER = true; if (fr) AU.fresh = fr; } catch (e) {} }, FR);
    if (token) {
      LOG = await Promise.race([pg.evaluate(function (pm) { return pm ? autoRun("pm", ["news", "market"]) : autoRun("auto"); }, PM), new Promise(function (ok, no) { setTimeout(function () { no(new Error("55분 안에 끝나지 않아 멈춤")); }, 55 * 60000); })]).catch(function (e) { note = e.message; return null; });
      if (!LOG) LOG = await pg.evaluate(function () { return AU.log; }).catch(function () { return null; });
      M = await pg.evaluate(function () { return AU.market || null; });
      await pg.waitForTimeout(4000);                                             /* 보관함 저장(1.5초 뒤 한 번) */
      REC.saved = await pg.evaluate(function () { return !!(DAILY.at && !DAILY.noVault); }).catch(function () { return false; });
    }
    if (!M) {                                                                    /* Claude 없이 숫자 정리만 */
      M = await pg.evaluate(function () { return AU_STEP.data().then(function () { return mrBuild(); }); }).catch(function (e) { note = note || e.message; return null; });
    }
    if (M) M.changed = await pg.evaluate(function (a) { return mrChanged(a[0], a[1]); }, [readJson(path.join(OUT, "market.json"), null), M]);
    if (jserr.length) log("화면 오류 " + jserr.length + "건: " + jserr.slice(0, 3).join(" / "));
  } catch (e) { note = e.message; log("실패: " + e.message); }
  finally { if (br) await br.close().catch(function () {}); srv.close(); }

  if (M && M.blocks && M.blocks.length >= 3) {
    var P = path.join(OUT, "market.json"), old = readJson(P, null), HP = path.join(OUT, "market_hist.json"), H = readJson(HP, { v: 1, days: [] });
    if (old && old.day === M.day) { if (!(M.changed || []).length) M.changed = old.changed || []; if (!M.ai && old.ai) M.ai = old.ai; }   /* 같은 날 다시 돌린 것 — 이미 나온 이슈·새 숫자 유지 */
    fs.writeFileSync(P, JSON.stringify(M));
    H.days = [{ day: M.day, t: M.head.t, s: M.head.s, nums: M.nums, is: ((M.ai || {}).issues || []).map(function (x) { return x.title; }) }].concat((H.days || []).filter(function (d) { return d.day !== M.day; })).slice(0, 60);
    fs.writeFileSync(HP, JSON.stringify(H)); log("오늘의 시장: " + M.head.t + " · 이슈 " + ((M.ai || {}).issues || []).length + "건");
  } else log("오늘의 시장을 만들지 못했습니다" + (note ? " — " + note : ""));
  REC.steps = LOG && LOG.steps ? LOG.steps.map(function (s) { return { k: s.k, st: s.st, sec: s.sec || 0, msg: s.st === "ok" && s.k !== "fresh" && s.k !== "ext" ? "" : s.msg }; }) : []; if (FR && !REC.steps.some(function (s) { return s.k === "fresh"; })) REC.steps.unshift({ k: "fresh", st: FR.st, sec: FR.sec, msg: FR.msg }); REC.via = "my"; if (PM) REC.pm = true; REC.claude = { ready: LLM.ready(), calls: LLM.stat.calls, bad: LLM.stat.bad, min: Math.round(LLM.stat.sec / 6) / 10, web: LLM.stat.web, models: LLM.stat.models }; REC.ok = REC.steps.length > 0 && REC.steps.every(function (s) { return s.st !== "bad" && s.st !== "run"; }); REC.market = !!M; REC.note = [why, note].filter(Boolean).join(" · ").slice(0, 200);
  fs.writeFileSync(path.join(OUT, "auto.json"), JSON.stringify(REC));
  log("끝 — " + (REC.steps.length ? REC.steps.map(function (s) { return s.k + ":" + s.st; }).join(" ") : "Claude 단계 없음") + (REC.saved === false ? " · 보관함 저장 안 됨" : ""));
  process.exit(M ? 0 : 1);
})().catch(function (e) { console.error(e); process.exit(1); });
