'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createClient } = require('../server/prsocial');
const { createApp } = require('../server/app');

const API_TOKEN = 'prsa_TEST_SECRET_TOKEN_123456';
const ACCESS_KEY = 'ribhi-test-access-key';

function createFakeUpstream() {
  const upstream = {
    calls: [],
    ordersByService: {
      2: [{ order_id: 217931, account: 'delaro4444', url: 'https://www.instagram.com/p/abc/', reward: 0.25, hold_days: 0 }],
    },
    nextOrders: [],
    reportHandler: () => ({ results: [{ order_id: 217931, ok: true, status: 'on_check' }] }),
    getOrdersError: null,
    futureDate: '2030-01-01 00:00:00',
  };

  upstream.fetchImpl = async (url, options = {}) => {
    const path = url.pathname;
    const method = (options.method || 'GET').toUpperCase();
    const body = options.body ? JSON.parse(options.body) : null;
    upstream.calls.push({ method, path, token: url.searchParams.get('api_token'), query: Object.fromEntries(url.searchParams), body });
    assert.equal(url.searchParams.get('api_token'), API_TOKEN, 'official API must receive the token as api_token query');

    const respond = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data });

    if (path === '/api/v1/health') {
      return respond({ ok: true, service: 'PR.SOCIAL Worker API', version: '2.1.0', redis: true });
    }
    if (path === '/api/v1/services') {
      return respond({
        ok: true,
        services: [
          { service_id: 2, name: 'Instagram متابعين', platform: 'instagram', action: 'follow', reward: 0.25, available: 12, delay: 3 },
          { service_id: 12, name: 'TikTok إعجابات', platform: 'tiktok', action: 'like', reward: 0.1, available: 40, delay: 5 },
          { service_id: 13, name: 'Instagram إعجابات', platform: 'instagram', action: 'like', reward: 0.2, available: 25, delay: 4 },
        ],
      });
    }
    if (path === '/api/v1/accounts' && method === 'GET') {
      return respond({
        ok: true,
        total: 1,
        accounts: [{ username: 'delaro4444', platform: 'instagram', status: 'active', check_status: 'passed' }],
      });
    }
    if (path === '/api/v1/accounts/add' && method === 'POST') {
      return respond({ ok: true, added: body.usernames });
    }
    if (path === '/api/v1/getOrders' && method === 'POST') {
      if (upstream.getOrdersError) return respond({ error: upstream.getOrdersError, retry_after: 45 }, 429);
      const serviceId = Number(body.service_id);
      const list = upstream.nextOrders.length ? upstream.nextOrders : (upstream.ordersByService[serviceId] || []);
      return respond({ ok: true, orders: list, ttl: 600, retry_after: 60 });
    }
    if (path === '/api/v1/report' && method === 'POST') {
      return respond(upstream.reportHandler(body.reports));
    }
    if (path === '/api/v1/check') {
      return respond({ ok: true, status: 'on_check', order_id: Number(url.searchParams.get('order_id')) });
    }
    if (path === '/api/v1/ignore') {
      return respond({ ok: true, ignored: true, order_id: Number(url.searchParams.get('order_id')) });
    }
    return respond({ error: 'not_found' }, 404);
  };

  return upstream;
}

async function startServer(options = {}) {
  const upstream = createFakeUpstream();
  const errors = [];
  const logger = { error: (...args) => errors.push(args.join(' ')), warn: () => {}, log: () => {} };
  const config = {
    apiToken: API_TOKEN,
    accessKey: ACCESS_KEY,
    pollIntervalMs: 60000,
    defaultServiceIds: [],
    requestTimeoutMs: 5000,
    ledgerFile: options.ledgerFile,
    targetAccount: options.targetAccount,
  };
  const client = createClient({ apiBase: 'https://api.pr.social/api/v1', apiToken: API_TOKEN, fetchImpl: upstream.fetchImpl, timeoutMs: 5000 });
  const handler = createApp({ config, client, logger, now: options.now });
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  async function call(path, { method = 'GET', key = ACCESS_KEY, body } = {}) {
    const headers = {};
    if (key !== null) headers['X-RIBHI-Key'] = key;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: res.status, text, json };
  }

  return {
    base,
    call,
    upstream,
    errors,
    close: () => new Promise((resolve) => {
      handler.close();
      server.close(resolve);
    }),
  };
}

