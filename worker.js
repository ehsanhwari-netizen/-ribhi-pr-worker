/**
 * RIBHI PR WORKER — Backend (Worker API الرسمي)
 * https://api.pr.social/api/v1  (توثيق: https://api.pr.social/docs/worker)
 *
 * ملاحظة أمنية: هذا الملف يعمل على الخادم فقط (server-side).
 * PR_SOCIAL_API_TOKEN يُقرأ من متغير البيئة ولا يُدخل أبدًا في APK أو في سجلات العميل.
 * ADMIN_TOKEN يُستخدم فقط لإنشاء جلسات مؤقتة عبر /api/login، ولا يُخزن في APK.
 * التطبيق على Android يتصل بهذا الباك إند عبر HTTPS، لا يتصل بـ PR.SOCIAL مباشرة.
 * لا يتم تنفيذ أي إجراء تلقائي على إنستغرام؛ الإبلاغ يتم فقط بعد التحقق الفعلي من الإنجاز عبر الخادم.
 */

const http = require("http");
const https = require("https");
const url = require("url");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

// ==================== الثوابت ====================
const API_BASE = "https://api.pr.social/api/v1";
const CONFIG_FILE = path.join(__dirname, "config.json");
const STATE_FILE = path.join(__dirname, "state.json");
const LOG_FILE = path.join(__dirname, "worker.log");

// معرفات الخدمات حسب متطلبات المستخدم (تؤكد من /services عند التشغيل)
const SERVICE_IDS = {
  like: 2,
  follow: 1,
};

// مدة صلاحية الجلسة: 24 ساعة بالمللي ثانية
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

// ==================== الإعدادات الافتراضية ====================
let config = {
  instagram_accounts: [],
  service_ids: SERVICE_IDS,
  poll_interval_ms: 30000,
  max_orders_per_batch: 200,
  ttl_seconds: 600,
  backend_port: parseInt(process.env.PORT || "3000", 10),
  backend_url: process.env.BACKEND_URL || "https://your-backend-server.com",
  max_retries: 3,
  retry_delay_ms: 5000,
};

// ==================== حالة العامل ====================
let state = {
  running: false,
  paused: false,
  started_at: null,
  last_poll: null,
  stats: {
    total_fetched: 0,
    total_reported: 0,
    total_errors: 0,
    by_service: { like: 0, follow: 0 },
  },
  task_log: [],
  accounts_status: {},
  pending_tasks: {},
  processing_orders: new Set(), // معرّفات المهام قيد المعالجة لمنع التزامن
  reported_orders: new Set(), // معرّفات المهام التي تم الإبلاغ عنها بالفعل
  session_tokens: new Map(), // session_token -> { expires_at, created_at }
  services_cache: null,
  services_cache_at: null,
};

// تحويل المجموعات (Sets/Maps) إلى مصفوفات عند الحفظ، والعكس عند التحميل
function serializeState() {
  const s = { ...state };
  s.processing_orders = Array.from(state.processing_orders);
  s.reported_orders = Array.from(state.reported_orders);
  s.session_tokens = Array.from(state.session_tokens.entries()).map(([token, data]) => ({
    token,
    expires_at: data.expires_at,
    created_at: data.created_at,
  }));
  return JSON.stringify(s);
}

function deserializeState(raw) {
  const parsed = JSON.parse(raw);
  if (parsed.processing_orders && Array.isArray(parsed.processing_orders)) {
    parsed.processing_orders = new Set(parsed.processing_orders);
  } else {
    parsed.processing_orders = new Set();
  }
  if (parsed.reported_orders && Array.isArray(parsed.reported_orders)) {
    parsed.reported_orders = new Set(parsed.reported_orders);
  } else {
    parsed.reported_orders = new Set();
  }
  if (parsed.session_tokens && Array.isArray(parsed.session_tokens)) {
    parsed.session_tokens = new Map(
      parsed.session_tokens.map((item) => [item.token, { expires_at: item.expires_at, created_at: item.created_at }])
    );
  } else {
    parsed.session_tokens = new Map();
  }
  return parsed;
}

let pollTimer = null;

// ==================== دوال مساعدة ====================
function log(message, level = "INFO") {
  const timestamp = new Date().toISOString();
  const line = `[${timestamp}] [${level}] ${message}`;
  console.log(line);
  try {
    fs.appendFileSync(LOG_FILE, line + "\n");
  } catch (e) {
    // لا نوقف العمل بسبب خطأ في السجل
  }
  addTaskLog({ level, message, timestamp });
}

