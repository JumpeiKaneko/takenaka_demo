'use strict';
// DOKOIKU?（遠くを聴いてみるためのデバイス）サーバー。外部パッケージなし。
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { exec } = require('child_process');

const PORT = Number(process.env.PORT) || 3000;
const ORIGIN = {
  lat: Number(process.env.ORIGIN_LAT) || 35.667744,
  lng: Number(process.env.ORIGIN_LNG) || 139.756058,
};
const WALK_M_PER_MIN = 80;
const PRINT_COOLDOWN_MS = 5000;
const PRINT_CMD = process.env.PRINT_CMD || '';
const PRINT_SERIAL = process.env.PRINT_SERIAL || '';
const RECEIPT_WIDTH = 384;

const SPOTS_FILE = path.join(__dirname, 'spots.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const DIRS = ['北', '北東', '東', '南東', '南', '南西', '西', '北西'];

function getLanUrls() {
  const urls = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) {
      if (i.family === 'IPv4' && !i.internal) urls.push(`http://${i.address}:${PORT}`);
    }
  }
  return urls;
}

function getPrinterStatus() {
  if (PRINT_CMD) {
    return { configured: true, connected: false, mode: 'cmd', label: 'CMD設定済（接続は印刷時に判明）', detail: PRINT_CMD };
  }
  if (PRINT_SERIAL) {
    const exists = fs.existsSync(PRINT_SERIAL);
    return {
      configured: true,
      connected: exists,
      mode: 'serial',
      label: exists ? 'プリンタ接続済（Serial）' : 'プリンタ未検出（Serial）',
      detail: PRINT_SERIAL,
    };
  }
  return {
    configured: false,
    connected: false,
    mode: 'preview',
    label: 'プリンタ未接続（プレビュー）',
    detail: 'PRINT_CMD / PRINT_SERIAL 未設定',
  };
}

function loadSpots() {
  let raw = [];
  try { raw = JSON.parse(fs.readFileSync(SPOTS_FILE, 'utf8')); } catch (e) { console.error('spots.json 読み込み失敗:', e.message); }
  return raw.map((s) => {
    const n = (s.lat - ORIGIN.lat) * 111320;
    const e = (s.lng - ORIGIN.lng) * 111320 * Math.cos((ORIGIN.lat * Math.PI) / 180);
    const dist = Math.hypot(e, n);
    const bearing = ((Math.atan2(e, n) * 180) / Math.PI + 360) % 360;
    return {
      ...s,
      east_m: e,
      north_m: n,
      distance_m: dist,
      bearing_deg: bearing,
      walk_minutes: Math.max(1, Math.round(dist / WALK_M_PER_MIN)),
      direction_label: DIRS[Math.floor((bearing + 22.5) / 45) % 8],
    };
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.ico': 'image/x-icon', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4',
};

function sendJson(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function serveStatic(req, res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname === '/' ? '/index.html' : pathname); } catch (e) { res.writeHead(400); return res.end('bad request'); }
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end('forbidden'); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('not found'); }
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const base = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (m && (m[1] !== '' || m[2] !== '')) {
      let start = m[1] === '' ? Math.max(0, st.size - Number(m[2])) : Number(m[1]);
      let end = m[1] === '' || m[2] === '' ? st.size - 1 : Math.min(Number(m[2]), st.size - 1);
      if (start > end || start >= st.size) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
      res.writeHead(206, { ...base, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...base, 'Content-Length': st.size });
    fs.createReadStream(file).pipe(res);
  });
}

