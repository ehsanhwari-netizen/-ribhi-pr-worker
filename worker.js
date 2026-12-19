
const API_BASE = "https://api.pr.social/api/v1";

async function apiGet(endpoint) {
  const token = process.env.PR_SOCIAL_API_TOKEN;

  if (!token) {
    throw new Error("مفتاح API غير موجود");
  }

  const url = new URL(`${API_BASE}/${endpoint}`);
  url.searchParams.set("api_token", token);

  const response = await fetch(url);
  const data = await response.json();

  if (!response.ok || data.error) {
    throw new Error(data.error || `HTTP ${response.status}`);
  }

  return data;
}

async function main() {
  console.log("بدء فحص PR.SOCIAL");

  // فحص الخدمات دون سحب أي مهمة
  const servicesData = await apiGet("services");

  console.log("\nالخدمات المتاحة:");
  console.log(JSON.stringify(servicesData, null, 2));

  // فحص الحسابات دون تنفيذ أي تفاعل
  const accountsData = await apiGet("accounts");

  console.log("\nالحسابات المرتبطة:");
  console.log(JSON.stringify(accountsData, null, 2));

  console.log("\nانتهى الفحص بنجاح.");
}

main().catch(error => {
  console.error("خطأ:", error.message);
  process.exitCode = 1;
});

