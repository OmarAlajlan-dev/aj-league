const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const ROOT_DIR = path.resolve(__dirname);
const PUBLIC_DIR = path.resolve(__dirname, 'public');

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

// In-memory TTL cache for fixed-allowlist Fantasy Premier League API endpoints
const fplCache = new Map();

async function fetchUpstreamFplJson(cacheKey, upstreamUrl, ttlMs, forceRefresh = false) {
  const now = Date.now();
  const cached = fplCache.get(cacheKey);
  if (!forceRefresh && cached && now - cached.fetchedAt < ttlMs) {
    return cached.payload;
  }

  try {
    const upstreamRes = await fetch(upstreamUrl, {
      headers: {
        'User-Agent': 'AjLeaguePrediction/1.0 (+https://fantasy.premierleague.com)',
        'Accept': 'application/json'
      },
      signal: AbortSignal.timeout(10000)
    });

    if (!upstreamRes.ok) {
      throw new Error(`FPL upstream HTTP ${upstreamRes.status}`);
    }

    const payload = await upstreamRes.text();
    // Validate JSON before caching
    JSON.parse(payload);
    fplCache.set(cacheKey, { payload, fetchedAt: now });
    return payload;
  } catch (err) {
    if (cached) {
      return cached.payload;
    }
    throw err;
  }
}

function resolveSafePath(baseDir, relPath) {
  const normalizedRel = path.normalize(relPath).replace(/^([/\\]|(\.\.[/\\]))+/, '');
  const resolved = path.resolve(baseDir, normalizedRel);
  if (resolved !== baseDir && !resolved.startsWith(baseDir + path.sep)) {
    return null;
  }
  return resolved;
}

