'use strict';

const { findService, actionOf, platformOf, validateOrderTarget } = require('./lib/task-rules');

const API_BASE = process.env.PR_SOCIAL_API_BASE || 'https://api.pr.social/api/v1';
const TARGET_ACCOUNT = process.env.RIBHI_TARGET_ACCOUNT || 'delaro4444';

/**
 * Runs a safe read-only Like discovery cycle:
 * 1. Reads the official /services list.
 * 2. Finds the real Instagram Like service by platform + action (never assumes service_id 2).
 * 3. Calls official /getOrders for that service only.
 * 4. Rejects any order whose URL is a profile link instead of a post link.
 * No like/follow is executed here; it never reports, ignores or executes tasks.
 */
async function main({ env = process.env, fetchImpl = fetch, logger = console } = {}) {
  const token = env.PR_SOCIAL_API_TOKEN;

  if (!token) {
    throw new Error('مفتاح API غير موجود');
  }

  logger.log('بدء تشغيل PR.SOCIAL');
  logger.log('الحساب المستهدف:', TARGET_ACCOUNT);

  const params = new URLSearchParams({ api_token: token });
  const servicesResponse = await fetchImpl(`${API_BASE}/services?${params}`);
  const servicesData = await servicesResponse.json();

  if (!servicesResponse.ok || servicesData.error) {
    throw new Error(JSON.stringify(servicesData));
  }

  const allServices = Array.isArray(servicesData.services) ? servicesData.services : [];
  const likeService = findService(allServices, { platform: 'instagram', action: 'like' });

  if (!likeService) {
    throw new Error(
      'لم يتم العثور على خدمة Instagram Like في قائمة الخدمات الرسمية — تم إيقاف التشغيل دون جلب أي مهمة'
    );
  }

  const likeServiceId = Number(likeService.service_id);
  if (!Number.isInteger(likeServiceId) || likeServiceId <= 0) {
    throw new Error('معرف خدمة Instagram Like غير صالح');
  }
  if (actionOf(likeService) !== 'like' || platformOf(likeService) !== 'instagram') {
    throw new Error('خدمة Like المختارة لا تطابق النوع الحقيقي (Instagram Like)');
  }

  logger.log('تم الاتصال بنجاح');
  logger.log(
    'خدمة Like الحقيقية:',
    `#${likeServiceId}`,
    likeService.name || '',
    `(${platformOf(likeService)} · ${actionOf(likeService)})`
  );
  logger.log('طلب إعجاب للحساب:', TARGET_ACCOUNT);

  const orderResponse = await fetchImpl(`${API_BASE}/getOrders?${params}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ service_id: likeServiceId, count: 1 }),
  });

  const result = await orderResponse.json();

  if (!orderResponse.ok || result.error) {
    throw new Error(JSON.stringify(result));
  }

  const orders = Array.isArray(result.orders)
    ? result.orders
    : (result.response ? [result.response] : []);

  if (!orders.length) {
    logger.log('لا توجد مهمة Like متاحة لهذا الحساب حالياً');
    logger.log(JSON.stringify(result, null, 2));
    return { serviceId: likeServiceId, accepted: [], rejected: [] };
  }

  const accepted = [];
  const rejected = [];

  for (const order of orders) {
    const verdict = validateOrderTarget(likeService, order);
    if (!verdict.ok) {
      const orderId = order && order.order_id !== undefined ? order.order_id : 'غير معروف';
      rejected.push({ order_id: orderId, reason: verdict.reason, url_kind: verdict.url_kind });
      logger.error(
        `رُفضت المهمة #${orderId}: الرابط المستلم ليس رابط منشور إنستغرام` +
        ` (النوع المكتشف: ${verdict.url_kind}) — لا يمكن اعتبارها مهمة Like ولن تُنفَّذ`
      );
      continue;
    }
    accepted.push(order);
  }

  if (!accepted.length) {
    logger.log('لم تُقبل أي مهمة كإعجاب صالح — لم تُعرض المهمة ولم تُنفَّذ.');
    return { serviceId: likeServiceId, accepted, rejected };
  }

  for (const order of accepted) {
    logger.log('تم استلام المهمة');
    logger.log('الحساب:', TARGET_ACCOUNT);
    logger.log('رقم المهمة:', order.order_id ?? order.id);
    logger.log('رابط المنشور:', order.url);
    logger.log('المكافأة:', order.reward);
    logger.log('المهلة: 600 ثانية');
  }

  logger.log('المهمة مستلمة فقط، لم يتم تنفيذ الإعجاب بعد.');
  return { serviceId: likeServiceId, accepted, rejected };
}

if (require.main === module) {
  main().catch((error) => {
    console.error('خطأ:', error.message);
    process.exitCode = 1;
  });
}

module.exports = { main };
