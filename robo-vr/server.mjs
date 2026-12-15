import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const gzipAsync = promisify(zlib.gzip);

function loadDotEnv(envPath) {
  let raw;
  try {
    raw = fs.readFileSync(envPath, 'utf8');
  } catch {
    return;
  }

  const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const match = trimmed.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;

    const key = match[1];
    let val = match[2].trim();

    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      const quote = val[0];
      val = val.slice(1, -1);
      if (quote === '"') {
        val = val
          .replace(/\\n/g, '\n')
          .replace(/\\r/g, '\r')
          .replace(/\\t/g, '\t')
          .replace(/\\"/g, '"')
          .replace(/\\\\/g, '\\');
      }
    } else {
      const hashIdx = val.search(/\s+#/);
      if (hashIdx !== -1) {
        val = val.slice(0, hashIdx).trim();
      }
    }

    process.env[key] = val;
  }
}

loadDotEnv(path.join(__dirname, '.env'));

const PORT = Number(process.env.PORT || 8080);
const MAX_CHAT_BODY_BYTES = 32 * 1024;
const CHAT_TIMEOUT_MS = 30_000;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQ = 20;
const MAX_GZIP_CACHE_ENTRIES = 32;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
};

const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.glb', '.gltf', '.svg']);
const ALLOWED_EXACT_STATIC = new Set(['/index.html', '/robo_v1.glb']);
const ALLOWED_SRC_JS_RE = /^\/src\/[A-Za-z0-9._-]+\.js$/;
const BLOCKED_SENSITIVE_RE = /(^|\/)\.|^\/(server\.mjs|tunnel\.mjs)$|\.bat$/i;

const gzipCache = new Map();
const gzipInFlight = new Map();
const rateLimitBuckets = new Map();

const rateCleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [ip, bucket] of rateLimitBuckets.entries()) {
    if (now >= bucket.resetAt) {
      rateLimitBuckets.delete(ip);
    }
  }
}, RATE_LIMIT_WINDOW_MS);
rateCleanupTimer.unref();

function getWebhookUrl() {
  loadDotEnv(path.join(__dirname, '.env'));
  const raw = String(process.env.WEBHOOK_IA_TOTEM || '').trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function checkRateLimit(ip) {
  const now = Date.now();
  let bucket = rateLimitBuckets.get(ip);
  if (!bucket || now >= bucket.resetAt) {
    bucket = { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };
    rateLimitBuckets.set(ip, bucket);
  }
  bucket.count += 1;
  return {
    allowed: bucket.count <= RATE_LIMIT_MAX_REQ,
    retryAfterSec: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
  };
}

function readJsonBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        const err = new Error('Payload too large');
        err.statusCode = 413;
        req.resume();
        fail(err);
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        const err = new Error('Corpo JSON vazio.');
        err.statusCode = 400;
        reject(err);
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        const err = new Error('JSON inválido.');
        err.statusCode = 400;
        reject(err);
      }
    });

    req.on('error', (err) => {
      err.statusCode = 400;
      fail(err);
    });
  });
}

