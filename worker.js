const API_BASE = "https://api.pr.social/api/v1";

async function main() {
  const token = process.env.PR_SOCIAL_API_TOKEN;

  if (!token) throw new Error("مفتاح الاتصال غير موجود");

  const params = new URLSearchParams({
    api_token: token,
    service_id: "2",
    account_identity: "delaro4444"
  });

  console.log("طلب مهمة إعجاب للحساب delaro4444");

  const response = await fetch(
    `${API_BASE}/getOrder?${params}`
  );

  const result = await response.json();

  if (!response.ok || result.error) {
    throw new Error(JSON.stringify(result));
  }

  console.log("نتيجة طلب المهمة:");
  console.log(JSON.stringify(result, null, 2));
}

main().catch(error => {
  console.error("خطأ:", error.message);
  process.exitCode = 1;
});