function addTaskLog(entry) {
  state.task_log.unshift(entry);
  if (state.task_log.length > 200) {
    state.task_log = state.task_log.slice(0, 200);
  }
  persistState();
}

function persistState() {
  try {
    fs.writeFileSync(STATE_FILE, serializeState());
  } catch (e) {
    log(`فشل حفظ الحالة: ${e.message}`, "ERROR");
  }
}

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const raw = fs.readFileSync(CONFIG_FILE, "utf8");
      config = { ...config, ...JSON.parse(raw) };
      log(`تم تحميل الإعدادات من ${CONFIG_FILE}`);
      log(`عدد الحسابات المرتبطة: ${(config.instagram_accounts || []).length}`);
    } else {
      log(`ملف الإعدادات ${CONFIG_FILE} غير موجود — استخدام الإعدادات الافتراضية (لا حسابات)`);
    }
  } catch (e) {
    log(`خطأ في تحميل الإعدادات: ${e.message}`, "ERROR");
  }
}

function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const raw = fs.readFileSync(STATE_FILE, "utf8");
      state = deserializeState(raw);
      // تنظيف الجلسات المنتهية الصلاحية عند التحميل
      cleanupExpiredSessions();
      log(`تم تحميل الحالة من ${STATE_FILE}`);
      log(`عدد المهام المبلغ عنها سابقًا: ${state.reported_orders.size}`);
      log(`عدد المهام قيد المعالجة: ${state.processing_orders.size}`);
      log(`عدد الجلسات الصالحة: ${state.session_tokens.size}`);
    } else {
      log(`ملف الحالة غير موجود — بدء حالة جديدة`);
    }
  } catch (e) {
    log(`خطأ في تحميل الحالة: ${e.message} — بدء حالة جديدة`, "ERROR");
    state.processing_orders = new Set();
    state.reported_orders = new Set();
    state.session_tokens = new Map();
  }
}

function cleanupExpiredSessions() {
  const now = Date.now();
  for (const [token, data] of state.session_tokens.entries()) {
    if (data.expires_at <= now) {
      state.session_tokens.delete(token);
    }
  }
}

function isValidSession(token) {
  if (!token) return false;
  cleanupExpiredSessions();
  const data = state.session_tokens.get(token);
  return data ? data.expires_at > Date.now() : false;
}

function generateSessionToken() {
  return crypto.randomBytes(32).toString("hex");
}

function createSessionToken() {
  const token = generateSessionToken();
  const now = Date.now();
  state.session_tokens.set(token, {
    expires_at: now + SESSION_TTL_MS,
    created_at: now,
  });
  persistState();
  return token;
}

function revokeSessionToken(token) {
  if (token) {
    state.session_tokens.delete(token);
    persistState();
  }
}

// ==================== عميل Worker API الرسمي ====================
function apiRequest(method, endpoint, params, body) {
  return new Promise((resolve, reject) => {
    const token = process.env.PR_SOCIAL_API_TOKEN;
    if (!token) {
      reject(new Error("PR_SOCIAL_API_TOKEN غير مضبوط على الخادم"));
      return;
    }

    let fullUrl;
    let options;

    if (method === "GET" && params) {
      const qs = new url.URLSearchParams({ api_token: token, ...params });
      fullUrl = `${API_BASE}${endpoint}?${qs.toString()}`;
      const parsed = new url.URL(fullUrl);
      options = {
        hostname: parsed.hostname,
        port: 443,
        path: parsed.pathname + parsed.search,
        method: "GET",
      };
    } else if (method === "POST") {
      fullUrl = `${API_BASE}${endpoint}?api_token=${encodeURIComponent(token)}`;
      const parsed = new url.URL(fullUrl);
      const payload = JSON.stringify(body || {});
      options = {
        hostname: parsed.hostname,
        port: 443,
        path: parsed.pathname + parsed.search,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(payload),
        },
      };
      options._payload = payload;
    } else {
      reject(new Error(`طريقة غير مدعومة: ${method}`));
      return;
    }

    const req = https.request(options, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        try {
          const parsed = JSON.parse(data);
          if (parsed.error) {
            reject(new Error(`API Error: ${parsed.error}`));
          } else {
            resolve(parsed);
          }
        } catch (e) {
          reject(new Error(`فشل تحليل رد API: ${e.message} |raw: ${data.substring(0, 200)}`));
        }
      });
    });
    req.on("error", reject);
    req.setTimeout(30000, () => {
      req.destroy();
      reject(new Error("انتهت مهلة طلب API"));
    });
    if (options._payload) req.write(options._payload);
    req.end();
  });
}