function cleanTextFormatting(raw) {
  let text = String(raw || '').trim();
  if (!text) return '';

  // Unescape JSON/string literal escapes (\n, \r, \t, \", \')
  text = text
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\n')
    .replace(/\\t/g, '  ')
    .replace(/\\"/g, '"')
    .replace(/\\'/g, "'");

  // Remove leaked JSON string wrappers like {"output": "..."} or trailing "}
  text = text
    .replace(/^\s*\{[\s\S]*?"(?:output|reply|text|response|message|answer|content)"\s*:\s*"?/, '')
    .replace(/["\s}]+$/, (m) => (m.includes('?') || m.includes('.') || m.includes('!') ? m : ''));

  return text.trim();
}

function extractTextFromPayload(data, depth = 0) {
  if (data == null || depth > 6) return '';

  if (typeof data === 'string') {
    let s = data.trim();
    // Recursively parse if stringified JSON
    if ((s.startsWith('{') && s.endsWith('}')) || (s.startsWith('[') && s.endsWith(']'))) {
      try {
        const nested = JSON.parse(s);
        const extracted = extractTextFromPayload(nested, depth + 1);
        if (extracted) return cleanTextFormatting(extracted);
      } catch {
        // Not JSON
      }
    }
    return cleanTextFormatting(s);
  }

  if (Array.isArray(data)) {
    for (const item of data) {
      const found = extractTextFromPayload(item, depth + 1);
      if (found) return cleanTextFormatting(found);
    }
    return '';
  }

  if (typeof data === 'object') {
    const priorityKeys = [
      'resposta',
      'reply',
      'output',
      'response',
      'text',
      'message',
      'mensagem',
      'answer',
      'content',
      'result',
      'resultado',
      'saida',
      'data',
      'choices',
      'candidates',
      'parts',
    ];
    for (const key of priorityKeys) {
      if (Object.prototype.hasOwnProperty.call(data, key) && data[key] != null) {
        const found = extractTextFromPayload(data[key], depth + 1);
        if (found) return cleanTextFormatting(found);
      }
    }

    // Fallback: search any valid non-empty string in the object
    for (const [key, value] of Object.entries(data)) {
      if (typeof value === 'string' && value.trim()) {
        const cleaned = cleanTextFormatting(value);
        if (cleaned) return cleaned;
      }
    }
  }

  return '';
}

function extractWebhookReply(rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return '';

  try {
    const parsed = JSON.parse(trimmed);
    const extracted = extractTextFromPayload(parsed);
    if (extracted) return cleanTextFormatting(extracted);
  } catch {
    // Plain text or unparsed JSON fragment from webhook
  }

  return cleanTextFormatting(trimmed);
}

async function handleApiHealth(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { error: 'Método não permitido.' }, { Allow: 'GET, HEAD' });
    return;
  }

  const payload = {
    ok: true,
    app: 'robo-v1-vr',
    webhookConfigured: Boolean(getWebhookUrl()),
  };
  const body = JSON.stringify(payload);
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  res.end(body);
}

async function handleApiChat(req, res) {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Método não permitido. Use POST.' }, { Allow: 'POST' });
    return;
  }

  const ip = getClientIp(req);
  const limit = checkRateLimit(ip);
  if (!limit.allowed) {
    sendJson(
      res,
      429,
      { error: 'Muitas mensagens enviadas em pouco tempo. Aguarde alguns segundos.' },
      { 'Retry-After': String(limit.retryAfterSec) }
    );
    return;
  }

  let body;
  try {
    body = await readJsonBody(req, MAX_CHAT_BODY_BYTES);
  } catch (err) {
    sendJson(res, err.statusCode || 400, { error: err.message || 'Requisição inválida.' });
    return;
  }

  const message = typeof body?.message === 'string' ? body.message.trim() : '';
  if (!message) {
    sendJson(res, 400, { error: 'Campo "message" é obrigatório.' });
    return;
  }
  if (message.length > 2000) {
    sendJson(res, 400, { error: 'Mensagem excede o limite de 2000 caracteres.' });
    return;
  }

  const rawSessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';
  const sessionId = rawSessionId ? rawSessionId.slice(0, 128) : `session-${crypto.randomUUID()}`;

  const webhookUrl = getWebhookUrl();
  if (!webhookUrl) {
    sendJson(res, 503, {
      error: 'IA indisponível: variável WEBHOOK_IA_TOTEM não configurada no servidor.',
    });
    return;
  }

  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('timeout'));
  }, CHAT_TIMEOUT_MS);

  const onClientClose = () => {
    if (!res.writableEnded) {
      controller.abort(new Error('client_closed'));
    }
  };
  res.on('close', onClientClose);

  try {
    const upstream = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/plain;q=0.9',
      },
      body: JSON.stringify({ message, sessionId }),
      signal: controller.signal,
    });

    const rawText = await upstream.text();
    if (!upstream.ok) {
      console.error(`[API /api/chat] Webhook retornou HTTP ${upstream.status}`);
      sendJson(res, 502, {
        error: `O serviço de IA retornou erro (HTTP ${upstream.status}). Tente novamente.`,
      });
      return;
    }

    const reply = extractWebhookReply(rawText);
    if (!reply) {
      sendJson(res, 502, {
        error: 'O serviço de IA retornou uma resposta vazia.',
      });
      return;
    }

    sendJson(res, 200, { reply });
  } catch (err) {
    if (res.writableEnded) return;
    if (timedOut) {
      sendJson(res, 504, { error: 'A IA demorou muito para responder. Tente novamente.' });
      return;
    }
    if (controller.signal.aborted) {
      return;
    }
    console.error('[API /api/chat] Erro ao consultar webhook:', err?.message || err);
    sendJson(res, 502, { error: 'Falha de comunicação com o serviço de IA.' });
  } finally {
    clearTimeout(timeoutId);
    res.off('close', onClientClose);
  }
}

