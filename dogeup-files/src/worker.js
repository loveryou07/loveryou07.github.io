// 현장 내역 (도급내역서 · 환경관리) 서버
// - 화면 파일은 public/ 에서 그대로 내보내고, /api/* 만 이 코드가 처리합니다.
// - 저장소: Cloudflare D1 (바인딩 이름 DB)
// - 로그인·회원가입·승인은 서버에서 확인합니다. 비밀번호는 PBKDF2로 바꿔 저장합니다.
import seed from './seed.json';

const COOKIE = 'dg_s';
const ITER = 100000; // Workers의 PBKDF2 최대 반복 횟수
const PATH_RE = /^[\w.\-~:@+]+(\/[\w.\-~:@+]+)*$/;
const HIDDEN = new Set(['accounts', 'sess']); // 화면의 일반 저장 기능으로는 못 건드리는 곳

const json = (o, status = 200, headers = {}) =>
  new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });
const fail = (msg, status = 400, code = 'invalid_argument') => json({ msg, code }, status);
const now = () => Date.now();
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const rand = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));

let ready = false;
async function init(env) {
  if (ready) return;
  await env.DB.batch([
    env.DB.prepare('CREATE TABLE IF NOT EXISTS docs(path TEXT PRIMARY KEY, col TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, ver INTEGER NOT NULL DEFAULT 1, updated INTEGER NOT NULL)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS docs_col ON docs(col)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS sess(token TEXT PRIMARY KEY, acc TEXT NOT NULL, exp INTEGER NOT NULL)'),
  ]);
  ready = true;
}

async function hashPw(pw, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: new TextEncoder().encode(salt), iterations: ITER, hash: 'SHA-256' }, key, 256);
  return hex(bits);
}
const same = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };

// ---------- 문서 저장 ----------
const split = (path) => { const s = path.split('/'); return { col: s.slice(0, -1).join('/'), id: s[s.length - 1] }; };
async function getDoc(env, path) {
  const r = await env.DB.prepare('SELECT data, ver FROM docs WHERE path=?').bind(path).first();
  return r ? { data: JSON.parse(r.data), ver: r.ver } : null;
}
async function putDoc(env, path, data) {
  const { col, id } = split(path);
  await env.DB.prepare('INSERT INTO docs(path,col,id,data,ver,updated) VALUES(?,?,?,?,1,?) ON CONFLICT(path) DO UPDATE SET data=excluded.data, ver=docs.ver+1, updated=excluded.updated')
    .bind(path, col, id, JSON.stringify(data), now()).run();
}
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
function merge(a, b) { const o = { ...a }; for (const k in b) o[k] = isObj(b[k]) && isObj(o[k]) ? merge(o[k], b[k]) : b[k]; return o; }

// ---------- 계정 ----------
const pub = (k, a) => ({ key: k, login: a.login, name: a.name, dept: a.dept || '', admin: !!a.admin, super: !!a.super, pending: !!a.pending, must: !!a.must });
async function listAcc(env) {
  const { results } = await env.DB.prepare("SELECT id, data FROM docs WHERE col='accounts'").all();
  return results.map((r) => ({ key: r.id, ...JSON.parse(r.data) }));
}
async function findLogin(env, login) {
  const r = await env.DB.prepare("SELECT id, data FROM docs WHERE col='accounts' AND json_extract(data,'$.login')=?").bind(login).first();
  return r ? { key: r.id, ...JSON.parse(r.data) } : null;
}
async function saveAcc(env, key, a) { const { key: _k, ...rest } = a; await putDoc(env, 'accounts/' + key, rest); }
async function setPassword(a, pw) { a.salt = rand(16); a.hash = await hashPw(pw, a.salt); }
const normLogin = (s) => String(s || '').trim().toLowerCase();
const okLogin = (s) => /^[a-z0-9._-]{2,40}$/.test(s);
const okPw = (s) => typeof s === 'string' && s.length >= 4 && s.length <= 200;

