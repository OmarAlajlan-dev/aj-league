const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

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
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8'
};

const compressibleExts = new Set(['.html', '.js', '.css', '.json', '.svg', '.webmanifest', '']);

const NO_CACHE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
  'Pragma': 'no-cache',
  'Expires': '0',
  'Surrogate-Control': 'no-store',
  'CDN-Cache-Control': 'no-store'
};

// In-memory TTL cache, pre-gzipped buffers & in-flight request coalescing for FPL API + static files
const fplCache = new Map();
const inFlightFplFetches = new Map();
const staticFileCache = new Map();

function getIndexVersionTag() {
  try {
    const stat = fs.statSync(path.join(ROOT_DIR, 'index.html'));
    return `${Math.floor(stat.mtimeMs)}-${stat.size}`;
  } catch {
    return '1';
  }
}

function acceptsGzip(req) {
  const enc = String(req.headers['accept-encoding'] || '').toLowerCase();
  return enc.includes('gzip');
}

function sendBufferResponse(req, res, statusCode, headers, rawBuf, gzipBuf = null) {
  const finalHeaders = { ...headers };
  const isHead = req.method === 'HEAD';
  if (acceptsGzip(req) && rawBuf.length >= 256) {
    try {
      const compressed = gzipBuf || zlib.gzipSync(rawBuf, { level: 6 });
      finalHeaders['Content-Encoding'] = 'gzip';
      finalHeaders['Vary'] = 'Accept-Encoding';
      finalHeaders['Content-Length'] = compressed.length;
      res.writeHead(statusCode, finalHeaders);
      res.end(isHead ? undefined : compressed);
      return;
    } catch {
      // Fall back to uncompressed buffer
    }
  }
  finalHeaders['Content-Length'] = rawBuf.length;
  res.writeHead(statusCode, finalHeaders);
  res.end(isHead ? undefined : rawBuf);
}

function compactBootstrapJson(boot) {
  return JSON.stringify({
    teams: (boot.teams || []).map(t => ({
      id: Number(t.id),
      code: Number(t.code || 0),
      name: String(t.name || ''),
      short_name: String(t.short_name || ''),
      strength: Number(t.strength || 3)
    })),
    events: (boot.events || []).map(e => ({
      id: Number(e.id),
      name: String(e.name || ''),
      deadline_time: e.deadline_time || null,
      finished: Boolean(e.finished),
      is_current: Boolean(e.is_current),
      is_next: Boolean(e.is_next)
    })),
    elements: (boot.elements || []).map(el => ({
      id: Number(el.id),
      web_name: String(el.web_name || ''),
      first_name: String(el.first_name || ''),
      second_name: String(el.second_name || ''),
      team: Number(el.team),
      team_code: Number(el.team_code || 0),
      element_type: Number(el.element_type || 3),
      now_cost: Number(el.now_cost || 45),
      total_points: Number(el.total_points || 0),
      event_points: Number(el.event_points || 0),
      minutes: Number(el.minutes || 0),
      status: String(el.status || 'a'),
      chance_of_playing_next_round: el.chance_of_playing_next_round ?? null,
      news: String(el.news || ''),
      expected_goals: String(el.expected_goals ?? '0'),
      expected_assists: String(el.expected_assists ?? '0'),
      expected_goal_involvements: String(el.expected_goal_involvements ?? '0'),
      expected_goals_conceded: String(el.expected_goals_conceded ?? '0'),
      goals_scored: Number(el.goals_scored || 0),
      assists: Number(el.assists || 0),
      clean_sheets: Number(el.clean_sheets || 0)
    }))
  });
}

function compactFixturesArray(fixs) {
  const statKeep = new Set(['goals_scored', 'own_goals', 'assists', 'bonus', 'bps', 'defensive_contribution']);
  return (fixs || []).slice(0, 420).map(f => ({
    id: Number(f.id),
    event: f.event !== null && f.event !== undefined ? Number(f.event) : null,
    kickoff_time: f.kickoff_time || null,
    team_h: Number(f.team_h),
    team_a: Number(f.team_a),
    team_h_score: f.team_h_score !== null && f.team_h_score !== undefined ? Number(f.team_h_score) : null,
    team_a_score: f.team_a_score !== null && f.team_a_score !== undefined ? Number(f.team_a_score) : null,
    started: Boolean(f.started),
    finished: Boolean(f.finished),
    finished_provisional: Boolean(f.finished_provisional),
    minutes: Number(f.minutes || 0),
    team_h_difficulty: Number(f.team_h_difficulty || 3),
    team_a_difficulty: Number(f.team_a_difficulty || 3),
    stats: (Array.isArray(f.stats) ? f.stats : [])
      .filter(s => s && statKeep.has(s.identifier))
      .map(s => ({
        identifier: String(s.identifier),
        h: Array.isArray(s.h) ? s.h.map(x => ({ element: Number(x.element), value: Number(x.value) })) : [],
        a: Array.isArray(s.a) ? s.a.map(x => ({ element: Number(x.element), value: Number(x.value) })) : []
      }))
  }));
}

