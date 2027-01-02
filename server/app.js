'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { PrSocialError } = require('./prsocial');
const { validateOrderTarget } = require('../lib/task-rules');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const CACHE_TTL_MS = 20000;
const MAX_TASKS = 200;
const MAX_ORDER_BATCH_SIZE = 200;
const MAX_EVENTS = 60;
const MAX_BODY_BYTES = 64 * 1024;
const VERSION = '1.1.0';

const STATIC_FILES = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/styles.css': { file: 'styles.css', type: 'text/css; charset=utf-8' },
};

const COOLDOWN_BY_ERROR = {
  account_not_linked: 300,
  account_check_pending: 300,
  account_check_failed: 300,
  account_not_confirmed: 300,
  platform_not_allowed: 300,
  service_id_invalid: 300,
  service_not_for_software: 300,
};

class HttpError extends Error {
  constructor(status, code, extra = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

function roundMoney(value) {
  return Math.round((Number(value) || 0) * 1e6) / 1e6;
}

function normalizeKey(value) {
  return String(value || '').trim().toLowerCase();
}

function taskKey(orderId, account) {
  return `${orderId}:${normalizeKey(account)}`;
}

function accountName(account) {
  if (!account || typeof account !== 'object') return '';
  return String(account.username || account.account || account.handle || account.name || account.identity || '').trim();
}

function accountEligibility(account) {
  if (!account || typeof account !== 'object') return { eligible: false, reason: 'account_missing' };
  if (!accountName(account)) return { eligible: false, reason: 'account_name_missing' };
  if (account.active === false || account.enabled === false || account.is_active === false || account.deleted === true) {
    return { eligible: false, reason: 'account_inactive' };
  }
  const status = normalizeKey(account.status || account.state || 'active');
  if (!['active', 'approved', 'confirmed', 'enabled', 'linked', 'connected'].includes(status)) {
    return { eligible: false, reason: `account_${status}` };
  }
  const platform = normalizeKey(account.platform || 'instagram');
  if (platform && platform !== 'instagram') return { eligible: false, reason: 'platform_not_instagram' };
  return { eligible: true, reason: null };
}

function accountStateLabel(account, eligibility) {
  if (!eligibility.eligible) {
    if (eligibility.reason === 'account_inactive' || eligibility.reason === 'account_disabled') return 'غير مفعّل';
    if (eligibility.reason === 'account_pending') return 'قيد المراجعة';
    return 'غير مؤهل';
  }
  const check = normalizeKey(account && account.check_status);
  if (check === 'failed') return 'مفعّل — فحص الحساب فشل';
  if (check === 'pending') return 'مفعّل — فحص الحساب قيد الانتظار';
  if (check === 'passed') return 'مفعّل — تم فحص الحساب';
  return 'مفعّل';
}

function taskTypeOf(action) {
  const value = normalizeKey(action);
  if (value.includes('like')) return 'like';
  if (value.includes('follow')) return 'follow';
  return value || 'other';
}

function actionLabelOf(action) {
  const type = taskTypeOf(action);
  if (type === 'like') return 'Like — إعجاب';
  if (type === 'follow') return 'Follow — متابعة';
  return action || 'غير محدد';
}

function isPositiveInt(value) {
  return Number.isInteger(value) && value > 0;
}

function iso(ts) {
  return ts ? new Date(ts).toISOString() : null;
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function requestKey(req) {
  const direct = req.headers['x-ribhi-key'];
  if (typeof direct === 'string' && direct) return direct;
  const auth = req.headers.authorization;
  const match = typeof auth === 'string' ? /^Bearer\s+(.+)$/i.exec(auth.trim()) : null;
  return match ? match[1] : '';
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new HttpError(413, 'body_too_large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {});
      } catch {
        reject(new HttpError(400, 'bad_json'));
      }
    });
    req.on('error', () => reject(new HttpError(400, 'bad_request')));
  });
}