test('health endpoint is public and static dashboard is served', async () => {
  const ctx = await startServer();
  try {
    const health = await ctx.call('/api/health', { key: null });
    assert.equal(health.status, 200);
    assert.equal(health.json.service, 'ribhi-pr-worker');
    const page = await ctx.call('/', { key: null });
    assert.equal(page.status, 200);
    assert.match(page.text, /RIBHI/);
    assert.match(page.text, /dir="rtl"/);
  } finally {
    await ctx.close();
  }
});

test('API requires the RIBHI access key', async () => {
  const ctx = await startServer();
  try {
    const missing = await ctx.call('/api/status', { key: null });
    assert.equal(missing.status, 401);
    const wrong = await ctx.call('/api/status', { key: 'wrong' });
    assert.equal(wrong.status, 401);
    const ok = await ctx.call('/api/status');
    assert.equal(ok.status, 200);
  } finally {
    await ctx.close();
  }
});

test('status reports connection, services, accounts, stats and never exposes the PR.SOCIAL token', async () => {
  const ctx = await startServer();
  try {
    const { status, text, json } = await ctx.call('/api/status');
    assert.equal(status, 200);
    assert.equal(json.connection.connected, true);
    assert.equal(json.connection.api_token_configured, true);
    assert.equal(json.services.length, 3);
    assert.equal(json.accounts.summary.total, 1);
    assert.equal(json.accounts.summary.active, 1);
    assert.equal(json.accounts.items[0].username, 'delaro4444');
    assert.equal(json.worker.running, false);
    assert.ok(!text.includes(API_TOKEN), 'response must not contain the PR.SOCIAL token');
    assert.ok(!text.includes('prsa_TEST'), 'response must not contain token prefix');
    for (const line of ctx.errors) assert.ok(!line.includes(API_TOKEN));
    for (const entry of await ctx.call('/api/events').then((r) => r.json.events)) {
      assert.ok(!JSON.stringify(entry).includes(API_TOKEN));
    }
  } finally {
    await ctx.close();
  }
});

test('starting with an unauthorized service is refused without calling getOrders', async () => {
  const ctx = await startServer();
  try {
    const bad = await ctx.call('/api/worker/start', { method: 'POST', body: { service_ids: [2, 999] } });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.error, 'unauthorized_service');
    assert.deepEqual(bad.json.service_ids, [999]);
    const status = await ctx.call('/api/status');
    assert.equal(status.json.worker.running, false);
    assert.ok(!ctx.upstream.calls.some((c) => c.path === '/api/v1/getOrders'));

    const empty = await ctx.call('/api/worker/start', { method: 'POST', body: { service_ids: [] } });
    assert.equal(empty.status, 400);
    assert.equal(empty.json.error, 'service_ids_required');
  } finally {
    await ctx.close();
  }
});