function compactFixturesJson(fixs) {
  return JSON.stringify(compactFixturesArray(fixs));
}

function compactLiveObj(liveData) {
  const active = (liveData?.elements || [])
    .filter(el => {
      const s = el?.stats || {};
      return Number(s.minutes || 0) > 0 || Number(s.total_points || 0) !== 0;
    })
    .slice(0, 1000)
    .map(el => {
      const s = el.stats || {};
      return {
        id: Number(el.id),
        stats: {
          minutes: Number(s.minutes || 0),
          total_points: Number(s.total_points || 0),
          goals_scored: Number(s.goals_scored || 0),
          assists: Number(s.assists || 0),
          clean_sheets: Number(s.clean_sheets || 0),
          saves: Number(s.saves || 0),
          bonus: Number(s.bonus || 0),
          bps: Number(s.bps || 0),
          defensive_contribution: Number(s.defensive_contribution || 0)
        }
      };
    });
  return { elements: active };
}

function compactLiveJson(liveData) {
  return JSON.stringify(compactLiveObj(liveData));
}

function buildFplCacheEntry(payloadStr, compactBuilder = null) {
  const parsed = JSON.parse(payloadStr);
  const rawBuf = Buffer.from(payloadStr, 'utf8');
  const gzipBuf = zlib.gzipSync(rawBuf, { level: 6 });
  let compactBuf = null;
  let compactGzipBuf = null;
  if (compactBuilder) {
    const compactStr = compactBuilder(parsed);
    compactBuf = Buffer.from(compactStr, 'utf8');
    compactGzipBuf = zlib.gzipSync(compactBuf, { level: 6 });
  }
  return {
    parsed,
    rawBuf,
    gzipBuf,
    compactBuf,
    compactGzipBuf,
    fetchedAt: Date.now()
  };
}

function pickFplBuffers(entry, compact, compactBuilder) {
  if (compact && compactBuilder) {
    if (!entry.compactBuf) {
      const compactStr = compactBuilder(entry.parsed || JSON.parse(entry.rawBuf.toString('utf8')));
      entry.compactBuf = Buffer.from(compactStr, 'utf8');
      entry.compactGzipBuf = zlib.gzipSync(entry.compactBuf, { level: 6 });
    }
    return { rawBuf: entry.compactBuf, gzipBuf: entry.compactGzipBuf };
  }
  return { rawBuf: entry.rawBuf, gzipBuf: entry.gzipBuf };
}

async function fetchUpstreamFplEntry(cacheKey, upstreamUrl, ttlMs, forceRefresh = false, { compactBuilder = null } = {}) {
  const now = Date.now();
  const cached = fplCache.get(cacheKey);
  const minForceFloorMs = cacheKey === 'bootstrap' ? 30 * 1000 : (cacheKey === 'fixtures_all' ? 20 * 1000 : 8 * 1000);
  const withinNormalTtl = !forceRefresh && cached && (now - cached.fetchedAt < ttlMs);
  const withinForceFloor = forceRefresh && cached && (now - cached.fetchedAt < minForceFloorMs);

  if (withinNormalTtl || withinForceFloor) {
    return cached;
  }

  let pending = inFlightFplFetches.get(cacheKey);
  if (!pending) {
    pending = (async () => {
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
        const entry = buildFplCacheEntry(payload, compactBuilder);
        fplCache.set(cacheKey, entry);
        return entry;
      } catch (err) {
        if (cached) {
          return cached;
        }
        throw err;
      } finally {
        inFlightFplFetches.delete(cacheKey);
      }
    })();
    inFlightFplFetches.set(cacheKey, pending);
  }

  return pending;
}