function createApp({ config, client, now = () => Date.now(), logger = console }) {
  const orderBatchSize = Math.min(
    MAX_ORDER_BATCH_SIZE,
    Math.max(1, Number(config.orderBatchSize) || MAX_ORDER_BATCH_SIZE),
  );

  // Persistent ledger file: survives process restarts. Every order id that reached a
  // terminal state (ignored / expired / reported / failed) is stored here so that a
  // task the PR.SOCIAL API keeps returning is never shown or processed as new again.
  // When no ledger path is configured (tests), the ledger stays in-memory only.
  const LEDGER_FILE = config.ledgerFile || process.env.RIBHI_LEDGER_FILE || '';

  function readLedger() {
    if (!LEDGER_FILE) return {};
    try {
      const raw = fs.readFileSync(LEDGER_FILE, 'utf8');
      const data = JSON.parse(raw);
      if (data && typeof data === 'object') return data;
    } catch (err) {
      if (err && err.code !== 'ENOENT') {
        if (logger && typeof logger.warn === 'function') logger.warn('ledger_read_failed', err.code || 'error');
      }
    }
    return {};
  }

  function writeLedger(ledger) {
    if (!LEDGER_FILE) return;
    try {
      fs.mkdirSync(path.dirname(LEDGER_FILE), { recursive: true });
      const tmp = `${LEDGER_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(ledger));
      fs.renameSync(tmp, LEDGER_FILE);
    } catch (err) {
      if (logger && typeof logger.warn === 'function') logger.warn('ledger_write_failed', err.code || 'error');
    }
  }

  const initialLedger = readLedger();

  const state = {
    running: false,
    selectedServices: [],
    timer: null,
    polling: false,
    lastPollAt: null,
    nextPollAt: null,
    lastPollError: null,
    cooldowns: new Map(),
    tasks: new Map(),
    // Permanent ledger of order IDs that reached a terminal state (ignored,
    // expired, reported, failed). It is never trimmed with state.tasks so a
    // task the API keeps returning can never be shown or processed as new.
    // Seeded from LEDGER_FILE so it survives a server restart.
    closedOrders: new Map(Object.entries(initialLedger).map(([id, v]) => [Number(id), v])),
    accountStats: new Map(),
    events: [],
    stats: {
      tasksTaken: 0,
      tasksReported: 0,
      tasksOnCheck: 0,
      tasksIgnored: 0,
      tasksDuplicate: 0,
      earnedTotal: 0,
      earnedPending: 0,
      polls: 0,
      byService: {},
    },
    cache: {
      health: null,
      services: null,
      accounts: null,
      limits: null,
    },
  };

  function accountStat(name) {
    const key = normalizeKey(name);
    if (!state.accountStats.has(key)) {
      state.accountStats.set(key, {
        taken: 0,
        reported: 0,
        on_check: 0,
        ignored: 0,
        failed: 0,
        expired: 0,
        rejected: 0,
        duplicates: 0,
        earned_total: 0,
        earned_pending: 0,
        last_task_at: null,
      });
    }
    return state.accountStats.get(key);
  }

  function bumpAccount(name, field, delta = 1) {
    if (!name) return;
    const stats = accountStat(name);
    stats[field] = (stats[field] || 0) + delta;
  }

  function accountStatsView(name) {
    const stats = accountStat(name);
    return {
      taken: stats.taken,
      reported: stats.reported,
      on_check: stats.on_check,
      ignored: stats.ignored,
      failed: stats.failed,
      expired: stats.expired,
      rejected: stats.rejected,
      duplicates: stats.duplicates,
      earned_total: roundMoney(stats.earned_total),
      earned_pending: roundMoney(stats.earned_pending),
      last_task_at: iso(stats.last_task_at),
    };
  }

  function pushEvent(kind, message, extra = {}) {
    state.events.unshift({
      at: iso(now()),
      kind,
      message,
      ...extra,
    });
    if (state.events.length > MAX_EVENTS) state.events.length = MAX_EVENTS;
  }

  function ensureTokenConfigured() {
    if (!config.apiToken) throw new HttpError(503, 'pr_social_token_not_configured');
  }

  async function refreshHealth(force) {
    const cached = state.cache.health;
    if (!force && cached && now() - cached.at < CACHE_TTL_MS) return cached;
    if (!config.apiToken) {
      const entry = { at: now(), data: null, error: 'api_token_missing' };
      state.cache.health = entry;
      return entry;
    }
    try {
      const data = await client.health();
      const entry = { at: now(), data, error: null };
      state.cache.health = entry;
      return entry;
    } catch (err) {
      const entry = {
        at: now(),
        data: cached ? cached.data : null,
        error: err instanceof PrSocialError ? err.code : 'upstream_error',
      };
      state.cache.health = entry;
      return entry;
    }
  }

  async function refreshServices(force) {
    const cached = state.cache.services;
    if (!force && cached && now() - cached.at < CACHE_TTL_MS) return cached;
    if (!config.apiToken) {
      const entry = { at: now(), data: null, error: 'api_token_missing' };
      state.cache.services = entry;
      return entry;
    }
    try {
      const data = await client.services();
      const list = Array.isArray(data.services) ? data.services : [];
      const entry = { at: now(), data: list, error: null };
      state.cache.services = entry;
      return entry;
    } catch (err) {
      const entry = {
        at: now(),
        data: cached ? cached.data : null,
        error: err instanceof PrSocialError ? err.code : 'upstream_error',
      };
      state.cache.services = entry;
      return entry;
    }
  }

  async function fetchAllAccounts() {
    const items = [];
    let total = 0;
    for (let page = 1; page <= 5; page += 1) {
      const data = await client.accounts({ page, limit: 500 });
      const list = Array.isArray(data.accounts) ? data.accounts : [];
      total = Number(data.total) || total;
      items.push(...list);
      if (list.length < 500 || (total && items.length >= total)) break;
    }
    return { items, total: total || items.length };
  }

  async function refreshAccounts(force) {
    const cached = state.cache.accounts;
    if (!force && cached && now() - cached.at < CACHE_TTL_MS) return cached;
    if (!config.apiToken) {
      const entry = { at: now(), data: null, error: 'api_token_missing' };
      state.cache.accounts = entry;
      return entry;
    }
    try {
      const data = await fetchAllAccounts();
      const entry = { at: now(), data, error: null };
      state.cache.accounts = entry;
      return entry;
    } catch (err) {
      const entry = {
        at: now(),
        data: cached ? cached.data : null,
        error: err instanceof PrSocialError ? err.code : 'upstream_error',
      };
      state.cache.accounts = entry;
      return entry;
    }
  }

  async function refreshLimits(force) {
    const cached = state.cache.limits;
    if (!force && cached && now() - cached.at < CACHE_TTL_MS) return cached;
    if (!config.apiToken) {
      const entry = { at: now(), data: null, error: 'api_token_missing' };
      state.cache.limits = entry;
      return entry;
    }
    try {
      const items = [];
      let limited = false;
      let more = false;
      for (let page = 1; page <= 5; page += 1) {
        const data = await client.accountLimits({ page });
        const list = Array.isArray(data.accounts) ? data.accounts : [];
        items.push(...list);
        limited = limited || data.limited === true;
        more = data.more === true;
        if (!more || !list.length) break;
      }
      const entry = { at: now(), data: { limited, accounts: items, more }, error: null };
      state.cache.limits = entry;
      return entry;
    } catch (err) {
      const entry = {
        at: now(),
        data: cached ? cached.data : null,
        error: err instanceof PrSocialError ? err.code : 'upstream_error',
      };
      state.cache.limits = entry;
      return entry;
    }
  }

  function limitsByName(entry) {
    const map = new Map();
    const items = entry && entry.data && Array.isArray(entry.data.accounts) ? entry.data.accounts : [];
    for (const item of items) {
      const name = normalizeKey(item && (item.username || item.account || item.target_account));
      if (name) map.set(name, item);
    }
    return map;
  }

  function summarizeAccounts(items, total) {
    const summary = { total: Number(total) || items.length, eligible: 0, active: 0, passed: 0, pending: 0, failed: 0, skipped: 0, unchecked: 0 };
    for (const account of items) {
      if (account.eligible) summary.eligible += 1;
      if (account.status === 'active') summary.active += 1;
      const check = account.check_status;
      if (check === 'passed') summary.passed += 1;
      else if (check === 'pending') summary.pending += 1;
      else if (check === 'failed') summary.failed += 1;
      else if (check === 'skipped') summary.skipped += 1;
      else summary.unchecked += 1;
    }
    return summary;
  }

  function shapeAccounts(entry, limitsEntry) {
    const rawItems = entry.data && Array.isArray(entry.data.items) ? entry.data.items : [];
    const limitMap = limitsByName(limitsEntry);
    const items = rawItems.map((account) => {
      const name = accountName(account);
      const eligibility = accountEligibility(account);
      const limit = limitMap.get(normalizeKey(name)) || null;
      let activeTasks = 0;
      for (const task of state.tasks.values()) {
        if (normalizeKey(task.account) === normalizeKey(name) && (task.status === 'taken' || task.status === 'on_check')) {
          activeTasks += 1;
        }
      }
      return {
        ...account,
        target_account: name,
        eligible: eligibility.eligible,
        eligibility_reason: eligibility.reason,
        state_label: accountStateLabel(account, eligibility),
        active_tasks: activeTasks,
        limits: limit,
        stats: accountStatsView(name),
      };
    });
    return {
      items,
      summary: summarizeAccounts(items, entry.data ? entry.data.total : 0),
      limits_summary: {
        limited: Boolean(limitsEntry && limitsEntry.data && limitsEntry.data.limited),
        error: limitsEntry ? limitsEntry.error : null,
      },
      error: entry.error,
    };
  }

  function trimTasks() {
    if (state.tasks.size <= MAX_TASKS) return;
    const ordered = [...state.tasks.values()].sort((a, b) => b.taken_at - a.taken_at);
    let kept = 0;
    for (const task of ordered) {
      const active = task.status === 'taken' || task.status === 'on_check';
      if (active) continue;
      kept += 1;
      if (kept > MAX_TASKS) state.tasks.delete(task.key);
    }
  }

  const CLOSED_STATUSES = new Set(['ignored', 'expired', 'reported', 'failed']);

  function rememberClosed(task) {
    if (!task || !isPositiveInt(Number(task.order_id)) || !CLOSED_STATUSES.has(task.status)) return;
    state.closedOrders.set(Number(task.order_id), {
      order_id: Number(task.order_id),
      account: task.account,
      status: task.status,
      outcome: task.outcome,
      recorded_at: now(),
    });
    // Persist immediately so a restart cannot re-open an already closed order.
    const out = {};
    for (const [id, entry] of state.closedOrders.entries()) out[id] = entry;
    writeLedger(out);
  }

  function expireTasks() {
    const t = now();
    for (const task of state.tasks.values()) {
      if (task.status === 'taken' && task.expires_at <= t) {
        task.status = 'expired';
        task.outcome = 'expired';
        task.message = 'انتهت مدة استلام المهمة';
        task.updated_at = t;
        bumpAccount(task.account, 'expired');
        rememberClosed(task);
      }
    }
  }

  function addTask(order, service, ttlSeconds, accountContext = {}) {
    const orderId = Number(order && order.order_id);
    const account = order && order.account ? String(order.account).trim() : '';
    if (!isPositiveInt(orderId) || !account) return 'invalid';
    const eligibleAccount = accountContext.accountsAvailable
      ? accountContext.eligibleAccounts && accountContext.eligibleAccounts.get(normalizeKey(account))
      : null;
    const eligibility = accountContext.accountsAvailable
      ? (eligibleAccount ? accountEligibility(eligibleAccount) : { eligible: false, reason: 'account_not_linked' })
      : { eligible: false, reason: 'accounts_unavailable' };
    if (!eligibility.eligible) {
      bumpAccount(account, 'rejected');
      pushEvent('task_rejected', `رُفضت المهمة #${orderId} للحساب ${account}: الحساب غير مربوط أو غير مفعّل في PR.SOCIAL (${eligibility.reason})`, {
        order_id: orderId,
        account,
        service_id: service ? Number(service.service_id) : null,
        reason: eligibility.reason,
      });
      return 'rejected';
    }
    const verdict = validateOrderTarget(service, order);
    if (!verdict.ok) {
      bumpAccount(account, 'rejected');
      const reasonText = verdict.reason === 'like_order_not_post_url'
        ? `رابط المهمة ليس رابط منشور إنستغرام (النوع المكتشف: ${verdict.url_kind}) ولا يمكن اعتبارها مهمة Like`
        : 'بيانات المهمة لا تطابق الخدمة المطلوبة';
      pushEvent('task_rejected', `رُفضت المهمة #${orderId} للحساب ${account}: ${reasonText}`, {
        order_id: orderId,
        account,
        service_id: service ? Number(service.service_id) : null,
        reason: verdict.reason,
        url_kind: verdict.url_kind,
      });
      return 'rejected';
    }
    const key = taskKey(orderId, account);
    const existing = state.tasks.get(key);
    if (existing && (existing.status === 'taken' || existing.status === 'on_check')) return 'active';
    if (existing && CLOSED_STATUSES.has(existing.status)) rememberClosed(existing);
    const closed = state.closedOrders.get(orderId);
    if (closed) {
      state.stats.tasksDuplicate += 1;
      bumpAccount(account, 'duplicates');
      pushEvent('task_duplicate', `أعاد PR.SOCIAL Worker API المهمة القديمة #${orderId} للحساب ${account} (الحالة السابقة: ${closed.status}) — تم تجاهلها ولم تُعرض كمهمة جديدة`, {
        order_id: orderId,
        account,
        service_id: service ? Number(service.service_id) : null,
        previous_status: closed.status,
      });
      return 'duplicate';
    }
    const takenAt = now();
    const ttl = isPositiveInt(Number(ttlSeconds)) ? Number(ttlSeconds) : 600;
    const hold = Number(order.hold_days);
    const task = {
      key,
      order_id: orderId,
      account,
      url: typeof order.url === 'string' ? order.url : '',
      reward: roundMoney(order.reward),
      service_id: service ? Number(service.service_id) : null,
      service_name: service ? String(service.name || '') : '',
      platform: service ? String(service.platform || '') : '',
      action: service ? String(service.action || '') : '',
      hold_days: Number.isFinite(hold) && hold > 0 ? hold : null,
      status: 'taken',
      taken_at: takenAt,
      expires_at: takenAt + ttl * 1000,
      updated_at: takenAt,
      outcome: null,
      message: null,
    };
    state.tasks.set(key, task);
    state.stats.tasksTaken += 1;
    bumpAccount(account, 'taken');
    accountStat(account).last_task_at = takenAt;
    if (task.service_id) {
      state.stats.byService[task.service_id] = (state.stats.byService[task.service_id] || 0) + 1;
    }
    pushEvent('task_taken', `تم استلام مهمة #${orderId} للحساب ${account}`, {
      order_id: orderId,
      service_id: task.service_id,
    });
    trimTasks();
    return 'issued';
  }

  function viewTask(task) {
    const t = now();
    const active = task.status === 'taken' || task.status === 'on_check';
    return {
      order_id: task.order_id,
      account: task.account,
      target_account: task.account,
      target_account_label: `@${task.account}`,
      task_type: taskTypeOf(task.action),
      action_label: actionLabelOf(task.action),
      url: task.url,
      reward: roundMoney(task.reward),
      service_id: task.service_id,
      service_name: task.service_name,
      platform: task.platform,
      action: task.action,
      hold_days: task.hold_days,
      status: task.status,
      outcome: task.outcome,
      message: task.message,
      taken_at: iso(task.taken_at),
      expires_at: iso(task.expires_at),
      remaining_sec: active && task.status === 'taken' ? Math.max(0, Math.ceil((task.expires_at - t) / 1000)) : 0,
      updated_at: iso(task.updated_at),
    };
  }

  function applyReportResult(task, item, data) {
    task.updated_at = now();
    const previous = task.status;
    if (item && item.ok === true) {
      if (String(item.status || '') === 'on_check') {
        if (task.status !== 'on_check') {
          state.stats.tasksOnCheck += 1;
          state.stats.earnedPending = roundMoney(state.stats.earnedPending + task.reward);
          bumpAccount(task.account, 'on_check');
          bumpAccount(task.account, 'earned_pending', task.reward);
        }
        task.status = 'on_check';
        task.outcome = 'on_check';
        task.message = 'تم التأكيد، والأجر قيد الفحص';
      } else {
        state.stats.tasksReported += 1;
        state.stats.earnedTotal = roundMoney(state.stats.earnedTotal + task.reward);
        bumpAccount(task.account, 'reported');
        bumpAccount(task.account, 'earned_total', task.reward);
        if (previous === 'on_check') {
          bumpAccount(task.account, 'earned_pending', -task.reward);
        }
        task.status = 'reported';
        task.outcome = 'settled';
        task.message = 'تم التأكيد والاحتساب';
        rememberClosed(task);
      }
      return;
    }
    const code = item && item.error ? String(item.error) : (data && data.error ? String(data.error) : 'completion_not_registered');
    if (code === 'order_not_taken') {
      task.status = 'expired';
      task.outcome = 'expired';
      task.message = 'انتهت صلاحية المهمة';
      bumpAccount(task.account, 'expired');
      if (previous === 'on_check') bumpAccount(task.account, 'earned_pending', -task.reward);
      rememberClosed(task);
    } else if (code === 'completion_not_registered') {
      task.status = 'failed';
      task.outcome = 'completion_not_registered';
      task.message = 'لم يعد الطلب يقبل التأكيد';
      bumpAccount(task.account, 'failed');
      if (previous === 'on_check') bumpAccount(task.account, 'earned_pending', -task.reward);
      rememberClosed(task);
    } else {
      task.outcome = code;
      task.message = code;
    }
  }

  function applyCheckResult(task, data) {
    task.updated_at = now();
    const previous = task.status;
    const status = String(data.status || '');
    if (status === 'on_check') {
      if (task.status !== 'on_check') {
        state.stats.tasksOnCheck += 1;
        state.stats.earnedPending = roundMoney(state.stats.earnedPending + task.reward);
        bumpAccount(task.account, 'on_check');
        bumpAccount(task.account, 'earned_pending', task.reward);
      }
      task.status = 'on_check';
      task.outcome = 'on_check';
      task.message = 'تم التأكيد، والأجر قيد الفحص';
      return;
    }
    if (status === 'failed' || status === 'not_paid' || data.ok === false) {
      task.status = 'failed';
      task.outcome = status || 'failed';
      task.message = 'لم يتم احتساب المهمة';
      bumpAccount(task.account, 'failed');
      if (previous === 'on_check') bumpAccount(task.account, 'earned_pending', -task.reward);
      rememberClosed(task);
      return;
    }
    state.stats.tasksReported += 1;
    state.stats.earnedTotal = roundMoney(state.stats.earnedTotal + task.reward);
    bumpAccount(task.account, 'reported');
    bumpAccount(task.account, 'earned_total', task.reward);
    if (previous === 'on_check') bumpAccount(task.account, 'earned_pending', -task.reward);
    task.status = 'reported';
    task.outcome = 'settled';
    task.message = 'تم التأكيد والاحتساب';
    rememberClosed(task);
  }

  async function pollOnce() {
    if (state.polling) return { ok: false, busy: true };
    if (!config.apiToken) return { ok: false, error: 'pr_social_token_not_configured' };
    state.polling = true;
    state.lastPollAt = now();
    state.stats.polls += 1;
    try {
      expireTasks();
      const [serviceEntry, accountEntry] = await Promise.all([refreshServices(false), refreshAccounts(false)]);
      if (!state.running) return { ok: false, error: 'worker_stopped' };
      const accountItems = accountEntry.data && Array.isArray(accountEntry.data.items) ? accountEntry.data.items : [];
      const eligibleAccounts = new Map();
      for (const account of accountItems) {
        const eligibility = accountEligibility(account);
        const name = accountName(account);
        if (eligibility.eligible && name) eligibleAccounts.set(normalizeKey(name), account);
      }
      const accountContext = {
        accountsAvailable: !accountEntry.error && Boolean(accountEntry.data),
        eligibleAccounts,
      };
      const services = Array.isArray(serviceEntry.data) ? serviceEntry.data : [];
      const targets = state.selectedServices
        .map((id) => services.find((service) => Number(service.service_id) === Number(id)))
        .filter(Boolean);
      if (!targets.length) {
        state.lastPollError = 'no_services_selected';
        return { ok: false, error: 'no_services_selected' };
      }
      let polled = 0;
      let issued = 0;
      let duplicates = 0;
      let rejected = 0;
      let lastError = null;
      for (const service of targets) {
        const serviceId = Number(service.service_id);
        const cooldownUntil = state.cooldowns.get(serviceId);
        if (cooldownUntil && cooldownUntil > now()) continue;
        if (!state.running) break;
        try {
          const data = await client.getOrders(serviceId, orderBatchSize);
          if (!state.running) break;
          polled += 1;
          let serviceIssued = 0;
          const orders = Array.isArray(data.orders) ? data.orders : [];
          const ttl = Number(data.ttl) || 600;
          for (const order of orders) {
            if (!state.running) break;
            const outcome = addTask(order, service, ttl, accountContext);
            if (outcome === 'issued') serviceIssued += 1;
            const outcomeForStats = outcome;
            if (outcomeForStats === 'issued') issued += 1;
            else if (outcomeForStats === 'duplicate') duplicates += 1;
            else if (outcomeForStats === 'rejected') rejected += 1;
          }
          if (!orders.length) {
            const wait = Math.max(5, Number(data.retry_after) || 60);
            state.cooldowns.set(serviceId, now() + wait * 1000);
          } else if (!serviceIssued && (duplicates || rejected)) {
            // The provider only returned a previously closed order; back off
            // instead of hammering getOrders every cycle.
            const wait = Math.max(15, Number(data.retry_after) || 60);
            state.cooldowns.set(serviceId, now() + wait * 1000);
          }
        } catch (err) {
          const code = err instanceof PrSocialError ? err.code : 'internal_error';
          lastError = code;
          let wait = 60;
          if (code === 'empty' || code === 'flood') {
            wait = (err && err.retryAfter) || 60;
          } else if (code.startsWith('upstream_')) {
            wait = 30;
          } else if (COOLDOWN_BY_ERROR[code]) {
            wait = COOLDOWN_BY_ERROR[code];
          }
          state.cooldowns.set(serviceId, now() + wait * 1000);
        }
      }
      state.lastPollError = issued === 0 && lastError ? lastError : null;
      return { ok: true, polled, issued, duplicates, rejected };
    } finally {
      state.polling = false;
      state.nextPollAt = state.running ? now() + config.pollIntervalMs : null;
    }
  }

  function scheduleLoop() {
    if (state.timer) {
      clearInterval(state.timer);
      state.timer = null;
    }
    if (!state.running) {
      state.nextPollAt = null;
      return;
    }
    const intervalMs = Math.max(5000, config.pollIntervalMs);
    state.nextPollAt = now() + intervalMs;
    state.timer = setInterval(() => {
      if (!state.running || state.polling) return;
      state.nextPollAt = now() + intervalMs;
      const t = now();
      const due = state.selectedServices.some((id) => (state.cooldowns.get(Number(id)) || 0) <= t);
      if (!due) return;
      pollOnce().catch((err) => {
        state.lastPollError = err && err.code ? err.code : 'internal_error';
      });
    }, intervalMs);
    if (typeof state.timer.unref === 'function') state.timer.unref();
  }

  async function buildStatus(force) {
    expireTasks();
    const [health, servicesEntry, accountsEntry, limitsEntry] = await Promise.all([
      refreshHealth(force),
      refreshServices(force),
      refreshAccounts(force),
      refreshLimits(force),
    ]);
    const services = Array.isArray(servicesEntry.data) ? servicesEntry.data : [];
    const accounts = shapeAccounts(accountsEntry, limitsEntry);
    const tasks = [...state.tasks.values()]
      .sort((a, b) => b.taken_at - a.taken_at)
      .map(viewTask);
    const active = tasks.filter((task) => task.status === 'taken' || task.status === 'on_check');
    const t = now();
    return {
      ok: true,
      server: { version: VERSION, time: iso(t) },
      configured: { api_token: Boolean(config.apiToken), access_key: Boolean(config.accessKey) },
      connection: {
        connected: Boolean(config.apiToken) && !servicesEntry.error,
        api_token_configured: Boolean(config.apiToken),
        access_key_configured: Boolean(config.accessKey),
        upstream: health.data,
        upstream_error: health.error,
        services_error: servicesEntry.error,
        token_error: servicesEntry.error === 'api_token_invalid' ? 'api_token_invalid' : null,
        checked_at: iso(servicesEntry.at),
      },
      worker: {
        running: state.running,
        selected_services: [...state.selectedServices],
        poll_interval_ms: config.pollIntervalMs,
        polling: state.polling,
        last_poll_at: iso(state.lastPollAt),
        next_poll_at: iso(state.nextPollAt),
        last_poll_error: state.lastPollError,
        cooldowns: [...state.cooldowns.entries()]
          .filter(([, until]) => until > t)
          .map(([serviceId, until]) => ({
            service_id: Number(serviceId),
            retry_after_sec: Math.ceil((until - t) / 1000),
          })),
      },
      services: services.map((service) => ({
        service_id: Number(service.service_id),
        name: String(service.name || ''),
        platform: String(service.platform || ''),
        action: String(service.action || ''),
        reward: roundMoney(service.reward),
        available: Number(service.available) || 0,
        delay: Number(service.delay) || 0,
      })),
      services_error: servicesEntry.error,
      accounts,
      tasks: { active, recent: tasks.slice(0, 25) },
      stats: {
        tasks_taken: state.stats.tasksTaken,
        tasks_reported: state.stats.tasksReported,
        tasks_on_check: state.stats.tasksOnCheck,
        tasks_ignored: state.stats.tasksIgnored,
        tasks_duplicate: state.stats.tasksDuplicate,
        earned_total: roundMoney(state.stats.earnedTotal),
        earned_pending: roundMoney(state.stats.earnedPending),
        polls: state.stats.polls,
        by_service: { ...state.stats.byService },
      },
      events: state.events.slice(0, 20),
    };
  }

  async function startWorker(body) {
    ensureTokenConfigured();
    const requested = Array.isArray(body.service_ids) ? body.service_ids : config.defaultServiceIds;
    const ids = [...new Set(requested.map(Number))].filter(isPositiveInt);
    if (!ids.length) throw new HttpError(400, 'service_ids_required');
    const serviceEntry = await refreshServices(true);
    if (serviceEntry.error || !Array.isArray(serviceEntry.data)) {
      throw new HttpError(502, serviceEntry.error || 'services_unavailable');
    }
    const allowed = new Set(serviceEntry.data.map((service) => Number(service.service_id)));
    const unauthorized = ids.filter((id) => !allowed.has(id));
    if (unauthorized.length) {
      throw new HttpError(400, 'unauthorized_service', { service_ids: unauthorized });
    }
    state.selectedServices = ids;
    state.running = true;
    state.lastPollError = null;
    scheduleLoop();
    pushEvent('worker_started', `تم تشغيل جلب المهام للخدمات: ${ids.join(', ')}`);
    return buildStatus(false);
  }

  async function stopWorker() {
    state.running = false;
    if (state.timer) {
      clearInterval(state.timer);
      state.timer = null;
    }
    state.nextPollAt = null;
    pushEvent('worker_stopped', 'تم إيقاف جلب المهام');
    return buildStatus(false);
  }

  async function taskAction(orderId, account, action, body = {}) {
    expireTasks();
    const key = taskKey(orderId, account);
    const task = state.tasks.get(key);
    if (!task) {
      const other = [...state.tasks.values()].find((item) => item.order_id === Number(orderId));
      if (other) {
        throw new HttpError(409, 'wrong_target_account', {
          target_account: other.account,
          provided_account: account,
        });
      }
      throw new HttpError(404, 'task_not_found');
    }
    if (task.status === 'reported' || task.status === 'on_check' || task.status === 'ignored') {
      return viewTask(task);
    }
    if (task.status !== 'taken') {
      throw new HttpError(409, 'task_not_active', { task_status: task.status });
    }
    if (task.busy) throw new HttpError(409, 'task_busy', { task_busy: task.busy });
    if (action === 'report' || action === 'check') {
      if (body.executed !== true) {
        throw new HttpError(400, 'execution_confirmation_required', { action });
      }
      if (body.account && normalizeKey(body.account) !== normalizeKey(task.account)) {
        throw new HttpError(409, 'wrong_target_account', {
          target_account: task.account,
          provided_account: body.account,
        });
      }
    }
    task.busy = action;
    try {
      if (action === 'report') {
        if (task.expires_at <= now()) {
          task.status = 'expired';
          task.outcome = 'expired';
          task.updated_at = now();
          bumpAccount(task.account, 'expired');
          rememberClosed(task);
          throw new HttpError(409, 'task_expired');
        }
        const data = await client.report([{ order_id: task.order_id, account: task.account }]);
        const item = Array.isArray(data.results) ? data.results[0] : null;
        applyReportResult(task, item, data);
        pushEvent('task_reported', `تم تأكيد المهمة #${task.order_id} للحساب ${task.account}`, {
          order_id: task.order_id,
          outcome: task.outcome,
        });
        return viewTask(task);
      }
      if (action === 'check') {
        if (task.expires_at <= now()) {
          task.status = 'expired';
          task.outcome = 'expired';
          task.updated_at = now();
          bumpAccount(task.account, 'expired');
          rememberClosed(task);
          throw new HttpError(409, 'task_expired');
        }
        const data = await client.check(task.order_id, task.account);
        applyCheckResult(task, data);
        pushEvent('task_reported', `تم إرسال تأكيد المهمة #${task.order_id} للحساب ${task.account}`, {
          order_id: task.order_id,
          outcome: task.outcome,
        });
        return viewTask(task);
      }
      const data = await client.ignore(task.order_id, task.account);
      if (data && data.error) throw new PrSocialError(data.error, data);
      task.status = 'ignored';
      task.outcome = 'ignored';
      task.message = 'تم تجاهل المهمة';
      task.updated_at = now();
      rememberClosed(task);
      state.stats.tasksIgnored += 1;
      bumpAccount(task.account, 'ignored');
      pushEvent('task_ignored', `تم تجاهل المهمة #${task.order_id} للحساب ${task.account}`, {
        order_id: task.order_id,
      });
      return viewTask(task);
    } finally {
      delete task.busy;
    }
  }

  async function addAccounts(body) {
    ensureTokenConfigured();
    const platform = String(body.platform || '').trim().toLowerCase();
    if (!/^[a-z0-9_]{1,30}$/.test(platform)) throw new HttpError(400, 'platform_invalid');
    if (!Array.isArray(body.usernames)) throw new HttpError(400, 'usernames_required');
    const usernames = body.usernames
      .filter((name) => typeof name === 'string')
      .map((name) => name.trim())
      .filter((name) => name.length > 0 && name.length <= 300);
    if (!usernames.length) throw new HttpError(400, 'usernames_required');
    if (usernames.length > 1000) throw new HttpError(400, 'too_many_accounts');
    const result = await client.accountsAdd(platform, usernames);
    const [accountsEntry, limitsEntry] = await Promise.all([refreshAccounts(true), refreshLimits(true)]);
    pushEvent('accounts_added', `تمت إضافة/تحديث حسابات ${platform}`, { platform });
    return {
      ok: true,
      result,
      accounts: shapeAccounts(accountsEntry, limitsEntry),
    };
  }

  function sendJson(res, status, payload, extraHeaders = {}) {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      ...extraHeaders,
    });
    res.end(body);
  }

  function sendStatic(req, res, pathname) {
    const entry = STATIC_FILES[pathname];
    if (!entry) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    try {
      const content = fs.readFileSync(path.join(PUBLIC_DIR, entry.file));
      res.writeHead(200, {
        'Content-Type': entry.type,
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy':
          "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      });
      res.end(content);
    } catch {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Server error');
    }
  }

  function mapError(res, err) {
    if (err instanceof HttpError) {
      sendJson(res, err.status, { error: err.code, ...err.extra });
      return;
    }
    if (err instanceof PrSocialError) {
      const payload = { error: err.code };
      if (err.retryAfter) payload.retry_after = err.retryAfter;
      if (Array.isArray(err.platforms)) payload.platforms = err.platforms;
      const status = err.code.startsWith('upstream_') ? 502 : (err.code === 'api_token_invalid' ? 502 : 400);
      sendJson(res, status, payload);
      return;
    }
    sendJson(res, 500, { error: 'internal_error' });
  }

  async function handle(req, res) {
    const method = req.method || 'GET';
    let url;
    try {
      url = new URL(req.url || '/', 'http://localhost');
    } catch {
      sendJson(res, 400, { error: 'bad_request' });
      return;
    }
    const pathname = url.pathname;

    if (method === 'GET' && STATIC_FILES[pathname]) {
      sendStatic(req, res, pathname);
      return;
    }

    if (pathname === '/api/health' && method === 'GET') {
      sendJson(res, 200, {
        ok: true,
        service: 'ribhi-pr-worker',
        version: VERSION,
        configured: Boolean(config.apiToken && config.accessKey),
      });
      return;
    }

    if (!pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: 'not_found' });
      return;
    }

    if (!config.accessKey) {
      sendJson(res, 503, { error: 'ribhi_access_key_not_configured' });
      return;
    }
    if (!safeEqual(requestKey(req), config.accessKey)) {
      sendJson(res, 401, { error: 'unauthorized' });
      return;
    }

    try {
      if (pathname === '/api/status' && method === 'GET') {
        const force = url.searchParams.get('refresh') === '1';
        sendJson(res, 200, await buildStatus(force));
        return;
      }
      if (pathname === '/api/refresh' && method === 'POST') {
        sendJson(res, 200, await buildStatus(true));
        return;
      }
      if (pathname === '/api/services' && method === 'GET') {
        const entry = await refreshServices(true);
        if (entry.error) throw new HttpError(502, entry.error);
        sendJson(res, 200, { services: entry.data || [] });
        return;
      }
      if (pathname === '/api/accounts' && method === 'GET') {
        const [entry, limitsEntry] = await Promise.all([refreshAccounts(true), refreshLimits(true)]);
        if (entry.error) throw new HttpError(502, entry.error);
        const shaped = shapeAccounts(entry, limitsEntry);
        sendJson(res, 200, {
          items: shaped.items,
          summary: shaped.summary,
          limits_summary: shaped.limits_summary,
        });
        return;
      }
      if (pathname === '/api/accounts/limits' && method === 'GET') {
        const entry = await refreshLimits(true);
        if (entry.error) throw new HttpError(502, entry.error);
        sendJson(res, 200, entry.data || { limited: false, accounts: [], more: false });
        return;
      }
      if (pathname === '/api/accounts/add' && method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, await addAccounts(body));
        return;
      }
      if (pathname === '/api/tasks' && method === 'GET') {
        expireTasks();
        const tasks = [...state.tasks.values()].sort((a, b) => b.taken_at - a.taken_at).map(viewTask);
        sendJson(res, 200, {
          active: tasks.filter((task) => task.status === 'taken' || task.status === 'on_check'),
          recent: tasks.slice(0, 25),
          stats: {
            tasks_taken: state.stats.tasksTaken,
            tasks_reported: state.stats.tasksReported,
            tasks_on_check: state.stats.tasksOnCheck,
            tasks_ignored: state.stats.tasksIgnored,
            tasks_duplicate: state.stats.tasksDuplicate,
            earned_total: roundMoney(state.stats.earnedTotal),
            earned_pending: roundMoney(state.stats.earnedPending),
          },
        });
        return;
      }
      if (pathname === '/api/events' && method === 'GET') {
        sendJson(res, 200, { events: state.events });
        return;
      }
      if (pathname === '/api/worker/start' && method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, await startWorker(body));
        return;
      }
      if (pathname === '/api/worker/stop' && method === 'POST') {
        sendJson(res, 200, await stopWorker());
        return;
      }
      if (pathname === '/api/worker/poll' && method === 'POST') {
        ensureTokenConfigured();
        if (!state.running) throw new HttpError(409, 'worker_not_running');
        const result = await pollOnce();
        sendJson(res, 200, { result, status: await buildStatus(false) });
        return;
      }
      const taskMatch = /^\/api\/tasks\/(\d+)\/([^/]+)\/(report|check|ignore)$/.exec(pathname);
      if (taskMatch && method === 'POST') {
        let account;
        try {
          account = decodeURIComponent(taskMatch[2]);
        } catch {
          throw new HttpError(400, 'account_identity_invalid');
        }
        const body = await readJsonBody(req);
        const task = await taskAction(Number(taskMatch[1]), account, taskMatch[3], body);
        sendJson(res, 200, { ok: true, task });
        return;
      }
      sendJson(res, 404, { error: 'not_found' });
    } catch (err) {
      if (!(err instanceof HttpError) && !(err instanceof PrSocialError)) {
        logger.error('request_failed', method, pathname, err && err.code ? err.code : 'internal_error');
      }
      mapError(res, err);
    }
  }

  handle.close = () => {
    if (state.timer) {
      clearInterval(state.timer);
      state.timer = null;
    }
    state.running = false;
  };
  handle.pollOnce = pollOnce;

  return handle;
}

module.exports = { createApp, HttpError };
