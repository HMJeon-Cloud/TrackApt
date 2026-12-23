// api/_jobs.js — '내 클로드' 작업 대기열 (v15.1). 파일명이 _ 로 시작 → Vercel 함수 수에 안 셈. api/ai.js 가 쓴다.
// 왜: AI 기능을 API 요금 대신 주인의 Claude 구독으로 돌린다. 구독은 Claude Code 로만 쓸 수 있으므로
//     이 서버는 Claude 를 부르지 않는다. 버튼을 누르면 할 일을 Upstash 에 적어 두고 GitHub Actions 의 claude.yml 을 깨운다.
//     그쪽에서 Claude Code(구독 로그인)가 일을 하고 결과를 돌려주면, 앱이 받아 간다.
// 이 서버에는 Claude 로그인 정보가 없다(GitHub Secrets 의 CLAUDE_CODE_OAUTH_TOKEN 한 곳에만 있다).
// 환경변수(Vercel): GITHUB_RUN_TOKEN = 이 저장소의 Actions 를 깨우는 GitHub 토큰(Fine-grained · Actions: Read and write 만).
//     없으면 대기열에는 들어가고, 주인이 GitHub 에서 [Run workflow] 를 한 번 눌러야 한다(앱이 링크를 보여 준다).
// 키: ta:j:q(대기 줄) · ta:j:<id>:s(상태) · ta:j:<id>:b:<n>(내용 조각) · ta:j:<id>:o:<n>(결과 조각) · ta:j:alive(일꾼 신호) · ta:j:call(깨운 표시) — 모두 3시간 뒤 저절로 지워진다
const crypto = require("crypto");
const V = require("./_vault");
const P = "ta:j:", TTL = 10800, PIECE = 700000, REPO = () => process.env.AUTO_REPO || "HMJeon-Cloud/TrackApt", FLOW = "claude.yml";
const J = (s) => { try { return s ? JSON.parse(s) : null; } catch (e) { return null; } };
function pieces(s) { const out = []; for (let i = 0; i < s.length; i += PIECE) out.push(s.slice(i, i + PIECE)); return out.length ? out : [""]; }
async function putBig(id, k, obj) {   /* Upstash 는 한 번에 1MB 까지 → 나눠 담는다 */
  const L = pieces(JSON.stringify(obj)); if (L.length > 12) throw new Error("내용이 너무 큽니다 — 장 수를 줄여 주세요");
  for (let i = 0; i < L.length; i++) await V.redis([["SET", P + id + ":" + k + ":" + i, L[i], "EX", TTL]]);
  return L.length;
}
async function getBig(id, k, n) { let s = ""; for (let i = 0; i < n; i++) { const [v] = await V.redis([["GET", P + id + ":" + k + ":" + i]]); if (v == null) return null; s += v; } return J(s); }
/* GitHub Actions 깨우기 — 일꾼이 살아 있거나 방금 깨웠으면 다시 부르지 않는다 */
async function wake() {
  const [alive] = await V.redis([["GET", P + "alive"]]); if (alive) return { worker: "alive" };
  const link = "https://github.com/" + REPO() + "/actions/workflows/" + FLOW, tok = process.env.GITHUB_RUN_TOKEN || "";
  if (!tok) return { worker: "manual", link };
  const [ok] = await V.redis([["SET", P + "call", "1", "NX", "EX", 120]]);
  if (!ok) { const [c] = await V.redis([["GET", P + "call"]]), w = J(c); return w && w.why ? { worker: "manual", link, why: w.why } : { worker: "called" }; }
  const miss = async (why) => { await V.redis([["SET", P + "call", JSON.stringify({ why }), "EX", 60]]); return { worker: "manual", link, why }; };   /* 실패 이유도 1분 적어 둔다 — 물어볼 때마다 GitHub 을 다시 부르지 않게 */
  try {
    const r = await fetch("https://api.github.com/repos/" + REPO() + "/actions/workflows/" + FLOW + "/dispatches", { method: "POST", headers: { Authorization: "Bearer " + tok, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "trackapt", "content-type": "application/json" }, body: JSON.stringify({ ref: "main" }), signal: AbortSignal.timeout(12000) });
    if (r.ok) return { worker: "called" };
    const why = r.status === 401 ? "GITHUB_RUN_TOKEN 이 틀리거나 기한이 지났습니다" : r.status === 403 ? "GITHUB_RUN_TOKEN 에 Actions 쓰기 권한이 없습니다" : r.status === 404 ? "GitHub 에 .github/workflows/claude.yml 이 없거나 토큰이 이 저장소를 못 봅니다" : "GitHub 응답 " + r.status;
    return await miss(why);
  } catch (e) { return miss("GitHub 연결 실패").catch(() => ({ worker: "manual", link })); }
}
/* v16.0 매일 수집 깨우기 — GitHub 예약이 몇 시간씩 밀리는 날이 있어, Vercel 예약(하루 두 번 · 무료)과 '주인이 앱을 열었을 때'가 대신 깨운다.
   이미 끝난 일이면 워크플로의 gate 가 20초 안에 그냥 끝낸다. 같은 종류는 90분에 한 번만. kind: "am"(전체 수집 + 자동 작업) · "pm"(청약 · 새 소식 · 오늘의 시장) */