async function fetchUpstreamFplBuffers(cacheKey, upstreamUrl, ttlMs, forceRefresh = false, { compact = false, compactBuilder = null } = {}) {
  const entry = await fetchUpstreamFplEntry(cacheKey, upstreamUrl, ttlMs, forceRefresh, { compactBuilder });
  return pickFplBuffers(entry, compact, compactBuilder);
}

// Background cache pre-warmer & active matchday updater so client openings & refreshes hit RAM in <2ms
let warmerTimer = null;
let lastWarmLiveCheckAt = 0;

// Firestore shared fplCache sync so external Safari/Home Screen users get 1-minute live updates even without Studio tabs open
const SERVER_LEAGUE_ID = 'aj_league_26_27';
const firestoreCacheSyncState = new Map();
let cachedFirebaseConfig = undefined;

function getFirebaseConfigSafe() {
  if (cachedFirebaseConfig !== undefined) return cachedFirebaseConfig;
  try {
    const raw = fs.readFileSync(path.join(ROOT_DIR, 'firebase-applet-config.json'), 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed?.projectId && parsed?.firestoreDatabaseId && parsed?.apiKey) {
      cachedFirebaseConfig = parsed;
      return cachedFirebaseConfig;
    }
  } catch {
    // No firebase config present
  }
  cachedFirebaseConfig = null;
  return null;
}

function encodeFirestoreValue(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return { integerValue: '0' };
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map(encodeFirestoreValue) } };
  }
  if (typeof val === 'object') {
    const fields = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) fields[k] = encodeFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function decodeFirestoreValue(val) {
  if (!val || typeof val !== 'object') return null;
  if ('stringValue' in val) return String(val.stringValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('nullValue' in val) return null;
  if ('arrayValue' in val) {
    return Array.isArray(val.arrayValue?.values) ? val.arrayValue.values.map(decodeFirestoreValue) : [];
  }
  if ('mapValue' in val) {
    const out = {};
    for (const [k, v] of Object.entries(val.mapValue?.fields || {})) {
      out[k] = decodeFirestoreValue(v);
    }
    return out;
  }
  return null;
}

function computeServerFplSignature(kind, compactPayload) {
  if (!compactPayload) return '';
  if (kind === 'bootstrap') {
    const evSig = (compactPayload.events || []).map(e => `${e.id}:${e.finished ? 1 : 0}${e.is_current ? 1 : 0}${e.is_next ? 1 : 0}`).join(',');
    const ptsSum = (compactPayload.elements || []).reduce((s, el) => s + Number(el.total_points || 0) + Number(el.now_cost || 0), 0);
    return `b:${evSig}:${ptsSum}`;
  }
  if (kind === 'fixtures') {
    return 'f:' + (compactPayload.fixtures || []).map(f => `${f.id}:${f.started ? 1 : 0}${f.finished ? 1 : 0}${f.finished_provisional ? 1 : 0}:${f.minutes || 0}:${f.team_h_score ?? '-'}-${f.team_a_score ?? '-'}`).join('|');
  }
  if (kind === 'live') {
    return 'l:' + (compactPayload.elements || []).map(el => `${el.id}:${el.stats?.minutes || 0}:${el.stats?.total_points || 0}:${el.stats?.bonus || 0}`).join('|');
  }
  return '';
}

async function syncFplCacheDocToFirestore(kind, gwNumber, compactPayload, cooldownMs = 60 * 1000) {
  const cfg = getFirebaseConfigSafe();
  if (!cfg || !compactPayload) return;
  const cacheId = kind === 'live' ? `live_gw${gwNumber}` : kind;
  const sig = computeServerFplSignature(kind, compactPayload);
  if (!sig) return;

  const now = Date.now();
  let tracker = firestoreCacheSyncState.get(cacheId);
  const docPath = `projects/${cfg.projectId}/databases/${cfg.firestoreDatabaseId}/documents/leagues/${SERVER_LEAGUE_ID}/fplCache/${cacheId}`;
  const docUrl = `https://firestore.googleapis.com/v1/${docPath}?key=${encodeURIComponent(cfg.apiKey)}`;

  if (!tracker) {
    try {
      const getRes = await fetch(docUrl, { signal: AbortSignal.timeout(5000) });
      if (getRes.ok) {
        const json = await getRes.json();
        const existingPayload = json?.fields?.payload ? decodeFirestoreValue(json.fields.payload) : null;
        const existingSyncedAtMs = Number(json?.fields?.syncedAtMs ? decodeFirestoreValue(json.fields.syncedAtMs) : 0);
        const existingSig = existingPayload ? computeServerFplSignature(kind, existingPayload) : '';
        tracker = { exists: true, sig: existingSig, syncedAtMs: existingSyncedAtMs, lastWriteAt: existingSyncedAtMs };
      } else {
        tracker = { exists: false, sig: '', syncedAtMs: 0, lastWriteAt: 0 };
      }
    } catch {
      return;
    }
    firestoreCacheSyncState.set(cacheId, tracker);
  }

  if (tracker.sig === sig) return;
  if (now - tracker.lastWriteAt < cooldownMs || now - tracker.syncedAtMs < cooldownMs) return;

  const syncedAtMs = Math.max(now, tracker.syncedAtMs + 1);
  const commitUrl = `https://firestore.googleapis.com/v1/projects/${cfg.projectId}/databases/${cfg.firestoreDatabaseId}/documents:commit?key=${encodeURIComponent(cfg.apiKey)}`;

  const writes = [];
  if (tracker.exists) {
    writes.push({
      update: {
        name: docPath,
        fields: {
          payload: encodeFirestoreValue(compactPayload),
          syncedAtMs: encodeFirestoreValue(syncedAtMs),
          updatedByUid: encodeFirestoreValue('guest_server_warmer')
        }
      },
      updateMask: { fieldPaths: ['payload', 'syncedAtMs', 'updatedByUid'] },
      currentDocument: { exists: true }
    });
    writes.push({
      transform: {
        document: docPath,
        fieldTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }]
      }
    });
  } else {
    writes.push({
      update: {
        name: docPath,
        fields: {
          kind: encodeFirestoreValue(kind),
          gwNumber: encodeFirestoreValue(gwNumber ?? null),
          syncedAtMs: encodeFirestoreValue(syncedAtMs),
          payload: encodeFirestoreValue(compactPayload),
          isPublicLeague: encodeFirestoreValue(true),
          updatedByUid: encodeFirestoreValue('guest_server_warmer')
        }
      },
      currentDocument: { exists: false }
    });
    writes.push({
      transform: {
        document: docPath,
        fieldTransforms: [
          { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
          { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }
        ]
      }
    });
  }

  try {
    const commitRes = await fetch(commitUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ writes }),
      signal: AbortSignal.timeout(8000)
    });
    if (commitRes.ok) {
      tracker.exists = true;
      tracker.sig = sig;
      tracker.syncedAtMs = syncedAtMs;
      tracker.lastWriteAt = now;
    } else {
      firestoreCacheSyncState.delete(cacheId);
    }
  } catch {
    // Silent retry on next poll
  }
}

