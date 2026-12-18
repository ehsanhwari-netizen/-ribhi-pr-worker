
const API_BASE = "https://api.pr.social/api/v1";

async function getOneTask() {
  const token = process.env.PR_SOCIAL_API_TOKEN;

  if (!token) {
    throw new Error("مفتاح API غير موجود");
  }

  const url = new URL(`${API_BASE}/getOrders`);
  url.searchParams.set("api_token", token);

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      service_id: 2,
      count: 1
    })
  });

  const data = await response.json();

  if (!response.ok || data.error) {
    throw new Error(data.error || `خطأ HTTP: ${response.status}`);
  }

  console.log("نتيجة طلب المهمة:");
  console.log(JSON.stringify(data, null, 2));
}

getOneTask().catch(error => {
  console.error("حدث خطأ:", error.message);
});