test('full task lifecycle: start, poll, report, check, ignore, stop and stats', async () => {
  const ctx = await startServer();
  try {
    const started = await ctx.call('/api/worker/start', { method: 'POST', body: { service_ids: [2] } });
    assert.equal(started.status, 200);
    assert.equal(started.json.worker.running, true);
    assert.deepEqual(started.json.worker.selected_services, [2]);

    ctx.upstream.nextOrders = [
      { order_id: 1001, account: 'delaro4444', url: 'https://www.instagram.com/p/x1/', reward: 0.5, hold_days: 1 },
      { order_id: 1002, account: 'delaro4444', url: 'https://www.instagram.com/p/x2/', reward: 0.3 },
      { order_id: 1003, account: 'delaro4444', url: 'https://www.instagram.com/p/x3/', reward: 0.2 },
    ];
    const poll = await ctx.call('/api/worker/poll', { method: 'POST', body: {} });
    assert.equal(poll.status, 200);
    assert.equal(poll.json.result.issued, 3);
    const getOrdersCall = ctx.upstream.calls.find((c) => c.path === '/api/v1/getOrders');
    assert.deepEqual(getOrdersCall.body, { service_id: 2, count: 1 });
    assert.equal(poll.json.status.tasks.active.length, 3);

    const report = await ctx.call('/api/tasks/1001/delaro4444/report', { method: 'POST', body: {} });
    assert.equal(report.status, 200);
    assert.equal(report.json.task.status, 'on_check');
    const reportCall = ctx.upstream.calls.filter((c) => c.path === '/api/v1/report').pop();
    assert.deepEqual(reportCall.body, { reports: [{ order_id: 1001, account: 'delaro4444' }] });

    const check = await ctx.call('/api/tasks/1002/delaro4444/check', { method: 'POST', body: {} });
    assert.equal(check.status, 200);
    assert.equal(check.json.task.status, 'on_check');

    const ignore = await ctx.call('/api/tasks/1003/delaro4444/ignore', { method: 'POST', body: {} });
    assert.equal(ignore.status, 200);
    assert.equal(ignore.json.task.status, 'ignored');
    const ignoreCall = ctx.upstream.calls.find((c) => c.path === '/api/v1/ignore');
    assert.equal(ignoreCall.query.order_id, '1003');
    assert.equal(ignoreCall.query.account_identity, 'delaro4444');

    const status = await ctx.call('/api/status');
    assert.equal(status.json.stats.tasks_taken, 3);
    assert.equal(status.json.stats.tasks_ignored, 1);
    assert.equal(status.json.stats.tasks_on_check, 2);
    assert.equal(status.json.stats.earned_pending, 0.8);
    assert.equal(status.json.tasks.active.length, 2);

    const stopped = await ctx.call('/api/worker/stop', { method: 'POST', body: {} });
    assert.equal(stopped.status, 200);
    assert.equal(stopped.json.worker.running, false);
    const pollStopped = await ctx.call('/api/worker/poll', { method: 'POST', body: {} });
    assert.equal(pollStopped.status, 409);
    assert.equal(pollStopped.json.error, 'worker_not_running');
  } finally {
    await ctx.close();
  }
});

test('report handling covers settled, order_not_taken and completion_not_registered', async () => {
  const ctx = await startServer();
  try {
    await ctx.call('/api/worker/start', { method: 'POST', body: { service_ids: [2] } });
    ctx.upstream.nextOrders = [
      { order_id: 2001, account: 'delaro4444', reward: 0.4 },
      { order_id: 2002, account: 'delaro4444', reward: 0.1 },
    ];
    await ctx.call('/api/worker/poll', { method: 'POST', body: {} });

    ctx.upstream.reportHandler = () => ({ results: [{ order_id: 2001, ok: true, status: 'settled' }] });
    const settled = await ctx.call('/api/tasks/2001/delaro4444/report', { method: 'POST', body: {} });
    assert.equal(settled.json.task.status, 'reported');
    assert.equal(settled.json.task.outcome, 'settled');

    ctx.upstream.reportHandler = () => ({ results: [{ order_id: 2002, ok: false, error: 'order_not_taken' }] });
    const failed = await ctx.call('/api/tasks/2002/delaro4444/report', { method: 'POST', body: {} });
    assert.equal(failed.json.task.status, 'expired');

    const status = await ctx.call('/api/status');
    assert.equal(status.json.stats.tasks_reported, 1);
    assert.equal(status.json.stats.earned_total, 0.4);

    const again = await ctx.call('/api/tasks/2001/delaro4444/report', { method: 'POST', body: {} });
    assert.equal(again.status, 200, 'reporting an already-settled task is idempotent');
    assert.equal(again.json.task.status, 'reported');
    const unknown = await ctx.call('/api/tasks/999999/delaro4444/report', { method: 'POST', body: {} });
    assert.equal(unknown.status, 404);
  } finally {
    await ctx.close();
  }
});

