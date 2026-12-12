const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');
const STORE = path.join(DATA, 'count.json');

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

function schedule(realTotal) {
  const c = manilaClock(nowDate());
  const showcase = c.date === SHOWCASE.date && c.time >= SHOWCASE.from && c.time < SHOWCASE.to;
  const greeting = c.date === GREETING.date;
  return {
    showcase,
    greeting,
    greetingText: greeting ? GREETING.text : '',
    displayTotal: showcase ? SHOWCASE.value : realTotal,
    manilaDate: c.date,
    manilaTime: c.time,
  };
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function today() {
  return new Date().toISOString().slice(0, 10);
}

function blank() {
  return { total: 0, days: {}, seen: {}, updatedAt: null };
}

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(STORE, 'utf8'));
    return Object.assign(blank(), raw);
  } catch {
    return blank();
  }
}

let store = load();

function save() {
  store.updatedAt = new Date().toISOString();
  fs.mkdirSync(DATA, { recursive: true });
  const tmp = STORE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(store));
  fs.renameSync(tmp, STORE);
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

// What the page shows: real stats plus any scheduled override.
function payload() {
  const s = stats();
  return Object.assign({}, s, schedule(s.total));
}

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  });
  return out;
}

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
  const body = JSON.stringify({
    ...s,
    counted,
    yourNumber: counted ? s.total : null,
  });
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Set-Cookie': `visitor=${id}; Path=/; Max-Age=31536000; SameSite=Lax`,
  });
  res.end(body);
}

function serveStatic(req, res) {
  let rel = decodeURIComponent(req.url.split('?')[0]);
  if (rel === '/' || rel === '') rel = '/welcome.html';
  if (rel === '/counter') rel = '/counter.html';
  const file = path.join(PUBLIC, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(PUBLIC)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  fs.readFile(file, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(buf);
  });
}

http
  .createServer((req, res) => {
    const pathname = req.url.split('?')[0];
    if (pathname === '/api/count' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(payload()));
      return;
    }
    if (pathname === '/api/visit' && req.method === 'POST') {
      visit(req, res);
      return;
    }
    serveStatic(req, res);
  })
  .listen(PORT, '0.0.0.0', () => {
    console.log(`Counter live on http://0.0.0.0:${PORT}`);
  });
