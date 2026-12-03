// Cloudflare Worker = database (D1 / SQL) + OpenAI proxy.
// Needs: D1 binding named DB, secret OPENAI_KEY, optional var ALLOWED_ORIGIN.
const J = (o, s, c) => new Response(JSON.stringify(o), { status: s || 200, headers: { 'Content-Type': 'application/json', ...c } });

export default {
  async fetch(req, env) {
    const cors = {
      'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '*',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
    };
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    const parts = new URL(req.url).pathname.replace(/\.json$/, '').split('/').filter(Boolean).map(decodeURIComponent);
    try {
      if (parts[0] === 'ai') return await ai(req, env, cors);
      return await db(req, env, parts, cors);
    } catch (e) { return J({ error: String(e.message || e) }, 500, cors); }
  },
};

async function ai(req, env, cors) {
  if (req.method !== 'POST') return J({ error: 'POST only' }, 405, cors);
  const b = await req.json();
  b.model = b.model || 'gpt-4o-mini';
  if (b.max_tokens) b.max_tokens = Math.min(b.max_tokens, 400);
  const r = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.OPENAI_KEY },
    body: JSON.stringify(b),
  });
  return new Response(r.body, { status: r.status, headers: { ...cors, 'Content-Type': 'application/json' } });
}

async function db(req, env, [coll, code, ...rest], cors) {
  const D = env.DB, m = req.method;
  if (!['students', 'sessions', 'activity'].includes(coll)) return J({ error: 'not found' }, 404, cors);
  const body = (m === 'GET' || m === 'DELETE') ? null : await req.json();

  if (coll === 'students') {
    if (!code) {
      const { results } = await D.prepare('SELECT code,data FROM students').all();
      const o = {}; for (const r of results) o[r.code] = JSON.parse(r.data);
      return J(results.length ? o : null, 200, cors);
    }
    const row = await D.prepare('SELECT data FROM students WHERE code=?').bind(code).first();
    const cur = row ? JSON.parse(row.data) : null;
    if (m === 'GET') {
      let v = cur;
      for (const k of rest) v = (v && typeof v === 'object') ? v[k] : undefined;
      return J(v === undefined ? null : v, 200, cors);
    }
    if (m === 'DELETE') {
      await D.batch([
        D.prepare('DELETE FROM students WHERE code=?').bind(code),
        D.prepare('DELETE FROM sessions WHERE code=?').bind(code),
        D.prepare('DELETE FROM activity WHERE code=?').bind(code),
      ]);
      return J(null, 200, cors);
    }
    if (rest.length) return J({ error: 'deep write unsupported' }, 400, cors);
    const next = m === 'PATCH' ? Object.assign(cur || {}, body) : body;
    await D.prepare('INSERT INTO students(code,data) VALUES(?,?) ON CONFLICT(code) DO UPDATE SET data=excluded.data')
      .bind(code, JSON.stringify(next)).run();
    return J(next, 200, cors);
  }

  if (!code) return J({ error: 'code required' }, 400, cors);
  if (m === 'GET') {
    const { results } = await D.prepare(`SELECT id,data FROM ${coll} WHERE code=?`).bind(code).all();
    const o = {}; for (const r of results) o[r.id] = JSON.parse(r.data);
    return J(results.length ? o : null, 200, cors);
  }
  if (m === 'POST') {
    const r = await D.prepare(`INSERT INTO ${coll}(code,data) VALUES(?,?)`).bind(code, JSON.stringify(body)).run();
    return J({ name: String(r.meta.last_row_id) }, 200, cors);
  }
  if (m === 'DELETE') {
    await D.prepare(`DELETE FROM ${coll} WHERE code=?`).bind(code).run();
    return J(null, 200, cors);
  }
  return J({ error: 'unsupported' }, 400, cors);
}
