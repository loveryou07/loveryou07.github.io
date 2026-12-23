// 화면이 쓰던 저장 기능(claude.use('db'))을 이 사이트 서버(/api/db)로 연결합니다.
// 다른 사람이 고친 내용은 몇 초마다 다시 읽어서 반영합니다.
(() => {
  window.__SRV = true;
  const call = async (body) => {
    const r = await fetch('/api/db', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body) });
    let j = {}; try { j = await r.json(); } catch {}
    if (r.status === 401) { const e = { code: 'revoked', message: j.msg }; setTimeout(() => location.reload(), 1500); throw e; }
    if (!r.ok) throw { code: j.code || 'unavailable', message: j.msg || '서버 오류' };
    return j;
  };
  const freeze = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
  const snap = (id, exists, data) => ({ id, exists, data: () => freeze(data), metadata: { fromCache: false, hasPendingWrites: false } });
  const subs = new Set();
  let timer = 0;
  const pollSoon = () => { clearTimeout(timer); timer = setTimeout(pollAll, 400); };
  async function pollAll() { for (const s of [...subs]) await s.run().catch(() => {}); }
  setInterval(() => { if (!document.hidden) pollAll(); }, 4000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pollAll(); });

  const doc = (path) => ({
    id: path.split('/').pop(), path,
    get: async () => { const j = await call({ op: 'get', path }); return snap(path.split('/').pop(), !!j.exists, j.data); },
    set: async (data) => { await call({ op: 'set', path, data }); pollSoon(); },
    update: async (data) => { await call({ op: 'update', path, data }); pollSoon(); },
    delete: async () => { await call({ op: 'delete', path }); pollSoon(); },
    onSnapshot(next, err) {
      let last = null, dead = false;
      const s = { run: async () => { if (dead) return; try { const j = await call({ op: 'get', path }); const t = JSON.stringify(j); if (t !== last) { last = t; next(snap(path.split('/').pop(), !!j.exists, j.data)); } } catch (e) { if (e.code === 'revoked') { dead = true; err && err(e); } } } };
      subs.add(s); s.run(); return () => { dead = true; subs.delete(s); };
    },
  });
  const col = (c, where) => ({
    path: c,
    where: (f, op, v) => col(c, [f, op, v]),
    doc: (id) => doc(c + '/' + id),
    get: async () => { const j = await call({ op: 'list', col: c, where }); const docs = j.docs.map((d) => snap(d.id, true, d.data)); return { docs, size: docs.length, empty: !docs.length, metadata: { fromCache: false } }; },
    onSnapshot(next, err) {
      let last = null, dead = false;
      const s = { run: async () => { if (dead) return; try { const j = await call({ op: 'list', col: c, where }); const t = JSON.stringify(j.docs.map((d) => [d.id, d.ver])); if (t !== last) { last = t; const docs = j.docs.map((d) => snap(d.id, true, d.data)); next({ docs, size: docs.length, empty: !docs.length, metadata: { fromCache: false }, docChanges: () => [] }); } } catch (e) { if (e.code === 'revoked') { dead = true; err && err(e); } } } };
      subs.add(s); s.run(); return () => { dead = true; subs.delete(s); };
    },
  });
  const db = { doc, collection: (c) => col(c) };
  const downloads = { save: async ({ filename, data }) => { const a = document.createElement('a'); a.href = URL.createObjectURL(data instanceof Blob ? data : new Blob([data])); a.download = filename; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000); } };
  window.claude = { use: async (n) => (n === 'db' ? db : n === 'downloads' ? downloads : null) };
})();
