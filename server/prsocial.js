'use strict';

/**
 * Minimal client for the official PR.SOCIAL Public (Worker) API v1.
 * Every call uses only documented methods and the api_token query parameter.
 * The token is never returned, logged or embedded in error messages.
 */

class PrSocialError extends Error {
  constructor(code, info = {}) {
    super(String(code || 'upstream_error'));
    this.name = 'PrSocialError';
    this.code = String(code || 'upstream_error');
    this.status = info.status;
    const retry = Number(info.retry_after);
    this.retryAfter = Number.isFinite(retry) && retry > 0 ? retry : undefined;
    this.platforms = info.platforms;
  }
}

function createClient({ apiBase, apiToken, fetchImpl = fetch, timeoutMs = 20000 }) {
  const base = String(apiBase).replace(/\/+$/, '');

  async function request(method, path, { query, body } = {}) {
    if (!apiToken) throw new PrSocialError('api_token_missing');
    const url = new URL(`${base}${path}`);
    url.searchParams.set('api_token', apiToken);
    for (const [key, value] of Object.entries(query || {})) {
      if (value !== undefined && value !== null && value !== '') {
        url.searchParams.set(key, String(value));
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await fetchImpl(url, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch (err) {
      const aborted = err && (err.name === 'AbortError' || err.code === 'ABORT_ERR');
      throw new PrSocialError(aborted ? 'upstream_timeout' : 'upstream_unreachable');
    } finally {
      clearTimeout(timer);
    }

    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }

    if (data && typeof data === 'object' && data.error) {
      throw new PrSocialError(data.error, { ...data, status: response.status });
    }
    if (!response.ok) {
      throw new PrSocialError(`upstream_http_${response.status}`, { status: response.status });
    }
    if (!data || typeof data !== 'object') {
      throw new PrSocialError('upstream_invalid_response');
    }
    return data;
  }

  return {
    health: () => request('GET', '/health'),
    services: () => request('GET', '/services'),
    accounts: ({ platform, status, page = 1, limit = 500 } = {}) =>
      request('GET', '/accounts', { query: { platform, status, page, limit } }),
    accountConfirm: ({ usernames, post, fresh } = {}) =>
      request('GET', '/accounts/confirm', { query: { usernames, post, fresh } }),
    accountLimits: ({ usernames, page } = {}) =>
      request('GET', '/accounts/limits', { query: { usernames, page } }),
    accountsAdd: (platform, usernames) =>
      request('POST', '/accounts/add', { body: { platform, usernames } }),
    accountsUnlink: (platform, usernames) =>
      request('POST', '/accounts/unlink', { body: { platform, usernames } }),
    getOrders: (serviceId, count = 1) =>
      request('POST', '/getOrders', { body: { service_id: serviceId, count } }),
    getOrder: (serviceId, accountIdentity) =>
      request('GET', '/getOrder', { query: { service_id: serviceId, account_identity: accountIdentity } }),
    report: (reports) => request('POST', '/report', { body: { reports } }),
    check: (orderId, account) =>
      request('GET', '/check', { query: { order_id: orderId, account_identity: account } }),
    ignore: (orderId, account) =>
      request('GET', '/ignore', { query: { order_id: orderId, account_identity: account } }),
    cancel: (orderId) => request('GET', '/cancel', { query: { order_id: orderId } }),
  };
}

module.exports = { createClient, PrSocialError };