http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
  const cleanPath = decodeURIComponent(reqUrl.pathname);

  // ==================== BUILT-IN FPL API PROXY (FIXED ALLOWLIST) ====================
  if (req.method === 'OPTIONS' && cleanPath.startsWith('/api/fpl/')) {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    });
    res.end();
    return;
  }

  if (req.method === 'GET' && cleanPath === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, timestamp: new Date().toISOString() }));
    return;
  }

  if (req.method === 'GET' && cleanPath === '/api/fpl/bootstrap') {
    const forceRefresh = reqUrl.searchParams.get('refresh') === '1';
    try {
      const jsonText = await fetchUpstreamFplJson(
        'bootstrap',
        'https://fantasy.premierleague.com/api/bootstrap-static/',
        5 * 60 * 1000,
        forceRefresh
      );
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': forceRefresh ? 'no-store' : 'public, max-age=120'
      });
      res.end(jsonText);
    } catch (err) {
      res.writeHead(502, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*'
      });
      res.end(JSON.stringify({ error: 'Upstream PL bootstrap API unavailable' }));
    }
    return;
  }

  if (req.method === 'GET' && cleanPath === '/api/fpl/fixtures') {
    const eventParam = reqUrl.searchParams.get('event');
    const forceRefresh = reqUrl.searchParams.get('refresh') === '1';
    let upstreamUrl = 'https://fantasy.premierleague.com/api/fixtures/';
    let cacheKey = 'fixtures_all';

    if (eventParam !== null && eventParam !== '') {
      if (!/^([1-9]|[12][0-9]|3[0-8])$/.test(eventParam)) {
        res.writeHead(400, {
          'Content-Type': 'application/json; charset=utf-8',
          'Access-Control-Allow-Origin': '*'
        });
        res.end(JSON.stringify({ error: 'Invalid event parameter (must be 1..38)' }));
        return;
      }
      upstreamUrl = `https://fantasy.premierleague.com/api/fixtures/?event=${eventParam}`;
      cacheKey = `fixtures_ev_${eventParam}`;
    }

    try {
      const jsonText = await fetchUpstreamFplJson(cacheKey, upstreamUrl, 45 * 1000, forceRefresh);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': forceRefresh ? 'no-store' : 'public, max-age=30'
      });
      res.end(jsonText);
    } catch (err) {
      res.writeHead(502, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*'
      });
      res.end(JSON.stringify({ error: 'Upstream PL fixtures API unavailable' }));
    }
    return;
  }

  const liveMatch = cleanPath.match(/^\/api\/fpl\/event\/([1-9]|[12][0-9]|3[0-8])\/live$/);
  if (req.method === 'GET' && liveMatch) {
    const gwNum = liveMatch[1];
    const forceRefresh = reqUrl.searchParams.get('refresh') === '1';
    const upstreamUrl = `https://fantasy.premierleague.com/api/event/${gwNum}/live/`;
    const cacheKey = `event_live_${gwNum}`;

    try {
      const jsonText = await fetchUpstreamFplJson(cacheKey, upstreamUrl, 30 * 1000, forceRefresh);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': forceRefresh ? 'no-store' : 'public, max-age=20'
      });
      res.end(jsonText);
    } catch (err) {
      res.writeHead(502, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*'
      });
      res.end(JSON.stringify({ error: `Upstream PL event ${gwNum} live API unavailable` }));
    }
    return;
  }

  const shirtMatch = cleanPath.match(/^\/api\/fpl\/shirt\/([0-9]{1,4}(?:_1)?)$/);
  if (req.method === 'GET' && shirtMatch) {
    const shirtKey = shirtMatch[1];
    const cacheKey = `shirt_${shirtKey}`;
    const now = Date.now();
    const cached = fplCache.get(cacheKey);
    if (cached && now - cached.fetchedAt < 24 * 60 * 60 * 1000) {
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=86400'
      });
      res.end(cached.buffer);
      return;
    }

    const upstreamUrl = `https://fantasy.premierleague.com/dist/img/shirts/standard/shirt_${shirtKey}-66.png`;
    try {
      const upstreamRes = await fetch(upstreamUrl, {
        headers: {
          'User-Agent': 'AjLeaguePrediction/1.0 (+https://fantasy.premierleague.com)',
          'Accept': 'image/png,image/*;q=0.8'
        },
        signal: AbortSignal.timeout(8000)
      });
      if (!upstreamRes.ok) {
        throw new Error(`FPL shirt HTTP ${upstreamRes.status}`);
      }
      const arrBuf = await upstreamRes.arrayBuffer();
      const buffer = Buffer.from(arrBuf);
      fplCache.set(cacheKey, { buffer, fetchedAt: now });
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=86400'
      });
      res.end(buffer);
    } catch (err) {
      if (cached?.buffer) {
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'public, max-age=3600'
        });
        res.end(cached.buffer);
        return;
      }
      res.writeHead(404);
      res.end('Shirt Not Found');
    }
    return;
  }

  // ==================== STATIC ASSET SERVING ====================
  const targetRel = cleanPath === '/' ? 'index.html' : cleanPath;
  const primaryPath = resolveSafePath(ROOT_DIR, targetRel);
  const publicPath = resolveSafePath(PUBLIC_DIR, targetRel);
  const ext = path.extname(targetRel).toLowerCase();

  const serveFile = (targetPath, onMissing) => {
    if (!targetPath) {
      onMissing();
      return;
    }
    fs.readFile(targetPath, (err, content) => {
      if (err) {
        onMissing();
      } else {
        res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'application/octet-stream' });
        res.end(content);
      }
    });
  };

  serveFile(primaryPath, () => {
    serveFile(publicPath, () => {
      if (ext && ext !== '.html') {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      fs.readFile(path.join(ROOT_DIR, 'index.html'), (err2, indexContent) => {
        if (err2) {
          res.writeHead(500);
          res.end('Server Error');
        } else {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(indexContent);
        }
      });
    });
  });
}).listen(PORT, '0.0.0.0', () => {
  console.log(`Server running on http://0.0.0.0:${PORT}`);
});