test('poll respects provider cooldowns and records error codes without tokens', async () => {
  const ctx = await startServer();
  try {
    await ctx.call('/api/worker/start', { method: 'POST', body: { service_ids: [2, 12] } });
    ctx.upstream.getOrdersError = 'flood';
    const poll = await ctx.call('/api/worker/poll', { method: 'POST', body: {} });
    assert.equal(poll.status, 200);
    assert.equal(poll.json.result.ok, true);
    assert.equal(poll.json.result.polled, 0);
    const cooldowns = poll.json.status.worker.cooldowns;
    assert.equal(cooldowns.length, 2);
    assert.ok(cooldowns.every((c) => c.retry_after_sec > 0 && c.retry_after_sec <= 45));

    ctx.upstream.getOrdersError = null;
    const callsBefore = ctx.upstream.calls.filter((c) => c.path === '/api/v1/getOrders').length;
    const second = await ctx.call('/api/worker/poll', { method: 'POST', body: {} });
    assert.equal(second.json.result.polled, 0, 'services in cooldown must not be polled again');
    const callsAfter = ctx.upstream.calls.filter((c) => c.path === '/api/v1/getOrders').length;
    assert.equal(callsAfter, callsBefore, 'no additional getOrders call while services are in cooldown');
  } finally {
    await ctx.close();
  }
});

test('reissued order IDs from getOrders are rejected after ignore, expiry or settlement', async () => {
  let clock = 1700000000000;
  const ctx = await startServer({ now: () => clock });
  try {
    const oldOrder = { order_id: 4553696, account: 'delaro4444', url: 'https://www.instagram.com/p/old/', reward: 0.25 };
    ctx.upstream.nextOrders = [oldOrder];
    await ctx.call('/api/worker/start', { method: 'POST', body: { service_ids: [2] } });

    // 1) First issuance is accepted as a new task.
    const first = await ctx.call('/api/worker/poll', { method: 'POST', body: {} });
    assert.equal(first.json.result.issued, 1);
    assert.equal(first.json.result.duplicates, 0);
    assert.equal(first.json.status.stats.tasks_taken, 1);

    // 2) Ignore it: the same ID returned again by the API must not be shown or processed.
    const ignored = await ctx.call('/api/tasks/4553696/delaro4444/ignore', { method: 'POST', body: {} });
    assert.equal(ignored.json.task.status, 'ignored');
    clock += 70000;
    const second = await ctx.call('/api/worker/poll', { method: 'POST', body: {} });
    assert.equal(second.json.result.issued, 0, 'ignored order must not be issued again');
    assert.equal(second.json.result.duplicates, 1);
    assert.equal(second.json.status.stats.tasks_taken, 1, 'tasks_taken must not grow for a duplicate');
    assert.equal(second.json.status.stats.tasks_duplicate, 1);
    assert.ok(!second.json.status.tasks.active.some((t) => t.order_id === 4553696));
    const recent = second.json.status.tasks.recent.find((t) => t.order_id === 4553696);
    assert.equal(recent.status, 'ignored', 'the old record stays ignored, not a new taken task');
    const dupEvent = second.json.status.events.find((e) => e.kind === 'task_duplicate');
    assert.ok(dupEvent && dupEvent.message.includes('4553696'), 'duplicate rejection must be logged clearly');

    // 3) Expiry: a taken task that expires is closed too; the same ID must not come back.
    clock += 70000;
    ctx.upstream.nextOrders = [{ order_id: 4553700, account: 'delaro4444', reward: 0.2 }];
    const third = await ctx.call('/api/worker/poll', { method: 'POST', body: {} });
    assert.equal(third.json.result.issued, 1);
    clock += 601000;
    ctx.upstream.nextOrders = [{ order_id: 4553700, account: 'delaro4444', reward: 0.2 }];
    const fourth = await ctx.call('/api/worker/poll', { method: 'POST', body: {} });
    assert.equal(fourth.json.result.issued, 0, 'expired order must not be issued again');
    assert.equal(fourth.json.result.duplicates, 1);
    const expired = fourth.json.status.tasks.recent.find((t) => t.order_id === 4553700);
    assert.equal(expired.status, 'expired');

    // 4) A genuinely different order number is still accepted as new.
    clock += 70000;
    ctx.upstream.nextOrders = [{ order_id: 4553701, account: 'delaro4444', reward: 0.3 }];
    const fifth = await ctx.call('/api/worker/poll', { method: 'POST', body: {} });
    assert.equal(fifth.json.result.issued, 1, 'a different order ID must still be accepted');
    assert.equal(fifth.json.status.stats.tasks_taken, 3, 'only genuinely new order IDs count as taken');
    assert.equal(fifth.json.status.stats.tasks_duplicate, 2);
  } finally {
    await ctx.close();
  }
});

