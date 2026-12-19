

const API_BASE = "https://api.pr.social/api/v1";

async function apiRequest(endpoint) {
  const token = process.env.PR_SOCIAL_API_TOKEN;

  if (!token) {
    throw new Error("مفتاح PR.SOCIAL غير موجود");
  }

  const url = `${API_BASE}/${endpoint}?api_token=${encodeURIComponent(token)}`;

  const response = await fetch(url);
  const data = await response.json();

  if (!response.ok || data.error) {
    throw new Error(data.error || `HTTP ${response.status}`);
  }

  return data;
}

async function main() {
  console.log("================================");
  console.log("تشغيل بوت متابعة PR.SOCIAL");
  console.log("================================");

  // 1. فحص الخدمات
  console.log("\n1- فحص الخدمات");

  const servicesData = await apiRequest("services");
  const services = servicesData.services || [];

  console.log("عدد الخدمات:", services.length);

  for (const service of services) {
    console.log({
      id: service.service_id,
      name: service.name,
      available: service.available,
      reward: service.reward
    });
  }

  // 2. فحص الحسابات المرتبطة
  console.log("\n2- فحص الحسابات");

  const accountsData = await apiRequest("accounts");
  const accounts = accountsData.accounts || [];

  console.log("عدد الحسابات:", accounts.length);

  for (const account of accounts) {
    console.log({
      username: account.username,
      status: account.status,
      check_status: account.check_status
    });
  }

  // 3. ملخص الفحص
  console.log("\n================================");
  console.log("اكتمل الفحص بنجاح");
  console.log("عدد الخدمات:", services.length);
  console.log("عدد الحسابات:", accounts.length);
  console.log("لم يتم سحب أي مهام");
  console.log("================================");
}

main().catch(error => {
  console.error("فشل التشغيل:", error.message);
  process.exitCode = 1;
});

