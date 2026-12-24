const headers = { "Cache-Control": "no-store" };


const origins = new Set(["https://mrrunewinger-lgtm.github.io", "https://purra-golf-api.ruwi60.workers.dev", "https://purra-cup-sync.ruwi60.workers.dev", "https://purra-golf-cup-v2-test.pages.dev"]);

function validPlayers(players) {
  return Array.isArray(players) && players.every(player =>
    player && typeof player.id === 'string' && /^[a-zA-Z0-9_-]+$/.test(player.id) &&
    typeof player.name === 'string' && Number.isFinite(Number(player.hcp)) &&
    Array.isArray(player.rounds) && player.rounds.length <= 10 &&
    player.rounds.every(strokes => Number.isInteger(strokes) && strokes >= 0)
  ) && new Set(players.map(player => player.id)).size === players.length;
}

function normalizeBackup(data) {
  
  const tournaments = data?.tournaments;
  if (!Array.isArray(tournaments) || !tournaments.length ||
      !tournaments.every(tournament => tournament && typeof tournament.id === 'string' &&
        tournament.id && typeof tournament.name === 'string' && tournament.name.trim() &&
        validPlayers(tournament.players)) ||
      new Set(tournaments.map(tournament => tournament.id)).size !== tournaments.length ||
      !tournaments.some(tournament => tournament.id === data.activeId)) {
    throw new Error('Ugyldig sikkerhetskopi');
  }
  return {activeId: data.activeId, tournaments: tournaments.map(({id,name,players})=>({
    id, name, players: players.map(({id,name,hcp,rounds})=>({id,name,hcp:Number(hcp),rounds}))
  }))};
}


async function cupApi(request, env) {
  const origin = request.headers.get("Origin");
  const cors = { ...headers, Vary: "Origin" };
  if (origins.has(origin)) cors["Access-Control-Allow-Origin"] = origin;
  const reply = (value, status = 200) => Response.json(value, { status, headers: cors });
  try {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: {
      ...cors, "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS"
    } });
    if (request.method === "GET") {
      const row = await env.DB.prepare("SELECT data, updated_at FROM cup_state WHERE id = 1").first();
      return reply(row ? { state: normalizeBackup(JSON.parse(row.data)), revision: row.updated_at } : { state: null, revision: null });
    }
    if (!["POST","PUT"].includes(request.method)) return reply({},405);
    if (!env.ADMIN_PASSWORD) return reply({ code: "admin_unconfigured" },503);
    if (request.headers.get("Authorization") !== "Bearer " + encodeURIComponent(env.ADMIN_PASSWORD)) return reply({},401);
    if (request.method === "POST") return reply({ admin: true });
    const raw = await request.text();
    if (raw.length > 1000000) return reply({},413);
    let body, state;
    try { body = JSON.parse(raw); state = normalizeBackup(body.state); } catch { return reply({},400); }
    const revision = new Date().toISOString();
    const next = revision === body.revision ? new Date(Date.parse(revision)+1).toISOString() : revision;
    const data = JSON.stringify(state);
    const query = body.revision === null
      ? env.DB.prepare("INSERT INTO cup_state(id,data,updated_at) VALUES(1,?,?) ON CONFLICT(id) DO NOTHING").bind(data,next)
      : env.DB.prepare("UPDATE cup_state SET data=?, updated_at=? WHERE id=1 AND updated_at=?").bind(data,next,body.revision);
    const result = await query.run();
    return result.meta.changes === 1 ? reply({ revision: next }) : reply({},409);
  } catch { return reply({},503); }
}

