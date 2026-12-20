#!/usr/bin/env node
/**
 * crowd-watch: tracks the "against the crowd" rule on Binance USDⓈ-M perpetuals.
 *
 * Rule: every 8 hours (00:00, 08:00, 16:00 UTC) take the global long/short account ratio.
 * Top 5 % of its last 365 days -> short; bottom 5 % -> long. Hold 72 hours, one position per coin.
 * Results are net of a 0.14 % round-trip cost and the funding paid or received while holding.
 *
 * Data is public and needs no API keys: daily archives from data.binance.vision for history,
 * the Binance futures API for the last days, prices and funding. Cached in data/<SYMBOL>.json.
 *
 *   node server.mjs                      http://localhost:8787
 *   PORT=9000 COINS=BTCUSDT,XRPUSDT node server.mjs
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(HERE, 'data');
const PORT = Number(process.env.PORT || 8787);
const COINS = (process.env.COINS || 'BTCUSDT,ETHUSDT,SOLUSDT')
  .split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);

const H = 3600e3;
const DAY = 24 * H;
const WINDOW_D = 365;                    // thresholds are taken from this many past days
const SHOW_D = 365;                      // signals and chart history shown on the page
const KEEP_D = WINDOW_D + SHOW_D + 10;   // history kept on disk
const Q = 0.05;                          // threshold quantile on each side
const HOLD_H = 72;
const EARLY_H = [24, 48];                // earlier exits shown for comparison
const CHECK_H = 8;
const COST = 0.0014;                     // assumed round-trip fees and slippage
const MIN_SAMPLES = (WINDOW_D * 24) / 3; // at least a third of the window must be present
const UPDATE_EVERY = 10 * 60e3;
const ARCHIVE_EVERY = 6 * H;

// Backtest results with exactly these settings (research/RESULTS.md): average net result per trade
// in the discovery and hold-out periods.
const HOLDOUT = '2024-07 to 2026-11';
const EVIDENCE = {
  BTCUSDT: { periods: [['2020-09 to 2024-06', 0.0138], [HOLDOUT, 0.0099]], note: 'Strongest of the three. A 1-day hold also passed the hold-out test.' },
  ETHUSDT: { periods: [['2021-12 to 2024-06', 0.0112], [HOLDOUT, 0.0172]], note: 'Weaker with a 1-day hold.' },
  SOLUSDT: { periods: [['2021-12 to 2024-06', 0.0354], [HOLDOUT, 0.0114]], note: 'A 1-day hold failed in the hold-out period; the 3-day hold stayed positive.' },
};

const dayStr = (t) => new Date(t).toISOString().slice(0, 10);

// ---------------------------------------------------------------- storage

const store = {};

function load(sym) {
  const file = path.join(DATA, `${sym}.json`);
  let s = {};
  try {
    if (fs.existsSync(file)) s = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    console.error(`${sym}: cannot read ${file} (${e.message}), starting from scratch`);
  }
  return {
    ls: s.ls || {}, px: s.px || {}, fr: s.fr || [], days: s.days || {}, live: s.live || null,
    nowPx: null, errors: [], progress: null,
  };
}

function save(sym) {
  const s = store[sym];
  const file = path.join(DATA, `${sym}.json`);
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify({ ls: s.ls, px: s.px, fr: s.fr, days: s.days, live: s.live }));
  fs.renameSync(`${file}.tmp`, file);
}

// ---------------------------------------------------------------- network

async function get(url, asBuffer = false) {
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return asBuffer ? Buffer.from(await r.arrayBuffer()) : await r.json();
    } catch (e) {
      if (attempt === 2) throw new Error(`${url.split('?')[0]}: ${e.message}`);
      await new Promise((res) => setTimeout(res, 1500 * (attempt + 1)));
    }
  }
}

/** First entry of a zip archive, read through its central directory (stored or deflated). */
function unzipFirst(buf) {
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error('not a zip file');
  const cd = buf.readUInt32LE(end + 16);
  const method = buf.readUInt16LE(cd + 10);
  const size = buf.readUInt32LE(cd + 20);
  const local = buf.readUInt32LE(cd + 42);
  const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
  const data = buf.subarray(start, start + size);
  return (method === 0 ? data : zlib.inflateRawSync(data)).toString('utf8');
}

