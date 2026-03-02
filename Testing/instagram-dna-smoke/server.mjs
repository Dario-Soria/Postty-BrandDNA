import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, '..', '..', '.env') });

const PORT = Number(process.env.TEST_SMOKE_PORT || 9090);
const DEFAULT_BACKEND_BASE = process.env.TEST_SMOKE_BACKEND_BASE || 'http://localhost:8080';
const DEFAULT_REDIRECT_URL = process.env.TEST_SMOKE_REDIRECT_URL || `http://localhost:${PORT}/oauth/callback`;

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function sendHtml(res, statusCode, html) {
  res.writeHead(statusCode, { 'content-type': 'text/html; charset=utf-8' });
  res.end(html);
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (chunks.length === 0) return {};
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

function normalizeBackendBase(raw) {
  const value = typeof raw === 'string' && raw.trim() ? raw.trim() : DEFAULT_BACKEND_BASE;
  const parsed = new URL(value);
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Invalid backend base URL protocol');
  return parsed.toString().replace(/\/+$/, '');
}

function parseBackendBaseOrReply(res, raw, endpoint) {
  try {
    return normalizeBackendBase(raw);
  } catch (error) {
    sendJson(res, 400, {
      ok: false,
      endpoint,
      error: 'validation_error',
      message: error instanceof Error ? error.message : 'Invalid backendBase',
      missing: ['backendBase (http/https URL)'],
      hint: `Use a valid backend base URL, for example: ${DEFAULT_BACKEND_BASE}`,
    });
    return null;
  }
}

function toTrimmedString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function validateRequiredFields(res, endpoint, fields) {
  const missing = fields.filter((field) => !field.value).map((field) => field.name);
  if (missing.length === 0) return true;
  sendJson(res, 400, {
    ok: false,
    endpoint,
    error: 'validation_error',
    message: 'Missing required fields.',
    missing,
  });
  return false;
}

async function forwardRequest(params) {
  const { backendBase, method, endpointPath, token, body } = params;
  const url = `${backendBase}${endpointPath}`;
  const headers = { 'content-type': 'application/json' };
  if (token && token.trim()) headers.authorization = `Bearer ${token.trim()}`;

  const response = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  const text = await response.text();
  let parsed;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { raw: text };
  }

  return {
    status: response.status,
    ok: response.ok,
    data: parsed,
  };
}

function getPublicConfig() {
  return {
    backendDefault: DEFAULT_BACKEND_BASE,
    redirectDefault: DEFAULT_REDIRECT_URL,
    firebase: {
      apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY || '',
      authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN || '',
      projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || '',
      appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID || '',
      messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID || '',
      storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET || '',
    },
  };
}

