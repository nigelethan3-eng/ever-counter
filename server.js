const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');
const STORE = path.join(DATA, 'count.json');
const OVERRIDE_FILE = path.join(DATA, 'overrides.json');
const PHOTO_DIR = path.join(DATA, 'photos');
const PHOTO_FILE = path.join(DATA, 'photos.json');

// Scheduled moments, in Philippine time (UTC+8).
const MANILA = 'Asia/Manila';
const SHOWCASE = { date: '2026-12-13', from: '17:00', to: '17:30', value: 48472728 };
const GREETING = {
  date: '2026-12-18',
  text:
    'HAPPY CHRISTMAS PARTY TO ALL YOUNG DOMINICAN STUDENTS AT THE ' +
    '\u00b0pampanga Fiesta Angeles city Dominican school of Angeles city ' +
    'foundation incorporated or just DSACFI',
};

// Owner menu key. Change it with the OWNER_KEY environment variable.
const OWNER_KEY = process.env.OWNER_KEY || 'dsacfi-owner-2026';
const OWNER_TOKEN = crypto.createHash('sha256').update('owner:' + OWNER_KEY).digest('hex');

// FAKE_NOW lets us test the schedule without waiting for the clock.
function nowDate() {
  return process.env.FAKE_NOW ? new Date(process.env.FAKE_NOW) : new Date();
}

function manilaClock(d) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: MANILA,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d);
  const get = (t) => (parts.find((p) => p.type === t) || {}).value;
  return {
    date: get('year') + '-' + get('month') + '-' + get('day'),
    time: get('hour') + ':' + get('minute'),
  };
}

function scheduled() {
  const c = manilaClock(nowDate());
  return {
    date: c.date,
    time: c.time,
    showcase: c.date === SHOWCASE.date && c.time >= SHOWCASE.from && c.time < SHOWCASE.to,
    greeting: c.date === GREETING.date,
  };
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function today() {
  return new Date().toISOString().slice(0, 10);
}

function blank() {
  return { total: 0, days: {}, seen: {}, updatedAt: null };
}

function readJson(file, fallback) {
  try {
    return Object.assign({}, fallback, JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return Object.assign({}, fallback);
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value));
  fs.renameSync(tmp, file);
}

/* ---------------- counter state ---------------- */

let store = readJson(STORE, blank());

function save() {
  store.updatedAt = new Date().toISOString();
  writeJson(STORE, store);
}

function dayCount() {
  return store.days[today()] || 0;
}

function stats() {
  const series = [];
  const now = Date.now();
  for (let i = 13; i >= 0; i--) {
    const day = new Date(now - i * 86400000).toISOString().slice(0, 10);
    series.push({ day, n: store.days[day] || 0 });
  }
  return {
    total: store.total,
    today: dayCount(),
    peak: Object.values(store.days).reduce((a, b) => Math.max(a, b), 0),
    series,
  };
}

/* ---------------- owner overrides ---------------- */

const OVERRIDE_DEFAULTS = {
  mode: 'auto', // auto | force | hide
  count: null, // fixed display number, null = real total
  banner: '', // extra line on the page
  greetDate: '', // '' = use the built-in Dec 18
  greetText: '', // '' = use the built-in text
  chart: true,
};

let overrides = readJson(OVERRIDE_FILE, OVERRIDE_DEFAULTS);

function saveOverrides() {
  writeJson(OVERRIDE_FILE, overrides);
}

/* ---------------- photos ---------------- */

let photos = (() => {
  try {
    const raw = JSON.parse(fs.readFileSync(PHOTO_FILE, 'utf8'));
    return Array.isArray(raw.photos) ? raw.photos : [];
  } catch {
    return [];
  }
})();

function savePhotos() {
  writeJson(PHOTO_FILE, { photos });
}

/* ---------------- payload ---------------- */

// What the page shows: real stats plus any schedule or owner override.
function payload() {
  const s = stats();
  const sch = scheduled();

  let showcase = sch.showcase;
  if (overrides.mode === 'force') showcase = true;
  if (overrides.mode === 'hide') showcase = false;

  let displayTotal = s.total;
  if (typeof overrides.count === 'number') displayTotal = overrides.count;
  else if (showcase) displayTotal = SHOWCASE.value;

  const greeting = overrides.greetDate
    ? sch.date === overrides.greetDate
    : sch.greeting;
  const greetingText = greeting ? overrides.greetText || GREETING.text : '';

  return Object.assign({}, s, {
    showcase,
    displayTotal,
    greeting,
    greetingText,
    banner: overrides.banner || '',
    chart: overrides.chart !== false,
    manilaDate: sch.date,
    manilaTime: sch.time,
  });
}

/* ---------------- helpers ---------------- */

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  });
  return out;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('too big'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res, code, obj, extraHeaders) {
  res.writeHead(
    code,
    Object.assign(
      {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
      extraHeaders || {}
    )
  );
  res.end(JSON.stringify(obj));
}

function isOwner(req) {
  const token = parseCookies(req).owner || '';
  if (token.length !== OWNER_TOKEN.length) return false;
  return crypto.timingSafeEqual(Buffer.from(token), Buffer.from(OWNER_TOKEN));
}

function cleanText(value, max) {
  return String(value == null ? '' : value).slice(0, max).trim();
}

/* ---------------- routes ---------------- */

function visit(req, res) {
  const cookies = parseCookies(req);
  let id = cookies.visitor;
  const isNewBrowser = !id || !/^[a-f0-9-]{8,64}$/.test(id);
  if (isNewBrowser) id = crypto.randomUUID();

  // One count per browser session. A stored id does not add to the total again.
  const alreadyCounted = !isNewBrowser && store.seen[id];
  let counted = false;
  if (!alreadyCounted) {
    // Cap the seen list so the file stays small.
    const keys = Object.keys(store.seen);
    if (keys.length > 20000) {
      keys.slice(0, 5000).forEach((k) => delete store.seen[k]);
    }
    const d = today();
    store.seen[id] = Date.now();
    store.total += 1;
    store.days[d] = (store.days[d] || 0) + 1;
    save();
    counted = true;
  }

  const s = payload();
  sendJson(
    res,
    200,
    Object.assign({}, s, { counted, yourNumber: counted ? s.total : null }),
    { 'Set-Cookie': `visitor=${id}; Path=/; Max-Age=31536000; SameSite=Lax` }
  );
}

function serveFile(res, file) {
  fs.readFile(file, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(buf);
  });
}

