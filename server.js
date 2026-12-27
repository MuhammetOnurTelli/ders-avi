'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const HOST = '127.0.0.1';
const PORT = process.env.PORT !== undefined ? Number(process.env.PORT) : 4173;
const MAX_BODY_BYTES = 25 * 1024 * 1024;
const MODEL_RE = /^gemini-[a-z0-9._-]{2,64}$/i;
const LOOPBACK_HOST_RE = /^(127\.0\.0\.1|localhost)(:\d{1,5})?$/i;

const STATIC_FILES = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/styles/base.css': { file: path.join('styles', 'base.css'), type: 'text/css; charset=utf-8' },
  '/styles/modes.css': { file: path.join('styles', 'modes.css'), type: 'text/css; charset=utf-8' },
  '/styles/print.css': { file: path.join('styles', 'print.css'), type: 'text/css; charset=utf-8' },
  '/js/app.js': { file: path.join('js', 'app.js'), type: 'application/javascript; charset=utf-8' },
  '/js/state.js': { file: path.join('js', 'state.js'), type: 'application/javascript; charset=utf-8' },
  '/js/db.js': { file: path.join('js', 'db.js'), type: 'application/javascript; charset=utf-8' },
  '/js/sr.js': { file: path.join('js', 'sr.js'), type: 'application/javascript; charset=utf-8' },
  '/js/audio.js': { file: path.join('js', 'audio.js'), type: 'application/javascript; charset=utf-8' },
  '/js/rich.js': { file: path.join('js', 'rich.js'), type: 'application/javascript; charset=utf-8' },
  '/js/ai.js': { file: path.join('js', 'ai.js'), type: 'application/javascript; charset=utf-8' },
  '/js/v3.js': { file: path.join('js', 'v3.js'), type: 'application/javascript; charset=utf-8' },
  '/js/bank.js': { file: path.join('js', 'bank.js'), type: 'application/javascript; charset=utf-8' },
  '/js/games.js': { file: path.join('js', 'games.js'), type: 'application/javascript; charset=utf-8' },
  '/js/ui.js': { file: path.join('js', 'ui.js'), type: 'application/javascript; charset=utf-8' },
  '/js/analytics.js': { file: path.join('js', 'analytics.js'), type: 'application/javascript; charset=utf-8' },
  '/manifest.webmanifest': { file: 'manifest.webmanifest', type: 'application/manifest+json; charset=utf-8' },
  '/sw.js': { file: 'sw.js', type: 'application/javascript; charset=utf-8' },
  '/icon-192.png': { file: 'icon-192.png', type: 'image/png' },
  '/icon-512.png': { file: 'icon-512.png', type: 'image/png' },
  '/icon.ico': { file: 'icon.ico', type: 'image/x-icon' }
};

function readEnvKey() {
  const envPath = path.join(__dirname, '.env');
  try {
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq < 0) continue;
      const name = trimmed.slice(0, eq).trim();
      if (name !== 'GEMINI_API_KEY') continue;
      let val = trimmed.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1).trim();
      }
      if (val) return val;
    }
  } catch {}
  return String(process.env.GEMINI_API_KEY || '').trim();
}

function sendJson(res, status, obj) {
  const payload = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(payload)
  });
  res.end(payload);
}

function isLoopbackHost(req) {
  const host = String(req.headers.host || '').trim();
  return !host || LOOPBACK_HOST_RE.test(host);
}

function readBody(req, limitBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject({ status: 413, message: 'Request body too large' });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', (err) => reject({ status: 400, message: err.message || 'Read error' }));
  });
}

const KEY_RE_1 = new RegExp('AI' + 'za[0-9A-Za-z_\\-]{10,}', 'g');
const KEY_RE_2 = new RegExp('\\bA' + 'Q\\.[0-9A-Za-z_\\-.]{10,}', 'g');

function redactKey(text, apiKey) {
  let s = String(text || '');
  if (apiKey) s = s.split(apiKey).join('[REDACTED]');
  s = s.replace(KEY_RE_1, '[REDACTED]');
  s = s.replace(KEY_RE_2, '[REDACTED]');
  return s;
}