// ==================== نقاط API الرسمية ====================
async function fetchServices() {
  return apiRequest("GET", "/services", {});
}

async function linkAccount(username, platform = "instagram") {
  return apiRequest("POST", "/accounts/add", {}, { platform, account_identity: username });
}

async function checkAccount(username) {
  return apiRequest("GET", "/accounts/confirm", { account_identity: username });
}

async function getAccountLimits() {
  return apiRequest("GET", "/accounts/limits", {});
}

async function listAccounts() {
  return apiRequest("GET", "/accounts", {});
}

async function fetchOrders(serviceId, count) {
  return apiRequest("POST", "/getOrders", {}, { service_id: serviceId, count: count || config.max_orders_per_batch });
}

async function reportCompletions(reports) {
  return apiRequest("POST", "/report", {}, { reports: reports });
}

async function checkOrder(orderId, accountIdentity) {
  return apiRequest("GET", "/check", { order_id: orderId, account_identity: accountIdentity });
}

async function ignoreOrder(orderId, accountIdentity) {
  return apiRequest("GET", "/ignore", { order_id: orderId, account_identity: accountIdentity });
}

async function cancelOrder(orderId, accountIdentity) {
  return apiRequest("GET", "/cancel", { order_id: orderId, account_identity: accountIdentity });
}

async function healthCheck() {
  return apiRequest("GET", "/health", {});
}

// ==================== مصادقة الجلسات ====================
function authenticateRequest(req) {
  const authHeader = req.headers["authorization"];
  if (!authHeader) {
    return { ok: false, error: "رأس Authorization مفقود" };
  }

  const parts = authHeader.split(" ");
  if (parts.length !== 2 || parts[0] !== "Bearer") {
    return { ok: false, error: "تنسيق Authorization غير صحيح (يتوقع Bearer <token>)" };
  }

  const token = parts[1];
  if (!isValidSession(token)) {
    return { ok: false, error: "جلسة غير صالحة أو منتهية الصلاحية" };
  }

  return { ok: true };
}

// ==================== منطق العمل ====================
async function pollOrders() {
  if (state.paused || !state.running) return;

  const token = process.env.PR_SOCIAL_API_TOKEN;
  if (!token) {
    log("PR_SOCIAL_API_TOKEN غير مضبوط — التوقف عن جلب المهام", "ERROR");
    return;
  }

  const accounts = config.instagram_accounts || [];
  if (accounts.length === 0) {
    log("لا توجد حسابات إنستغرام مرتبطة في config.json — لا يمكن جلب مهام", "WARN");
    return;
  }

  log(`بدء دورة جلب المهام — ${accounts.length} حساب، خدمتان (Like=2, Follow=1)`);

  for (const service of ["like", "follow"]) {
    const serviceId = config.service_ids[service];
    try {
      const result = await fetchOrders(serviceId, config.max_orders_per_batch);

      if (result.error === "empty") {
        log(`لا مهام متاحة للخدمة ${service} (id=${serviceId}) — الانتظار ${result.retry_after || 60} ثانية`);
        continue;
      }

      if (!result.ok && result.issued === undefined) {
        log(`استجابة غير متوقعة للخدمة ${service}: ${JSON.stringify(result).substring(0, 200)}`, "WARN");
        continue;
      }

      const orders = result.orders || [];
      log(`الخدمة ${service} (id=${serviceId}): تم إصدار ${orders.length} مهمة`);

      for (const order of orders) {
        const accountName = order.account || accounts[0] || "غير محدد";
        const taskKey = `${order.order_id}:${accountName}`;

        if (state.pending_tasks[taskKey]) continue; // منع التكرار

        state.pending_tasks[taskKey] = {
          order_id: order.order_id,
          url: order.url,
          account: accountName,
          service: service,
          service_id: serviceId,
          reward: order.reward,
          ttl: order.ttl || config.ttl_seconds,
          received_at: Date.now(),
          status: "pending",
          proof_required: true,
          verified: false,
          reported: false,
        };

        state.stats.total_fetched++;
        state.stats.by_service[service] = (state.stats.by_service[service] || 0) + 1;

        addTaskLog({
          level: "TASK",
          message: `جديد: ${service} — ${order.url} للحساب ${accountName} — مكافأة ${order.reward}`,
          timestamp: new Date().toISOString(),
          order_id: order.order_id,
          account: accountName,
          service: service,
        });
      }
    } catch (err) {
      state.stats.total_errors++;
      const msg = err.message || "";
      if (msg.includes("flood")) {
        log(`تجاوز حد الطلبات (flood) للخدمة ${service} — الانتظار حسب التوثيق`, "WARN");
      } else {
        log(`خطأ أثناء جلب مهام الخدمة ${service}: ${msg}`, "ERROR");
      }
    }
  }

  state.last_poll = Date.now();
  persistState();
}