test('accounts add validates input and forwards only official fields', async () => {
  const ctx = await startServer();
  try {
    const bad = await ctx.call('/api/accounts/add', { method: 'POST', body: { platform: 'insta gram!', usernames: ['a'] } });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.error, 'platform_invalid');

    const ok = await ctx.call('/api/accounts/add', { method: 'POST', body: { platform: 'instagram', usernames: ['user1', ' user2 '] } });
    assert.equal(ok.status, 200);
    const addCall = ctx.upstream.calls.find((c) => c.path === '/api/v1/accounts/add');
    assert.deepEqual(addCall.body, { platform: 'instagram', usernames: ['user1', 'user2'] });
    assert.equal(ok.json.accounts.summary.total, 1);
  } finally {
    await ctx.close();
  }
});

test('Like service rejects profile URLs and accepts post URLs while Follow stays unaffected', async () => {
  let clock = 1700000000000;
  const ctx = await startServer({ now: () => clock });
  try {
    // Service 13 is Instagram Like: a profile URL is a Follow link and must be rejected.
    await ctx.call('/api/worker/start', { method: 'POST', body: { service_ids: [13] } });
    ctx.upstream.nextOrders = [
      { order_id: 4605790, account: 'delaro4444', url: 'https://www.instagram.com/korsakvlad/', reward: 0.2 },
    ];
    const wrong = await ctx.call('/api/worker/poll', { method: 'POST', body: {} });
    assert.equal(wrong.json.result.issued, 0, 'profile link must not be issued as a Like task');
    assert.equal(wrong.json.result.rejected, 1);
    assert.equal(wrong.json.status.stats.tasks_taken, 0);
    assert.equal(wrong.json.status.tasks.active.length, 0);
    const rejectedEvent = wrong.json.status.events.find((e) => e.kind === 'task_rejected');
    assert.ok(rejectedEvent && rejectedEvent.message.includes('4605790'), 'rejection must be logged');
    assert.equal(rejectedEvent.reason, 'like_order_not_post_url');
    assert.equal(rejectedEvent.url_kind, 'profile');

    // After cooldown, the same order with a real post URL is accepted as Like.
    clock += 61000;
    ctx.upstream.nextOrders = [
      { order_id: 4605790, account: 'delaro4444', url: 'https://www.instagram.com/p/Cxyz123/', reward: 0.2 },
    ];
    const fixed = await ctx.call('/api/worker/poll', { method: 'POST', body: {} });
    assert.equal(fixed.json.result.issued, 1);
    assert.equal(fixed.json.status.tasks.active[0].url, 'https://www.instagram.com/p/Cxyz123/');
    assert.equal(fixed.json.status.tasks.active[0].action, 'like');

    // Follow service 2 with a profile URL still works exactly as before.
    await ctx.call('/api/worker/stop', { method: 'POST', body: {} });
    await ctx.call('/api/worker/start', { method: 'POST', body: { service_ids: [2] } });
    ctx.upstream.nextOrders = [
      { order_id: 4605791, account: 'delaro4444', url: 'https://www.instagram.com/korsakvlad/', reward: 0.25 },
    ];
    const follow = await ctx.call('/api/worker/poll', { method: 'POST', body: {} });
    assert.equal(follow.json.result.issued, 1, 'Follow tasks must not be affected');
    const followTask = follow.json.status.tasks.active.find((t) => String(t.order_id) === '4605791');
    assert.ok(followTask, 'Follow task must be issued with its profile URL');
    assert.equal(followTask.action, 'follow');
    assert.equal(followTask.url, 'https://www.instagram.com/korsakvlad/');
  } finally {
    await ctx.close();
  }
});

