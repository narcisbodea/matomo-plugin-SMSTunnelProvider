// A local stand-in for the SMSTunnel API, for this package's tests. It answers like the real server
// (SMSserver public-api controller, checked against its code and https://smstunnel.io/openapi.json)
// and records every request, so a test can see exactly what was sent. It never sends a text anywhere.
//
// @author NARBOWEB SRL <support@smstunnel.io>
//
//   node tests/mock-api/server.mjs [--port 8080] [--host 127.0.0.1]
//
// Routes of the real API:
//   POST /api/v1/sms/send       header X-API-Key, JSON { to, message }
//   GET  /api/v1/account/usage  header X-API-Key
// Test controls (not on the real API):
//   GET  /__requests   every API request since the last reset
//   POST /__reset      forget everything, back to normal
//   POST /__control    { "mode": "normal" | "error500" | "forbidden" | "rate" | "hang", "times": n }
import http from 'node:http';
import crypto from 'node:crypto';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, value, i, all) => (value.startsWith('--') ? [...pairs, [value.slice(2), all[i + 1]]] : pairs), []),
);

// Built from pieces so that no file holds something a secret scanner takes for a real key.
export const TEST_KEY = process.env.SMSTUNNEL_FAKE_KEY || 'sk_' + 'test_' + 'FakeKeyForLocalTests0000000001';
const DAILY_LIMIT = 25;

const state = { requests: [], mode: 'normal', times: 0, sent: 0 };

function reset() {
  state.requests = [];
  state.mode = 'normal';
  state.times = 0;
  state.sent = 0;
}

function json(res, status, body, headers = {}) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text), ...headers });
  res.end(text);
  return status;
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

// The checks of SendSmsDto (dto/send-sms.dto.ts), in the server's words.
function validateSend(body) {
  const problems = [];
  for (const name of Object.keys(body)) {
    if (!['to', 'message', 'deviceId', 'defaultCountryCode', 'is2FA', 'sendAt', 'encrypted', 'encryptedPayload'].includes(name)) {
      problems.push(`property ${name} should not exist`);
    }
  }
  if (typeof body.to !== 'string') {
    problems.push('to must be a string in international format, e.g. "+14155550123"');
  } else if (!/^[\d\s.\-()+ ]{7,25}$/.test(body.to)) {
    problems.push('Phone number must contain 7-25 characters (digits, spaces, dots, dashes, + allowed)');
  }
  if (typeof body.message !== 'string') {
    problems.push('message must be a string (the text to send)');
  } else if (body.message.length < 1) {
    problems.push('message must be longer than or equal to 1 characters');
  } else if (body.message.length > 1600) {
    problems.push('message must be shorter than or equal to 1600 characters');
  }
  return problems;
}

function modeAnswer(res) {
  if (state.mode === 'normal') return null;
  const mode = state.mode;
  if (state.times > 0 && --state.times === 0) state.mode = 'normal';
  if (mode === 'error500') return json(res, 500, { statusCode: 500, message: 'Internal server error' });
  if (mode === 'forbidden') {
    return json(res, 403, { statusCode: 403, error: 'Forbidden', code: 'PERMISSION_REQUIRED', permission: 'sms:send', message: "This API key lacks the 'sms:send' permission" });
  }
  if (mode === 'rate') return json(res, 429, { statusCode: 429, message: 'ThrottlerException: Too Many Requests' }, { 'Retry-After': '42' });
  if (mode === 'hang') return 'hang'; // never answers: the caller's timeout ends it
  return null;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://mock');
  const raw = await readBody(req);

  if (url.pathname === '/__requests') return json(res, 200, { requests: state.requests });
  if (url.pathname === '/__reset' && req.method === 'POST') {
    reset();
    return json(res, 200, { ok: true });
  }
  if (url.pathname === '/__control' && req.method === 'POST') {
    const wanted = JSON.parse(raw || '{}');
    state.mode = wanted.mode || 'normal';
    state.times = wanted.times || 0;
    return json(res, 200, { ok: true, mode: state.mode, times: state.times });
  }

  let body = null;
  try {
    body = raw === '' ? null : JSON.parse(raw);
  } catch {
    body = undefined;
  }
  const entry = {
    method: req.method,
    path: url.pathname,
    apiKey: req.headers['x-api-key'] ?? null,
    contentType: req.headers['content-type'] ?? null,
    userAgent: req.headers['user-agent'] ?? null,
    body,
    raw,
    status: null,
  };
  state.requests.push(entry);
  const done = (status) => {
    entry.status = status;
  };

  const isSend = req.method === 'POST' && url.pathname === '/api/v1/sms/send';
  const isUsage = req.method === 'GET' && url.pathname === '/api/v1/account/usage';
  if (!isSend && !isUsage) {
    return done(json(res, 404, { statusCode: 404, error: 'Not Found', message: `Cannot ${req.method} ${url.pathname}` }));
  }

  if (entry.apiKey !== TEST_KEY) {
    return done(json(res, 401, { message: 'Invalid or expired API key', error: 'Unauthorized', statusCode: 401 }));
  }

  const forced = modeAnswer(res);
  if (forced !== null) return done(forced);

  if (isUsage) {
    return done(
      json(res, 200, {
        success: true,
        data: {
          plan: 'free',
          accountType: 'standard',
          usage: { smsClean: state.sent, smsBranded: 0, twoFaClean: 0, smsCleanMonth: state.sent },
          limits: { smsClean: DAILY_LIMIT, twoFaClean: 50, smsCleanPerMonth: 500, smsBrandedPerDay: 25 },
          remaining: { smsClean: DAILY_LIMIT - state.sent, twoFaClean: 50, smsCleanMonth: 500 - state.sent, smsBranded: 25 },
        },
      }),
    );
  }

  if (body === undefined || body === null || typeof body !== 'object' || Array.isArray(body)) {
    return done(json(res, 400, { statusCode: 400, error: 'Bad Request', message: 'Unexpected token in JSON' }));
  }
  const problems = validateSend(body);
  if (problems.length) return done(json(res, 400, { statusCode: 400, error: 'Bad Request', message: problems }));
  if (/^\+?\d{3,6}$/.test(body.to.replace(/[\s.\-()]/g, ''))) {
    return done(json(res, 400, { statusCode: 400, error: 'Bad Request', message: 'Sending to short/premium numbers is blocked for security' }));
  }

  state.sent += 1;
  const messageId = crypto.randomBytes(12).toString('hex');
  const left = DAILY_LIMIT - state.sent;
  return done(
    json(res, 200, {
      success: true,
      messageId,
      queued: false,
      data: { messageId, branded: false, queued: false, remaining: { clean: left, total: left } },
    }),
  );
});

const port = Number(args.port ?? process.env.PORT ?? 8080);
const host = args.host ?? process.env.HOST ?? '127.0.0.1';
server.listen(port, host, () => console.log(`mock SMSTunnel API on http://${host}:${server.address().port}`));