async function warmFplCache({ refreshLiveOnly = false } = {}) {
  try {
    const [bootEntry, fixEntry] = await Promise.all([
      fetchUpstreamFplEntry(
        'bootstrap',
        'https://fantasy.premierleague.com/api/bootstrap-static/',
        2 * 60 * 1000,
        false,
        { compactBuilder: compactBootstrapJson }
      ),
      fetchUpstreamFplEntry(
        'fixtures_all',
        'https://fantasy.premierleague.com/api/fixtures/',
        refreshLiveOnly ? 55 * 1000 : 25 * 1000,
        false,
        { compactBuilder: compactFixturesJson }
      )
    ]);

    const events = bootEntry?.parsed?.events || [];
    const curEv = events.find(e => e.is_current && !e.finished)
      || events.find(e => e.is_current)
      || events.find(e => e.is_next);

    const shouldSyncFplFirestore = process.env.ENABLE_FIRESTORE_FPL_CACHE_SYNC === '1';

    if (shouldSyncFplFirestore && bootEntry?.parsed) {
      const compactBoot = JSON.parse(compactBootstrapJson(bootEntry.parsed));
      await syncFplCacheDocToFirestore('bootstrap', null, compactBoot, 15 * 60 * 1000);
    }
    if (shouldSyncFplFirestore && Array.isArray(fixEntry?.parsed) && fixEntry.parsed.length > 0) {
      await syncFplCacheDocToFirestore('fixtures', null, { fixtures: compactFixturesArray(fixEntry.parsed) }, 60 * 1000);
    }

    if (!curEv || !curEv.id) return;

    const gwNum = Number(curEv.id);
    const allFix = Array.isArray(fixEntry?.parsed) ? fixEntry.parsed : [];
    const evFix = allFix.filter(f => Number(f.event) === gwNum);
    const nowMs = Date.now();
    const hasLiveOrWindow = evFix.some(f => {
      if (f.started && !f.finished) return true;
      const ko = f.kickoff_time ? Date.parse(f.kickoff_time) : NaN;
      return !Number.isNaN(ko) && nowMs >= ko - (5 * 60 * 1000) && nowMs <= ko + (4 * 3600 * 1000) && !f.finished;
    });

    if (!refreshLiveOnly || hasLiveOrWindow) {
      const [evFixEntry, liveEntry] = await Promise.all([
        fetchUpstreamFplEntry(
          `fixtures_ev_${gwNum}`,
          `https://fantasy.premierleague.com/api/fixtures/?event=${gwNum}`,
          45 * 1000,
          hasLiveOrWindow,
          { compactBuilder: compactFixturesJson }
        ),
        fetchUpstreamFplEntry(
          `event_live_${gwNum}`,
          `https://fantasy.premierleague.com/api/event/${gwNum}/live/`,
          45 * 1000,
          hasLiveOrWindow,
          { compactBuilder: compactLiveJson }
        )
      ]);
      if (shouldSyncFplFirestore && Array.isArray(evFixEntry?.parsed) && evFixEntry.parsed.length > 0 && Array.isArray(fixEntry?.parsed)) {
        const byId = new Map(compactFixturesArray(fixEntry.parsed).map(f => [Number(f.id), f]));
        compactFixturesArray(evFixEntry.parsed).forEach(f => byId.set(Number(f.id), f));
        await syncFplCacheDocToFirestore('fixtures', null, { fixtures: [...byId.values()].slice(0, 420) }, 60 * 1000);
      }
      if (shouldSyncFplFirestore && liveEntry?.parsed) {
        await syncFplCacheDocToFirestore('live', gwNum, compactLiveObj(liveEntry.parsed), 60 * 1000);
      }
    }
  } catch {
    // Silent background warm retry next tick
  }
}

