
const API_BASE = "https://api.pr.social/api/v1";

async function apiRequest(endpoint, method = "GET", body = null) {
  const token = process.env.PR_SOCIAL_API_TOKEN;

  if (!token) throw new Error("مفتاح الاتصال غير موجود");

  const response = await fetch(`${API_BASE}/${endpoint}?api_token=${encodeURIComponent(token)}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined
  });

  const data = await response.json();

  if (!response.ok || data.error) {
    throw new Error(data.error || `HTTP ${response.status}`);
  }

  return data;
}

async function main() {
  console.log("بدء فحص خدمات PR.SOCIAL");

  const services = await apiRequest("services");
  console.log("تم الاتصال بنجاح.");

  console.log("طلب مهمة إعجاب واحدة من الخدمة رقم 2");

  const result = await apiRequest("getOrders", "POST", {
    service_id: 2,
    count: 1
  });

  console.log("نتيجة طلب المهمة:");
  console.log(JSON.stringify(result, null, 2));
}

main().catch(error => {
  console.error("خطأ:", error.message);
  process.exitCode = 1;
});

