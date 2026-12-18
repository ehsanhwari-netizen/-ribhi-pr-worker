# -ribhi-pr-worker
مستودع لتشغيل وربط بوت ربحي مع PR.SOCIAL لأتمتة مهام إنستغرام.

const API_BASE = "https://api.pr.social/api/v1";

async function checkServices() {
  const token = process.env.PR_SOCIAL_API_TOKEN;

  if (!token) {
    throw new Error("مفتاح API غير موجود");
  }

  const url = new URL(`${API_BASE}/services`);
  url.searchParams.set("api_token", token);

  const response = await fetch(url);
  const data = await response.json();

  if (data.error) {
    throw new Error(data.error);
  }

  console.log("تم الاتصال بنجاح");
  console.log("الخدمات المتاحة:", data.services);
}

checkServices().catch(console.error);