function serveStatic(req, res) {
  let rel = decodeURIComponent(req.url.split('?')[0]);
  if (rel === '/' || rel === '') rel = '/welcome.html';
  if (rel === '/counter') rel = '/counter.html';
  if (rel === '/owner') rel = '/owner.html';
  if (rel.startsWith('/photos/')) {
    const name = path.basename(rel);
    const file = path.join(PHOTO_DIR, name);
    if (!file.startsWith(PHOTO_DIR)) res.writeHead(403).end('Forbidden');
    else serveFile(res, file);
    return;
  }
  const file = path.join(PUBLIC, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(PUBLIC)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  serveFile(res, file);
}

async function ownerRoute(req, res, pathname) {
  // Login is the only owner route without the cookie.
  if (pathname === '/api/owner/login' && req.method === 'POST') {
    let key = '';
    try {
      key = String((JSON.parse(await readBody(req, 4096).then((b) => b.toString())) || {}).key || '');
    } catch {}
    const ok = key.length > 0 && crypto.timingSafeEqual(
      Buffer.from(crypto.createHash('sha256').update(key).digest('hex')),
      Buffer.from(crypto.createHash('sha256').update(OWNER_KEY).digest('hex'))
    );
    if (!ok) {
      sendJson(res, 401, { ok: false, error: 'Wrong owner key.' });
      return;
    }
    sendJson(res, 200, { ok: true }, {
      'Set-Cookie': `owner=${OWNER_TOKEN}; Path=/; HttpOnly; SameSite=Lax; Max-Age=28800`,
    });
    return;
  }

  if (!isOwner(req)) {
    sendJson(res, 401, { ok: false, error: 'Owner login needed.' });
    return;
  }

  if (pathname === '/api/owner/logout' && req.method === 'POST') {
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': 'owner=; Path=/; Max-Age=0' });
    return;
  }

  if (pathname === '/api/owner/state' && req.method === 'GET') {
    sendJson(res, 200, {
      ok: true,
      stats: stats(),
      schedule: scheduled(),
      showcaseValue: SHOWCASE.value,
      defaultGreetingDate: GREETING.date,
      defaultGreetingText: GREETING.text,
      overrides,
      photos,
      greeting: payload().greeting,
    });
    return;
  }

  if (pathname === '/api/owner/settings' && req.method === 'POST') {
    let body = {};
    try {
      body = JSON.parse((await readBody(req, 65536)).toString()) || {};
    } catch {
      sendJson(res, 400, { ok: false, error: 'Bad JSON.' });
      return;
    }
    if (body.mode === 'auto' || body.mode === 'force' || body.mode === 'hide') overrides.mode = body.mode;
    if (body.count === null || body.count === undefined) {
      if ('count' in body) overrides.count = null;
    } else {
      const n = Math.floor(Number(body.count));
      overrides.count = Number.isFinite(n) && n >= 0 && n <= 9e12 ? n : null;
    }
    if ('banner' in body) overrides.banner = cleanText(body.banner, 300);
    if ('greetDate' in body) {
      const d = cleanText(body.greetDate, 10);
      overrides.greetDate = /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : '';
    }
    if ('greetText' in body) overrides.greetText = cleanText(body.greetText, 400);
    if ('chart' in body) overrides.chart = !!body.chart;
    saveOverrides();
    sendJson(res, 200, { ok: true, overrides });
    return;
  }

  if (pathname === '/api/owner/reset' && req.method === 'POST') {
    let body = {};
    try {
      body = JSON.parse((await readBody(req, 65536)).toString()) || {};
    } catch {}
    if ('total' in body) {
      const n = Math.floor(Number(body.total));
      if (Number.isFinite(n) && n >= 0) store.total = n;
    }
    if (body.clearDays) store.days = {};
    if (body.clearSeen) store.seen = {};
    save();
    sendJson(res, 200, { ok: true, stats: stats() });
    return;
  }

  if (pathname === '/api/owner/photo' && req.method === 'POST') {
    const type = String(req.headers['content-type'] || '').split(';')[0].trim();
    const ext = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' }[type];
    if (!ext) {
      sendJson(res, 400, { ok: false, error: 'Use a JPG, PNG, WEBP or GIF file.' });
      return;
    }
    let buf;
    try {
      buf = await readBody(req, 12 * 1024 * 1024);
    } catch {
      sendJson(res, 413, { ok: false, error: 'Photo is too big (12 MB max).' });
      return;
    }
    if (!buf || buf.length < 8) {
      sendJson(res, 400, { ok: false, error: 'Empty photo.' });
      return;
    }
    const id = crypto.randomUUID();
    const name = id + ext;
    fs.mkdirSync(PHOTO_DIR, { recursive: true });
    fs.writeFileSync(path.join(PHOTO_DIR, name), buf);
    let caption = '';
    try {
      caption = cleanText(decodeURIComponent(String(req.headers['x-caption'] || '')), 120);
    } catch {}
    photos.unshift({ id, file: name, caption, at: new Date().toISOString() });
    savePhotos();
    sendJson(res, 200, { ok: true, photos });
    return;
  }

  if (pathname === '/api/owner/photo/delete' && req.method === 'POST') {
    let body = {};
    try {
      body = JSON.parse((await readBody(req, 4096)).toString()) || {};
    } catch {}
    const id = cleanText(body.id, 64);
    const photo = photos.find((p) => p.id === id);
    if (!photo) {
      sendJson(res, 404, { ok: false, error: 'No such photo.' });
      return;
    }
    photos = photos.filter((p) => p.id !== id);
    savePhotos();
    try {
      fs.unlinkSync(path.join(PHOTO_DIR, path.basename(photo.file)));
    } catch {}
    sendJson(res, 200, { ok: true, photos });
    return;
  }

  sendJson(res, 404, { ok: false, error: 'Unknown owner route.' });
}

http
  .createServer(async (req, res) => {
    const pathname = req.url.split('?')[0];
    try {
      if (pathname === '/api/count' && req.method === 'GET') {
        sendJson(res, 200, payload());
        return;
      }
      if (pathname === '/api/visit' && req.method === 'POST') {
        visit(req, res);
        return;
      }
      if (pathname === '/api/photos' && req.method === 'GET') {
        sendJson(res, 200, {
          photos: photos.map((p) => ({
            id: p.id,
            caption: p.caption,
            url: '/photos/' + encodeURIComponent(p.file),
          })),
        });
        return;
      }
      if (pathname.startsWith('/api/owner/')) {
        await ownerRoute(req, res, pathname);
        return;
      }
      serveStatic(req, res);
    } catch {
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'Server error.' });
    }
  })
  .listen(PORT, '0.0.0.0', () => {
    console.log(`Counter live on http://0.0.0.0:${PORT}`);
    console.log(`Owner menu at /owner (key: ${process.env.OWNER_KEY ? 'set by OWNER_KEY' : 'default, set OWNER_KEY to change it'})`);
  });
