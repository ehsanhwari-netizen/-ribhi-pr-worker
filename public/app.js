'use strict';

(function () {
  const KEY_STORAGE = 'ribhi_access_key';
  const ERROR_TEXT = {
    unauthorized: 'مفتاح وصول RIBHI غير صحيح',
    ribhi_access_key_not_configured: 'الخادم يحتاج إعداد متغير RIBHI_ACCESS_KEY في إعدادات الاستضافة',
    pr_social_token_not_configured: 'مفتاح PR.SOCIAL غير مُعد على الخادم (PR_SOCIAL_API_TOKEN)',
    api_token_missing: 'مفتاح PR.SOCIAL غير مُعد على الخادم',
    api_token_invalid: 'مفتاح PR.SOCIAL غير صالح على الخادم — حدّث السر في المستودع',
    service_ids_required: 'اختر خدمة واحدة على الأقل قبل التشغيل',
    no_services_selected: 'لم يتم اختيار خدمة صالحة للجلب',
    unauthorized_service: 'هذه الخدمة غير مصرح بها في حسابك لدى PR.SOCIAL',
    services_unavailable: 'تعذر جلب الخدمات من PR.SOCIAL',
    worker_not_running: 'المهام متوقفة، شغّلها أولاً',
    task_not_found: 'المهمة غير موجودة',
    task_not_active: 'المهمة لم تعد نشطة',
    task_expired: 'انتهت مدة استلام المهمة',
    wrong_target_account: 'المهمة تخص حساباً مستهدفاً آخر — لا يمكن تنفيذها على هذا الحساب',
    task_busy: 'عملية على هذه المهمة قيد التنفيذ بالفعل',
    order_not_taken: 'PR.SOCIAL: الطلب لم يعد مُستلَماً من حسابك',
    completion_not_registered: 'PR.SOCIAL: لم يتم تسجيل التأكيد',
    execution_confirmation_required: 'يجب تأكيد أنك نفّذت المهمة فعلياً على الحساب المستهدف أولاً',
    account_not_linked: 'الحساب غير مرتبط بمفتاح PR.SOCIAL',
    account_check_pending: 'الحساب قيد فحص PR.SOCIAL',
    account_check_failed: 'لم يجتز الحساب فحص PR.SOCIAL',
    platform_invalid: 'المنصة غير صحيحة',
    usernames_required: 'أدخل اسم حساب واحد على الأقل',
    too_many_accounts: 'عدد الحسابات أكبر من المسموح (1000)',
    empty: 'لا توجد مهام متاحة حالياً',
    flood: 'طلبات كثيرة جداً — انتظر قليلاً',
    upstream_timeout: 'انتهت مهلة الاتصال بخادم PR.SOCIAL',
    upstream_unreachable: 'تعذر الوصول إلى خادم PR.SOCIAL',
    upstream_invalid_response: 'استجابة غير متوقعة من خادم PR.SOCIAL',
    internal_error: 'خطأ داخلي في الخادم',
  };

  const state = {
    key: localStorage.getItem(KEY_STORAGE) || '',
    status: null,
    selected: new Set(),
    selectionSeeded: false,
    loading: false,
    statusTimer: null,
    tickTimer: null,
  };

  const $ = (id) => document.getElementById(id);

  function errorText(code, data) {
    if (code && code.startsWith('upstream_http_')) return 'خطأ من خادم PR.SOCIAL (' + code.replace('upstream_http_', '') + ')';
    return (ERROR_TEXT[code] || code || 'خطأ غير معروف') + (data && data.retry_after ? ' — إعادة المحاولة بعد ' + data.retry_after + ' ث' : '');
  }

  function fmtMoney(value) {
    const n = Number(value) || 0;
    return n.toFixed(4).replace(/\.?0+$/, '') || '0';
  }

  function fmtTime(isoStr) {
    if (!isoStr) return '—';
    try {
      return new Date(isoStr).toLocaleTimeString('ar', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch {
      return isoStr;
    }
  }

  function fmtCountdown(sec) {
    const s = Math.max(0, Number(sec) || 0);
    const m = Math.floor(s / 60);
    return String(m).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  }

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [key, value] of Object.entries(attrs)) {
        if (value === null || value === undefined) continue;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
        else node.setAttribute(key, value);
      }
    }
    for (const child of children || []) {
      if (child === null || child === undefined) continue;
      node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    }
    return node;
  }

  async function api(path, options) {
    const opts = options || {};
    const headers = { Accept: 'application/json', 'X-RIBHI-Key': state.key };
    if (opts.body) headers['Content-Type'] = 'application/json';
    const response = await fetch(path, {
      method: opts.method || 'GET',
      headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (response.status === 401) {
      showGate('انتهت صلاحية الجلسة أو المفتاح غير صحيح');
      const err = new Error('unauthorized');
      err.code = 'unauthorized';
      throw err;
    }
    if (!response.ok) {
      const err = new Error((data && data.error) || 'http_' + response.status);
      err.code = (data && data.error) || 'internal_error';
      err.data = data || {};
      throw err;
    }
    return data;
  }

  function showGate(message) {
    $('gate').classList.remove('hidden');
    $('app').classList.add('hidden');
    $('logout-btn').classList.add('hidden');
    if (message) {
      $('gate-error').textContent = message;
      $('gate-error').classList.remove('hidden');
    } else {
      $('gate-error').classList.add('hidden');
    }
  }

  function showBanner(message) {
    const banner = $('banner');
    if (!message) {
      banner.classList.add('hidden');
      banner.textContent = '';
      return;
    }
    banner.textContent = message;
    banner.classList.remove('hidden');
  }

  function applyStatus(status) {
    state.status = status;
    if (!status) return;
    if (!state.selectionSeeded) {
      state.selectionSeeded = true;
      const workerSelected = (status.worker.selected_services || [])
        .map(Number)
        .filter((id) => Number.isInteger(id) && id > 0);
      if (workerSelected.length) state.selected = new Set(workerSelected);
    }
    $('app').classList.remove('hidden');
    $('logout-btn').classList.remove('hidden');

    const conn = status.connection;
    const chip = $('conn-chip');
    chip.className = 'chip ' + (conn.connected ? 'ok' : 'bad');
    chip.textContent = conn.connected ? 'متصل بـ PR.SOCIAL' : 'غير متصل';

    const banner = [];
    if (!conn.api_token_configured) banner.push(ERROR_TEXT.pr_social_token_not_configured);
    else if (conn.token_error) banner.push(ERROR_TEXT[conn.token_error] || conn.token_error);
    else if (conn.services_error && !conn.connected) banner.push('تعذر الاتصال بـ PR.SOCIAL: ' + errorText(conn.services_error));
    showBanner(banner.join(' — '));

    $('checked-at').textContent = 'آخر فحص: ' + fmtTime(conn.checked_at);
    renderConnection(status);
    renderWorker(status);
    renderStats(status);
    renderTasks(status);
    renderAccounts(status);
    renderEvents(status);
  }

  function kv(label, value, valueId) {
    return el('div', { class: 'kv' }, [
      el('span', { class: 'k', text: label }),
      el('span', { class: 'v', id: valueId || null, text: value }),
    ]);
  }

  function renderConnection(status) {
    const conn = status.connection;
    const upstream = conn.upstream || {};
    const box = $('connection-body');
    box.textContent = '';
    box.appendChild(kv('حالة PR.SOCIAL Worker API', conn.connected ? 'متصلة' : 'غير متصلة'));
    box.appendChild(kv('إصدار الخدمة', upstream.version ? String(upstream.version) : '—'));
    box.appendChild(kv('قاعدة البيانات (Redis)', upstream.redis === undefined ? '—' : (upstream.redis ? 'تعمل' : 'لا تعمل')));
    box.appendChild(kv('مفتاح PR.SOCIAL على الخادم', conn.api_token_configured ? 'مُعد (مخفي)' : 'غير مُعد'));
    box.appendChild(kv('آخر خطأ', conn.services_error ? errorText(conn.services_error) : 'لا يوجد'));
    box.appendChild(kv('إصدار خادم RIBHI', status.server.version));
  }

  function selectionLabels() {
    const services = (state.status && state.status.services) || [];
    return [...state.selected]
      .map(Number)
      .filter((id) => Number.isInteger(id) && id > 0)
      .sort((a, b) => a - b)
      .map((id) => {
        const service = services.find((item) => Number(item.service_id) === id);
        const name = service && service.name ? service.name : null;
        return name ? name + ' (#' + id + ')' : '#' + id;
      });
  }

  function updateWorkerControls(status) {
    const configured = Boolean(status.connection.api_token_configured);
    const hasSelection = state.selected.size > 0;
    $('start-btn').disabled = status.worker.running || !configured || state.loading || !hasSelection;
    $('stop-btn').disabled = !status.worker.running || state.loading;
    $('poll-btn').disabled = !configured || state.loading || !hasSelection;
  }

  function syncSelectionUI() {
    const labels = selectionLabels();
    const summary = $('selection-summary');
    if (summary) {
      if (labels.length) {
        summary.textContent = 'الخدمات المحددة (' + labels.length + '): ' + labels.join('، ') + ' — اضغط «دورة جلب الآن» لجلب المهام لهذه الخدمات فقط.';
        summary.classList.add('has-selection');
      } else {
        summary.textContent = 'لم تُحدد أي خدمة بعد — اختر خدمة واحدة أو أكثر ثم اضغط «دورة جلب الآن».';
        summary.classList.remove('has-selection');
      }
    }
    const selectedValue = $('worker-selected-value');
    if (selectedValue) selectedValue.textContent = labels.length ? labels.join('، ') : '—';
    const list = $('services-list');
    if (list) {
      list.querySelectorAll('.service').forEach((card) => {
        const id = Number(card.getAttribute('data-service-id'));
        const on = state.selected.has(id);
        card.classList.toggle('selected', on);
        const checkbox = card.querySelector('input[type="checkbox"]');
        if (checkbox && checkbox.checked !== on) checkbox.checked = on;
      });
    }
    if (state.status) updateWorkerControls(state.status);
  }

  function renderWorker(status) {
    const worker = status.worker;
    const chip = $('worker-chip');
    chip.className = 'chip ' + (worker.running ? 'ok' : 'muted');
    chip.textContent = worker.running ? 'قيد التشغيل' : 'متوقف';
    updateWorkerControls(status);

    const selectedLabels = selectionLabels();
    const box = $('worker-info');
    box.textContent = '';
    box.appendChild(kv('الحالة', worker.running ? 'يجلب المهام تلقائياً' : 'متوقف'));
    box.appendChild(kv('الخدمات المختارة', selectedLabels.length ? selectedLabels.join('، ') : '—', 'worker-selected-value'));
    box.appendChild(kv('دورة الجلب', Math.round((worker.poll_interval_ms || 0) / 1000) + ' ث'));
    box.appendChild(kv('آخر جلب', fmtTime(worker.last_poll_at)));
    box.appendChild(kv('الجلب القادم', worker.running ? fmtTime(worker.next_poll_at) : '—'));
    box.appendChild(kv('آخر خطأ', worker.last_poll_error ? errorText(worker.last_poll_error) : 'لا يوجد'));
    if (worker.cooldowns.length) {
      box.appendChild(kv('فترات انتظار', worker.cooldowns.map((c) => '#' + c.service_id + ': ' + c.retry_after_sec + ' ث').join(', ')));
    }
    renderServices(status);
  }

  function renderServices(status) {
    const list = $('services-list');
    list.textContent = '';
    const services = status.services || [];
    if (!services.length) {
      list.appendChild(el('p', { class: 'muted small', text: status.services_error ? 'تعذر جلب الخدمات: ' + errorText(status.services_error) : 'لا توجد خدمات متاحة.' }));
      syncSelectionUI();
      return;
    }
    const runningIds = new Set((status.worker.selected_services || []).map(Number));
    for (const service of services) {
      const serviceId = Number(service.service_id);
      const isSelected = state.selected.has(serviceId);
      const checkbox = el('input', { type: 'checkbox', 'data-service-id': String(serviceId) });
      checkbox.checked = isSelected;
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) state.selected.add(serviceId);
        else state.selected.delete(serviceId);
        syncSelectionUI();
      });
      const badge = el('span', { class: 'chip ok selection-badge', text: 'محدد' });
      const meta = el('div', { class: 'meta' }, [
        el('span', { text: '#' + serviceId }),
        el('span', { text: service.platform }),
        el('span', { text: service.action }),
      ]);
      const rewardLine = el('div', { class: 'meta' }, [
        el('span', { text: 'المكافأة: ' + fmtMoney(service.reward) }),
        el('span', { text: 'المتاح الآن: ' + service.available }),
        runningIds.has(serviceId) ? el('span', { class: 'chip ok', text: 'يعمل الآن' }) : null,
      ]);
      list.appendChild(el('div', {
        class: 'service' + (isSelected ? ' selected' : ''),
        'data-service-id': String(serviceId),
      }, [
        el('label', null, [checkbox, el('span', { text: service.name || ('خدمة ' + serviceId) }), badge]),
        meta,
        rewardLine,
      ]));
    }
    syncSelectionUI();
  }

  function renderStats(status) {
    const stats = status.stats;
    const summary = status.accounts.summary;
    const cards = [
      ['مهام مُستلمة', String(stats.tasks_taken)],
      ['مهام مؤكدة', String(stats.tasks_reported)],
      ['قيد الفحص', String(stats.tasks_on_check)],
      ['مهام مُتجاهلة', String(stats.tasks_ignored)],
      ['الأرباح المؤكدة', fmtMoney(stats.earned_total)],
      ['أرباح قيد الفحص', fmtMoney(stats.earned_pending)],
      ['الحسابات', String(summary.total)],
      ['حسابات نشطة', String(summary.active)],
      ['دورات الجلب', String(stats.polls)],
    ];
    const grid = $('stats-grid');
    grid.textContent = '';
    for (const [label, value] of cards) {
      grid.appendChild(el('div', { class: 'stat' }, [
        el('span', { class: 'value', text: value }),
        el('span', { class: 'label', text: label }),
      ]));
    }
  }

  const STATUS_LABEL = {
    taken: 'مُستلمة — بانتظار التنفيذ',
    on_check: 'مؤكدة — قيد الفحص',
    reported: 'مؤكدة — محتسبة',
    ignored: 'متجاهلة',
    expired: 'منتهية',
    failed: 'فشلت',
  };

  function statusChip(task) {
    const cls = task.status === 'on_check' ? 'warn' : (task.status === 'reported' ? 'ok' : (task.status === 'taken' ? '' : 'bad'));
    return el('span', { class: 'chip ' + cls, text: STATUS_LABEL[task.status] || task.status });
  }

  function renderTask(task, withActions) {
    const target = task.target_account || task.account;
    const head = el('div', { class: 'task-head' }, [
      el('span', { class: 'task-title', text: 'مهمة #' + task.order_id + ' — الحساب المستهدف @' + target }),
      statusChip(task),
    ]);
    const metaChildren = [
      el('span', { text: 'المكافأة: ' + fmtMoney(task.reward) }),
      task.service_name ? el('span', { text: task.service_name }) : null,
      task.action || task.task_type ? el('span', { text: 'النوع: ' + (task.action_label || task.action || task.task_type) }) : null,
    ];
    if (task.status === 'taken') {
      metaChildren.push(el('span', { 'data-expires': String(new Date(task.expires_at).getTime()), class: 'countdown', text: 'الوقت المتبقي: ' + fmtCountdown(task.remaining_sec) }));
    }
    if (task.message) metaChildren.push(el('span', { text: task.message }));
    if (task.url) {
      metaChildren.push(el('a', { href: task.url, target: '_blank', rel: 'noopener noreferrer', text: 'رابط الهدف' }));
    }
    const children = [head, el('div', { class: 'task-meta' }, metaChildren)];
    if (withActions && task.status === 'taken') {
      const orderId = task.order_id;
      const account = task.account;
      const act = (action) => async (event) => {
        if (action === 'ignore' && !window.confirm('تجاهل المهمة #' + orderId + '؟')) return;
        if (action === 'report' || action === 'check') {
          const label = action === 'report' ? 'تأكيد الإنجاز' : 'فحص التأكيد';
          const ok = window.confirm(
            'هل نفّذت المهمة #' + orderId + ' فعلياً على الحساب @' + account
            + ' (' + (task.task_type || task.action || '') + ')'
            + '؟\n\nسيُرسل ' + label + ' إلى PR.SOCIAL كتأكيد تنفيذ حقيقي.',
          );
          if (!ok) return;
        }
        event.target.disabled = true;
        try {
          const body = action === 'ignore' ? {} : { executed: true, account };
          await api('/api/tasks/' + orderId + '/' + encodeURIComponent(account) + '/' + action, { method: 'POST', body });
        } catch (err) {
          window.alert(errorText(err.code, err.data));
        }
        await load(false);
      };
      children.push(el('div', { class: 'task-actions' }, [
        el('button', { class: 'btn primary small-btn', text: 'تأكيد الإنجاز (Report)', onclick: act('report') }),
        el('button', { class: 'btn small-btn', text: 'فحص التأكيد (Check)', onclick: act('check') }),
        el('button', { class: 'btn danger small-btn', text: 'تجاهل (Ignore)', onclick: act('ignore') }),
      ]));
    }
    return el('div', { class: 'task' }, children);
  }

  function renderTasks(status) {
    const active = status.tasks.active || [];
    $('active-count').textContent = String(active.length);
    const activeBox = $('active-tasks');
    activeBox.textContent = '';
    if (!active.length) activeBox.appendChild(el('p', { class: 'task-empty', text: 'لا توجد مهام نشطة حالياً.' }));
    else for (const task of active) activeBox.appendChild(renderTask(task, true));

    const recentBox = $('recent-tasks');
    recentBox.textContent = '';
    const recent = status.tasks.recent || [];
    if (!recent.length) recentBox.appendChild(el('p', { class: 'task-empty', text: 'لم يتم استلام أي مهمة بعد.' }));
    else for (const task of recent.slice(0, 15)) recentBox.appendChild(renderTask(task, false));
  }

  function renderAccounts(status) {
    const accounts = status.accounts;
    const summary = accounts.summary;
    $('accounts-chip').textContent = summary.total + ' حساب';
    const row = $('accounts-summary');
    row.textContent = '';
    const chips = [
      ['مفعّل', summary.eligible, 'ok'],
      ['نشط', summary.active, 'ok'],
      ['مؤكد', summary.passed, 'ok'],
      ['قيد الفحص', summary.pending, 'warn'],
      ['فشل', summary.failed, 'bad'],
      ['متجاهل', summary.skipped, ''],
    ];
    for (const [label, value, cls] of chips) {
      row.appendChild(el('span', { class: 'chip ' + cls, text: label + ': ' + value }));
    }
    if (accounts.error) row.appendChild(el('span', { class: 'chip bad', text: 'خطأ: ' + errorText(accounts.error) }));

    const select = $('acc-platform');
    if (!select.options.length) {
      const platforms = new Set();
      for (const service of status.services || []) if (service.platform) platforms.add(service.platform);
      if (!platforms.size) ['instagram', 'tiktok', 'youtube', 'x', 'telegram'].forEach((p) => platforms.add(p));
      for (const platform of platforms) select.appendChild(el('option', { value: platform, text: platform }));
    }

    const list = $('accounts-list');
    list.textContent = '';
    const items = accounts.items || [];
    if (!items.length) {
      list.appendChild(el('p', { class: 'task-empty', text: 'لا توجد حسابات مرتبطة. أضف حساباتك أدناه (يجب أن تكون في مجموعة الحسابات المصرح بها في PR.SOCIAL).' }));
      return;
    }
    for (const account of items.slice(0, 200)) {
      const statusText = [account.platform, account.state_label || account.status, account.check_status].filter(Boolean).join(' · ');
      const st = account.stats || {};
      const statsText = 'مهام: ' + (st.taken || 0) + ' · مؤكدة: ' + (st.reported || 0) + ' · فحص: ' + (st.on_check || 0)
        + ' · فشل: ' + (st.failed || 0) + ' · مكررة: ' + (st.duplicates || 0)
        + ' · نشطة الآن: ' + (account.active_tasks || 0) + ' · أرباح: ' + fmtMoney(st.earned_total || 0);
      list.appendChild(el('div', { class: 'account-row' }, [
        el('span', { class: 'account-name', text: (account.eligible ? '✓ ' : '! ') + '@' + (account.target_account || account.username || account.identity || '—') }),
        el('span', { class: 'muted small', text: statusText + ' — ' + statsText }),
      ]));
    }
  }

  function renderEvents(status) {
    const box = $('events-list');
    box.textContent = '';
    const events = status.events || [];
    if (!events.length) {
      box.appendChild(el('p', { class: 'task-empty', text: 'لا توجد أحداث.' }));
      return;
    }
    for (const event of events) {
      box.appendChild(el('div', { class: 'event' }, [
        el('span', { class: 'time', text: fmtTime(event.at) }),
        el('span', { text: event.message }),
      ]));
    }
  }

  async function load(force) {
    if (state.loading) return;
    state.loading = true;
    try {
      const status = await api(force ? '/api/refresh' : '/api/status', force ? { method: 'POST', body: {} } : undefined);
      applyStatus(status);
    } catch (err) {
      if (err.code === 'ribhi_access_key_not_configured') showBanner(ERROR_TEXT.ribhi_access_key_not_configured);
      else if (err.code !== 'unauthorized') showBanner('تعذر تحميل البيانات: ' + errorText(err.code, err.data));
    } finally {
      state.loading = false;
      if (state.status) updateWorkerControls(state.status);
    }
  }

  async function withBusy(action, fn) {
    try {
      const result = await fn();
      if (result) applyStatus(result);
    } catch (err) {
      if (err.code !== 'unauthorized') window.alert(errorText(err.code, err.data));
    }
  }

  function tick() {
    document.querySelectorAll('.countdown').forEach((node) => {
      const expires = Number(node.getAttribute('data-expires'));
      if (!expires) return;
      const remaining = Math.max(0, Math.ceil((expires - Date.now()) / 1000));
      node.textContent = 'الوقت المتبقي: ' + fmtCountdown(remaining);
    });
  }

  function startTimers() {
    stopTimers();
    state.statusTimer = setInterval(() => {
      if (document.visibilityState === 'visible') load(false);
    }, 15000);
    state.tickTimer = setInterval(tick, 1000);
  }

  function stopTimers() {
    if (state.statusTimer) clearInterval(state.statusTimer);
    if (state.tickTimer) clearInterval(state.tickTimer);
    state.statusTimer = null;
    state.tickTimer = null;
  }

  function bindEvents() {
    $('gate-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const value = $('gate-key').value.trim();
      if (!value) return;
      state.key = value;
      state.selected = new Set();
      state.selectionSeeded = false;
      localStorage.setItem(KEY_STORAGE, value);
      $('gate-key').value = '';
      await load(false);
      if (state.status) {
        $('gate').classList.add('hidden');
        startTimers();
      }
    });

    $('logout-btn').addEventListener('click', () => {
      localStorage.removeItem(KEY_STORAGE);
      state.key = '';
      state.status = null;
      state.selected = new Set();
      state.selectionSeeded = false;
      stopTimers();
      showGate();
    });

    $('refresh-btn').addEventListener('click', () => load(true));

    $('start-btn').addEventListener('click', () => {
      const ids = [...state.selected].map(Number).sort((a, b) => a - b);
      if (!ids.length) {
        window.alert(ERROR_TEXT.service_ids_required);
        return;
      }
      withBusy('start', () => api('/api/worker/start', { method: 'POST', body: { service_ids: ids } }));
    });

    $('stop-btn').addEventListener('click', () => withBusy('stop', () => api('/api/worker/stop', {
      method: 'POST',
      body: {},
    })));

    $('poll-btn').addEventListener('click', () => withBusy('poll', async () => {
      const ids = [...state.selected].map(Number).sort((a, b) => a - b);
      if (!ids.length) {
        window.alert(ERROR_TEXT.service_ids_required);
        return null;
      }
      const current = state.status;
      const wasRunning = Boolean(current && current.worker.running);
      const runningIds = wasRunning
        ? (current.worker.selected_services || []).map(Number).sort((a, b) => a - b)
        : [];
      const matchesRunning = wasRunning
        && runningIds.length === ids.length
        && ids.every((id, index) => id === runningIds[index]);

      let startedSingleCycle = false;
      let result = null;
      let finalStatus = null;
      let pollError = null;

      if (!matchesRunning) {
        // The official Worker API applies service_ids only through /worker/start.
        await api('/api/worker/start', { method: 'POST', body: { service_ids: ids } });
        startedSingleCycle = !wasRunning;
      }
      try {
        const data = await api('/api/worker/poll', { method: 'POST', body: {} });
        result = data.result || null;
        finalStatus = data.status || null;
      } catch (err) {
        pollError = err;
      } finally {
        if (startedSingleCycle) {
          let stopped = null;
          for (let attempt = 0; attempt < 2 && !stopped; attempt += 1) {
            try {
              stopped = await api('/api/worker/stop', { method: 'POST', body: {} });
            } catch (stopError) {
              stopped = null;
            }
          }
          if (stopped) finalStatus = stopped;
          else if (!pollError) window.alert('تعذر إيقاف الجلب التلقائي بعد دورة الجلب — اضغط «إيقاف المهام» فوراً.');
        }
      }
      if (pollError) throw pollError;
      if (result && result.busy) window.alert('دورة جلب قيد التنفيذ بالفعل');
      else if (result && result.ok === false && result.error) window.alert(errorText(result.error));
      return finalStatus;
    }));

    $('accounts-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const platform = $('acc-platform').value;
      const usernames = $('acc-usernames').value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      if (!usernames.length) return;
      try {
        const data = await api('/api/accounts/add', { method: 'POST', body: { platform, usernames } });
        $('acc-usernames').value = '';
        if (state.status) {
          state.status.accounts = data.accounts;
          renderAccounts(state.status);
        }
        window.alert('تم إرسال الحسابات إلى PR.SOCIAL، إن ظهرت بحالة "قيد الفحص" فستُفحص تلقائياً.');
      } catch (err) {
        window.alert(errorText(err.code, err.data));
      }
    });
  }

  async function init() {
    bindEvents();
    if (!state.key) {
      showGate();
      return;
    }
    await load(false);
    if (state.status) {
      $('gate').classList.add('hidden');
      startTimers();
    }
  }

  init();
})();