function startBackgroundFplWarmer() {
  setTimeout(() => {
    warmFplCache({ refreshLiveOnly: false });
  }, 80);

  if (warmerTimer) clearInterval(warmerTimer);
  warmerTimer = setInterval(() => {
    const now = Date.now();
    if (now - lastWarmLiveCheckAt < 45000) return;
    lastWarmLiveCheckAt = now;
    warmFplCache({ refreshLiveOnly: true });
  }, 45 * 1000);
}

function readCachedStaticFile(targetPath, ext, callback) {
  fs.stat(targetPath, (statErr, stats) => {
    if (statErr || !stats.isFile()) {
      callback(statErr || new Error('Not a file'));
      return;
    }
    const mtimeKey = `${Math.floor(stats.mtimeMs)}-${stats.size}`;
    const existing = staticFileCache.get(targetPath);
    if (existing && existing.mtimeKey === mtimeKey) {
      callback(null, existing);
      return;
    }
    fs.readFile(targetPath, (readErr, fileBuf) => {
      if (readErr) {
        callback(readErr);
        return;
      }
      let rawBuf = fileBuf;
      if (ext === '.html' && path.basename(targetPath) === 'index.html') {
        const htmlText = fileBuf.toString('utf8').replace('__APP_VERSION__', mtimeKey);
        rawBuf = Buffer.from(htmlText, 'utf8');
      }
      let gzipBuf = null;
      if (compressibleExts.has(ext) && rawBuf.length >= 256) {
        try {
          gzipBuf = zlib.gzipSync(rawBuf, { level: 6 });
        } catch {
          gzipBuf = null;
        }
      }
      const entry = { mtimeKey, rawBuf, gzipBuf };
      if (rawBuf.length <= 2 * 1024 * 1024) {
        staticFileCache.set(targetPath, entry);
      }
      callback(null, entry);
    });
  });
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

  if ((req.method === 'GET' || req.method === 'HEAD') && cleanPath === '/api/health') {
    const buf = Buffer.from(JSON.stringify({ ok: true, version: getIndexVersionTag(), timestamp: new Date().toISOString() }), 'utf8');
    sendBufferResponse(req, res, 200, {
      'Content-Type': 'application/json; charset=utf-8',
      ...NO_CACHE_HEADERS
    }, buf);
    return;
  }

  if ((req.method === 'GET' || req.method === 'HEAD') && cleanPath === '/api/version') {
    const buf = Buffer.from(JSON.stringify({ version: getIndexVersionTag() }), 'utf8');
    sendBufferResponse(req, res, 200, {
      'Content-Type': 'application/json; charset=utf-8',
      ...NO_CACHE_HEADERS
    }, buf);
    return;
  }

  if (req.method === 'GET' && cleanPath === '/api/fpl/bootstrap') {
    const forceRefresh = reqUrl.searchParams.get('refresh') === '1';
    const compact = reqUrl.searchParams.get('compact') === '1';
    try {
      const { rawBuf, gzipBuf } = await fetchUpstreamFplBuffers(
        'bootstrap',
        'https://fantasy.premierleague.com/api/bootstrap-static/',
        2 * 60 * 1000,
        forceRefresh,
        { compact, compactBuilder: compactBootstrapJson }
      );
      sendBufferResponse(req, res, 200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        ...NO_CACHE_HEADERS
      }, rawBuf, gzipBuf);
    } catch {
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
    const compact = reqUrl.searchParams.get('compact') === '1';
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
      const { rawBuf, gzipBuf } = await fetchUpstreamFplBuffers(
        cacheKey,
        upstreamUrl,
        eventParam ? 18 * 1000 : 25 * 1000,
        forceRefresh,
        { compact, compactBuilder: compactFixturesJson }
      );
      sendBufferResponse(req, res, 200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        ...NO_CACHE_HEADERS
      }, rawBuf, gzipBuf);
    } catch {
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
    const compact = reqUrl.searchParams.get('compact') === '1';
    const upstreamUrl = `https://fantasy.premierleague.com/api/event/${gwNum}/live/`;
    const cacheKey = `event_live_${gwNum}`;

    try {
      const { rawBuf, gzipBuf } = await fetchUpstreamFplBuffers(
        cacheKey,
        upstreamUrl,
        18 * 1000,
        forceRefresh,
        { compact, compactBuilder: compactLiveJson }
      );
      sendBufferResponse(req, res, 200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        ...NO_CACHE_HEADERS
      }, rawBuf, gzipBuf);
    } catch {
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
    } catch {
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

  const serveFile = (targetPath, fileExt, onMissing) => {
    if (!targetPath) {
      onMissing();
      return;
    }
    readCachedStaticFile(targetPath, fileExt, (err, entry) => {
      if (err || !entry) {
        onMissing();
        return;
      }
      const isSw = cleanPath === '/sw.js';
      const isManifest = cleanPath === '/manifest.json';
      let contentType = mimeTypes[fileExt] || 'application/octet-stream';
      if (isManifest) contentType = 'application/manifest+json; charset=utf-8';
      const headers = { 'Content-Type': contentType };
      if (fileExt === '.html' || fileExt === '.json' || fileExt === '' || isSw) {
        Object.assign(headers, NO_CACHE_HEADERS);
        if (isSw) {
          headers['Service-Worker-Allowed'] = '/';
        }
      } else if (['.png', '.jpg', '.jpeg', '.webp', '.svg', '.ico'].includes(fileExt)) {
        headers['Cache-Control'] = 'public, max-age=86400';
      }
      sendBufferResponse(req, res, 200, headers, entry.rawBuf, entry.gzipBuf);
    });
  };

  serveFile(primaryPath, ext, () => {
    serveFile(publicPath, ext, () => {
      if (ext && ext !== '.html') {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      readCachedStaticFile(path.join(ROOT_DIR, 'index.html'), '.html', (err2, entry2) => {
        if (err2 || !entry2) {
          res.writeHead(500);
          res.end('Server Error');
        } else {
          sendBufferResponse(req, res, 200, {
            'Content-Type': 'text/html; charset=utf-8',
            ...NO_CACHE_HEADERS
          }, entry2.rawBuf, entry2.gzipBuf);
        }
      });
    });
  });
}).listen(PORT, '0.0.0.0', () => {
  console.log(`Server running on http://0.0.0.0:${PORT}`);
  startBackgroundFplWarmer();
});