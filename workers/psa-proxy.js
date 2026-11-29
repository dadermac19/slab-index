// Optional live cert lookup: a Cloudflare Worker that keeps the PSA token server-side.
// Deploy: create a free Cloudflare account, `npx wrangler deploy workers/psa-proxy.js --name slab-psa`,
// then `npx wrangler secret put PSA_TOKEN`. Point the app at https://slab-psa.<you>.workers.dev/cert/<number>.
const ALLOW = ['https://dadermac19.github.io'];
export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    const cors = { 'Access-Control-Allow-Origin': ALLOW.includes(origin) ? origin : ALLOW[0], 'Vary': 'Origin' };
    const m = new URL(req.url).pathname.match(/^\/cert\/(\d{6,10})$/);
    if (!m) return new Response('Not found', { status: 404, headers: cors });
    const cache = caches.default, key = new Request(req.url);
    const hit = await cache.match(key); if (hit) return hit;
    const r = await fetch(`https://api.psacard.com/publicapi/cert/GetByCertNumber/${m[1]}`, { headers: { Authorization: `bearer ${env.PSA_TOKEN}` } });
    const res = new Response(await r.text(), { status: r.status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=604800' } });
    if (r.ok) await cache.put(key, res.clone());
    return res;
  },
};