/**
 * الإبلاغ عن إنجاز مهمة — يتطلب التحقق من الخادم أولاً عبر /check
 * لا يُعتمد على verified: true المرسل من التطبيق كدليل كافٍ.
 */
async function reportTask(orderId, accountIdentity, service) {
  const taskKey = `${orderId}:${accountIdentity}`;
  const task = state.pending_tasks[taskKey];

  if (!task) {
    return { ok: false, error: "المهمة غير موجودة في السجل المحلي" };
  }

  // منع الإبلاغ المكرر
  if (state.reported_orders.has(orderId)) {
    task.status = "already_reported";
    return { ok: false, error: "تم الإبلاغ عن هذه المهمة سابقًا" };
  }

  if (task.reported) {
    return { ok: false, error: "تم الإبلاغ عن هذه المهمة سابقًا" };
  }

  // منع المعالجة المتزامنة لنفس المهمة
  if (state.processing_orders.has(orderId)) {
    return { ok: false, error: "المهمة قيد المعالجة بالفعل" };
  }

  state.processing_orders.add(orderId);

  try {
    // التحقق من TTL
    const ageSeconds = (Date.now() - task.received_at) / 1000;
    if (ageSeconds > task.ttl) {
      task.status = "expired";
      return { ok: false, error: "انتهت مهلة المهمة (TTL)" };
    }

    // التحقق من الخادم عبر /check قبل الإبلاغ — لا نُعتمد على verified من العميل
    let checkResult;
    try {
      checkResult = await checkOrder(orderId, accountIdentity);
    } catch (err) {
      state.stats.total_errors++;
      log(`فشل التحقق من المهمة ${orderId} عبر /check: ${err.message}`, "ERROR");
      return { ok: false, error: `فشل التحقق من الخادم: ${err.message}` };
    }

    // إذا أعاد /check خطأً، لا نُبلغ
    if (checkResult.error) {
      task.status = "check_failed";
      return { ok: false, error: `التحقق فشل: ${checkResult.error}` };
    }

    // إذا نجح التحقق، نبلّغ عبر /report
    const result = await reportCompletions([{ order_id: orderId, account: accountIdentity }]);

    if (result.ok) {
      task.status = "reported";
      task.reported = true;
      state.reported_orders.add(orderId);
      state.stats.total_reported++;
      persistState();

      addTaskLog({
        level: "REPORT",
        message: "تم الإبلاغ عن الإنجاز وتأكيده من PR.SOCIAL",
        timestamp: new Date().toISOString(),
        order_id: orderId,
        account: accountIdentity,
        service: service,
      });
      return { ok: true, result };
    }
    return { ok: false, error: result.error || "فشل الإبلاغ" };
  } catch (err) {
    state.stats.total_errors++;
    log(`خطأ في الإبلاغ عن المهمة ${orderId}: ${err.message}`, "ERROR");
    return { ok: false, error: err.message };
  } finally {
    state.processing_orders.delete(orderId);
  }
}

function startPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(() => {
    pollOrders().catch((err) => {
      state.stats.total_errors++;
      log(`خطأ غير معالج في دورة الاستطلاع: ${err.message}`, "ERROR");
    });
  }, config.poll_interval_ms);
  log(`بدأ الاستطلاع الدوري كل ${config.poll_interval_ms / 1000} ثانية`);
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  log("تم إيقاف الاستطلاع الدوري");
}

