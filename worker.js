
const API_BASE = "https://api.pr.social/api/v1";
const TARGET_ACCOUNT = "delaro4444";
const SERVICE_ID = 2;

async function main() {
  const token = process.env.PR_SOCIAL_API_TOKEN;

  if (!token) {
    throw new Error("مفتاح API غير موجود");
  }

  console.log("بدء تشغيل PR.SOCIAL");
  console.log("الحساب المستهدف:", TARGET_ACCOUNT);

  const params = new URLSearchParams({
    api_token: token
  });

  const servicesResponse = await fetch(
    `${API_BASE}/services?${params}`
  );

  const services = await servicesResponse.json();

  if (!servicesResponse.ok || services.error) {
    throw new Error(JSON.stringify(services));
  }

  const likeService = services.services?.find(
    service => Number(service.service_id) === SERVICE_ID
  );

  if (!likeService) {
    throw new Error("خدمة الإعجابات رقم 2 غير موجودة");
  }

  console.log("تم الاتصال بنجاح");
  console.log("طلب إعجاب للحساب:", TARGET_ACCOUNT);

  const orderParams = new URLSearchParams({
    api_token: token,
    service_id: String(SERVICE_ID),
    account_identity: TARGET_ACCOUNT
  });

  const orderResponse = await fetch(
    `${API_BASE}/getOrder?${orderParams}`
  );

  const result = await orderResponse.json();

  if (!orderResponse.ok || result.error) {
    throw new Error(JSON.stringify(result));
  }

  const order = result.response;

  if (!order) {
    console.log("لا توجد مهمة متاحة لهذا الحساب حالياً");
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.log("تم استلام المهمة");
  console.log("الحساب:", TARGET_ACCOUNT);
  console.log("رقم المهمة:", order.id);
  console.log("رابط المنشور:", order.url);
  console.log("المكافأة:", order.reward);
  console.log("المهلة: 600 ثانية");

  console.log("المهمة مستلمة فقط، لم يتم تنفيذ الإعجاب بعد.");
}

main().catch(error => {
  console.error("خطأ:", error.message);
  process.exitCode = 1;
});