// ---------------------------------------------------------------- data

/** Long/short history from the daily archives (published with a delay of one to two days). */
async function fillArchive(sym) {
  const s = store[sym];
  const today = Math.floor(Date.now() / DAY) * DAY;
  const todo = [];
  for (let t = today - KEEP_D * DAY; t <= today - 2 * DAY; t += DAY) {
    if (!s.days[dayStr(t)]) todo.push(dayStr(t));
  }
  if (!todo.length) return;
  console.log(`${sym}: reading ${todo.length} archive days`);
  s.progress = { done: 0, total: todo.length };
  const worker = async () => {
    while (todo.length) {
      const d = todo.shift();
      const url = `https://data.binance.vision/data/futures/um/daily/metrics/${sym}/${sym}-metrics-${d}.zip`;
      const buf = await get(url, true).catch(() => undefined);
      s.progress.done++;
      if (buf === undefined) continue; // network error: retried on the next update
      if (buf) {
        let text;
        try {
          text = unzipFirst(buf);
        } catch (e) {
          console.error(`${sym} ${d}: ${e.message}`);
          continue; // damaged download: retried on the next update
        }
        for (const line of text.split('\n')) {
          const c = line.split(',');
          if (!/^\d/.test(c[0] || '') || !c[0].endsWith(':00:00')) continue;
          const ts = Date.parse(`${c[0].replace(' ', 'T')}Z`);
          const v = parseFloat(c[6]);
          if (v > 0) s.ls[ts] = v;
        }
      }
      // A day missing from the archive for more than a few days is not coming back.
      if (buf || Date.parse(d) < today - 4 * DAY) s.days[d] = 1;
      if (s.progress.done % 100 === 0) save(sym);
    }
  };
  try {
    await Promise.all(Array.from({ length: 8 }, worker));
  } finally {
    s.progress = null;
  }
}

/** Recent long/short ratio, hourly closes, current price and funding. */
async function fillRecent(sym) {
  const s = store[sym];
  const api = 'https://fapi.binance.com';

  const h1 = await get(`${api}/futures/data/globalLongShortAccountRatio?symbol=${sym}&period=1h&limit=500`);
  for (const x of h1 || []) s.ls[x.timestamp] = parseFloat(x.longShortRatio);
  const m5 = await get(`${api}/futures/data/globalLongShortAccountRatio?symbol=${sym}&period=5m&limit=12`);
  for (const x of m5 || []) if (x.timestamp % H === 0) s.ls[x.timestamp] = parseFloat(x.longShortRatio);
  const last = (m5 || []).at(-1);
  if (last) s.live = { ts: last.timestamp, ratio: parseFloat(last.longShortRatio), longPct: parseFloat(last.longAccount) * 100 };

  // Hourly closes, keyed by the open time of the hour.
  const pxTimes = Object.keys(s.px).map(Number);
  let from = pxTimes.length ? Math.max(...pxTimes) + H : Date.now() - KEEP_D * DAY;
  while (from < Date.now() - H) {
    const k = await get(`${api}/fapi/v1/klines?symbol=${sym}&interval=1h&startTime=${from}&limit=1500`);
    if (!k?.length) break;
    for (const c of k) if (c[6] < Date.now()) s.px[c[0]] = parseFloat(c[4]);
    from = k.at(-1)[0] + H;
    if (k.length < 1500) break;
  }

  const t = await get(`${api}/fapi/v1/ticker/price?symbol=${sym}`);
  if (t) s.nowPx = parseFloat(t.price);

  let ff = s.fr.length ? s.fr.at(-1)[0] + 1 : Date.now() - KEEP_D * DAY;
  for (let n = 0; n < 10; n++) {
    const f = await get(`${api}/fapi/v1/fundingRate?symbol=${sym}&startTime=${ff}&limit=1000`);
    if (!f?.length) break;
    for (const x of f) s.fr.push([x.fundingTime, parseFloat(x.fundingRate)]);
    ff = f.at(-1).fundingTime + 1;
    if (f.length < 1000) break;
  }

  const cut = Date.now() - KEEP_D * DAY;
  for (const k of Object.keys(s.ls)) if (+k < cut) delete s.ls[k];
  for (const k of Object.keys(s.px)) if (+k < cut) delete s.px[k];
  s.fr = s.fr.filter((x) => x[0] >= cut);
  for (const d of Object.keys(s.days)) if (Date.parse(d) < cut - 2 * DAY) delete s.days[d];
}

