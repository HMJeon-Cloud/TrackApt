// api/_auth.js — 주인 확인 한 곳 (v15.0). 파일명이 _ 로 시작 → Vercel 함수 수에 안 셈.
// 두 가지 표
//   ① 주인 표   : HMAC(OWNER_KEY, "trackapt-owner-v1")  — 예전과 같음(기기에 저장된 표가 그대로 쓰인다)
//   ② 자동 작업 표: "auto.<만료>.<서명>" — 매일 아침 GitHub Actions 가 받는 50분짜리 표.
//      GitHub 에는 어떤 키도 두지 않는다. Actions 가 스스로 발급받는 신분증(OIDC 토큰)을 보내면
//      여기서 GitHub 공개키로 서명을 확인하고, 이 저장소의 main 가지에서 예약·직접 실행으로 돈 것일 때만 표를 준다.
// 환경변수(모두 선택): AUTO_AI=off 이면 매일 자동 작업을 쉼(버튼은 그대로) · AUTO_REPO(기본 HMJeon-Cloud/TrackApt) · AUTO_MAX_CALLS(하루 AI 호출 한도, 기본 30)
const crypto = require("crypto");
const ISS = "https://token.actions.githubusercontent.com", AUD = "trackapt-auto";
function same(a, b) { const x = Buffer.from(String(a || "")), y = Buffer.from(String(b || "")); return x.length === y.length && crypto.timingSafeEqual(x, y); }
function tokenOf(key) { return crypto.createHmac("sha256", key).update("trackapt-owner-v1").digest("hex"); }
function autoSig(key, exp) { return crypto.createHmac("sha256", key).update("trackapt-auto-v1|" + exp).digest("hex"); }
function autoToken(key, mins) { const exp = Date.now() + (mins || 50) * 60000; return "auto." + exp + "." + autoSig(key, exp); }
function autoOn() { return String(process.env.AUTO_AI || "").toLowerCase() !== "off"; }
/* 표의 종류: "owner" | "auto" | null */
function kindOf(t) {
  const KEY = process.env.OWNER_KEY || ""; if (!KEY || !t) return null;
  if (same(t, tokenOf(KEY))) return "owner";
  const m = /^auto\.(\d{13})\.([0-9a-f]{64})$/.exec(String(t));
  return m && Number(m[1]) > Date.now() && same(m[2], autoSig(KEY, m[1])) ? "auto" : null;
}
const b64 = (s) => Buffer.from(String(s || ""), "base64url");
let JWKS = null, JWKS_AT = 0;
async function jwks(force) {
  if (!force && JWKS && Date.now() - JWKS_AT < 3600000) return JWKS;
  const ac = new AbortController(), tm = setTimeout(() => ac.abort(), 8000);
  try { const r = await fetch(ISS + "/.well-known/jwks", { signal: ac.signal }); const j = await r.json(); if (!r.ok || !Array.isArray(j.keys)) throw new Error("GitHub 공개키를 받지 못했습니다"); JWKS = j.keys; JWKS_AT = Date.now(); return JWKS; }
  finally { clearTimeout(tm); }
}
/* GitHub Actions 신분증 확인 — 맞으면 내용(claims), 아니면 오류 */
async function githubClaims(jwt) {
  const p = String(jwt || "").split("."); if (p.length !== 3) throw new Error("신분증 형식이 아닙니다");
  let h, c; try { h = JSON.parse(b64(p[0])); c = JSON.parse(b64(p[1])); } catch (e) { throw new Error("신분증을 읽지 못했습니다"); }
  if (h.alg !== "RS256" || !h.kid) throw new Error("서명 방식이 다릅니다");
  let k = (await jwks()).filter((x) => x.kid === h.kid)[0]; if (!k) k = (await jwks(true)).filter((x) => x.kid === h.kid)[0];
  if (!k || k.kty !== "RSA") throw new Error("모르는 서명입니다");
  const ok = crypto.verify("RSA-SHA256", Buffer.from(p[0] + "." + p[1]), crypto.createPublicKey({ key: k, format: "jwk" }), b64(p[2]));
  if (!ok) throw new Error("서명이 맞지 않습니다");
  const now = Date.now() / 1000, repo = process.env.AUTO_REPO || "HMJeon-Cloud/TrackApt";
  if (c.iss !== ISS || c.aud !== AUD) throw new Error("다른 곳에 쓰는 신분증입니다");
  if (!(c.exp > now - 30) || (c.nbf && c.nbf > now + 120)) throw new Error("신분증 시간이 지났습니다");
  if (c.repository !== repo) throw new Error("이 저장소가 아닙니다");
  if (c.ref !== "refs/heads/main") throw new Error("main 가지에서만 됩니다");
  if (["schedule", "workflow_dispatch"].indexOf(c.event_name) < 0) throw new Error("예약·직접 실행에서만 됩니다");
  if (String(c.workflow_ref || "").indexOf(repo + "/.github/workflows/") !== 0) throw new Error("워크플로가 다릅니다");
  return c;
}
module.exports = { same, tokenOf, autoToken, autoOn, kindOf, githubClaims, AUD };