test('only the configured target account receives tasks (delaro4444)', async () => {
  const ctx = await startServer({ targetAccount: 'delaro4444' });
  try {
    await ctx.call('/api/worker/start', { method: 'POST', body: { service_ids: [2] } });
    ctx.upstream.nextOrders = [
      { order_id: 5001, account: 'delaro4444', url: 'https://www.instagram.com/p/ok1/', reward: 0.2 },
      { order_id: 5002, account: 'delaro5555', url: 'https://www.instagram.com/p/other/', reward: 0.2 },
    ];
    const poll = await ctx.call('/api/worker/poll', { method: 'POST', body: {} });
    assert.equal(poll.status, 200);
    assert.equal(poll.json.result.issued, 1, 'only the target account order is issued');
    assert.equal(poll.json.result.rejected, 1, 'the other account order is rejected');
    assert.equal(poll.json.status.tasks.active.length, 1);
    assert.equal(poll.json.status.tasks.active[0].account, 'delaro4444');
    const rejected = poll.json.status.events.find((e) => e.kind === 'task_rejected');
    assert.ok(rejected && rejected.message.includes('5002'), 'rejection must be logged');
    assert.equal(rejected.reason, 'account_not_target');
    assert.equal(poll.json.status.target_account, 'delaro4444');
  } finally {
    await ctx.close();
  }
});

test('closed-order ledger survives a server restart (no old task re-issued as new)', async () => {
  const os = require('node:os');
  const fs = require('node:fs');
  const path = require('node:path');
  const ledgerFile = path.join(os.tmpdir(), `ribhi-ledger-${process.pid}-${Date.now()}.json`);

  // First run: ignore an order so it is written to the ledger file.
  const first = await startServer({ ledgerFile });
  try {
    await first.call('/api/worker/start', { method: 'POST', body: { service_ids: [2] } });
    first.upstream.nextOrders = [
      { order_id: 6001, account: 'delaro4444', url: 'https://www.instagram.com/p/a/', reward: 0.2 },
    ];
    await first.call('/api/worker/poll', { method: 'POST', body: {} });
    const ignored = await first.call('/api/tasks/6001/delaro4444/ignore', { method: 'POST', body: {} });
    assert.equal(ignored.json.task.status, 'ignored');
  } finally {
    await first.close();
  }

  // Verify the ledger file actually contains the closed order.
  const onDisk = JSON.parse(fs.readFileSync(ledgerFile, 'utf8'));
  assert.ok(onDisk['6001'], 'ledger file must contain the closed order');

  // Second run: new process, same ledger file — the same order must be a duplicate.
  const second = await startServer({ ledgerFile });
  try {
    await second.call('/api/worker/start', { method: 'POST', body: { service_ids: [2] } });
    second.upstream.nextOrders = [
      { order_id: 6001, account: 'delaro4444', url: 'https://www.instagram.com/p/a/', reward: 0.2 },
    ];
    const poll = await second.call('/api/worker/poll', { method: 'POST', body: {} });
    assert.equal(poll.json.result.issued, 0, 'order closed before restart must not be issued again');
    assert.equal(poll.json.result.duplicates, 1);
    assert.equal(poll.json.status.tasks.active.length, 0);
  } finally {
    await second.close();
    try { fs.unlinkSync(ledgerFile); } catch { /* ignore */ }
  }
});