async function kick(kind) {
  const tok = process.env.GITHUB_RUN_TOKEN || "", pm = kind === "pm"; if (!tok) return { ok: false, need: "GITHUB_RUN_TOKEN", error: "GitHub 을 깨울 토큰(GITHUB_RUN_TOKEN)이 없어 GitHub 예약 시각에만 돕니다" };
  if (V.ready()) { const [ok] = await V.redis([["SET", P + "kick:" + (pm ? "pm" : "am"), "1", "NX", "EX", 5400]]); if (!ok) return { ok: true, already: true }; }
  const r = await fetch("https://api.github.com/repos/" + REPO() + "/actions/workflows/brief.yml/dispatches", { method: "POST", headers: { Authorization: "Bearer " + tok, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "trackapt", "content-type": "application/json" }, body: JSON.stringify({ ref: "main", inputs: { only: pm ? "wakepm" : "wake" } }), signal: AbortSignal.timeout(12000) });
  if (r.ok) return { ok: true, woke: true };
  if (V.ready()) await V.redis([["DEL", P + "kick:" + (pm ? "pm" : "am")]]);
  return { ok: false, error: r.status === 401 ? "GITHUB_RUN_TOKEN 이 틀리거나 기한이 지났습니다" : r.status === 403 ? "GITHUB_RUN_TOKEN 에 Actions 쓰기 권한이 없습니다" : "GitHub 응답 " + r.status };
}
async function add(b) {
  if (!V.ready()) throw new Error("보관함(Upstash) 환경변수가 없어 작업을 맡길 수 없습니다 — 데이터 운영 › 키 표를 확인하세요");
  const body = Object.assign({}, b); delete body.t; const id = Date.now().toString(36) + crypto.randomBytes(5).toString("hex"), n = await putBig(id, "b", body);
  const [, len] = await V.redis([["SET", P + id + ":s", JSON.stringify({ st: "wait", mode: String(b.mode), at: Date.now(), n }), "EX", TTL], ["LPUSH", P + "q", id], ["EXPIRE", P + "q", TTL]]);
  return Object.assign({ ok: true, queued: true, id, ahead: Math.max(0, (Number(len) || 1) - 1) }, await wake());
}
const ID = /^[a-z0-9]{12,40}$/;
/* 앱이 결과를 물어볼 때 */
async function look(id) {
  if (!ID.test(String(id))) throw new Error("작업 번호가 틀렸습니다");
  const [s, alive] = await V.redis([["GET", P + id + ":s"], ["GET", P + "alive"]]), S = J(s); if (!S) return { ok: true, st: "gone" };
  if (S.st === "done") { const out = await getBig(id, "o", S.on); return out ? { ok: true, st: "done", out } : { ok: true, st: "gone" }; }
  if (S.st === "bad") return { ok: true, st: "bad", error: S.error || "실패" };
  if (S.st === "run" && !alive && Date.now() - (S.run || 0) > 60000) return { ok: true, st: "bad", error: "일하던 실행이 중간에 멈췄습니다 — 다시 눌러 주세요" };
  const w = S.st === "wait" && !alive ? await wake() : { worker: "alive" };
  return Object.assign({ ok: true, st: S.st, sec: Math.round((Date.now() - S.at) / 1000) }, w);
}
/* 일꾼(GitHub Actions)이 부르는 것 — 자동 작업 표(auto)로만 */
async function take(want) {
  await V.redis([["SET", P + "alive", String(Date.now()), "EX", 30]]);
  const jobs = [];
  for (let i = 0; i < Math.min(3, Math.max(0, Number(want) || 0)); i++) {
    const [id] = await V.redis([["RPOP", P + "q"]]); if (!id) break;
    const [s] = await V.redis([["GET", P + id + ":s"]]), S = J(s); if (!S || S.st !== "wait") continue;
    const body = await getBig(id, "b", S.n); if (!body) continue;
    S.st = "run"; S.run = Date.now(); await V.redis([["SET", P + id + ":s", JSON.stringify(S), "EX", TTL]]);
    jobs.push({ id, body }); if (JSON.stringify(body).length > 1500000) break;   /* 응답 4.5MB 한도 — 큰 것은 하나씩 */
  }
  return { ok: true, jobs };
}
async function finish(id, out, error) {
  if (!ID.test(String(id))) throw new Error("작업 번호가 틀렸습니다");
  const [s] = await V.redis([["GET", P + id + ":s"]]), S = J(s); if (!S) return { ok: true, gone: true };
  if (error) { S.st = "bad"; S.error = String(error).slice(0, 300); } else { S.on = await putBig(id, "o", out); S.st = "done"; }
  S.end = Date.now(); const del = []; for (let i = 0; i < (S.n || 0); i++) del.push(["DEL", P + id + ":b:" + i]);
  await V.redis([["SET", P + id + ":s", JSON.stringify(S), "EX", TTL]].concat(del)); return { ok: true };
}
async function bye() { await V.redis([["DEL", P + "alive"]]); return { ok: true }; }
module.exports = { add, look, take, finish, bye, kick };
