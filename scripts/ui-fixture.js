'use strict';

// Test-only local fixture: serves the real dashboard (public/) and the real
// server app backed by a deterministic fake PR.SOCIAL Worker API. It never
// touches the network and uses throwaway credentials that exist only here.

const http = require('node:http');
const { createClient } = require('../server/prsocial');
const { createApp } = require('../server/app');

const API_TOKEN = 'prsa_LOCAL_FIXTURE_TOKEN_000000';
const ACCESS_KEY = 'ribhi-local-test-key-123';
const PORT = Number(process.env.PORT) || 4173;

const ordersByService = {
  1: [{ order_id: 1001, account: 'test_user', url: 'https://www.instagram.com/test_user/', reward: 0.15, hold_days: 0 }],
  2: [{ order_id: 1002, account: 'test_user', url: 'https://www.instagram.com/p/test/', reward: 0.1, hold_days: 0 }],
};

const upstreamFetch = async (url, options = {}) => {
  const p = url.pathname;
  const method = (options.method || 'GET').toUpperCase();
  const body = options.body ? JSON.parse(options.body) : null;
  const respond = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data });

  if (p === '/api/v1/health') return respond({ ok: true, service: 'PR.SOCIAL Worker API', version: '2.1.0', redis: true });
  if (p === '/api/v1/services') {
    return respond({
      ok: true,
      services: [
        { service_id: 1, name: 'Follow on Instagram', platform: 'instagram', action: 'follow', reward: 0.15, available: 10, delay: 3 },
        { service_id: 2, name: 'Like on Instagram', platform: 'instagram', action: 'like', reward: 0.1, available: 25, delay: 2 },
      ],
    });
  }
  if (p === '/api/v1/accounts' && method === 'GET') {
    return respond({ ok: true, total: 1, accounts: [{ username: 'test_user', platform: 'instagram', status: 'active', check_status: 'passed' }] });
  }
  if (p === '/api/v1/accounts/add') return respond({ ok: true, added: body && body.usernames });
  if (p === '/api/v1/getOrders' && method === 'POST') {
    const serviceId = Number(body && body.service_id);
    return respond({ ok: true, orders: ordersByService[serviceId] || [], ttl: 600, retry_after: 60 });
  }
  if (p === '/api/v1/report') return respond({ ok: true, results: [] });
  if (p === '/api/v1/check') return respond({ ok: true, status: 'on_check' });
  if (p === '/api/v1/ignore') return respond({ ok: true, ignored: true });
  return respond({ error: 'not_found' }, 404);
};

const config = {
  host: '127.0.0.1',
  port: PORT,
  apiBase: 'https://api.pr.social/api/v1',
  apiToken: API_TOKEN,
  accessKey: ACCESS_KEY,
  pollIntervalMs: 60000,
  defaultServiceIds: [],
  orderBatchSize: 200,
  requestTimeoutMs: 5000,
};

const client = createClient({ apiBase: config.apiBase, apiToken: API_TOKEN, fetchImpl: upstreamFetch, timeoutMs: 5000 });
const logger = { error: () => {}, warn: () => {}, log: () => {} };
const handler = createApp({ config, client, logger });
const server = http.createServer(handler);
server.listen(PORT, '127.0.0.1', () => {
  console.log('RIBHI UI fixture on http://127.0.0.1:' + PORT);
});
