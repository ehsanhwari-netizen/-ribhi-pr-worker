
const API_BASE = "https://api.pr.social/api/v1";
const TARGET_ACCOUNT = "delaro4444";
const SERVICE_ID = 2;

async function apiRequest(endpoint, method = "GET", body = null, params = {}) {
  const token = process.env.PR_SOCIAL_API_TOKEN;
  if (!token) throw new Error("مفتاح الاتصال غير موجود");

  const url = new URL(`${API_BASE}/${endpoint}`);
  url.searchParams.set("api_token", token);

  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }

  const response = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined
  });

  const data = await response.json();

  if (!response.ok || data.error) {
    throw new Error(JSON.stringify(data));
  }

  return data;
}

async function main() {
  console.log("بدء تشغيل PR.SOCIAL Worker");
  console.log("الحساب المستهدف:", TARGET_ACCOUNT);

  const services = await apiRequest("services");

  const likeService = services.services?.find(
    s => Number(s.service_id) === SERVICE_ID &&
         s.platform === "instagram" &&
         s.action === "like"
  );

  if (!likeService) {
    throw new Error("خدمة إعجابات إنستغرام غير متاحة");
  }

  console.log("تم الاتصال بنجاح");
  console.log("طلب مهمة إعجاب للحساب المحدد فقط");

  const result = await apiRequest("getOrder", "GET", null, {
    service_id: SERVICE_ID,
    account_identity: TARGET_ACCOUNT
  });

  console.log("نتيجة طلب المهمة:");
  console.log(JSON.stringify(result, null, 2));

  if (result.response) {
    console.log("تم استلام مهمة للحساب:", TARGET_ACCOUNT);
    console.log("رقم المهمة:", result.response.id);
    console.log("رابط المنشور:", result.response.url);
  }
}

main().catch(error => {
  console.error("خطأ:", error.message);
  process.exitCode = 1;
});