let updating = false;
let lastUpdate = 0;
let lastArchive = 0;

async function update(force = false) {
  if (updating) return;
  updating = true;
  try {
    const withArchive = force || Date.now() - lastArchive > ARCHIVE_EVERY;
    for (const sym of COINS) {
      const s = store[sym];
      s.errors = [];
      try {
        if (withArchive) await fillArchive(sym);
        await fillRecent(sym);
      } catch (e) {
        s.errors.push(e.message);
        console.error(`${sym}: ${e.message}`);
      }
      save(sym);
    }
    if (withArchive) lastArchive = Date.now();
    lastUpdate = Date.now();
    cache.clear();
  } finally {
    updating = false;
  }
}

// ---------------------------------------------------------------- the rule

const lowerBound = (arr, x) => {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (arr[m] < x) lo = m + 1; else hi = m;
  }
  return lo;
};

function compute(sym, now) {
  const s = store[sym];
  const lsT = Object.keys(s.ls).map(Number).sort((a, b) => a - b);
  const lsV = lsT.map((t) => s.ls[t]);
  const frT = s.fr.map((x) => x[0]);
  const frV = s.fr.map((x) => x[1]);
  const closeAt = (t) => s.px[t - H]; // close of the hour that ends at t

  const window = (t) => lsV.slice(lowerBound(lsT, t - WINDOW_D * DAY), lowerBound(lsT, t)).sort((a, b) => a - b);
  const thresholds = (t) => {
    const w = window(t);
    if (w.length < MIN_SAMPLES) return null;
    return { lo: w[Math.floor(w.length * Q)], hi: w[Math.min(w.length - 1, Math.floor(w.length * (1 - Q)))] };
  };
  const funding = (a, b) => {
    let sum = 0;
    for (let k = lowerBound(frT, a + 1); k < frT.length && frT[k] <= b; k++) sum += frV[k];
    return sum;
  };

  const lastCheck = Math.floor(now / (CHECK_H * H)) * CHECK_H * H;
  const signals = [];
  let busyUntil = -Infinity;
  for (let t = lastCheck - SHOW_D * DAY; t <= lastCheck; t += CHECK_H * H) {
    const r = s.ls[t];
    if (r == null || t <= busyUntil) continue;
    const th = thresholds(t);
    if (!th) continue;
    const side = r >= th.hi ? -1 : r <= th.lo ? 1 : 0;
    if (!side) continue;
    const entry = closeAt(t);
    if (!entry) continue;
    const exitTs = t + HOLD_H * H;
    // Shown as open until the closing hour has been downloaded (up to one update after the exit time).
    const open = exitTs > now || (closeAt(exitTs) == null && now - exitTs < 2 * H);
    const exit = open ? (s.nowPx || closeAt(Math.floor(now / H) * H)) : closeAt(exitTs);
    if (!exit) continue;
    const gross = (exit / entry - 1) * side;
    const fund = funding(t, Math.min(exitTs, now)) * side;
    // Net result had the same trade been closed after h hours; null until that hour has closed.
    const early = {};
    for (const h of EARLY_H) {
      const px = t + h * H <= now ? closeAt(t + h * H) : null;
      early[h] = px ? (px / entry - 1) * side - funding(t, t + h * H) * side - COST : null;
    }
    signals.push({ ts: t, side, ratio: r, lo: th.lo, hi: th.hi, entry, exit, exitTs, open, gross, funding: fund, net: gross - fund - COST, early });
    busyUntil = exitTs;
  }

  const closed = signals.filter((x) => !x.open);
  const total = closed.reduce((a, x) => a + x.net, 0);
  const avgEarly = {};
  for (const h of EARLY_H) {
    const xs = closed.map((x) => x.early[h]).filter((x) => x != null);
    avgEarly[h] = xs.length ? xs.reduce((a, x) => a + x, 0) / xs.length : null;
  }
  const stats = closed.length
    ? { n: closed.length, win: closed.filter((x) => x.net > 0).length / closed.length, avg: total / closed.length, sum: total, avgEarly }
    : null;

  const thNow = thresholds(now);
  let percentile = null;
  if (s.live && thNow) {
    const w = window(now);
    percentile = (lowerBound(w, s.live.ratio) / w.length) * 100;
  }

  const series = [];
  const band = [];
  for (let t = lastCheck - SHOW_D * DAY; t <= lastCheck; t += CHECK_H * H) {
    if (s.ls[t] != null) series.push([t, s.ls[t]]);
  }
  for (let t = lastCheck - SHOW_D * DAY; t <= lastCheck; t += 2 * DAY) {
    const th = thresholds(t);
    if (th) band.push([t, th.lo, th.hi]);
  }

  return {
    sym,
    evidence: EVIDENCE[sym] || null,
    errors: s.errors,
    progress: s.progress,
    live: s.live,
    nowPx: s.nowPx,
    percentile,
    thresholds: thNow,
    lastCheck: { ts: lastCheck, ratio: s.ls[lastCheck] ?? null },
    nextCheck: lastCheck + CHECK_H * H,
    position: signals.find((x) => x.open) || null,
    signals: signals.reverse(),
    stats,
    series,
    band,
    history: { from: lsT[0] || null, samples: lsT.length, needed: MIN_SAMPLES },
  };
}