// ==================== خادم HTTP للتطبيق ====================
function sendJson(res, code, obj) {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  const parsedUrl = url.parse(req.url, true);
  const pathname = parsedUrl.pathname;

  // ---- صحة الخدمة (لا تتطلب مصادقة) ----
  if (pathname === "/health" || pathname === "/api/health") {
    try {
      const hc = await healthCheck();
      sendJson(res, 200, { ok: true, worker: state.running, prsocial: hc });
    } catch (e) {
      sendJson(res, 200, { ok: true, worker: state.running, prsocial_error: e.message });
    }
    return;
  }

  // ---- نقطة تسجيل الدخول (لا تتطلب جلسة سابقة) ----
  if (pathname === "/api/login" && req.method === "POST") {
    try {
      const body = JSON.parse(await readBody(req));
      const { admin_token } = body;
      if (!admin_token) {
        sendJson(res, 400, { ok: false, error: "رمز المشرف مطلوب" });
        return;
      }

      const expectedAdminToken = process.env.ADMIN_TOKEN;
      if (!expectedAdminToken || admin_token !== expectedAdminToken) {
        sendJson(res, 401, { ok: false, error: "رمز المشرف غير صحيح" });
        return;
      }

      const sessionToken = createSessionToken();
      sendJson(res, 200, {
        ok: true,
        session_token: sessionToken,
        expires_in: SESSION_TTL_MS,
        message: "تم إنشاء الجلسة بنجاح",
      });
    } catch (e) {
      sendJson(res, 400, { ok: false, error: e.message });
    }
    return;
  }

  // ---- نقطة تسجيل الخروج ----
  if (pathname === "/api/logout" && req.method === "POST") {
    const auth = authenticateRequest(req);
    if (!auth.ok) {
      sendJson(res, 401, { ok: false, error: auth.error });
      return;
    }
    const token = req.headers["authorization"].split(" ")[1];
    revokeSessionToken(token);
    sendJson(res, 200, { ok: true, message: "تم إلغاء الجلسة" });
    return;
  }

  // ---- جميع نقاط /api الأخرى تتطلب جلسة صالحة ----
  if (pathname.startsWith("/api/")) {
    const auth = authenticateRequest(req);
    if (!auth.ok) {
      sendJson(res, 401, { ok: false, error: auth.error });
      return;
    }
  }

  // ---- الحالة العامة ----
  if (pathname === "/api/status") {
    sendJson(res, 200, {
      running: state.running,
      paused: state.paused,
      started_at: state.started_at,
      last_poll: state.last_poll,
      stats: state.stats,
      accounts: config.instagram_accounts || [],
      pending_count: Object.keys(state.pending_tasks).length,
      reported_count: state.reported_orders.size,
      processing_count: state.processing_orders.size,
    });
    return;
  }

  // ---- سجل المهام ----
  if (pathname === "/api/logs") {
    sendJson(res, 200, { logs: state.task_log });
    return;
  }

  // ---- المهام المعلقة ----
  if (pathname === "/api/tasks") {
    const tasks = Object.values(state.pending_tasks).map((t) => ({
      ...t,
      age_seconds: Math.floor((Date.now() - t.received_at) / 1000),
    }));
    sendJson(res, 200, { tasks });
    return;
  }

  // ---- بدء العامل ----
  if (pathname === "/api/start" && req.method === "POST") {
    if (state.running) {
      sendJson(res, 200, { ok: true, message: "العامل يعمل بالفعل" });
      return;
    }
    const token = process.env.PR_SOCIAL_API_TOKEN;
    if (!token || !token.startsWith("prsa_")) {
      sendJson(res, 400, { ok: false, error: "PR_SOCIAL_API_TOKEN غير صالح على الخادم" });
      return;
    }
    state.running = true;
    state.paused = false;
    state.started_at = Date.now();
    startPolling();
    log("تم بدء العامل");
    sendJson(res, 200, { ok: true, message: "تم بدء العامل" });
    return;
  }

  // ---- إيقاف العامل ----
  if (pathname === "/api/stop" && req.method === "POST") {
    state.running = false;
    state.paused = false;
    stopPolling();
    log("تم إيقاف العامل");
    sendJson(res, 200, { ok: true, message: "تم إيقاف العامل" });
    return;
  }

  // ---- إيقاف مؤقت / استئناف ----
  if (pathname === "/api/pause" && req.method === "POST") {
    state.paused = true;
    log("تم إيقاف العامل مؤقتاً");
    sendJson(res, 200, { ok: true, message: "تم الإيقاف المؤقت" });
    return;
  }
  if (pathname === "/api/resume" && req.method === "POST") {
    state.paused = false;
    log("تم استئناف العامل");
    sendJson(res, 200, { ok: true, message: "تم الاستئناف" });
    return;
  }

  // ---- تأكيد إكمال مهمة (من تطبيق Android) ----
  if (pathname === "/api/complete" && req.method === "POST") {
    try {
      const body = JSON.parse(await readBody(req));
      const { order_id, account, service, verified } = body;

      if (!order_id || !account || !service) {
        sendJson(res, 400, { ok: false, error: "بيانات غير مكتملة" });
        return;
      }

      // لا نُعتمد على verified: true من العميل وحدها — يتم التحقق من الخادم داخل reportTask
      const result = await reportTask(order_id, account, service);
      if (result.ok) {
        sendJson(res, 200, { ok: true, message: "تم التحقق والإبلاغ عن الإنجاز", result: result.result });
      } else {
        sendJson(res, 400, { ok: false, error: result.error });
      }
    } catch (e) {
      sendJson(res, 400, { ok: false, error: e.message });
    }
    return;
  }

  // ---- إضافة حساب إنستغرام ----
  if (pathname === "/api/accounts/add" && req.method === "POST") {
    try {
      const body = JSON.parse(await readBody(req));
      const { username, platform = "instagram" } = body;
      if (!username) {
        sendJson(res, 400, { ok: false, error: "اسم الحساب مطلوب" });
        return;
      }
      const result = await linkAccount(username, platform);
      if (!config.instagram_accounts.includes(username)) {
        config.instagram_accounts.push(username);
        try {
          fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
        } catch (e) {
          log(`تعذر حفظ config.json: ${e.message}`, "ERROR");
        }
      }
      sendJson(res, 200, { ok: true, message: `تم إضافة الحساب ${username}`, result });
    } catch (e) {
      sendJson(res, 400, { ok: false, error: e.message });
    }
    return;
  }

  // ---- قائمة الحسابات ----
  if (pathname === "/api/accounts" && req.method === "GET") {
    try {
      const limits = await getAccountLimits();
      sendJson(res, 200, { accounts: config.instagram_accounts || [], limits });
    } catch (e) {
      sendJson(res, 200, { accounts: config.instagram_accounts || [], limits_error: e.message });
    }
    return;
  }

  // ---- تجاهل / إلغاء مهمة ----
  if ((pathname === "/api/ignore" || pathname === "/api/cancel") && req.method === "POST") {
    try {
      const body = JSON.parse(await readBody(req));
      const { order_id, account } = body;
      const result =
        pathname === "/api/ignore"
          ? await ignoreOrder(order_id, account)
          : await cancelOrder(order_id, account);
      sendJson(res, 200, { ok: true, result });
    } catch (e) {
      sendJson(res, 400, { ok: false, error: e.message });
    }
    return;
  }

  sendJson(res, 404, { ok: false, error: "نقطة نهاية غير معروفة" });
});