function cookieOf(req) { const m = (req.headers.get('cookie') || '').match(new RegExp('(?:^|;\\s*)' + COOKIE + '=([a-f0-9]+)')); return m ? m[1] : null; }
async function newSession(env, key, keep) {
  const token = rand(32), days = keep ? 30 : 1;
  await env.DB.prepare('INSERT INTO sess(token,acc,exp) VALUES(?,?,?)').bind(token, key, now() + days * 864e5).run();
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax` + (keep ? `; Max-Age=${days * 86400}` : '');
}
async function who(env, req) {
  const t = cookieOf(req); if (!t) return null;
  const s = await env.DB.prepare('SELECT acc, exp FROM sess WHERE token=?').bind(t).first();
  if (!s || s.exp < now()) return null;
  const d = await getDoc(env, 'accounts/' + s.acc);
  if (!d) return null;
  return { key: s.acc, ...d.data, token: t };
}

// 첫 설정 때 예전 자료(claude.ai에서 옮겨 온 것) 넣기
async function importSeed(env) {
  const c = await env.DB.prepare("SELECT COUNT(*) n FROM docs WHERE col<>'accounts'").first();
  if (c.n > 0 || !seed || !seed.docs) return 0;
  const st = Object.entries(seed.docs).filter(([p]) => PATH_RE.test(p) && !HIDDEN.has(split(p).col))
    .map(([p, d]) => { const { col, id } = split(p); return env.DB.prepare('INSERT OR IGNORE INTO docs(path,col,id,data,ver,updated) VALUES(?,?,?,?,1,?)').bind(p, col, id, JSON.stringify(d), now()); });
  for (let i = 0; i < st.length; i += 50) await env.DB.batch(st.slice(i, i + 50));
  return st.length;
}

async function api(req, env, url) {
  await init(env);
  const p = url.pathname.slice(5); // after /api/
  const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
  const me = await who(env, req);

  if (p === 'state') { const c = await env.DB.prepare("SELECT COUNT(*) n FROM docs WHERE col='accounts'").first(); return json({ setup: c.n > 0 }); }

  if (p === 'setup') { // 처음 한 번: 총괄관리자 만들기
    const c = await env.DB.prepare("SELECT COUNT(*) n FROM docs WHERE col='accounts'").first();
    if (c.n > 0) return fail('이미 설정이 끝났습니다. 로그인해 주세요.', 409);
    const login = normLogin(body.login); if (!okLogin(login)) return fail('아이디는 영어 소문자·숫자 2자 이상으로 정해 주세요.');
    if (!okPw(body.pw)) return fail('비밀번호는 4자 이상으로 정해 주세요.');
    const key = rand(8), a = { login, name: String(body.name || login).slice(0, 40), dept: '', admin: true, super: true, pending: false, must: false };
    await setPassword(a, body.pw); await saveAcc(env, key, a);
    const n = await importSeed(env);
    return json({ me: pub(key, a), imported: n }, 200, { 'set-cookie': await newSession(env, key, !!body.keep) });
  }

  if (p === 'signup') {
    const login = normLogin(body.login), name = String(body.name || '').trim().slice(0, 40);
    if (!name) return fail('이름을 넣어 주세요.');
    if (!okLogin(login)) return fail('아이디는 영어 소문자·숫자 2자 이상으로 정해 주세요.');
    if (!okPw(body.pw)) return fail('비밀번호는 4자 이상으로 정해 주세요.');
    if (await findLogin(env, login)) return fail('이미 있는 아이디입니다.', 409);
    const key = rand(8), a = { login, name, dept: String(body.dept || '').trim().slice(0, 60), admin: false, super: false, pending: true, must: false };
    await setPassword(a, body.pw); await saveAcc(env, key, a);
    return json({ ok: true });
  }

  if (p === 'login') {
    const a = await findLogin(env, normLogin(body.login));
    if (!a || !a.hash || !same(await hashPw(String(body.pw || ''), a.salt), a.hash)) return fail('아이디 또는 비밀번호가 맞지 않습니다.', 401, 'unauthenticated');
    if (a.pending) return fail('가입 승인 대기 중입니다. 관리자가 승인하면 사용할 수 있습니다.', 403, 'pending');
    return json({ me: pub(a.key, a) }, 200, { 'set-cookie': await newSession(env, a.key, !!body.keep) });
  }

  if (p === 'logout') {
    if (me) await env.DB.prepare('DELETE FROM sess WHERE token=?').bind(me.token).run();
    return json({ ok: true }, 200, { 'set-cookie': `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0` });
  }

  if (!me || me.pending) return fail('로그인이 필요합니다.', 401, 'unauthenticated');

  if (p === 'me') return json({ me: pub(me.key, me) });

  if (p === 'password') {
    if (!okPw(body.pw)) return fail('비밀번호는 4자 이상으로 정해 주세요.');
    const a = (await getDoc(env, 'accounts/' + me.key)).data; await setPassword(a, body.pw); a.must = false; await saveAcc(env, me.key, a);
    return json({ ok: true });
  }

  if (p === 'accounts') {
    if (!me.admin) return fail('관리자만 볼 수 있습니다.', 403, 'forbidden');
    if (req.method === 'GET') return json({ list: (await listAcc(env)).map((a) => pub(a.key, a)) });
    const act = body.act;
    if (act === 'create') {
      const login = normLogin(body.login); if (!okLogin(login)) return fail('아이디는 영어 소문자·숫자 2자 이상으로 정해 주세요.');
      if (!okPw(body.pw)) return fail('임시 비밀번호를 4자 이상 넣어 주세요.');
      if (await findLogin(env, login)) return fail('이미 있는 아이디입니다.', 409);
      const key = rand(8), a = { login, name: String(body.name || login).slice(0, 40), dept: String(body.dept || '').slice(0, 60), admin: !!body.admin && !!me.super, super: false, pending: false, must: true };
      await setPassword(a, body.pw); await saveAcc(env, key, a); return json({ ok: true });
    }
    const d = await getDoc(env, 'accounts/' + String(body.key || '')); if (!d) return fail('계정을 찾지 못했습니다.', 404);
    const a = d.data;
    if (a.super && !me.super) return fail('총괄관리자 계정은 바꿀 수 없습니다.', 403, 'forbidden');
    if (a.admin && !me.super && body.key !== me.key) return fail('다른 관리자 계정은 총괄관리자만 바꿀 수 있습니다.', 403, 'forbidden');
    if (act === 'approve') { a.pending = false; await saveAcc(env, body.key, a); return json({ ok: true }); }
    if (act === 'reset') { if (!okPw(body.pw)) return fail('임시 비밀번호를 4자 이상 넣어 주세요.'); await setPassword(a, body.pw); a.must = true; await saveAcc(env, body.key, a); return json({ ok: true }); }
    if (act === 'role') { if (!me.super || a.super) return fail('관리자 지정은 총괄관리자만 할 수 있습니다.', 403, 'forbidden'); a.admin = !!body.admin; await saveAcc(env, body.key, a); return json({ ok: true }); }
    if (act === 'delete') {
      if (a.super || body.key === me.key) return fail('이 계정은 지울 수 없습니다.', 403, 'forbidden');
      await env.DB.batch([env.DB.prepare('DELETE FROM docs WHERE path=?').bind('accounts/' + body.key), env.DB.prepare('DELETE FROM sess WHERE acc=?').bind(body.key)]);
      return json({ ok: true });
    }
    return fail('알 수 없는 요청입니다.');
  }

  if (p === 'db') { // 화면의 저장 기능 (도급내역서·환경관리 자료)
    const op = body.op;
    const chk = (path, even) => { if (typeof path !== 'string' || !PATH_RE.test(path)) return false; const n = path.split('/').length; if (even ? n % 2 : !(n % 2)) return false; return !HIDDEN.has(path.split('/')[0]); };
    if (op === 'list') {
      if (!chk(body.col, false)) return fail('잘못된 경로입니다.');
      let q = 'SELECT id, data, ver FROM docs WHERE col=?', args = [body.col];
      if (Array.isArray(body.where)) { const [f, o, v] = body.where; if (!/^\w+$/.test(f) || o !== '==') return fail('지원하지 않는 조건입니다.'); q += " AND json_extract(data, '$." + f + "')=?"; args.push(v); }
      const { results } = await env.DB.prepare(q + ' ORDER BY id').bind(...args).all();
      return json({ docs: results.map((r) => ({ id: r.id, data: JSON.parse(r.data), ver: r.ver })) });
    }
    if (!chk(body.path, true)) return fail('잘못된 경로입니다.');
    if (op === 'get') { const d = await getDoc(env, body.path); return json(d ? { exists: true, data: d.data, ver: d.ver } : { exists: false }); }
    if (op === 'delete') { await env.DB.prepare('DELETE FROM docs WHERE path=?').bind(body.path).run(); return json({ ok: true }); }
    if (!isObj(body.data)) return fail('저장할 내용이 없습니다.');
    if (JSON.stringify(body.data).length > 900000) return fail('한 번에 저장하기에는 내용이 너무 큽니다.');
    if (op === 'set') { await putDoc(env, body.path, body.data); return json({ ok: true }); }
    if (op === 'update') { const d = await getDoc(env, body.path); if (!d) return fail('문서가 없습니다.', 404); await putDoc(env, body.path, merge(d.data, body.data)); return json({ ok: true }); }
    return fail('알 수 없는 요청입니다.');
  }
  return fail('없는 주소입니다.', 404);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) {
      try { return await api(req, env, url); }
      catch (e) { console.error(e); return fail('서버에서 처리하지 못했습니다. 잠시 뒤 다시 해 주세요.', 500, 'unavailable'); }
    }
    return env.ASSETS.fetch(req);
  },
};
