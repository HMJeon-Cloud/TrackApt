// api/owner.js — '나만 보기' 화면(지금 시장·채널 브리핑) 잠금 해제 (v7.3)
// 환경변수 OWNER_KEY (Vercel → Settings → Environment Variables). 비밀번호는 index.html 에 들어가지 않는다.
//  POST {key}  → 맞으면 {ok:true, token}   (token = HMAC-SHA256(OWNER_KEY, "trackapt-owner-v1"))
//  POST {oidc} → GitHub Actions 신분증이 맞으면 {ok:true, token} 50분짜리 자동 작업 표 (v15.0 · api/_auth.js)
//  GET  ?t=토큰 → {ok:true|false}           (앱이 열릴 때마다 확인 — 틀리면 앱이 잠금 상태로 되돌린다)
const { same, tokenOf, kindOf, autoToken, autoOn, githubClaims } = require("./_auth");
module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const KEY = process.env.OWNER_KEY || "";
  if (!KEY) return res.status(500).json({ ok: false, error: "OWNER_KEY not set" });
  const tok = tokenOf(KEY);
  if (req.method === "POST") {
    let body = req.body;
    if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = {}; } }
    if (body && body.oidc) {   /* v15.0 매일 자동 작업 */
      if (!autoOn() && !body.worker) return res.status(403).json({ ok: false, off: true, error: "자동 작업이 꺼져 있습니다(AUTO_AI=off)" });   /* v15.1 버튼 일꾼(worker)은 꺼도 쓴다 */
      try { const c = await githubClaims(body.oidc); return res.status(200).json({ ok: true, token: autoToken(KEY, 50), run: String(c.run_id || "") }); }
      catch (e) { return res.status(401).json({ ok: false, error: String(e && e.message || e).slice(0, 120) }); }
    }
    const key = (body && body.key) || "";
    await new Promise((r) => setTimeout(r, 400));          // 마구 대입 늦추기
    if (!same(key, KEY)) return res.status(401).json({ ok: false });
    return res.status(200).json({ ok: true, token: tok });
  }
  const t = (req.query && req.query.t) || "";
  const ok = !!kindOf(t);
  return res.status(ok ? 200 : 401).json({ ok });
};
