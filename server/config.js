'use strict';

const OFFICIAL_API_BASE = 'https://api.pr.social/api/v1';

function parseServiceIds(value) {
  if (!value) return [];
  return String(value)
    .split(',')
    .map((part) => Number(part.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
}

function parsePositiveInt(value, fallback) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

const config = {
  host: process.env.HOST || '0.0.0.0',
  port: Number(process.env.PORT) || 8080,
  // The PR.SOCIAL Worker API token stays server-side only and is read from environment.
  apiBase: process.env.PR_SOCIAL_API_BASE || OFFICIAL_API_BASE,
  apiToken: process.env.PR_SOCIAL_API_TOKEN || '',
  // Access key used by the RIBHI app/dashboard to talk to this backend.
  accessKey: process.env.RIBHI_ACCESS_KEY || '',
  pollIntervalMs: parsePositiveInt(process.env.RIBHI_POLL_INTERVAL_MS, 60000),
  defaultServiceIds: parseServiceIds(process.env.RIBHI_DEFAULT_SERVICE_IDS),
  // Official getOrders accepts up to 200 orders per service request.
  orderBatchSize: Math.min(200, parsePositiveInt(process.env.RIBHI_ORDER_BATCH_SIZE, 200)),
  requestTimeoutMs: parsePositiveInt(process.env.RIBHI_UPSTREAM_TIMEOUT_MS, 20000),
  // Where the closed-order ledger is persisted across restarts.
  ledgerFile: process.env.RIBHI_LEDGER_FILE || '',
};

module.exports = { config, OFFICIAL_API_BASE };