async function stablefordApi(request, env) {
  const origin = request.headers.get('Origin');
  const cors = {...headers, Vary:'Origin'};
  if (origins.has(origin)) cors['Access-Control-Allow-Origin'] = origin;
  const reply = (data,status=200) => Response.json(data,{status,headers:cors});
  if (request.method === 'OPTIONS') return new Response(null,{status:204,headers:{
    ...cors,'Access-Control-Allow-Headers':'Authorization, Content-Type','Access-Control-Allow-Methods':'GET, PUT, DELETE, OPTIONS'
  }});
  if (!['GET','PUT','DELETE'].includes(request.method)) return reply({},405);
  try {
    if (request.method !== 'GET' && (!env.ADMIN_PASSWORD || request.headers.get('Authorization') !== 'Bearer '+encodeURIComponent(env.ADMIN_PASSWORD))) return reply({},401);
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS stableford_rounds (id TEXT PRIMARY KEY, data TEXT NOT NULL)').run();
    if (request.method === 'GET') {
      const {results} = await env.DB.prepare('SELECT data FROM stableford_rounds ORDER BY rowid DESC').all();
      return reply({rounds:results.map(row=>JSON.parse(row.data))});
    }
    const raw = await request.text();
    if (raw.length > 200000) return reply({},413);
    if (request.method === 'DELETE') {
      let ids;
      try { ids = JSON.parse(raw).ids; } catch { return reply({},400); }
      if (!Array.isArray(ids) || !ids.length || ids.length > 50 ||
          ids.some(id => typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id))) return reply({},400);
      const placeholders = ids.map(() => '?').join(',');
      await env.DB.prepare('DELETE FROM stableford_rounds WHERE id IN (' + placeholders + ')').bind(...ids).run();
      return reply({deleted:true});
    }
    let rounds;
    try { rounds = JSON.parse(raw).rounds; } catch { return reply({},400); }
    if (!Array.isArray(rounds) || !rounds.length || rounds.length>50 || rounds.some(r=>
      !r || typeof r.id!=='string' || !/^[a-f0-9-]{36}$/.test(r.id) ||
      typeof r.name!=='string' || !r.name.trim() || typeof r.course!=='string' ||
      typeof r.tee!=='string' || !Number.isInteger(r.points) || r.played!==18 ||
      !Array.isArray(r.holes) || r.holes.length!==18 || !r.holes.every(h=>h && Number.isInteger(h.g) && h.g>=0)
    )) return reply({},400);
    await env.DB.batch(rounds.map(r=>env.DB.prepare('INSERT INTO stableford_rounds(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').bind(r.id,JSON.stringify(r))));
    return reply({saved:true});
  } catch {return reply({},503);}
}

function normalizeCourse(course) {
  if (!course || !['country', 'course', 'tee'].every(key =>
    typeof course[key] === 'string' && course[key].length <= 200
  )) return null;
  const { country, course: name, tee } = Object.fromEntries(
    ['country', 'course', 'tee'].map(key => [key, course[key].trim()])
  );
  if (!name || !tee || !Array.isArray(course.holes) || course.holes.length !== 18) return null;
  if (!course.holes.every(hole => hole && Number.isInteger(hole.par) && hole.par >= 3 && hole.par <= 6 &&
    Number.isInteger(hole.si) && hole.si >= 1 && hole.si <= 18) ||
    new Set(course.holes.map(hole => hole.si)).size !== 18) return null;
  const slope = Number(course.slope);
  const cr = Number(course.cr);
  const unrated = course.slope === '' && course.cr === '';
  if (!unrated && (!Number.isInteger(slope) || slope < 55 || slope > 155 || !Number.isFinite(cr) || cr <= 0)) return null;
  return { country, course: name, tee, slope: unrated ? '' : slope, cr: unrated ? '' : cr,
    holes: course.holes.map(({ par, si }) => ({ par, si })) };
}