function readBody(req, limit = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// ---- 印刷 ----
let printing = false;
let lastPrintAt = 0;

function shq(s) { return `'${String(s).replace(/'/g, `'\\''`)}'`; }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function escposBytes(raster, width, height) {
  const wb = width / 8;
  const parts = [Buffer.from([0x1b, 0x40])];
  for (let y = 0; y < height; y += 255) {
    const h = Math.min(255, height - y);
    parts.push(Buffer.from([0x1d, 0x76, 0x30, 0x00, wb & 0xff, (wb >> 8) & 0xff, h & 0xff, (h >> 8) & 0xff]));
    parts.push(raster.subarray(y * wb, (y + h) * wb));
  }
  parts.push(Buffer.from([0x1b, 0x64, 0x05]));
  return Buffer.concat(parts);
}

async function writeSerial(device, buf) {
  const fd = fs.openSync(device, 'w');
  try {
    for (let i = 0; i < buf.length; i += 512) {
      fs.writeSync(fd, buf, i, Math.min(512, buf.length - i));
      await sleep(8);
    }
  } finally { fs.closeSync(fd); }
}

function runCmd(cmd, file) {
  return new Promise((resolve, reject) => {
    exec(cmd.split('{file}').join(shq(file)), { timeout: 60000 }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).toString().trim().slice(0, 300)));
      else resolve();
    });
  });
}

async function handlePrint(req, res, id) {
  const spot = loadSpots().find((s) => s.id === id);
  if (!spot) return sendJson(res, 404, { ok: false, error: 'not found' });
  if (!PRINT_CMD && !PRINT_SERIAL) return sendJson(res, 501, { ok: false, reason: 'printer-not-configured', fallback: 'preview' });
  if (printing || Date.now() - lastPrintAt < PRINT_COOLDOWN_MS) return sendJson(res, 429, { ok: false, reason: 'cooldown' });

  let body;
  try { body = JSON.parse(await readBody(req)); } catch (e) { return sendJson(res, 400, { ok: false, error: 'bad request' }); }
  const { png, raster, width, height } = body || {};
  if (width !== RECEIPT_WIDTH || !Number.isInteger(height) || height < 1 || height > 4000) return sendJson(res, 400, { ok: false, error: 'bad size' });
  const rasterBuf = Buffer.from(String(raster || ''), 'base64');
  if (rasterBuf.length !== (width / 8) * height) return sendJson(res, 400, { ok: false, error: 'bad raster' });
  const m = /^data:image\/png;base64,(.+)$/.exec(String(png || ''));

  printing = true; lastPrintAt = Date.now();
  try {
    if (PRINT_CMD) {
      if (!m) throw new Error('png required for PRINT_CMD');
      const file = path.join(os.tmpdir(), `dokoiku-receipt-${Date.now()}.png`);
      fs.writeFileSync(file, Buffer.from(m[1], 'base64'));
      try { await runCmd(PRINT_CMD, file); } finally { fs.unlink(file, () => {}); }
    } else {
      await writeSerial(PRINT_SERIAL, escposBytes(rasterBuf, width, height));
    }
    sendJson(res, 200, { ok: true });
  } catch (e) {
    console.error('印刷失敗:', e.message);
    sendJson(res, 502, { ok: false, reason: 'print-failed', message: e.message });
  } finally { printing = false; }
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://localhost');
    const p = u.pathname;
    let m;
    if (req.method === 'GET' && p === '/api/config') {
      return sendJson(res, 200, {
        origin: ORIGIN,
        printCooldownMs: PRINT_COOLDOWN_MS,
        receiptWidth: RECEIPT_WIDTH,
        printer: getPrinterStatus(),
        lanUrls: getLanUrls(),
      });
    }
    if (req.method === 'GET' && p === '/api/status') {
      return sendJson(res, 200, { ok: true, printer: getPrinterStatus(), lanUrls: getLanUrls(), time: Date.now() });
    }
    if (req.method === 'GET' && p === '/api/spots') return sendJson(res, 200, loadSpots());
    if (req.method === 'POST' && (m = p.match(/^\/api\/print\/([^/]+)$/))) return handlePrint(req, res, decodeURIComponent(m[1]));
    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, p);
    res.writeHead(405); res.end('method not allowed');
  } catch (e) {
    console.error(e);
    if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`DOKOIKU? http://localhost:${PORT}`);
  for (const url of getLanUrls()) console.log(`  LAN: ${url}`);
  const ps = getPrinterStatus();
  console.log(`印刷: ${ps.label} (${ps.detail})`);
});