function renderOauthCallbackHtml(result) {
  const safe = JSON.stringify(result).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Instagram OAuth Callback</title></head>
  <body>
    <p>Instagram OAuth completed. You can close this window.</p>
    <script>
      (function () {
        const payload = ${safe};
        try {
          if (window.opener && !window.opener.closed) {
            window.opener.postMessage({ type: 'instagram_oauth_result', payload }, '*');
          } else {
            localStorage.setItem('instagram_oauth_result', JSON.stringify(payload));
            window.location.replace('/');
            return;
          }
        } finally {
          setTimeout(function () { window.close(); }, 250);
        }
      })();
    </script>
  </body>
</html>`;
}

const server = http.createServer(async (req, res) => {
  try {
    const requestUrl = new URL(req.url || '/', `http://localhost:${PORT}`);

    if (req.method === 'GET' && requestUrl.pathname === '/') {
      const html = await readFile(path.join(__dirname, 'public', 'index.html'), 'utf8');
      return sendHtml(res, 200, html);
    }

    if (req.method === 'POST' && requestUrl.pathname === '/api/connect-start') {
      const body = await readJsonBody(req);
      const endpoint = '/api/connect-start';
      const backendBase = parseBackendBaseOrReply(res, body.backendBase, endpoint);
      if (!backendBase) return;
      if (!validateRequiredFields(res, endpoint, [
        { name: 'token', value: toTrimmedString(body.token) },
        { name: 'redirectUrl', value: toTrimmedString(body.redirectUrl) || DEFAULT_REDIRECT_URL },
      ])) {
        return;
      }
      const result = await forwardRequest({
        backendBase,
        method: 'POST',
        endpointPath: '/instagram/dna/connect/start',
        token: body.token,
        body: {
          workspaceId: body.workspaceId,
          redirectUrl: body.redirectUrl || DEFAULT_REDIRECT_URL,
        },
      });
      return sendJson(res, 200, result);
    }

    if (req.method === 'POST' && requestUrl.pathname === '/api/sync') {
      const body = await readJsonBody(req);
      const endpoint = '/api/sync';
      const backendBase = parseBackendBaseOrReply(res, body.backendBase, endpoint);
      if (!backendBase) return;
      if (!validateRequiredFields(res, endpoint, [
        { name: 'token', value: toTrimmedString(body.token) },
      ])) {
        return;
      }
      const result = await forwardRequest({
        backendBase,
        method: 'POST',
        endpointPath: '/instagram/dna/sync',
        token: body.token,
        body: {
          workspaceId: body.workspaceId,
          igUserId: body.igUserId || undefined,
          sampleSize: 18,
          debug: Boolean(body.debug),
        },
      });
      return sendJson(res, 200, result);
    }

    if (req.method === 'POST' && requestUrl.pathname === '/api/job') {
      const body = await readJsonBody(req);
      const endpoint = '/api/job';
      const backendBase = parseBackendBaseOrReply(res, body.backendBase, endpoint);
      if (!backendBase) return;
      if (!validateRequiredFields(res, endpoint, [
        { name: 'token', value: toTrimmedString(body.token) },
        { name: 'jobId', value: toTrimmedString(body.jobId) },
      ])) {
        return;
      }
      const query = new URLSearchParams({ workspaceId: body.workspaceId || '' });
      const result = await forwardRequest({
        backendBase,
        method: 'GET',
        endpointPath: `/instagram/dna/jobs/${encodeURIComponent(body.jobId || '')}?${query.toString()}`,
        token: body.token,
      });
      return sendJson(res, 200, result);
    }

    if (req.method === 'POST' && requestUrl.pathname === '/api/profile') {
      const body = await readJsonBody(req);
      const endpoint = '/api/profile';
      const backendBase = parseBackendBaseOrReply(res, body.backendBase, endpoint);
      if (!backendBase) return;
      if (!validateRequiredFields(res, endpoint, [
        { name: 'token', value: toTrimmedString(body.token) },
        { name: 'igUserId', value: toTrimmedString(body.igUserId) },
      ])) {
        return;
      }
      const query = new URLSearchParams({
        workspaceId: body.workspaceId || '',
        igUserId: body.igUserId || '',
      });
      const result = await forwardRequest({
        backendBase,
        method: 'GET',
        endpointPath: `/instagram/dna/profile?${query.toString()}`,
        token: body.token,
      });
      return sendJson(res, 200, result);
    }

    if (req.method === 'POST' && requestUrl.pathname === '/api/brand-analyze') {
      const body = await readJsonBody(req);
      const endpoint = '/api/brand-analyze';
      const backendBase = parseBackendBaseOrReply(res, body.backendBase, endpoint);
      if (!backendBase) return;
      if (
        !validateRequiredFields(res, endpoint, [
          { name: 'token', value: toTrimmedString(body.token) },
          { name: 'workspaceId', value: toTrimmedString(body.workspaceId) },
        ])
      ) {
        return;
      }

      const result = await forwardRequest({
        backendBase,
        method: 'POST',
        endpointPath: '/brand/analyze',
        token: body.token,
        body: {
          workspaceId: body.workspaceId,
          structural: body.structural,
          captionSamples: body.captionSamples,
          mediaTypes: body.mediaTypes,
          sampleSize: body.sampleSize,
        },
      });
      return sendJson(res, 200, result);
    }

    if (req.method === 'GET' && requestUrl.pathname === '/api/health') {
      return sendJson(res, 200, {
        ok: true,
        smokeUi: 'instagram-dna-smoke',
        backendDefault: DEFAULT_BACKEND_BASE,
      });
    }

    if (req.method === 'GET' && requestUrl.pathname === '/api/config') {
      return sendJson(res, 200, {
        ok: true,
        config: getPublicConfig(),
      });
    }

    if (req.method === 'POST' && requestUrl.pathname === '/api/workspace-default') {
      const body = await readJsonBody(req);
      const token = typeof body.token === 'string' ? body.token.trim() : '';
      const autoProvision =
        typeof body.autoProvision === 'boolean'
          ? body.autoProvision
          : String(body.autoProvision || '').trim().toLowerCase() !== 'false';
      const endpoint = '/api/workspace-default';
      const backendBase = parseBackendBaseOrReply(res, body.backendBase, endpoint);
      if (!backendBase) return;
      if (!token) {
        return sendJson(res, 400, {
          ok: false,
          endpoint,
          error: 'validation_error',
          message: 'Missing required fields.',
          missing: ['token'],
        });
      }
      const result = await forwardRequest({
        backendBase,
        method: 'GET',
        endpointPath: `/instagram/dna/workspace/default?autoProvision=${autoProvision ? '1' : '0'}`,
        token,
      });
      return sendJson(res, 200, result);
    }

    if (req.method === 'GET' && requestUrl.pathname === '/oauth/callback') {
      const backendBase = normalizeBackendBase(requestUrl.searchParams.get('backendBase') || '');
      const code = requestUrl.searchParams.get('code') || '';
      const state = requestUrl.searchParams.get('state') || '';
      const result = await forwardRequest({
        backendBase,
        method: 'GET',
        endpointPath: `/instagram/dna/connect/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
      });
      return sendHtml(res, 200, renderOauthCallbackHtml(result));
    }

    return sendJson(res, 404, { error: 'Not found' });
  } catch (error) {
    return sendJson(res, 500, {
      error: error instanceof Error ? error.message : 'Unexpected error',
    });
  }
});

server.listen(PORT, () => {
  console.log(`Instagram DNA smoke UI running on http://localhost:${PORT}`);
});