// ==================== التشغيل ====================
loadConfig();
loadState();

server.listen(config.backend_port, "0.0.0.0", () => {
  log(`العامل يعمل على المنفذ ${config.backend_port} وواجهة 0.0.0.0`);
  log(`الرابط الخلفي للتطبيق: ${config.backend_url}`);
  log(`عدد حسابات إنستغرام المرتبطة: ${(config.instagram_accounts || []).length}`);
  log(`عدد المهام المبلغ عنها سابقًا: ${state.reported_orders.size}`);
  log(`عدد المهام قيد المعالجة: ${state.processing_orders.size}`);
  log(`عدد الجلسات الصالحة: ${state.session_tokens.size}`);
  if (!(process.env.PR_SOCIAL_API_TOKEN || "").startsWith("prsa_")) {
    log("تحذير: PR_SOCIAL_API_TOKEN غير مضبوط أو غير صالح (يجب أن يبدأ بـ prsa_)", "WARN");
  }
  if (!process.env.ADMIN_TOKEN) {
    log("تحذير: ADMIN_TOKEN غير مضبوط — نقاط /api/login غير متاحة", "WARN");
  }
});

process.on("SIGINT", () => {
  log("إشارة SIGINT — إغلاق العامل");
  stopPolling();
  persistState();
  process.exit(0);
});

process.on("SIGTERM", () => {
  log("إشارة SIGTERM — إغلاق العامل");
  stopPolling();
  persistState();
  process.exit(0);
});

process.on("unhandledRejection", (err) => {
  state.stats.total_errors++;
  log(`استثناء غير معالج: ${err.message}`, "ERROR");
});