function forwardToGemini(model, bodyObj, apiKey, clientRes) {
  const payload = JSON.stringify(bodyObj);
  const options = {
    hostname: 'generativelanguage.googleapis.com',
    port: 443,
    path: '/v1beta/models/' + encodeURIComponent(model) + ':generateContent',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
      'Content-Length': Buffer.byteLength(payload)
    }
  };

  let aborted = false;
  const upstream = https.request(options, (upRes) => {
    const status = upRes.statusCode || 502;
    const contentType = upRes.headers['content-type'] || 'application/json; charset=utf-8';
    const chunks = [];
    upRes.on('data', (chunk) => chunks.push(chunk));
    upRes.on('end', () => {
      if (aborted || clientRes.writableEnded) return;
      const buf = Buffer.concat(chunks);
      console.log(`[gemini] model=${model} status=${status}`);
      if (status >= 400) {
        let errText = '';
        try {
          const parsed = JSON.parse(buf.toString('utf8'));
          errText = String(parsed?.error?.message || '');
        } catch {}
        if (!errText) errText = buf.toString('utf8').slice(0, 250);
        console.log(`[gemini] error: ${redactKey(errText, apiKey).slice(0, 250)}`);
      }
      clientRes.writeHead(status, {
        'Content-Type': contentType,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Length': buf.length
      });
      clientRes.end(buf);
    });
    upRes.on('error', (err) => {
      if (aborted || clientRes.writableEnded) return;
      const msg = redactKey(err.message, apiKey);
      console.log(`[gemini] stream error: ${msg}`);
      if (!clientRes.headersSent) {
        sendJson(clientRes, 502, { error: { message: 'Upstream stream failed: ' + msg } });
      } else {
        clientRes.end();
      }
    });
  });

  clientRes.on('close', () => {
    if (!clientRes.writableEnded) {
      aborted = true;
      upstream.destroy();
    }
  });

  upstream.setTimeout(120000, () => {
    upstream.destroy(new Error('Upstream timeout'));
  });

  upstream.on('error', (err) => {
    if (aborted || clientRes.writableEnded) return;
    const msg = redactKey(err.message, apiKey);
    console.log(`[gemini] network error: ${msg}`);
    if (!clientRes.headersSent) {
      sendJson(clientRes, 502, { error: { message: 'Upstream request failed: ' + msg } });
    } else {
      clientRes.end();
    }
  });

  upstream.write(payload);
  upstream.end();
}

const server = http.createServer(async (req, res) => {
  let pathname = '/';
  try {
    pathname = new URL(req.url || '/', 'http://' + HOST).pathname;
  } catch {
    sendJson(res, 400, { error: { message: 'Invalid URL' } });
    return;
  }

  if (pathname.startsWith('/api/') && !isLoopbackHost(req)) {
    sendJson(res, 403, { error: { message: 'Forbidden host' } });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/status') {
    sendJson(res, 200, { ok: true, mode: 'local-pc', hasEnvKey: Boolean(readEnvKey()) });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/shutdown') {
    sendJson(res, 200, { ok: true });
    setTimeout(() => server.close(() => process.exit(0)), 50);
    return;
  }

  if (req.method === 'POST' && pathname === '/api/gemini') {
    let raw;
    try {
      raw = await readBody(req, MAX_BODY_BYTES);
    } catch (e) {
      sendJson(res, e.status || 400, { error: { message: e.message || 'Invalid body' } });
      return;
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      sendJson(res, 400, { error: { message: 'Invalid JSON body' } });
      return;
    }

    const model = String(parsed?.model || '');
    if (!MODEL_RE.test(model)) {
      sendJson(res, 400, { error: { message: 'Unsupported model' } });
      return;
    }

    const headerKey = String(req.headers['x-gemini-key'] || '').trim();
    const apiKey = headerKey || readEnvKey();
    if (!apiKey) {
      sendJson(res, 400, { error: { message: 'Missing Gemini API key' } });
      return;
    }

    if (!parsed?.body || typeof parsed.body !== 'object' || Array.isArray(parsed.body)) {
      sendJson(res, 400, { error: { message: 'Missing Gemini request body' } });
      return;
    }

    forwardToGemini(model, parsed.body, apiKey, res);
    return;
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    const entry = STATIC_FILES[pathname];
    if (!entry) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
      res.end('Not Found');
      return;
    }
    const fullPath = path.join(__dirname, entry.file);
    fs.readFile(fullPath, (err, data) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
        res.end('Not Found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': entry.type,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Length': data.length
      });
      if (req.method === 'HEAD') res.end();
      else res.end(data);
    });
    return;
  }

  sendJson(res, 405, { error: { message: 'Method not allowed' } });
});

server.on('error', (err) => {
  console.error(`[server] failed to listen on ${HOST}:${PORT}: ${err.message}`);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : PORT;
  console.log(`Ders Avi local server running at http://${HOST}:${actualPort}`);
});
