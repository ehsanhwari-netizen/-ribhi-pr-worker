'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { main } = require('../worker');

function createLogger() {
  const logs = [];
  const errors = [];
  return {
    logs,
    errors,
    log: (...args) => logs.push(args.join(' ')),
    error: (...args) => errors.push(args.join(' ')),
  };
}

function createFakeApi(orders, services) {
  const calls = [];
  const fetchImpl = async (urlString, options = {}) => {
    const url = new URL(urlString);
    const method = (options.method || 'GET').toUpperCase();
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ method, path: url.pathname, token: url.searchParams.get('api_token'), body });
    const respond = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data });

    if (url.pathname === '/api/v1/services') {
      return respond({ ok: true, services });
    }
    if (url.pathname === '/api/v1/getOrders' && method === 'POST') {
      return respond({ ok: true, orders, ttl: 600, retry_after: 60 });
    }
    throw new Error(`unexpected call ${method} ${url.pathname}`);
  };
  return { calls, fetchImpl };
}

const SERVICES = [
  { service_id: 2, name: 'Instagram متابعين', platform: 'instagram', action: 'follow', reward: 0.25 },
  { service_id: 7, name: 'Instagram إعجابات', platform: 'instagram', action: 'like', reward: 0.2 },
  { service_id: 12, name: 'TikTok إعجابات', platform: 'tiktok', action: 'like', reward: 0.1 },
];

test('worker.js picks the real Instagram Like service id and rejects profile links', async () => {
  const logger = createLogger();
  const api = createFakeApi(
    [{ order_id: 4605790, account: 'delaro4444', url: 'https://www.instagram.com/korsakvlad/', reward: 0.2 }],
    SERVICES
  );
  const result = await main({
    env: { PR_SOCIAL_API_TOKEN: 'test-token' },
    fetchImpl: api.fetchImpl,
    logger,
  });

  assert.equal(result.serviceId, 7, 'must not assume service_id 2 is Like');
  const getOrders = api.calls.find((c) => c.path === '/api/v1/getOrders');
  assert.equal(getOrders.method, 'POST');
  assert.deepEqual(getOrders.body, { service_id: 7, count: 1 });
  assert.equal(getOrders.token, 'test-token');
  assert.equal(result.accepted.length, 0);
  assert.equal(result.rejected.length, 1);
  assert.equal(result.rejected[0].reason, 'like_order_not_post_url');
  assert.equal(result.rejected[0].url_kind, 'profile');
  assert.ok(logger.errors.some((line) => line.includes('4605790')), 'rejection must be logged');
  assert.ok(!logger.logs.some((line) => line.includes('تم استلام المهمة')), 'rejected order must not be presented as taken');
  assert.ok(!api.calls.some((c) => ['/api/v1/report', '/api/v1/check', '/api/v1/ignore'].includes(c.path)));
});

test('worker.js accepts a Like order with an Instagram post/reel URL', async () => {
  const logger = createLogger();
  const api = createFakeApi(
    [{ order_id: 4605792, account: 'delaro4444', url: 'https://www.instagram.com/reel/Cabc123/', reward: 0.2 }],
    SERVICES
  );
  const result = await main({
    env: { PR_SOCIAL_API_TOKEN: 'test-token' },
    fetchImpl: api.fetchImpl,
    logger,
  });
  assert.equal(result.serviceId, 7);
  assert.equal(result.accepted.length, 1);
  assert.equal(result.rejected.length, 0);
  assert.ok(logger.logs.some((line) => line.includes('4605792')));
  assert.ok(!logger.logs.some((line) => line.includes('test-token')), 'token must never be logged');
  assert.ok(!api.calls.some((c) => ['/api/v1/report', '/api/v1/check', '/api/v1/ignore'].includes(c.path)));
});

test('worker.js stops without calling getOrders when no Instagram Like service exists', async () => {
  const logger = createLogger();
  const api = createFakeApi([], [
    { service_id: 2, name: 'Instagram متابعين', platform: 'instagram', action: 'follow', reward: 0.25 },
  ]);
  await assert.rejects(
    () => main({ env: { PR_SOCIAL_API_TOKEN: 'test-token' }, fetchImpl: api.fetchImpl, logger }),
    /Instagram Like/
  );
  assert.ok(!api.calls.some((c) => c.path === '/api/v1/getOrders'));
});