function isEtagMatch(ifNoneMatchHeader, etag) {
  if (!ifNoneMatchHeader) return false;
  const cleanTarget = etag.replace(/^W\//, '');
  const candidates = String(ifNoneMatchHeader)
    .split(',')
    .map((s) => s.trim());
  return candidates.some((c) => c === '*' || c.replace(/^W\//, '') === cleanTarget);
}

async function getGzippedBuffer(filePath, stats) {
  const cached = gzipCache.get(filePath);
  if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
    return cached.buffer;
  }

  const flightKey = `${filePath}:${stats.mtimeMs}:${stats.size}`;
  let pending = gzipInFlight.get(flightKey);
  if (!pending) {
    pending = (async () => {
      const raw = await fs.promises.readFile(filePath);
      const gz = await gzipAsync(raw, { level: 6 });
      if (gzipCache.size >= MAX_GZIP_CACHE_ENTRIES && !gzipCache.has(filePath)) {
        const oldestKey = gzipCache.keys().next().value;
        if (oldestKey !== undefined) gzipCache.delete(oldestKey);
      }
      gzipCache.set(filePath, {
        mtimeMs: stats.mtimeMs,
        size: stats.size,
        buffer: gz,
      });
      return gz;
    })();
    gzipInFlight.set(flightKey, pending);
    pending.finally(() => {
      gzipInFlight.delete(flightKey);
    });
  }

  return pending;
}

async function handleStaticRequest(req, res, rawUrlPath) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    res.end('Method Not Allowed');
    return;
  }

  if (rawUrlPath === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(rawUrlPath);
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }

  if (decodedPath.includes('\0') || decodedPath.includes('\\') || decodedPath.includes('..')) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  const normalizedUrl = decodedPath === '/' ? '/index.html' : path.posix.normalize(decodedPath);

  if (BLOCKED_SENSITIVE_RE.test(normalizedUrl)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  const isAllowed =
    ALLOWED_EXACT_STATIC.has(normalizedUrl) || ALLOWED_SRC_JS_RE.test(normalizedUrl);
  if (!isAllowed) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }

  const filePath = path.resolve(__dirname, '.' + normalizedUrl);
  const rootPrefix = __dirname.endsWith(path.sep) ? __dirname : __dirname + path.sep;
  if (!filePath.startsWith(rootPrefix)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  let stats;
  try {
    stats = await fs.promises.stat(filePath);
    if (!stats.isFile()) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
  } catch {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const acceptEnc = String(req.headers['accept-encoding'] || '');
  const useGzip = COMPRESSIBLE.has(ext) && /\bgzip\b/i.test(acceptEnc);
  const cacheControl = ext === '.glb' ? 'public, max-age=600' : 'no-cache';
  const baseTag = `${stats.size.toString(16)}-${Math.trunc(stats.mtimeMs).toString(16)}`;
  const etag = useGzip ? `"${baseTag}-gz"` : `"${baseTag}"`;

  if (isEtagMatch(req.headers['if-none-match'], etag)) {
    res.writeHead(304, {
      ETag: etag,
      'Cache-Control': cacheControl,
      Vary: 'Accept-Encoding',
      'X-Uncompressed-Length': String(stats.size),
    });
    res.end();
    return;
  }

  const commonHeaders = {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': cacheControl,
    Vary: 'Accept-Encoding',
    ETag: etag,
    'X-Uncompressed-Length': String(stats.size),
  };

  if (useGzip) {
    try {
      const gzBuffer = await getGzippedBuffer(filePath, stats);
      res.writeHead(200, {
        ...commonHeaders,
        'Content-Encoding': 'gzip',
        'Content-Length': gzBuffer.length,
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      res.end(gzBuffer);
    } catch (err) {
      console.error('Erro ao comprimir arquivo:', err?.message || err);
      if (!res.headersSent) {
        res.writeHead(500);
        res.end('Internal Server Error');
      }
    }
    return;
  }

  res.writeHead(200, {
    ...commonHeaders,
    'Content-Length': stats.size,
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  const stream = fs.createReadStream(filePath);
  stream.on('error', (err) => {
    console.error('Erro ao ler arquivo estático:', err?.message || err);
    if (!res.headersSent) {
      res.writeHead(500);
      res.end('Internal Server Error');
    } else if (!res.writableEnded) {
      res.destroy();
    }
  });
  res.on('close', () => {
    if (!res.writableEnded) {
      stream.destroy();
    }
  });
  stream.pipe(res);
}

const server = http.createServer((req, res) => {
  const rawUrlPath = (req.url || '/').split('?')[0];

  const task =
    rawUrlPath === '/api/health'
      ? handleApiHealth(req, res)
      : rawUrlPath === '/api/chat'
        ? handleApiChat(req, res)
        : handleStaticRequest(req, res, rawUrlPath);

  Promise.resolve(task).catch((err) => {
    console.error('Erro inesperado na requisição:', err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: 'Erro interno no servidor.' });
    } else if (!res.writableEnded) {
      res.end();
    }
  });
});

let currentPort = PORT;

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE' && currentPort < PORT + 10) {
    console.log(`Porta ${currentPort} já está em uso, tentando porta ${currentPort + 1}...`);
    currentPort += 1;
    server.listen(currentPort);
    return;
  }
  console.error('Erro ao iniciar servidor:', err);
  process.exit(1);
});

server.listen(currentPort, () => {
  const webhookStatus = getWebhookUrl() ? 'configurado' : 'NÃO configurado';
  console.log(`VR Robot Arena rodando em http://localhost:${currentPort} (webhook IA: ${webhookStatus})`);
});
