import { createReadStream, statSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FAULT_TYPES } from './simulator.js';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

export function createApp({
  store, simulator, hub, metrics = null, getSystemStats = () => ({}), apiToken = null,
}) {
  return async function app(request, response) {
    try {
      const url = new URL(request.url, 'http://localhost');
      if (apiToken && isProtectedMutation(request.method, url.pathname)
        && !validBearerToken(request.headers.authorization, apiToken)) {
        return json(response, 401, { error: 'Operator API token required' }, {
          'WWW-Authenticate': 'Bearer realm="voltstream-operator"',
        });
      }
      if (request.method === 'GET' && url.pathname === '/healthz') {
        return json(response, 200, { status: 'ok', devices: store.listDevices().length, streamClients: hub.size });
      }
      if (request.method === 'GET' && url.pathname === '/api/devices') {
        return json(response, 200, { devices: store.listDevices() });
      }
      if (request.method === 'GET' && url.pathname === '/api/alerts') {
        return json(response, 200, { alerts: store.getAlerts(numberParam(url, 'limit', 25, 100)) });
      }
      if (request.method === 'GET' && url.pathname === '/api/metrics') {
        const database = typeof store.stats === 'function' ? store.stats() : {};
        return json(response, 200, metrics?.snapshot({ streamClients: hub.size, ...database, ...getSystemStats() }) ?? database);
      }
      const acknowledgementMatch = url.pathname.match(/^\/api\/alerts\/([^/]+)\/acknowledgement$/);
      if (request.method === 'PATCH' && acknowledgementMatch) {
        const body = await readJson(request);
        const acknowledgedBy = typeof body.acknowledgedBy === 'string'
          ? body.acknowledgedBy.trim() : 'dashboard operator';
        if (!acknowledgedBy || acknowledgedBy.length > 80) {
          return json(response, 400, { error: 'acknowledgedBy must be between 1 and 80 characters' });
        }
        const alert = store.acknowledgeAlert(
          decodeURIComponent(acknowledgementMatch[1]), { acknowledgedBy },
        );
        if (!alert) return json(response, 404, { error: 'Alert not found' });
        hub.publish('alert-acknowledged', { alert });
        return json(response, 200, { alert });
      }
      const historyMatch = url.pathname.match(/^\/api\/devices\/([^/]+)\/history$/);
      if (request.method === 'GET' && historyMatch) {
        const deviceId = decodeURIComponent(historyMatch[1]);
        if (!store.getDevice(deviceId)) return json(response, 404, { error: 'Device not found' });
        return json(response, 200, { deviceId, samples: store.getHistory(deviceId, numberParam(url, 'limit', 60, 120)) });
      }
      if (request.method === 'GET' && url.pathname === '/api/events') {
        response.writeHead(200, {
          'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        const unsubscribe = hub.subscribe(response);
        request.on('close', unsubscribe);
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/faults') {
        const body = await readJson(request);
        if (!body.deviceId || !FAULT_TYPES.includes(body.type)) {
          return json(response, 400, { error: `deviceId and type (${FAULT_TYPES.join(', ')}) are required` });
        }
        try {
          const fault = simulator.injectFault(body.deviceId, body.type, Number(body.durationSeconds) || 30);
          store.setInjectedFault(body.deviceId, body.type);
          hub.publish('fault-injected', { deviceId: body.deviceId, type: body.type, expiresAt: new Date(fault.expiresAt).toISOString() });
          return json(response, 202, { accepted: true, deviceId: body.deviceId, type: body.type });
        } catch (error) {
          return json(response, 404, { error: error.message });
        }
      }
      const clearFaultMatch = url.pathname.match(/^\/api\/faults\/([^/]+)$/);
      if (request.method === 'DELETE' && clearFaultMatch) {
        const deviceId = decodeURIComponent(clearFaultMatch[1]);
        try {
          const cleared = simulator.clearFault(deviceId);
          store.clearInjectedFault(deviceId);
          hub.publish('fault-cleared', { deviceId, cleared, timestamp: new Date().toISOString() });
          return json(response, 200, { cleared, deviceId });
        } catch (error) {
          return json(response, 404, { error: error.message });
        }
      }
      if (request.method === 'GET') return serveStatic(url.pathname, response);
      return json(response, 404, { error: 'Not found' });
    } catch (error) {
      return json(response, error instanceof SyntaxError ? 400 : 500, { error: error.message });
    }
  };
}

function json(response, status, body, extraHeaders = {}) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extraHeaders,
  });
  response.end(JSON.stringify(body));
}

function isProtectedMutation(method, pathname) {
  return (method === 'POST' && pathname === '/api/faults')
    || (method === 'DELETE' && /^\/api\/faults\/[^/]+$/.test(pathname))
    || (method === 'PATCH' && /^\/api\/alerts\/[^/]+\/acknowledgement$/.test(pathname));
}

function validBearerToken(header, expected) {
  const match = typeof header === 'string' ? header.match(/^Bearer (.+)$/i) : null;
  if (!match) return false;
  const actualBuffer = Buffer.from(match[1]);
  const expectedBuffer = Buffer.from(expected);
  return actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer);
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 16_384) throw new Error('Request body too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

function numberParam(url, name, fallback, max) {
  const value = Number.parseInt(url.searchParams.get(name) ?? '', 10);
  return Number.isFinite(value) ? Math.max(1, Math.min(value, max)) : fallback;
}

function serveStatic(pathname, response) {
  const requested = pathname === '/' ? 'index.html' : pathname.slice(1);
  const safePath = normalize(requested).replace(/^(\.\.(\/|\\|$))+/, '');
  const file = join(publicDir, safePath);
  if (!file.startsWith(publicDir)) return json(response, 403, { error: 'Forbidden' });
  try {
    if (!statSync(file).isFile()) throw new Error('Not a file');
    response.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' });
    createReadStream(file).pipe(response);
  } catch {
    json(response, 404, { error: 'Not found' });
  }
}