async function coursesApi(request, env) {
  const origin = request.headers.get('Origin');
  const cors = { ...headers, Vary: 'Origin' };
  if (origins.has(origin)) cors['Access-Control-Allow-Origin'] = origin;
  const reply = (data, status = 200) => Response.json(data, { status, headers: cors });
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: {
    ...cors, 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, PUT, DELETE, OPTIONS'
  } });
  if (!['GET', 'PUT', 'DELETE'].includes(request.method)) return reply({}, 405);
  if (request.method !== 'GET' && (!env.ADMIN_PASSWORD ||
    request.headers.get('Authorization') !== 'Bearer ' + encodeURIComponent(env.ADMIN_PASSWORD))) return reply({}, 401);
  try {
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS stableford_courses (id TEXT PRIMARY KEY, data TEXT NOT NULL)').run();
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS stableford_course_aliases (id TEXT PRIMARY KEY, alias TEXT NOT NULL)').run();
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS stableford_deleted_courses (id TEXT PRIMARY KEY)').run();
    if (request.method === 'GET') {
      const { results } = await env.DB.prepare('SELECT data FROM stableford_courses ORDER BY id').all();
      const { results: aliases } = await env.DB.prepare('SELECT id, alias FROM stableford_course_aliases').all();
      const { results: deleted } = await env.DB.prepare('SELECT id FROM stableford_deleted_courses').all();
      return reply({ courses: results.map(row => JSON.parse(row.data)), aliases, deleted: deleted.map(row => row.id) });
    }
    const raw = await request.text();
    if (raw.length > 200000) return reply({}, 413);
    let body;
    try { body = JSON.parse(raw); } catch { return reply({}, 400); }
    if (request.method === 'DELETE') {
      const c = body?.course;
      if (!c || typeof c.country !== 'string' || c.country.length > 200 ||
          typeof c.course !== 'string' || !c.course.trim() || c.course.length > 200) return reply({}, 400);
      const id = JSON.stringify([c.country, c.course].map(v => v.trim().toLowerCase()));
      const { results } = await env.DB.prepare('SELECT id, data FROM stableford_courses').all();
      const matches = results.filter(row => {
        const r = JSON.parse(row.data);
        return JSON.stringify([r.country, r.course].map(v => String(v || '').trim().toLowerCase())) === id;
      });
      if (!matches.length) return reply({}, 404);
      await env.DB.batch([
        ...matches.map(row => env.DB.prepare('DELETE FROM stableford_courses WHERE id=?').bind(row.id)),
        env.DB.prepare('DELETE FROM stableford_course_aliases WHERE id=?').bind(id),
        env.DB.prepare('INSERT OR IGNORE INTO stableford_deleted_courses(id) VALUES(?)').bind(id)
      ]);
      return reply({ deleted: true, count: matches.length });
    }
    if (!Array.isArray(body?.courses) || body.courses.length > 50 || (!body.courses.length && !body.alias)) return reply({}, 400);
    const courses = body.courses.map(normalizeCourse);
    if (courses.some(course => !course)) return reply({}, 400);
    const conflict = body.importExisting === true ? 'DO NOTHING' : 'DO UPDATE SET data=excluded.data';
    const statements = courses.map(course => {
      const id = JSON.stringify([course.country, course.course, course.tee].map(value => value.toLowerCase()));
      return env.DB.prepare('INSERT INTO stableford_courses(id,data) VALUES(?,?) ON CONFLICT(id) ' + conflict)
        .bind(id, JSON.stringify(course));
    });
    for (const course of courses) {
      const id = JSON.stringify([course.country, course.course].map(v => v.toLowerCase()));
      statements.push(env.DB.prepare('DELETE FROM stableford_deleted_courses WHERE id=?').bind(id));
    }
    if (body.alias !== undefined) {
      const a = body.alias;
      if (!a || !['country','course','alias'].every(k => typeof a[k] === 'string') ||
          a.country.length > 200 || !a.course.trim() || a.course.length > 200 || a.alias.length > 40) return reply({},400);
      const id = JSON.stringify([a.country,a.course].map(v=>v.trim().toLowerCase()));
      const alias = a.alias.trim();
      statements.push(alias
        ? env.DB.prepare('INSERT INTO stableford_course_aliases(id,alias) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET alias=excluded.alias').bind(id,alias)
        : env.DB.prepare('DELETE FROM stableford_course_aliases WHERE id=?').bind(id));
    }
    await env.DB.batch(statements);
    return reply({ saved: true });
  } catch { return reply({}, 503); }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/courses') return coursesApi(request, env);
    if (url.pathname === '/api/stableford') return stablefordApi(request,env);
    if (url.pathname === '/api/state') return cupApi(request, env);
    try {
      if (request.method === "GET" && url.pathname === "/health") {
        await env.DB.prepare("SELECT id, data, updated_at FROM cup_state LIMIT 0").all();
        return Response.json({ database: "ok" }, { headers });
      }
      if (url.pathname !== "/proverunde") return new Response("Ukjent side", { status: 404 });
      if (request.method === "POST") {
        if (!env.ADMIN_PASSWORD) return new Response("Sett ADMIN_PASSWORD i Cloudflare først.", { status: 503, headers });
        if (request.headers.get("Origin") !== url.origin) return new Response("Avvist", { status: 403 });
        const form = await request.formData();
        if (form.get("password") !== env.ADMIN_PASSWORD) return new Response("Feil administratorpassord", { status: 403, headers });
        await env.DB.batch([
          env.DB.prepare("CREATE TABLE IF NOT EXISTS sync_test_round (id INTEGER PRIMARY KEY, gross INTEGER NOT NULL, handicap INTEGER NOT NULL)"),
          env.DB.prepare("INSERT OR IGNORE INTO sync_test_round (id, gross, handicap) VALUES (1, 95, 18)")
        ]);
        return Response.redirect(url.href, 303);
      }
      if (request.method !== "GET") return new Response("Avvist", { status: 405 });
      const exists = await env.DB.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='sync_test_round'").first();
      const row = exists && await env.DB.prepare("SELECT gross, handicap FROM sync_test_round WHERE id=1").first();
      const body = row
        ? '<p>Lagret i D1</p><p>Brutto ' + Number(row.gross) + ' · Handicap ' + Number(row.handicap) + ' · Netto ' + (row.gross-row.handicap) + '</p>'
        : '<p>95 bruttoslag · Handicap 18</p><form method="post"><label>Administratorpassord <input type="password" name="password" required></label><p><button>Lagre prøverunde</button></p></form>';
      return new Response('<!doctype html><html lang="no"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Purra prøverunde</title><main><h1>Purra prøverunde</h1>' + body + '</main></html>', { headers: { ...headers, "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; form-action 'self'; frame-ancestors 'none'" } });
    } catch {
      return Response.json({ database: "unavailable" }, { status: 503, headers });
    }
  }
};