// Results only change when new data arrives or an hour boundary passes.
const cache = new Map();
function computeCached(sym, now) {
  const s = store[sym];
  if (s.progress) return compute(sym, now);
  const key = `${sym}:${lastUpdate}:${Math.floor(now / H)}`;
  if (!cache.has(key)) cache.set(key, compute(sym, now));
  return cache.get(key);
}

// ---------------------------------------------------------------- http

const LOCAL_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`, `[::1]:${PORT}`]);

function send(res, status, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(body);
}

const server = http.createServer((req, res) => {
  try {
    // Reject requests for other host names (DNS rebinding).
    if (!LOCAL_HOSTS.has(req.headers.host)) return send(res, 403, 'Forbidden');
    const url = new URL(req.url, 'http://localhost');

    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      return send(res, 200, fs.readFileSync(path.join(HERE, 'index.html')), 'text/html; charset=utf-8');
    }
    if (req.method === 'GET' && url.pathname === '/api/state') {
      if (Date.now() - lastUpdate > UPDATE_EVERY) update().catch((e) => console.error(e));
      const now = Date.now();
      const body = {
        now,
        updating,
        lastUpdate,
        rule: { q: Q, holdH: HOLD_H, earlyH: EARLY_H, checkH: CHECK_H, windowD: WINDOW_D, cost: COST },
        coins: COINS.map((sym) => computeCached(sym, now)),
      };
      return send(res, 200, JSON.stringify(body), 'application/json');
    }
    if (req.method === 'POST' && url.pathname === '/api/refresh') {
      update(true).catch((e) => console.error(e));
      return send(res, 202, 'Accepted');
    }
    send(res, 404, 'Not found');
  } catch (e) {
    console.error(e);
    send(res, 500, 'Internal error');
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`Port ${PORT} is in use. Start with another port: PORT=8788 node server.mjs`);
  else console.error(e.message);
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`crowd-watch: http://localhost:${PORT}  (${COINS.join(', ')})`);
});

for (const sym of COINS) store[sym] = load(sym);
update().catch((e) => console.error(e));
setInterval(() => update().catch((e) => console.error(e)), UPDATE_EVERY);
