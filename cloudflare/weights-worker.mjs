const path = '/api/weights';
const origin = 'https://mrrunewinger-lgtm.github.io';
const authEndpoint = 'https://purra-cup-sync.ruwi60.workers.dev/api/state';

function reply(body, status = 200) {
  const headers = {
    'Access-Control-Allow-Origin': origin,
    'Cache-Control': 'no-store'
  };
  return body === null ? new Response(null, {status, headers}) : Response.json(body, {status, headers});
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== path) return reply({error: 'Not found'}, 404);
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type',
          'Cache-Control': 'no-store'
        }
      });
    }
    if (request.method !== 'GET' && request.method !== 'PUT') {
      return reply({error: 'Method not allowed'}, 405);
    }
    const authorization = request.headers.get('Authorization');
    if (!authorization?.startsWith('Bearer ')) return reply({error: 'Unauthorized'}, 401);

    try {
      const verification = await env.CUP_SYNC.fetch(authEndpoint, {
        method: 'POST', headers: {Authorization: authorization}
      });
      if (verification.status === 401 || verification.status === 403) {
        return reply({error: 'Unauthorized'}, 401);
      }
      if (!verification.ok) return reply({error: 'Authentication unavailable'}, 503);

      const playerId = url.searchParams.get('playerId');
      if (!playerId || !/^[a-zA-Z0-9_-]{1,128}$/.test(playerId)) {
        return reply({error: 'Invalid player ID'}, 400);
      }

      const write = request.method === 'PUT';
      const measurement = write ? await request.json().catch(() => null) : null;
      if (write && (!Number.isInteger(measurement?.year) || measurement.year < 1900 ||
          measurement.year > 9999 || !Number.isInteger(measurement.tenths) ||
          measurement.tenths < 1 || measurement.tenths > 10000)) {
        return reply({error: 'Invalid year or weight'}, 400);
      }

      const statements = [env.DB.prepare(
        'CREATE TABLE IF NOT EXISTS player_weights (' +
        'player_id TEXT NOT NULL, year INTEGER NOT NULL, tenths INTEGER NOT NULL, ' +
        'PRIMARY KEY (player_id, year))'
      )];
      if (write) {
        statements.push(env.DB.prepare(
          'INSERT INTO player_weights (player_id, year, tenths) VALUES (?, ?, ?) ' +
          'ON CONFLICT (player_id, year) DO UPDATE SET tenths = excluded.tenths'
        ).bind(playerId, measurement.year, measurement.tenths));
      }
      statements.push(env.DB.prepare(
        'SELECT year, tenths FROM player_weights WHERE player_id = ? ORDER BY year'
      ).bind(playerId));
      const results = await env.DB.batch(statements);
      return reply({measurements: results.at(-1).results});
    } catch {
      return reply({error: 'Weight history unavailable'}, 503);
    }
  }
};
